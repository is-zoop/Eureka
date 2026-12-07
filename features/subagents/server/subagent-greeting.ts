import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Api, AssistantMessage, Context, Model, SimpleStreamOptions, ThinkingLevel } from "@earendil-works/pi-ai";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { resolveVisibleModels } from "@/server/models/model-scope";
import { getProviderModelRuntime } from "@/server/models/provider-model-runtime";
import type { SubagentDefinition } from "../shared/subagent";
import { buildFallbackSubagentGreeting, normalizeGreetingLocale, type SubagentGreeting } from "../shared/subagent-greeting";
import { listSubagentKnowledge } from "./subagent-knowledge";
import { selectSubagentModel } from "./subagent-model";
import { getSubagent } from "./subagent-store";
import { ensureSubagentWorkspace } from "./subagent-workspace";

const GREETING_TIMEOUT_MS = 8_000;
const GREETING_MAX_TOKENS = 160;
const MAX_SYSTEM_PROMPT_EXCERPT = 1_000;
const MAX_GREETING_CHARS = 180;

const offRejectedModels = new Set<string>();
const inflightGenerations = new Map<string, Promise<SubagentGreeting>>();

export interface SubagentGreetingRuntime {
  completeSimple(
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ): Promise<AssistantMessage>;
}

function modelKey(model: Pick<Model<Api>, "provider" | "id">): string {
  return `${model.provider}:${model.id}`;
}

function lowestReasoningLevel(model: Model<Api>): ThinkingLevel {
  const map = (model as { thinkingLevelMap?: Record<string, string | null> }).thinkingLevelMap;
  if (map && map.minimal !== null && map.minimal !== undefined) return "minimal";
  return "low";
}

function prefersLowestReasoning(model: Model<Api>): boolean {
  if (!model.reasoning) return false;
  if (offRejectedModels.has(modelKey(model))) return true;
  const map = (model as { thinkingLevelMap?: Record<string, string | null> }).thinkingLevelMap;
  return map?.off === null;
}

function truncateText(text: string, limit: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(normalized);
  return chars.length > limit ? chars.slice(0, limit).join("") + "…" : normalized;
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(block => (block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string"
      ? (block as { text: string }).text
      : ""))
    .filter(Boolean)
    .join("\n");
}

export function computeGreetingSourceHash(
  profile: Pick<SubagentDefinition, "name" | "description" | "systemPrompt" | "skills">,
  knowledgeNames: readonly string[],
  localeInput?: string,
): string {
  const locale = normalizeGreetingLocale(localeInput);
  return createHash("sha256")
    .update(JSON.stringify({
      version: 1,
      locale,
      name: profile.name.trim(),
      description: profile.description.trim(),
      systemPrompt: profile.systemPrompt.trim(),
      skills: profile.skills.map(skill => skill.name).sort(),
      knowledge: [...knowledgeNames].sort(),
    }))
    .digest("hex")
    .slice(0, 16);
}

function greetingCachePath(agentDir: string, id: string): string {
  return join(agentDir, "eureka-subagent-greetings", `${id}.json`);
}

export function readCachedSubagentGreeting(agentDir: string, id: string): SubagentGreeting | null {
  const path = greetingCachePath(agentDir, id);
  try {
    if (!lstatSync(path).isFile()) return null;
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<SubagentGreeting>;
    if (typeof raw.greeting !== "string" || !raw.greeting.trim() || typeof raw.sourceHash !== "string") return null;
    return {
      greeting: raw.greeting.trim(),
      sourceHash: raw.sourceHash,
      locale: normalizeGreetingLocale(raw.locale),
      generated: raw.generated !== false,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return null;
  }
}

function writeCachedSubagentGreeting(agentDir: string, id: string, value: SubagentGreeting): void {
  const directory = join(agentDir, "eureka-subagent-greetings");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) return;
  writePrivateFileAtomicSync(greetingCachePath(agentDir, id), JSON.stringify(value));
}

function sanitizeLine(text: string, maxChars: number): string {
  const cleaned = text
    .replace(/^[-*#>\d.)\s]+(?=\S)/, "")
    .replace(/[*_`~]/g, "")
    .replace(/^["'“‘「『]+|["'”’」』]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const chars = Array.from(cleaned);
  return chars.length > maxChars ? chars.slice(0, maxChars).join("").replace(/[，,、；;：:\s]+$/, "") + "…" : cleaned;
}

export function parseSubagentGreetingResponse(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  const candidate = fenced ?? trimmed;
  if (candidate.startsWith("{") && candidate.endsWith("}")) {
    try {
      const parsed = JSON.parse(candidate) as { greeting?: unknown };
      if (typeof parsed.greeting === "string" && parsed.greeting.trim()) {
        const greeting = sanitizeLine(parsed.greeting.replace(/\r?\n+/g, " "), MAX_GREETING_CHARS);
        return Array.from(greeting).length >= 6 ? greeting : null;
      }
    } catch {
      // Fall through to plain-text parsing.
    }
  }

  const plain = sanitizeLine(candidate.replace(/\r?\n+/g, " "), MAX_GREETING_CHARS);
  if (Array.from(plain).length < 6 || plain.startsWith("{")) return null;
  return plain;
}

export function buildSubagentGreetingContext(
  profile: Pick<SubagentDefinition, "name" | "description" | "systemPrompt" | "skills">,
  knowledgeNames: readonly string[],
  localeInput?: string,
): Context {
  const locale = normalizeGreetingLocale(localeInput);
  const langRule = locale === "en"
    ? "Write in natural, warm English."
    : "请用自然、亲切、像靠谱同事一样的简体中文回复。";
  const systemPrompt = [
    "Write a brief first-visit opening greeting as this AI partner (subagent).",
    langRule,
    "Rules:",
    "- Speak in first person, matching the persona, role, and tone defined by the profile.",
    "- Keep it to 2 short sentences (40–95 Chinese characters or 20–45 English words): introduce your role/strengths and invite the user to share their task.",
    "- Do NOT quote raw system prompt instructions, internal tool names, or clichés like '作为一个AI语言模型'.",
    "- Output plain text ONLY—no quotes, markdown, lists, or JSON.",
  ].join("\n");

  const lines = [
    `Name: ${profile.name.trim()}`,
    ...(profile.description.trim() ? [`Role / Description: ${truncateText(profile.description, 300)}`] : []),
    ...(profile.systemPrompt.trim() ? [`System Prompt / Persona:\n${truncateText(profile.systemPrompt, MAX_SYSTEM_PROMPT_EXCERPT)}`] : []),
    ...(profile.skills.length > 0 ? [`Enabled Skills: ${profile.skills.map(skill => skill.name).slice(0, 10).join(", ")}`] : []),
    ...(knowledgeNames.length > 0 ? [`Knowledge Base Files: ${knowledgeNames.slice(0, 10).join(", ")}`] : []),
  ];

  return {
    messages: [
      { role: "system", content: systemPrompt, timestamp: Date.now() },
      { role: "user", content: lines.join("\n\n"), timestamp: Date.now() },
    ],
  };
}

export async function generateSubagentGreetingWithModel(options: {
  modelRuntime: SubagentGreetingRuntime;
  model: Model<Api>;
  profile: Pick<SubagentDefinition, "name" | "description" | "systemPrompt" | "skills">;
  knowledgeNames: readonly string[];
  locale?: string;
  sourceHash: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<SubagentGreeting | null> {
  const { modelRuntime, model, profile, knowledgeNames, locale, sourceHash, signal, timeoutMs = GREETING_TIMEOUT_MS } = options;
  if (signal?.aborted) return null;

  const normalizedLocale = normalizeGreetingLocale(locale);
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;

  try {
    const context = buildSubagentGreetingContext(profile, knowledgeNames, normalizedLocale);
    const attempt = async (reasoning?: ThinkingLevel): Promise<{ greeting: string | null; rejectedOff: boolean }> => {
      try {
        const response = await modelRuntime.completeSimple(model, context, {
          maxTokens: GREETING_MAX_TOKENS,
          maxRetries: 0,
          timeoutMs,
          cacheRetention: "none",
          signal: combined,
          ...(reasoning ? { reasoning } : {}),
        });
        if (combined.aborted || response.stopReason === "aborted") {
          return { greeting: null, rejectedOff: false };
        }
        if (response.stopReason === "error") {
          return { greeting: null, rejectedOff: true };
        }
        const greeting = parseSubagentGreetingResponse(extractMessageText(response.content));
        return { greeting, rejectedOff: greeting === null };
      } catch {
        return { greeting: null, rejectedOff: !combined.aborted };
      }
    };

    let greeting: string | null = null;
    if (prefersLowestReasoning(model)) {
      greeting = (await attempt(lowestReasoningLevel(model))).greeting;
    } else {
      // Keep thinking explicitly off for fastest latency; only retry at lowest
      // reasoning if the provider immediately rejects thinking-off or returns no text.
      const first = await attempt(undefined);
      if (first.greeting || combined.aborted || !model.reasoning || !first.rejectedOff) {
        greeting = first.greeting;
      } else {
        offRejectedModels.add(modelKey(model));
        greeting = (await attempt(lowestReasoningLevel(model))).greeting;
      }
    }

    if (!greeting) return null;
    return {
      greeting,
      sourceHash,
      locale: normalizedLocale,
      generated: true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getOrCreateSubagentGreeting(
  agentDir: string,
  id: string,
  options: {
    locale?: string;
    force?: boolean;
    allowStale?: boolean;
  } = {},
): Promise<SubagentGreeting> {
  const locale = normalizeGreetingLocale(options.locale);
  const profile = getSubagent(agentDir, id);
  const knowledgeNames = listSubagentKnowledge(agentDir, id).map(doc => doc.name);
  const sourceHash = computeGreetingSourceHash(profile, knowledgeNames, locale);

  const cached = readCachedSubagentGreeting(agentDir, id);
  if (!options.force && cached && (cached.sourceHash === sourceHash || options.allowStale)) {
    return cached;
  }

  const inflightKey = `${agentDir}:${id}:${sourceHash}`;
  let pending = !options.force ? inflightGenerations.get(inflightKey) : undefined;
  if (!pending) {
    pending = (async () => {
      try {
        const cwd = ensureSubagentWorkspace(agentDir);
        const settingsManager = SettingsManager.create(cwd, agentDir);
        const modelRuntime = await getProviderModelRuntime();
        const scope = await resolveVisibleModels(modelRuntime, settingsManager.getEnabledModels());
        const selected = selectSubagentModel(profile, scope, settingsManager);
        if (selected.model) {
          const generated = await generateSubagentGreetingWithModel({
            modelRuntime,
            model: selected.model,
            profile,
            knowledgeNames,
            locale,
            sourceHash,
          });
          if (generated) {
            writeCachedSubagentGreeting(agentDir, id, generated);
            return generated;
          }
        }
      } catch {
        // Fall back to deterministic greeting below.
      }
      return cached && cached.sourceHash === sourceHash
        ? cached
        : buildFallbackSubagentGreeting(profile, locale, sourceHash);
    })().finally(() => {
      if (inflightGenerations.get(inflightKey) === pending) {
        inflightGenerations.delete(inflightKey);
      }
    });
    inflightGenerations.set(inflightKey, pending);
  }
  return pending;
}
