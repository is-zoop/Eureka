import type { Api, AssistantMessage, Context, Model, SimpleStreamOptions, ThinkingLevel } from "@earendil-works/pi-ai";
import type { AgentMessage } from "@/lib/types";
import type { SubagentDefinition } from "../shared/subagent";

export const SUBAGENT_ACK_DEFER_MS = 120;
export const SUBAGENT_ACK_TIMEOUT_MS = 8_000;
const SUBAGENT_ACK_OFF_PROBE_TIMEOUT_MS = 2_500;
const SUBAGENT_ACK_MAX_TOKENS = 128;
const MAX_CONTEXT_TURNS = 2;
const MAX_TURN_CHARS = 160;
const MAX_PROMPT_CHARS = 400;
const MAX_ACK_CHARS = 48;

const offRejectedModels = new Set<string>();

function ackModelKey(model: Pick<Model<Api>, "provider" | "id">): string {
  return `${model.provider}:${model.id}`;
}

function lowestReasoningLevel(model: Model<Api>): ThinkingLevel {
  const map = (model as { thinkingLevelMap?: Record<string, string | null> }).thinkingLevelMap;
  if (map && map.minimal !== null && map.minimal !== undefined) return "minimal";
  return "low";
}

function prefersLowestReasoning(model: Model<Api>): boolean {
  if (!model.reasoning) return false;
  if (offRejectedModels.has(ackModelKey(model))) return true;
  const map = (model as { thinkingLevelMap?: Record<string, string | null> }).thinkingLevelMap;
  return map?.off === null;
}

export function resetSubagentAckModelCache(): void {
  offRejectedModels.clear();
}

export interface SubagentAckTurn {
  user: string;
  assistant?: string;
}

export interface SubagentAckRuntime {
  completeSimple(
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ): Promise<AssistantMessage>;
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
    .join(" ");
}

/** Extract the last few completed user/assistant turns (text only, no tools or thinking). */
export function extractRecentSubagentContext(
  entries: readonly { type?: string; message?: unknown }[],
  maxTurns = MAX_CONTEXT_TURNS,
): SubagentAckTurn[] {
  const turns: SubagentAckTurn[] = [];
  let current: SubagentAckTurn | null = null;
  for (const entry of entries) {
    if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") continue;
    const message = entry.message as AgentMessage;
    if (message.role === "user") {
      const text = truncateText(extractMessageText(message.content), MAX_TURN_CHARS);
      if (!text) continue;
      current = { user: text };
      turns.push(current);
    } else if (message.role === "assistant" && current && message.stopReason === "stop") {
      const text = truncateText(extractMessageText(message.content), MAX_TURN_CHARS);
      if (text) current.assistant = text;
    }
  }
  return turns.slice(-maxTurns);
}

/** Normalize model output into one brief plain-text opening sentence, or null if unusable. */
export function sanitizeSubagentAck(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean);
  if (!firstLine) return null;
  let cleaned = firstLine
    .replace(/^[-*#>\d.)\s]+(?=\S)/, "")
    .replace(/[*_`~]/g, "")
    .replace(/^["'“‘「『]+|["'”’」』]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  const chars = Array.from(cleaned);
  if (chars.length < 2) return null;
  if (chars.length > MAX_ACK_CHARS) {
    const clipped = chars.slice(0, MAX_ACK_CHARS).join("");
    const boundary = Math.max(clipped.lastIndexOf("。"), clipped.lastIndexOf("！"), clipped.lastIndexOf("？"), clipped.lastIndexOf("."), clipped.lastIndexOf("!"));
    cleaned = boundary >= 6 ? clipped.slice(0, boundary + 1) : clipped.replace(/[，,、；;：:\s]+$/, "") + "…";
  }
  return cleaned;
}

export function buildSubagentAckContext(
  profile: Pick<SubagentDefinition, "name" | "description">,
  prompt: string,
  recentContext: readonly SubagentAckTurn[],
): Context {
  const persona = [profile.name.trim(), truncateText(profile.description, 120)].filter(Boolean).join(" — ");
  const systemPrompt = [
    `You are "${persona}".`,
    "Write ONE short, warm, natural opening acknowledgment (8–22 Chinese characters or 4–12 English words) letting the user know you received their latest message and are working on it.",
    "Rules:",
    "- Match the user's language and speak naturally like a helpful teammate.",
    "- Focus on the user's LATEST message. If they switched topics, respond ONLY to the new topic; use recent context only when the latest message clearly omits its subject or continues the prior task.",
    "- Do NOT invent answers, facts, or tool results. Do NOT claim to call a specific tool unless the user explicitly asked for it.",
    "- Return ONLY one plain-text sentence with no quotes, markdown, or explanation.",
  ].join("\n");

  const sections: string[] = [];
  if (recentContext.length > 0) {
    const historyLines = recentContext.flatMap(turn => [
      `User: ${turn.user}`,
      ...(turn.assistant ? [`Assistant: ${turn.assistant}`] : []),
    ]);
    sections.push(`Recent context (reference only if the latest message is a follow-up):\n${historyLines.join("\n")}`);
  }
  sections.push(`User's latest message:\n${truncateText(prompt, MAX_PROMPT_CHARS)}`);

  return {
    messages: [
      { role: "system", content: systemPrompt, timestamp: Date.now() },
      { role: "user", content: sections.join("\n\n"), timestamp: Date.now() },
    ],
  };
}

export async function generateSubagentAck(options: {
  modelRuntime: SubagentAckRuntime;
  model: Model<Api>;
  profile: Pick<SubagentDefinition, "name" | "description">;
  prompt: string;
  recentContext: readonly SubagentAckTurn[];
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<string | null> {
  const { modelRuntime, model, profile, prompt, recentContext, signal, timeoutMs = SUBAGENT_ACK_TIMEOUT_MS } = options;
  if (!prompt.trim() || signal.aborted) return null;

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  const combined = AbortSignal.any([signal, timeoutController.signal]);
  try {
    const context = buildSubagentAckContext(profile, prompt, recentContext);
    const attempt = async (reasoning?: ThinkingLevel, attemptTimeoutMs = timeoutMs): Promise<{ text: string | null; failed: boolean }> => {
      const attemptController = new AbortController();
      const attemptTimer = setTimeout(() => attemptController.abort(), attemptTimeoutMs);
      const attemptSignal = AbortSignal.any([combined, attemptController.signal]);
      try {
        const response = await modelRuntime.completeSimple(model, context, {
          maxTokens: SUBAGENT_ACK_MAX_TOKENS,
          maxRetries: 0,
          timeoutMs: attemptTimeoutMs,
          cacheRetention: "none",
          signal: attemptSignal,
          ...(reasoning ? { reasoning } : {}),
        });
        if (combined.aborted || (response.stopReason === "aborted" && !attemptController.signal.aborted)) {
          return { text: null, failed: false };
        }
        if (response.stopReason === "error" || response.stopReason === "aborted") {
          return { text: null, failed: true };
        }
        const text = sanitizeSubagentAck(extractMessageText(response.content));
        return { text, failed: text === null };
      } catch {
        return { text: null, failed: !combined.aborted };
      } finally {
        clearTimeout(attemptTimer);
      }
    };

    if (prefersLowestReasoning(model)) {
      return (await attempt(lowestReasoningLevel(model))).text;
    }

    // Prefer reasoning off for fastest response; if a reasoning model rejects `off`
    // (e.g. HTTP 400) or produces no text, remember it and retry once at its lowest level.
    const probeTimeout = model.reasoning ? Math.min(SUBAGENT_ACK_OFF_PROBE_TIMEOUT_MS, timeoutMs) : timeoutMs;
    const first = await attempt(undefined, probeTimeout);
    if (first.text || combined.aborted || !model.reasoning || !first.failed) {
      return first.text;
    }
    offRejectedModels.add(ackModelKey(model));
    return (await attempt(lowestReasoningLevel(model))).text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
