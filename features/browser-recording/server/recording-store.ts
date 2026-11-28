import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, type SessionManager } from "@earendil-works/pi-coding-agent";
import { localAutomationPath } from "../../automation/runtime/automation-local-context";
import { BROWSER_RECORDING_MESSAGE, RECORDING_ID_PATTERN, recordingApiSource } from "../shared/recording-transcript";
import { recordingHeaders } from "../shared/recording-api-headers";
import { normalizeReplayFailure, replayParameterEdits } from "../shared/recording-replay-bridge";
import { RECORDING_CANDIDATE_REASONS, type RecordingMatchEvidence, type RecordingNetwork, type RecordingNetworkCandidate } from "../shared/recording-network";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const sensitive = /auth|cookie|passwd|password|captcha|token|secret|credential|signature|session[-_]?id|csrf|api[-_]?key|appkey|_m_h5_tk|(?:^|[.[\]_-])sign(?:$|[.[\]_-])|密码|验证码/i;
const sensitiveText = /bearer\s|^eyJ|(?:[?&]|^)(?:token|sign|password|key)=/i;

function redactInlineSecrets(value: string) {
  if (/^\s*eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\s*$/.test(value)) return "[已省略]";
  return value
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [已省略]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "[已省略]")
    .replace(/((?:^|[?&;\s"'])(?:token|sign|password|passwd|secret|csrf|api[-_]?key|appkey|_m_h5_tk|session[-_]?id|signature))=([^&#\s"'<>]+)/gi, "$1=[已省略]");
}
const steps = new Set(["fill", "click", "select", "check", "enter", "navigate"]);
const locators = new Set(["css", "role", "name", "label", "testId"]);
const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const networkKinds: ReadonlySet<string> = new Set(["fetch", "xhr", "document", "url-change"]);

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown, max = 240): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function integer(value: unknown, min: number, max: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function httpOrigin(value: unknown) {
  if (typeof value !== "string" || value.length > 300) return null;
  const parsed = URL.parse(value);
  return parsed && /^https?:$/.test(parsed.protocol) && parsed.origin === value ? parsed.origin : null;
}

function pathInSite(value: unknown) {
  const path = text(value, 1000);
  return path.startsWith("/") && !/^\/[\\/]/.test(path) && !/[?#\r\n\\]/.test(path) ? path : null;
}

function fields(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).slice(0, 24).flatMap(value =>
    typeof value === "string" && value.length <= 80 && !sensitive.test(value) ? [value] : []);
}

function networkOffset(value: unknown) {
  return integer(value, -600_600, 600_600);
}

function matchEvidence(value: unknown, stepCount: number): RecordingMatchEvidence[] {
  return (Array.isArray(value) ? value : []).slice(0, 12).flatMap((entry): RecordingMatchEvidence[] => {
    const item = object(entry);
    const { location } = item;
    const name = text(item.name, 80);
    const inputStep = integer(item.inputStep, 1, stepCount);
    const offsetMs = networkOffset(item.offsetMs);
    if ((location !== "query" && location !== "body") || !name || sensitive.test(name) || inputStep === null || offsetMs === null) return [];
    return [{ location, name, inputStep, offsetMs, finalValue: item.finalValue !== false }];
  });
}

function normalizeNetwork(value: unknown, stepCount: number): RecordingNetwork | null {
  const raw = object(value);
  const observed = integer(raw.observed, 0, 40);
  if (observed === null) return null;
  const candidates = (Array.isArray(raw.candidates) ? raw.candidates : []).slice(0, 40).flatMap((value): RecordingNetworkCandidate[] => {
    const row = object(value);
    const kind = text(row.kind), reason = text(row.reason);
    const origin = httpOrigin(row.origin), path = pathInSite(row.path);
    if (!origin || !path || !networkKinds.has(kind) || !Object.hasOwn(RECORDING_CANDIDATE_REASONS, reason)) return [];
    const method = text(row.method);
    const evidence = matchEvidence(row.evidence, stepCount);
    return [{
      kind: kind as RecordingNetworkCandidate["kind"], reason: reason as RecordingNetworkCandidate["reason"],
      origin, path, method: methods.has(method) ? method : null, status: integer(row.status, 100, 599),
      step: integer(row.step, 1, stepCount), offsetMs: networkOffset(row.offsetMs),
      ...(evidence.length ? { evidence } : {}),
      queryFields: fields(row.queryFields), bodyFields: fields(row.bodyFields),
    }];
  });
  return { observed, truncated: raw.truncated === true, candidates };
}

function cleanJson(value: unknown, depth = 0, decodeNested = true): unknown {
  if (depth > (decodeNested ? 24 : 8)) return "[已截断]";
  if (Array.isArray(value)) return (decodeNested ? value : value.slice(0, 80)).map(item => cleanJson(item, depth + 1, decodeNested));
  if (value !== null && typeof value === "object") {
    const fields = Object.entries(value).filter(([key]) => !sensitive.test(key) && !["__proto__", "constructor", "prototype"].includes(key));
    return Object.fromEntries((decodeNested ? fields : fields.slice(0, 80)).map(([key, item]) =>
      [decodeNested ? key : key.slice(0, 120), cleanJson(item, depth + 1, decodeNested)]));
  }
  if (typeof value === "string") {
    const maxText = decodeNested ? MAX_RESPONSE_BYTES : 4096;
    const start = value.trimStart();
    const mayContainJson = /^[{[]/.test(start) || (decodeNested && start.startsWith('"'));
    if (value.length <= maxText && mayContainJson) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (parsed !== null && typeof parsed === "object"
          || (decodeNested && typeof parsed === "string" && /^[{["]/.test(parsed.trimStart()))) {
          const clean = cleanJson(parsed, depth + 1, decodeNested);
          if (decodeNested) return clean;
          return JSON.stringify(clean) === JSON.stringify(parsed) ? value : JSON.stringify(clean);
        }
      } catch { /* Preserve ordinary text when it is safe to keep. */ }
    }
    const redacted = decodeNested ? redactInlineSecrets(value) : sensitiveText.test(value) ? "[已省略]" : value;
    return text(redacted, maxText);
  }
  return value === null || typeof value === "number" || typeof value === "boolean" ? value : null;
}

function requestExample(value: unknown, origin: string | undefined, path: string) {
  if (!value || typeof value !== "object") return undefined;
  const raw = object(value);
  const body = object(raw.body);
  let incomplete = raw.incomplete === true;
  const pairs = (value: unknown): [string, string][] => {
    if (!Array.isArray(value)) return [];
    incomplete ||= value.length > 32;
    return value.slice(0, 32).flatMap((pair): [string, string][] => {
      if (!Array.isArray(pair) || typeof pair[0] !== "string" || !pair[0] || pair[0].length > 80
        || typeof pair[1] !== "string" || pair[1].length > 4096 || sensitive.test(pair[0])) {
        incomplete = true;
        return [];
      }
      const cleaned = cleanJson(pair[1], 0, false);
      incomplete ||= cleaned !== pair[1];
      return typeof cleaned === "string" && cleaned !== "[已省略]" ? [[pair[0], cleaned]] : [];
    });
  };
  const signature = object(raw.signature);
  const host = origin ? URL.parse(origin)?.hostname : undefined;
  const mtop = origin?.startsWith("https://") && host && [".taobao.com", ".tmall.com"].some(suffix => host.endsWith(suffix))
    && path.startsWith("/h5/mtop.") && signature.kind === "taobao-mtop"
    && typeof signature.appKey === "string" && /^\d{1,30}$/.test(signature.appKey);
  const query = pairs(raw.query);
  const runtimeFields = Array.isArray(raw.runtimeFields) ? raw.runtimeFields.filter(key => key === "t" || key === "sign").slice(0, 2) : [];
  const safeBody = body.kind === "form" ? { kind: "form", fields: pairs(body.fields) }
    : body.kind === "json" ? { kind: "json", value: cleanJson(body.value, 0, false) }
    : { kind: body.kind === "none" ? "none" : "unavailable" };
  incomplete ||= safeBody.kind === "unavailable" || (body.kind === "json" && JSON.stringify(body.value) !== JSON.stringify(safeBody.value));
  return { query, body: safeBody, headers: recordingHeaders(raw.headers), runtimeFields, signature: mtop ? { kind: "taobao-mtop", appKey: signature.appKey as string } : null, incomplete };
}

function response(value: unknown) {
  const v = object(value);
  return { status: integer(v.status, 100, 599),
    body: cleanJson(v.body), captured: v.captured === true || (v.body !== undefined && v.body !== null), issue: text(v.issue) || null };
}

export function normalizeRecording(value: unknown, sessionId: string) {
  const raw = object(value);
  const id = text(raw.id, 37);
  if (!RECORDING_ID_PATTERN.test(id) || !RECORDING_ID_PATTERN.test(sessionId)) throw new Error("录制记录 ID 无效。");
  if (Buffer.byteLength(JSON.stringify(raw)) > MAX_BYTES) throw new Error("录制结果超过保存上限。");
  const url = new URL(text(raw.startUrl, 2048));
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("录制网址无效。");
  url.search = ""; url.hash = "";
  const actions = (Array.isArray(raw.steps) ? raw.steps : []).slice(0, 40).map((value, index) => {
    const v = object(value);
    const kind = text(v.kind);
    if (!steps.has(kind)) throw new Error("录制步骤类型无效。");
    const path = pathInSite(v.path);
    if (!path) throw new Error("录制路径无效。");
    const locator = Object.fromEntries(Object.entries(object(v.locator)).filter(([key, value]) => locators.has(key) && typeof value === "string" && !sensitive.test(value)).map(([key, value]) => [key, text(value, 400)]));
    return { step: index + 1, kind, label: text(v.label), path, locator,
      ...(["fill", "select", "check"].includes(kind) ? { input: { name: text(v.label) || `步骤 ${index + 1}`, kind: kind === "check" ? "boolean" : "text" } } : {}) };
  });
  const apiSource = recordingApiSource(raw.apiSource);
  const requests = (Array.isArray(raw.requests) ? raw.requests : []).slice(0, 40).map(value => {
    const v = object(value);
    const method = text(v.method);
    const step = integer(v.step, 1, actions.length), path = pathInSite(v.path);
    const origin = v.origin === undefined ? undefined : httpOrigin(v.origin);
    if (!methods.has(method) || step === null || !path || origin === null) throw new Error("录制请求无效。");
    const parameters = (Array.isArray(v.parameters) ? v.parameters : []).slice(0, 48).flatMap(value => {
      const p = object(value), name = text(p.name, 80);
      if (!name || sensitive.test(name) || (p.location !== "query" && p.location !== "body")) return [];
      const source = text(p.source) || null;
      const inputStep = integer(p.inputStep, 1, step);
      const sample = Array.isArray(p.values) && p.values.length ? cleanJson(p.values.slice(0, 8), 0, false) : null;
      return [{ location: p.location, name, source, sample, ...(inputStep === null ? {} : { inputStep }) }];
    });
    const example = requestExample(v.example, origin, path);
    const association = object(v.association);
    const offsetMs = networkOffset(association.offsetMs);
    const evidence = matchEvidence(association.evidence, actions.length);
    return { step, method, ...(origin ? { origin } : {}), path, parameters, ...(example ? { example } : {}),
      ...(!apiSource && offsetMs !== null && evidence.length ? { association: { offsetMs, evidence } } : {}),
      originalResponse: response(v.response ?? { status: v.status, issue: "本轮录制未提供原始响应正文" }) };
  });
  const v = object(raw.verification);
  const verification = ["passed", "pending", "failed"].includes(String(v.status)) ? {
    status: String(v.status), message: text(v.message), response: v.response ? response(v.response) : null,
  } : null;
  const result = object(raw.pageResult);
  const pageResult = typeof result.id === "string" && typeof result.name === "string" && typeof result.stock === "number" && Number.isSafeInteger(result.stock)
    ? { id: text(result.id), name: text(result.name), stock: result.stock } : null;
  const network = raw.network === undefined ? undefined : normalizeNetwork(raw.network, actions.length);
  const apiEdits = apiSource ? replayParameterEdits(raw.apiEdits)?.filter(edit => !sensitive.test(edit.name)
    && (edit.operation !== "set" || typeof edit.value !== "string" || !sensitiveText.test(edit.value))) : undefined;
  const replayFailure = apiSource ? normalizeReplayFailure(raw.replayFailure) : undefined;
  return { version: 1, id: id.toLowerCase(), sessionId, startUrl: url.href, steps: actions, requests, network, verification, pageResult,
    apiSource, apiEdits, replayFailure, truncated: raw.truncated === true };
}

export type RecordingArtifact = ReturnType<typeof normalizeRecording>;
type RecordingSession = Pick<SessionManager, "getSessionId" | "getBranch">;

function location(session: RecordingSession, id: string, agentDir: string) {
  const sid = session.getSessionId();
  if (!RECORDING_ID_PATTERN.test(sid) || !RECORDING_ID_PATTERN.test(id)) throw new Error("录制记录 ID 无效。");
  return localAutomationPath(agentDir, join(agentDir, "browser-recordings", sid, `${id.toLowerCase()}.json`));
}

export function recordingReferences(session: RecordingSession, kind: "all" | "reusable" | "failure" = "all") {
  return session.getBranch().flatMap(entry => {
    if (entry.type !== "custom_message" || entry.customType !== BROWSER_RECORDING_MESSAGE) return [];
    const details = object(entry.details);
    if (kind !== "all" && (details.replayFailed === true) !== (kind === "failure")) return [];
    const id = text(details.recordingId);
    return RECORDING_ID_PATTERN.test(id) ? [id] : [];
  });
}

export async function saveRecording(session: RecordingSession, value: unknown, agentDir = getAgentDir()) {
  const record = normalizeRecording(value, session.getSessionId());
  const file = location(session, record.id, agentDir);
  const payload = JSON.stringify(record);
  if (Buffer.byteLength(payload) > MAX_BYTES) throw new Error("录制结果超过保存上限。");
  await mkdir(join(agentDir, "browser-recordings", record.sessionId), { recursive: true, mode: 0o700 });
  const staged = `${location(session, record.id, agentDir)}.${randomUUID()}.tmp`;
  try {
    await writeFile(staged, payload, { flag: "wx", mode: 0o600 });
    await link(staged, location(session, record.id, agentDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || (await readFile(file, "utf8")) !== payload) throw error;
  } finally {
    await unlink(staged).catch(() => {});
  }
  return record.id;
}

export async function readRecording(session: RecordingSession, id?: string, agentDir = getAgentDir()): Promise<RecordingArtifact> {
  const ids = recordingReferences(session, id === undefined ? "reusable" : "all");
  id ??= ids.at(-1);
  if (!id || !ids.includes(id)) throw new Error("当前会话分支没有这份结构化录制记录。旧录制需要重新录制。");
  const data = await readFile(location(session, id, agentDir));
  if (data.length > MAX_BYTES) throw new Error("录制记录过大。");
  const record = JSON.parse(data.toString("utf8")) as RecordingArtifact;
  if (record.version !== 1 || record.id !== id || record.sessionId !== session.getSessionId()) throw new Error("录制记录归属无效。");
  return record;
}
