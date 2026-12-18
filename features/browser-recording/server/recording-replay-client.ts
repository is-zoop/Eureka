import { normalizeReplayFailure, type RecordingReplayDispatch, type RecordingReplayFailure, type RecordingReplayReply } from "../shared/recording-replay-bridge";
import type { BrowserCookiesTaskResult, BrowserLoginStatus, BrowserLoginTaskResult, RecordingBrowserTask, RecordingBrowserTaskResult } from "../shared/recording-archive";

import { parseBrowserRead, type BrowserReadReply } from "../../workspace/shared/browser-read";

export function parseBrowserReadReply(raw: string): BrowserReadReply {
  try {
    if (raw.length <= 250_000) return parseBrowserRead(JSON.parse(raw));
  } catch { /* Invalid desktop response. */ }
  return { error: "网页读取结果无效。" };
}

type ReplayClient = {
  visualBrowser?(browserId: string, args: import("../../workspace/shared/browser-visual").VisualAction, signal?: AbortSignal): Promise<unknown>;
  readBrowser?(browserId: string, signal?: AbortSignal): Promise<BrowserReadReply>;
  prompt: string;
  confirmReadonly(message: string, signal?: AbortSignal): Promise<boolean>;
  dispatch(request: RecordingReplayDispatch, signal?: AbortSignal): Promise<RecordingReplayReply>;
  browser?(request: RecordingBrowserTask, signal?: AbortSignal): Promise<RecordingBrowserTaskResult>;
  openBrowser?(request: { browserId: string; page: string }, signal?: AbortSignal): Promise<RecordingBrowserTaskResult>;
  getBrowserCookies?(request: { browserId: string; page: string }, signal?: AbortSignal): Promise<BrowserCookiesTaskResult>;
  fillBrowserLogin?(request: { browserId: string; page?: string; username?: string; submit?: boolean }, signal?: AbortSignal): Promise<BrowserLoginTaskResult>;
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

export function parseRecordingBrowserTaskReply(raw: string, fallbackError = "无法读取桌面录制结果。"): RecordingBrowserTaskResult {
  try {
    const result = JSON.parse(raw);
    if (result?.ok === true) return { ok: true, ...(Number.isSafeInteger(result.stepCount) ? { stepCount: result.stepCount } : {}) };
    if (typeof result?.error === "string") return { error: result.error.slice(0, 500) };
  } catch { /* The desktop reply must be a JSON object. */ }
  return { error: fallbackError };
}

export function parseBrowserCookiesTaskReply(raw: string): BrowserCookiesTaskResult {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 512 * 1024) {
    return { error: "内置浏览器返回的 Cookie 数据超出上限。" };
  }
  try {
    const result = JSON.parse(raw);
    if (result?.ok === true && result.cookies && typeof result.cookies === "object" && !Array.isArray(result.cookies)) {
      const cookies: Record<string, string> = {};
      for (const [name, value] of Object.entries(result.cookies)) {
        if (typeof value === "string") cookies[name] = value;
      }
      const cookieHeader = typeof result.cookieHeader === "string"
        ? result.cookieHeader
        : Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join("; ");
      const url = typeof result.url === "string" ? result.url : "";
      const count = Number.isSafeInteger(result.count) && result.count >= 0 ? result.count : Object.keys(cookies).length;
      return { ok: true, url, cookies, cookieHeader, count };
    }
    if (typeof result?.error === "string") return { error: result.error.slice(0, 500) };
  } catch { /* The desktop reply must be a JSON object. */ }
  return { error: "无法读取内置浏览器 Cookie 结果。" };
}

export function parseBrowserLoginTaskReply(raw: string): BrowserLoginTaskResult {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 64 * 1024) {
    return { error: "内置浏览器返回的登录结果超出上限。" };
  }
  try {
    const result = JSON.parse(raw);
    if (result?.ok === true && result.filled === true && typeof result.username === "string") {
      const validStatuses: readonly BrowserLoginStatus[] = [
        "logged_in",
        "verification_required",
        "pending_verification",
        "login_failed",
        "filled_only",
      ];
      const loginStatus: BrowserLoginStatus = validStatuses.includes(result.loginStatus)
        ? result.loginStatus
        : result.navigated === true
          ? "logged_in"
          : result.submitted === false
            ? "filled_only"
            : "pending_verification";
      return {
        ok: true,
        status: "filled",
        loginStatus,
        filled: true,
        filledUsername: result.filledUsername === true,
        submitted: result.submitted === true,
        navigated: result.navigated === true,
        username: result.username.slice(0, 256),
        domain: typeof result.domain === "string" ? result.domain.slice(0, 256) : "",
        url: typeof result.url === "string" ? result.url.slice(0, 2048) : "",
        ...(typeof result.frameUrl === "string" ? { frameUrl: result.frameUrl.slice(0, 2048) } : {}),
        ...(typeof result.verificationHint === "string" && result.verificationHint ? { verificationHint: result.verificationHint.slice(0, 240) } : {}),
        ...(typeof result.loginError === "string" && result.loginError ? { loginError: result.loginError.slice(0, 240) } : {}),
      };
    }
    if (typeof result?.error === "string") {
      const status = ["not_found", "multiple_accounts", "no_login_form"].includes(result.status)
        ? result.status as "not_found" | "multiple_accounts" | "no_login_form"
        : undefined;
      const usernames = Array.isArray(result.usernames)
        ? result.usernames.filter((u: unknown): u is string => typeof u === "string").slice(0, 50)
        : undefined;
      return {
        ok: false,
        ...(status ? { status } : {}),
        ...(typeof result.domain === "string" ? { domain: result.domain.slice(0, 256) } : {}),
        ...(typeof result.username === "string" ? { username: result.username.slice(0, 256) } : {}),
        ...(usernames ? { usernames } : {}),
        ...(typeof result.url === "string" ? { url: result.url.slice(0, 2048) } : {}),
        error: result.error.slice(0, 500),
      };
    }
  } catch { /* The desktop reply must be a JSON object. */ }
  return { error: "无法读取内置浏览器自动登录结果。" };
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
