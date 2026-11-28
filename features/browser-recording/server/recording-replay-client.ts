import { normalizeReplayFailure, type RecordingReplayDispatch, type RecordingReplayFailure, type RecordingReplayReply } from "../shared/recording-replay-bridge";
import type { RecordingBrowserTask, RecordingBrowserTaskResult } from "../shared/recording-archive";

type ReplayClient = {
  prompt: string;
  confirmReadonly(message: string, signal?: AbortSignal): Promise<boolean>;
  dispatch(request: RecordingReplayDispatch, signal?: AbortSignal): Promise<RecordingReplayReply>;
  browser?(request: RecordingBrowserTask, signal?: AbortSignal): Promise<RecordingBrowserTaskResult>;
  archiveSaved?(recordingId: string, reply: string, source?: { id: string; requestIndex: number }, failed?: boolean): Promise<void>;
  saved(recordingId: string, source: { id: string; requestIndex: number }, failure?: RecordingReplayFailure): Promise<void>;
};
type ActiveReplayClient = ReplayClient & { claim(): boolean };

const state = globalThis as typeof globalThis & { __eurekaRecordingReplayClients?: WeakMap<object, ActiveReplayClient> };
const clients = state.__eurekaRecordingReplayClients ??= new WeakMap();

export function bindRecordingReplayClient(manager: object, client: ReplayClient) {
  let used = false;
  const binding = { ...client, claim() { if (used) return false; used = true; return true; } };
  clients.set(manager, binding);
  return () => { if (clients.get(manager) === binding) clients.delete(manager); };
}

export function parseRecordingBrowserTaskReply(raw: string): RecordingBrowserTaskResult {
  try {
    const result = JSON.parse(raw);
    if (result?.ok === true) return { ok: true, ...(Number.isSafeInteger(result.stepCount) ? { stepCount: result.stepCount } : {}) };
    if (typeof result?.error === "string") return { error: result.error.slice(0, 500) };
  } catch { /* The desktop reply must be a JSON object. */ }
  return { error: "无法读取桌面录制结果。" };
}

export function recordingReplayClient(manager: object) {
  return clients.get(manager);
}

export function parseReplayClientReply(raw: string): RecordingReplayReply {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 1024 * 1024 + 4096) return { error: "浏览器返回的 API 回放结果超出上限。" };
  try {
    const reply = JSON.parse(raw);
    const failure = normalizeReplayFailure(reply?.failure);
    if (reply?.archived === true) return { archived: true, status: Number.isInteger(reply.status) ? reply.status : null,
      captured: reply.captured === true, failure, ...(typeof reply.issue === "string" ? { issue: reply.issue.slice(0, 240) } : {}) };
    if (reply?.retryAfterLogin === true) return { retryAfterLogin: true, ...(failure ? { failure } : {}) };
    if (typeof reply?.error === "string") return { error: reply.error.slice(0, 240), ...(failure ? { failure } : {}) };
    if (typeof reply?.businessSuccess === "boolean" && reply.response && typeof reply.response === "object"
      && (reply.response.status === null || Number.isInteger(reply.response.status) && reply.response.status >= 100 && reply.response.status <= 599)) {
      return { businessSuccess: reply.businessSuccess, response: { status: reply.response.status, body: reply.response.body,
        captured: reply.response.captured === true, ...(typeof reply.response.issue === "string" ? { issue: reply.response.issue.slice(0, 240) } : {}) } };
    }
  } catch { /* The browser response must be a JSON envelope. */ }
  return { error: "无法读取浏览器的 API 回放结果。" };
}
