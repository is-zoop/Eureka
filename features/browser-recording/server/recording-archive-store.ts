import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, type SessionManager } from "@earendil-works/pi-coding-agent";
import { localAutomationPath } from "../../automation/runtime/automation-local-context";
import { recordingReferences } from "./recording-store";
import { RECORDING_ID_PATTERN } from "../shared/recording-transcript";
import { RECORDING_BODY_LIMIT, RECORDING_READ_LIMIT, RECORDING_REDACTED, type ArchivePageVerification, type ArchiveQueryPlan, type RecordedArchiveStep, type RecordedExchange } from "../shared/recording-archive";

type Manager = Pick<SessionManager, "getSessionId" | "getBranch">;
type Draft = { id: string; browserId: string; startUrl: string; captureApi: boolean; path: string };
type CaptureState = { status: "complete" | "interrupted" | "replay"; count: number; issue?: string; sourceId?: string; approvedChain?: string; queryPlan?: ArchiveQueryPlan; pageReplay?: ArchivePageVerification };
export type ArchiveBody = { encoding: "text" | "base64"; content: string };

function archivePath(manager: Manager, id: string, pending = false) {
  const sessionId = manager.getSessionId();
  if (!RECORDING_ID_PATTERN.test(sessionId) || !RECORDING_ID_PATTERN.test(id)) throw new Error("录制记录编号无效。");
  const root = getAgentDir();
  return localAutomationPath(root, join(root, "browser-recordings", sessionId, `${pending ? ".pending-" : ""}${id}.archive`));
}

function child(root: string, name: string) {
  return localAutomationPath(root, join(root, name));
}

async function optionalJson<T>(root: string, name: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(child(root, name), "utf8")) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

async function writeJson(root: string, name: string, value: unknown) {
  await writeFile(child(root, name), JSON.stringify(value), { mode: 0o600, flag: "wx" });
}

export function recordingPage(raw: string) {
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("请输入不含登录凭证的 HTTP 或 HTTPS 网页地址。");
  return url.href;
}

export async function createArchiveDraft(manager: Manager, startUrl: string, captureApi: boolean, browserId?: string): Promise<Draft> {
  const id = randomUUID();
  const path = archivePath(manager, id, true);
  const page = new URL(recordingPage(startUrl));
  const sensitive = /^(?:cookie|authorization|password|passwd|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?id|api[_-]?key|client[_-]?secret|sign|signature)$/i;
  if ([...page.searchParams.keys()].some(key => sensitive.test(key))) {
    const pairs = [...page.searchParams].map(([key, value]) => [key, sensitive.test(key) ? RECORDING_REDACTED : value]);
    page.search = new URLSearchParams(pairs).toString();
  }
  if (/(?:access_token|refresh_token|id_token|authorization|password)=/i.test(page.hash)) page.hash = "";
  const draft = { id, browserId: browserId ?? `automation:recording:${id}`, startUrl: page.href, captureApi };
  await mkdir(path, { recursive: true, mode: 0o700 });
  await writeJson(path, "draft.json", draft);
  return { ...draft, path };
}

async function captureDrafts(manager: Manager) {
  const parent = join(archivePath(manager, manager.getSessionId()), "..");
  const entries = await readdir(parent, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const drafts: Draft[] = [];
  for (const entry of entries) {
    const id = /^\.pending-(.+)\.archive$/.exec(entry.name)?.[1];
    if (!entry.isDirectory() || !id || !RECORDING_ID_PATTERN.test(id)) continue;
    const path = archivePath(manager, id, true);
    const draft = await optionalJson<Omit<Draft, "path">>(path, "draft.json");
    if (draft?.id !== id || await optionalJson(path, "run.json")) continue;
    drafts.push({ ...draft, path });
  }
  return drafts;
}

export async function activeArchiveDraft(manager: Manager): Promise<Draft | undefined> {
  // The directory is owned by the session. A previous process can recover its last staged capture.
  const active: Draft[] = [];
  for (const draft of await captureDrafts(manager)) {
    const files = await readdir(draft.path);
    // A start that never reached the desktop can leave only draft.json.
    if (files.some(file => file === "started.json" || file === "state.json" || file === "steps.json" || /^request-\d+\.json$/.test(file))) {
      active.push(draft);
    }
  }
  if (active.length > 1) throw new Error("当前会话有多份暂存录制，请先完成已有录制。");
  return active[0];
}

export async function lastRecordingAttempt(manager: Manager, authorizedPages: ReadonlySet<string>, page?: string): Promise<Draft | undefined> {
  let latest: Draft | undefined;
  let latestTime = -Infinity;
  for (const draft of await captureDrafts(manager)) {
    if (!authorizedPages.has(draft.startUrl) || (page !== undefined && draft.startUrl !== page)) continue;
    const info = await stat(child(draft.path, "draft.json")).catch(() => null);
    if (info && info.mtimeMs > latestTime) { latest = draft; latestTime = info.mtimeMs; }
  }
  return latest;
}

export async function markArchiveStarted(draft: Draft) {
  await writeJson(draft.path, "started.json", { started: true });
}

export async function markArchiveReplay(draft: Draft) {
  await writeJson(draft.path, "run.json", { replay: true });
}

export async function completeArchive(manager: Manager, draft: Draft, fallback: CaptureState) {
  const captured = await optionalJson<CaptureState>(draft.path, "state.json");
  const state = fallback.status === "replay" ? { ...captured, ...fallback } : captured ?? fallback;
  const steps = await optionalJson<RecordedArchiveStep[]>(draft.path, "steps.json") ?? [];
  const exchanges = await archiveIndex(draft.path);
  await writeJson(draft.path, "manifest.json", {
    version: 2, id: draft.id, sessionId: manager.getSessionId(), startUrl: draft.startUrl,
    ...state, stepCount: steps.length, count: exchanges.length,
  });
  await rename(draft.path, archivePath(manager, draft.id));
  return { ...state, stepCount: steps.length, count: exchanges.length };
}

export async function archiveIndex(path: string) {
  const entries = await readdir(path, { withFileTypes: true });
  return entries.flatMap(entry => {
    const index = Number(/^request-(\d+)\.json$/.exec(entry.name)?.[1]);
    return entry.isFile() && Number.isSafeInteger(index) && index > 0 ? [index] : [];
  }).sort((a, b) => a - b);
}

export async function openArchive(manager: Manager, id: string, inRun = false) {
  if (!inRun && !recordingReferences(manager).includes(id)) throw new Error("这份录制不属于当前会话分支。");
  const path = archivePath(manager, id);
  const manifest = await optionalJson<CaptureState & { version: number; id: string; sessionId: string; startUrl: string; stepCount: number }>(path, "manifest.json");
  if (!manifest) return null;
  if (manifest.version !== 2 || manifest.id !== id || manifest.sessionId !== manager.getSessionId()) throw new Error("录制记录归属无效。");
  return { path, manifest };
}

export async function archiveSteps(path: string) {
  return await optionalJson<RecordedArchiveStep[]>(path, "steps.json") ?? [];
}

export async function archiveRequest(path: string, index: number) {
  if (!Number.isSafeInteger(index) || index < 1) throw new Error("请求序号无效。");
  const request = await optionalJson<RecordedExchange>(path, `request-${index}.json`);
  if (!request || request.index !== index) throw new Error("找不到该请求。");
  return request;
}

export async function archiveExchange(path: string, index: number) {
  const request = await archiveRequest(path, index);
  const [response, headers, bodyIssue, responseIssue] = await Promise.all([
    optionalJson<Partial<RecordedExchange>>(path, `response-${index}.json`),
    optionalJson<RecordedExchange["headers"]>(path, `headers-${index}.json`),
    optionalJson<{ issue: string }>(path, `request-${index}.issue.json`),
    optionalJson<{ issue: string }>(path, `response-${index}.issue.json`),
  ]);
  return { ...request, ...response, ...(headers ? { headers } : {}), ...(bodyIssue ? { bodyIssue: bodyIssue.issue } : {}),
    ...(responseIssue ? { responseIssue: responseIssue.issue } : {}) };
}

export async function archiveBody(path: string, index: number, kind: "request" | "response") {
  return await optionalJson<ArchiveBody>(path, `${kind}-${index}.body.json`);
}

export function parsedArchiveBody(value: ArchiveBody | undefined) {
  if (value?.encoding !== "text") return undefined;
  try { return JSON.parse(value.content) as unknown; }
  catch {
    const jsonp = /^[\w$.]+\s*\(([\s\S]*)\)\s*;?\s*$/.exec(value.content)?.[1];
    if (jsonp) { try { return JSON.parse(jsonp) as unknown; } catch { /* Preserve the text for inspection. */ } }
    return value.content;
  }
}

export async function storeArchiveAttempt(draft: Draft, index: number, exchange: RecordedExchange & { signatureAppKey?: string }, body?: ArchiveBody) {
  await writeJson(draft.path, `request-${index}.json`, { ...exchange, index });
  if (body) await writeJson(draft.path, `request-${index}.body.json`, body);
}

export async function storeArchiveOutcome(draft: Draft, index: number, response: Partial<RecordedExchange>) {
  try { await writeJson(draft.path, `response-${index}.json`, response); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
}

export async function archiveDownload(manager: Manager, id: string) {
  const archive = await openArchive(manager, id);
  if (!archive) return null;
  const { path, manifest } = archive;
  const indices = await archiveIndex(path);
  const encoder = new TextEncoder();
  const lines = (async function* () {
    yield `${JSON.stringify(manifest).slice(0, -1)},"steps":${JSON.stringify(await archiveSteps(path))},"requests":[`;
    for (const [offset, index] of indices.entries()) {
      const exchange = await archiveExchange(path, index);
      const request = await archiveBody(path, index, "request");
      const response = await archiveBody(path, index, "response");
      yield `${offset ? "," : ""}${JSON.stringify({ ...exchange, request, response, curl: archiveCurl(exchange, request) })}`;
    }
    yield "]}";
  })();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await lines.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
    async cancel() { await lines.return(undefined); },
  });
}

function shellQuote(value: string) { return `'${value.replace(/'/g, `'"'"'`)}'`; }

export function archiveCurl(exchange: RecordedExchange, body?: ArchiveBody) {
  const args = ["curl", "--globoff", "--request", shellQuote(exchange.method), "--url", shellQuote(exchange.url)];
  for (const [key, value] of exchange.headers ?? []) args.push("--header", shellQuote(`${key}: ${value}`));
  if (body?.encoding === "text") args.push("--data-binary", shellQuote(body.content));
  return args.join(" ");
}

export function archiveToolText(data: unknown, offset = 0) {
  const serialized = JSON.stringify(data) ?? "null";
  if (!offset && Buffer.byteLength(serialized) <= RECORDING_READ_LIMIT) return serialized;
  // Each input character can take six JSON bytes. Keep paging valid JSON and below the envelope budget.
  const start = Math.min(Math.max(0, offset), serialized.length);
  let end = Math.min(start + Math.floor((RECORDING_READ_LIMIT - 128) / 6), serialized.length);
  if (end < serialized.length && /[\uD800-\uDBFF]/u.test(serialized.charAt(end - 1))) end--;
  return JSON.stringify({ fragment: serialized.slice(start, end), ...(end < serialized.length ? { nextOffset: end } : {}) });
}

export function isCredentialPlaceholder(value: string) {
  return value.includes(RECORDING_REDACTED);
}

export function checkArchiveBodySize(body: string) {
  if (Buffer.byteLength(body) > RECORDING_BODY_LIMIT) throw new Error("请求正文超过桌面端单体大小上限。");
}
