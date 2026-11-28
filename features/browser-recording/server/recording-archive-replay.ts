import { createHash, randomUUID } from "node:crypto";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { archiveBody, archiveExchange, checkArchiveBodySize, completeArchive, createArchiveDraft, isCredentialPlaceholder, markArchiveReplay, parsedArchiveBody, storeArchiveAttempt, storeArchiveOutcome, type ArchiveBody } from "./recording-archive-store";
import { issueArchiveTicket, revokeRecordingApiTicket } from "./recording-api-replay";
import type { recordingReplayClient } from "./recording-replay-client";
import { RECORDING_REDACTED, type ArchiveEdit, type ArchivePath, type ArchiveQueryPlan, type ArchiveSignature, type ArchiveValue, type RecordedExchange } from "../shared/recording-archive";
import { replayFailure, type RecordingReplayReply } from "../shared/recording-replay-bridge";

type Client = NonNullable<ReturnType<typeof recordingReplayClient>>;
type Manager = Pick<SessionManager, "getSessionId" | "getBranch">;
export type ArchiveTemplate = { exchange: RecordedExchange; body?: ArchiveBody };
export type ArchiveRecipe = { startUrl: string; sourceId: string; plan: ArchiveQueryPlan; templates: ArchiveTemplate[] };

const forbiddenKey = /^(?:__proto__|prototype|constructor)$/i;
const protectedHeader = /^(?:host|origin|connection|content-length|transfer-encoding|upgrade|cookie|set-cookie|authorization|proxy-.+|.+(?:csrf|xsrf).*)$/i;
const signatureKey = /^(?:x?sign|x?(?:request)?signature|xamzsignature|xgoogsignature)$/i;
const credentialKey = /^(?:cookie|setcookie|authorization|proxyauthorization|password|passwd|clientsecret|apisecret|x?apikey|accesstoken|refreshtoken|idtoken|x?authtoken|sessiontoken|x?csrftoken|x?xsrftoken|otp|verificationcode|xamzcredential|xamzsecuritytoken|sessionid|authcode)$/i;
const omitted = Symbol("omitted");

function meaningfulEdit(path: ArchivePath) {
  return path.every(part => {
    if (typeof part === "number") return true;
    const name = part.replace(/[^\p{L}\p{N}]/gu, "");
    return !forbiddenKey.test(part) && !credentialKey.test(name) && !signatureKey.test(name);
  });
}

function recordedSignature(name: string) {
  return signatureKey.test(name.replace(/[^\p{L}\p{N}]/gu, ""));
}

function objectValue(text: string) {
  try { return JSON.parse(text) as unknown; } catch { return undefined; }
}

export function responseValue(input: unknown, path: ArchivePath): unknown {
  if (!path.length) return input;
  const [key, ...remaining] = path;
  if (typeof key === "string" && forbiddenKey.test(key)) return undefined;
  const value = typeof input === "string" ? objectValue(input) : input;
  return value && typeof value === "object" && Object.hasOwn(value, key)
    ? responseValue((value as Record<string | number, unknown>)[key], remaining) : undefined;
}

function updateValue(value: unknown, path: ArchivePath, next: ArchiveValue | typeof omitted): unknown {
  if (!path.length) return next;
  if (typeof value === "string") {
    const parsed = objectValue(value);
    if (!parsed || typeof parsed !== "object") throw new Error("字段所在的字符串不是可编辑的 JSON。");
    return JSON.stringify(updateValue(parsed, path, next));
  }
  const [key, ...remaining] = path;
  if (Array.isArray(value)) {
    if (typeof key !== "number" || key < 0 || key > value.length) throw new Error("请求数组位置无效。");
    const result = [...value];
    const updated = updateValue(result[key], remaining, next);
    if (updated === omitted) result.splice(key, 1);
    else result[key] = updated;
    return result;
  }
  if (!value || typeof value !== "object" || typeof key !== "string") throw new Error("找不到请求字段所在的位置。");
  const result = { ...(value as Record<string, unknown>) };
  const updated = updateValue(Object.hasOwn(result, key) ? result[key] : undefined, remaining, next);
  if (updated === omitted) delete result[key];
  else result[key] = updated;
  return result;
}

function editPairs(pairs: [string, string][], path: ArchivePath, next: ArchiveValue | typeof omitted) {
  const [name, ...tail] = path;
  if (typeof name !== "string" || !name) throw new Error("参数名无效。");
  const positions = pairs.flatMap(([key], index) => key === name ? [index] : []);
  let selected = positions[0];
  if (positions.length > 1) {
    if (typeof tail[0] !== "number") throw new Error(`参数 ${name} 出现多次，请指定它的下标。`);
    selected = positions[tail.shift() as number];
    if (selected === undefined) throw new Error("重复参数的下标无效。");
  }
  const value = updateValue(pairs[selected]?.[1], tail, !tail.length && next && typeof next === "object" ? JSON.stringify(next) : next);
  if (value === null || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean" && value !== omitted)) throw new Error("此位置需要文本，空值可用空字符串或省略字段。");
  if (value === omitted) {
    if (selected !== undefined) pairs.splice(selected, 1);
  } else if (selected === undefined) pairs.push([name, String(value)]);
  else pairs[selected] = [name, String(value)];
}

function businessValue(value: unknown): value is ArchiveValue {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") {
    if (isCredentialPlaceholder(value) || /^Bearer\s|^eyJ[\w-]+\.[\w-]+\./i.test(value)) return false;
    const embedded = /^\s*[{[]/.test(value) ? objectValue(value) : undefined;
    return embedded === undefined || businessValue(embedded);
  }
  if (Array.isArray(value)) return value.every(businessValue);
  return Boolean(value && typeof value === "object" && Object.entries(value)
    .every(([key, item]) => meaningfulEdit([key]) && businessValue(item)));
}

type Outputs = Map<number, { data: unknown; headers: Record<string, string> }>;

function dependencyValue(outputs: Outputs, step: number, path: ArchivePath) {
  const output = outputs.get(step);
  return output && (path[0] === "$headers" ? responseValue(output.headers, path.slice(1)) : responseValue(output.data, path));
}

function resolveEdit(edit: ArchiveEdit, outputs: Outputs, inputs: Record<string, unknown>) {
  if (edit.operation === "omit") return omitted;
  if (edit.operation === "runtime") {
    if (edit.generator === "uuid") return randomUUID();
    const now = Date.now();
    return edit.generator === "timestampSeconds" ? Math.floor(now / 1000) : now;
  }
  if (edit.operation === "set") {
    if (!businessValue(edit.value)) throw new Error("业务参数包含不可保存的值或凭证。");
    return edit.value;
  }
  const value = edit.operation === "input" ? (Object.hasOwn(inputs, edit.input) ? inputs[edit.input] : undefined)
    : dependencyValue(outputs, edit.step, edit.responsePath);
  if (businessValue(value)) return value;
  throw new Error(edit.operation === "input" ? `请提供输入「${edit.input}」。` : `第 ${edit.step} 步缺少可用的依赖值。`);
}

function filteredHeaders(headers: RecordedExchange["headers"]) {
  return (headers ?? []).map(([name, value]): [string, string] => [name.toLowerCase(), value]);
}

function signatureTarget(signature: ArchiveSignature, url: URL, headers: [string, string][]) {
  const { location } = signature.target;
  const name = location === "header" ? signature.target.name.toLowerCase() : signature.target.name;
  if (!name || forbiddenKey.test(name) || credentialKey.test(name.replace(/[^\p{L}\p{N}]/gu, ""))
      || (location === "header" && (protectedHeader.test(name) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)))) {
    throw new Error("签名不能覆盖登录凭证或保留请求头。");
  }
  const fields = location === "query" ? [...url.searchParams] : headers;
  if (fields.filter(([key]) => key === name).length !== 1) throw new Error("签名必须对应录制中唯一的请求字段。");
  return { location, name };
}

function signatureParts(signature: ArchiveSignature, query: [string, string][], headers: [string, string][], body: ArchiveBody | undefined, format: string, outputs: Outputs) {
  return signature.parts.map(part => {
    if (part.kind === "body") return null; // Native transport hashes the exact bytes it sends.
    let value: unknown;
    if (part.kind === "literal") value = part.value;
    else if (part.kind === "fromResponse") value = dependencyValue(outputs, part.step, part.responsePath);
    else {
      const [name, ...rest] = part.path;
      if (part.location === "body" && format !== "form") value = responseValue(parsedArchiveBody(body), part.path);
      else {
        const pairs = part.location === "header" ? headers : part.location === "query" ? query : [...new URLSearchParams(body?.content)];
        const matches = pairs.filter(([key]) => key === (part.location === "header" ? String(name).toLowerCase() : name));
        const repeat = matches.length > 1 && typeof rest[0] === "number";
        value = responseValue(matches[repeat ? rest.shift() as number : 0]?.[1], rest);
        if (matches.length > 1 && !repeat) throw new Error("签名引用了重复参数，请指定下标。");
      }
    }
    if (!businessValue(value) || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) {
      throw new Error("签名需要的值缺失或无法作为业务字段使用。");
    }
    return String(value);
  });
}

export function prepareArchiveExchange(template: ArchiveTemplate, edits: ArchiveEdit[], outputs: Outputs = new Map(), inputs: Record<string, unknown> = {}, signature?: ArchiveSignature) {
  const { exchange } = template;
  const url = new URL(exchange.url);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash || !exchange.method) {
    throw new Error("请选择录制中可独立发送的 HTTP 请求。");
  }
  if (exchange.bodyExpected && !template.body) throw new Error("录制未取得请求正文，无法重建请求。");
  const headers = filteredHeaders(exchange.headers);
  const contentType = headers.find(([name]) => name === "content-type")?.[1].toLowerCase() ?? "";
  const query = [...url.searchParams];
  const segments = url.pathname.slice(1).split("/");
  const signatureAppKey = url.protocol === "https:" && /(?:^|\.)(?:taobao|tmall)\.com$/i.test(url.hostname)
    && url.pathname.startsWith("/h5/mtop.") && url.searchParams.has("sign") && /^\d+$/.test(url.searchParams.get("appKey") ?? "")
    ? url.searchParams.get("appKey")! : undefined;
  const format = contentType.includes("application/x-www-form-urlencoded") ? "form"
    : contentType.includes("json") || /^\s*[{[]/.test(template.body?.content ?? "") ? "json" : "raw";
  let body = template.body;
  let bodyValue: unknown;
  let modifiedBody = false;
  for (const edit of edits) {
    if (!meaningfulEdit(edit.path) || (edit.location === "header" && (edit.path.length !== 1 || protectedHeader.test(String(edit.path[0]))))) {
      throw new Error("不能通过业务参数修改登录凭证或请求目标范围。");
    }
    const value = resolveEdit(edit, outputs, inputs);
    if (edit.location === "query") editPairs(query, edit.path, value);
    else if (edit.location === "header") editPairs(headers, [String(edit.path[0]).toLowerCase()], value);
    else if (edit.location === "path") {
      const segment = edit.path[0];
      const replacement = typeof value === "string" || typeof value === "number" ? String(value) : "";
      if (edit.path.length !== 1 || typeof segment !== "number" || !segments[segment] || !replacement || replacement === "." || replacement === ".." || /[/\\%\u0000-\u001F]/u.test(replacement)) {
        throw new Error("网址路径参数必须替换已录到的单个路径段。");
      }
      segments[segment] = encodeURIComponent(replacement);
    }
    else {
      if (body?.encoding === "base64") throw new Error("此录制的二进制请求正文无法按业务字段编辑。");
      if (!modifiedBody) bodyValue = format === "form" ? [...new URLSearchParams(body?.content)] : format === "json" ? parsedArchiveBody(body) : body?.content;
      modifiedBody = true;
      if (format === "form") editPairs(bodyValue as [string, string][], edit.path, value);
      else bodyValue = updateValue(bodyValue, edit.path, value);
    }
  }
  if (modifiedBody) {
    const content = format === "form" ? new URLSearchParams(bodyValue as [string, string][]).toString()
      : bodyValue === omitted ? undefined : format === "json" ? JSON.stringify(bodyValue) : String(bodyValue);
    if (content !== undefined) checkArchiveBodySize(content);
    body = content === undefined ? undefined : { encoding: "text", content };
  }
  if (edits.some(edit => edit.location === "query")) url.search = new URLSearchParams(query).toString();
  if (edits.some(edit => edit.location === "path")) url.pathname = `/${segments.join("/")}`;
  let signing: RecordedExchange["signing"];
  if (signature) {
    if (signatureAppKey) throw new Error("此请求使用内置 MTOP 签名。");
    const target = signatureTarget(signature, url, headers);
    const parts = signatureParts(signature, query, headers, body, format, outputs);
    if (target.location === "query") {
      url.searchParams.set(target.name, RECORDING_REDACTED);
    } else {
      headers[headers.findIndex(([name]) => name === target.name)][1] = RECORDING_REDACTED;
    }
    signing = { target, parts };
  }
  return { exchange: { ...exchange, url: url.href, headers, kind: "Replay", bodyExpected: Boolean(body), signatureAppKey, signing, sourceRequest: exchange.index,
    status: undefined, failure: undefined, responseHeaders: undefined, responseIssue: undefined }, body };
}

export async function archiveRecipe(path: string, startUrl: string, sourceId: string, plan: ArchiveQueryPlan): Promise<ArchiveRecipe> {
  for (const [index, step] of plan.entries()) {
    const invalidDependency = ({ step }: { step: number }) => !Number.isInteger(step) || step < 1 || step > index;
    if (step.edits.some(edit => edit.operation === "fromResponse" && invalidDependency(edit))
      || step.signature?.parts.some(part => part.kind === "fromResponse" && invalidDependency(part))) throw new Error("依赖必须来自更早的回放步骤。");
  }
  const templates = await Promise.all(plan.map(async step => ({
    exchange: await archiveExchange(path, step.request), body: await archiveBody(path, step.request, "request"),
  })));
  // Validate the scope before a confirmation can be shown.
  templates.forEach((template, index) => {
    const { exchange } = prepareArchiveExchange(template, []);
    const signature = plan[index].signature;
    const url = new URL(exchange.url);
    if (!signature) {
      if (!exchange.signatureAppKey && ([...url.searchParams.keys()].some(recordedSignature) || exchange.headers.some(([name]) => recordedSignature(name)))) {
        throw new Error("录制包含签名，尚缺可验证的生成规则。可补录同一条件两次、只更改一个条件一次，或选择网页回放。");
      }
      return;
    }
    if (exchange.signatureAppKey) throw new Error("此请求使用内置 MTOP 签名。");
    const target = signatureTarget(signature, url, exchange.headers);
    if (!signature.parts.length || signature.parts.some(part =>
      part.kind === "literal" ? !businessValue(part.value) : part.kind === "field" &&
        (!part.path.length || !meaningfulEdit(part.path) || part.location === target.location &&
          String(part.path[0]).toLowerCase() === target.name.toLowerCase()))) throw new Error("签名规则应引用有依据的业务字段。");
  });
  return { startUrl, sourceId, plan, templates };
}

export function archiveChainKey(recipe: ArchiveRecipe) {
  return createHash("sha256").update(JSON.stringify({ source: recipe.sourceId,
    requests: recipe.templates.map(({ exchange }) => [exchange.index, exchange.method, new URL(exchange.url).origin, new URL(exchange.url).pathname]),
    edits: recipe.plan.map(step => step.edits.map(edit => edit.operation === "fromResponse" || edit.operation === "runtime" ? edit : { location: edit.location, path: edit.path,
      ...(/^(?:operationName|operation|action|query|method)$/i.test(String(edit.path.at(-1))) ? { operation: edit.operation, value: edit.operation === "set" ? edit.value : undefined } : {}) })),
    ...(recipe.plan.some(step => step.signature) ? { signatures: recipe.plan.map(step => step.signature ?? null) } : {}),
  })).digest("hex");
}

export function inheritArchiveEdits(plan: ArchiveQueryPlan, previous?: ArchiveQueryPlan) {
  if (previous?.length !== plan.length || plan.some((step, index) => step.request !== previous[index].request)) return plan;
  const editKey = (edit: ArchiveEdit) => JSON.stringify([edit.location, edit.path]);
  return plan.map((step, index) => ({ ...step, signature: step.signature ?? previous[index].signature, edits: [...new Map(
    [...previous[index].edits, ...step.edits].map(edit => [editKey(edit), edit]),
  ).values()] }));
}

export function archiveConfirmation(recipe: ArchiveRecipe) {
  return recipe.templates.map(({ exchange }, index) => {
    const url = new URL(exchange.url);
    const targetFields = recipe.plan[index].edits.filter(edit => edit.location === "path");
    const segments = url.pathname.slice(1).split("/");
    for (const edit of targetFields) {
      const position = edit.path[0];
      if (typeof position === "number" && position < segments.length) segments[position] = edit.operation === "set" ? encodeURIComponent(String(edit.value)) : `{第${position + 1}段}`;
    }
    const { edits, signature } = recipe.plan[index];
    const editList = edits.map(edit => `${edit.location} ${edit.path.join(".")}${edit.operation === "fromResponse" ? ` ← 第 ${edit.step} 步响应` : edit.operation === "runtime" ? ` ← ${edit.generator}` : ""}`);
    if (signature) editList.push(`${signature.target.location} ${signature.target.name} ← SHA-256`);
    return `${index + 1}. ${exchange.method} ${url.origin}/${segments.join("/")}${editList.length ? `\n${editList.join("、")}` : ""}`;
  }).join("\n");
}

export async function executeArchiveQuery(manager: Manager, recipe: ArchiveRecipe, client: Client, options: {
  signal?: AbortSignal; approved?: boolean; inputs?: Record<string, unknown>;
}) {
  if (!client.archiveSaved) return { error: "当前桌面端无法保存 API 回放。" };
  if (!client.claim()) return { error: "本轮已处理一次查询，请发送新消息后再试。" };
  if (!options.approved && !await client.confirmReadonly(`${archiveConfirmation(recipe)}\n请确认以上请求只读取数据。`, options.signal)) return { error: "本次只读查询未获确认。" };
  const draft = await createArchiveDraft(manager, recipe.startUrl, false, `automation:recording:${recipe.sourceId}`);
  await markArchiveReplay(draft);
  const outputs = new Map<number, { data: unknown; headers: Record<string, string> }>();
  const steps = [];
  let attempts = 0;
  let failure: { step: number; message: string } | undefined;
  try {
    for (const [index, template] of recipe.templates.entries()) {
      const step = index + 1;
      try {
        options.signal?.throwIfAborted();
        const prepared = prepareArchiveExchange(template, recipe.plan[index].edits, outputs, options.inputs, recipe.plan[index].signature);
        const dispatch = async (allowLoginRetry: boolean): Promise<RecordingReplayReply> => {
          const attempt = ++attempts;
          await storeArchiveAttempt(draft, attempt, prepared.exchange, prepared.body);
          const authorization = await issueArchiveTicket(draft.browserId, "replay", { directory: draft.path, index: attempt, page: draft.startUrl }).catch(() => null);
          if (!authorization) {
            const failure = replayFailure("authorization", false);
            await storeArchiveOutcome(draft, attempt, { failure, responseIssue: "无法准备本地回放授权" });
            return { error: "无法准备本地回放授权。", failure };
          }
          const { ticket, payload } = authorization;
          try {
            const reply = await client.dispatch({ browserId: draft.browserId, page: draft.startUrl, ticket, payload, allowLoginRetry, archive: true }, options.signal);
            if ("archived" in reply) await storeArchiveOutcome(draft, attempt, { status: reply.status, failure: reply.failure, responseIssue: reply.issue });
            else if ("error" in reply || "retryAfterLogin" in reply) await storeArchiveOutcome(draft, attempt, { failure: reply.failure ?? replayFailure(), responseIssue: "error" in reply ? reply.error : "首次请求需要登录" });
            return reply;
          } catch {
            await storeArchiveOutcome(draft, attempt, { failure: replayFailure(), responseIssue: "桌面端未交回结果" });
            return { error: "桌面端未交回结果。" };
          } finally { revokeRecordingApiTicket(ticket); }
        };
        let reply = await dispatch(true);
        if ("retryAfterLogin" in reply) reply = await dispatch(false);
        if (!("archived" in reply)) {
          steps.push({ step, requestIndex: attempts, failure: "failure" in reply ? reply.failure : undefined });
          throw new Error("error" in reply ? reply.error : "未完成登录后的查询。");
        }
        steps.push({ step, requestIndex: attempts, status: reply.status, captured: reply.captured, failure: reply.failure });
        if (reply.failure || reply.status === null || reply.status < 200 || reply.status >= 300) throw new Error(reply.issue ?? "网站未返回成功响应。");
        const exchange = await archiveExchange(draft.path, attempts);
        outputs.set(step, { data: parsedArchiveBody(await archiveBody(draft.path, attempts, "response")), headers: Object.fromEntries(exchange.responseHeaders ?? []) });
      } catch (error) {
        failure = { step, message: error instanceof Error ? error.message : "API 回放失败。" };
        break;
      }
    }
  } finally {
    await completeArchive(manager, draft, { status: "replay", count: attempts, sourceId: recipe.sourceId,
      ...(failure ? { issue: failure.message } : { approvedChain: archiveChainKey(recipe), ...(options.inputs ? {} : { queryPlan: recipe.plan }) }) });
    await client.archiveSaved(draft.id, failure ? `第 ${failure.step} 步未完成。${failure.message} 诊断记录已保存。` : "本次 API 请求与响应已保存。",
      { id: recipe.sourceId, requestIndex: recipe.plan[0].request }, Boolean(failure));
  }
  return { recordingId: draft.id, steps, ...(failure ? { failure } : { requestIndex: attempts, message: "使用读取工具查看本次返回内容。" }) };
}
