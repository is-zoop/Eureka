import { randomBytes } from "node:crypto";
import { automationAccess } from "../../automation/runtime/automation-access";
import { REPLAY_HEADER } from "../shared/recording-api-headers";
import type { RecordingArtifact } from "./recording-store";
import { editRecordedApiFields, recordedApiFields } from "./recording-api-fields";
import type { ReplayParameterEdit } from "../shared/recording-replay-bridge";

type Row = RecordingArtifact["requests"][number];
const DEMO_PAGE = "http://127.0.0.1:8080/automation-research-demo.html";
const DEMO_API = "http://127.0.0.1:8080/api/automation/research-demo";
const SELLER_PAGE = "https://myseller.taobao.com/home.htm/SellManage/on_sale";
const SELLER_API = "https://h5api.m.taobao.com/h5/mtop.tmall.sell.pc.manage.async/1.0/";

function onlyKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).every(key => keys.includes(key));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function lookupReplayEdit(row: Row, value: string): ReplayParameterEdit | undefined {
  const fields = recordedApiFields(row.example).filter(field => field.editable);
  const inputs = row.parameters.filter(parameter => parameter.inputStep && fields.some(field => field.location === parameter.location && field.name === parameter.name));
  const input = inputs.length === 1 ? inputs[0] : undefined;
  const field = input ? fields.find(field => field.location === input.location && field.name === input.name) : fields.length === 1 ? fields[0] : undefined;
  return field ? { location: field.location, name: field.name, operation: "set", value } : undefined;
}

function validSellerBody(data: string) {
  try {
    const outer: unknown = JSON.parse(data);
    if (!onlyKeys(outer, ["url", "jsonBody"]) || outer.url !== "/tmall/manager/table.htm" || typeof outer.jsonBody !== "string") return false;
    const body: unknown = JSON.parse(outer.jsonBody);
    if (!onlyKeys(body, ["tab", "pagination", "filtertab", "filter", "table"])) return false;
    if (body.tab !== undefined && (typeof body.tab !== "string" || !/^[a-z0-9_]{1,40}$/i.test(body.tab))) return false;
    if (body.filtertab !== undefined && typeof body.filtertab !== "string") return false;
    if (body.filter !== undefined && (!isObject(body.filter) || body.filter.queryItemId !== undefined
      && (typeof body.filter.queryItemId !== "string" || !/^\d{0,32}$/.test(body.filter.queryItemId)))) return false;
    if (body.table !== undefined && !onlyKeys(body.table, [])) return false;
    if (body.pagination !== undefined) {
      if (!onlyKeys(body.pagination, ["current", "pageSize"])) return false;
      for (const value of Object.values(body.pagination)) {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) return false;
      }
    }
    return true;
  } catch { return false; }
}

export function prepareRecordedLookup(record: RecordingArtifact, row: Row | undefined, input: string | readonly ReplayParameterEdit[], allowGeneric = false) {
  if (!row || record.replayFailure) return null;
  const target = `${row.origin ?? ""}${row.path}`;
  const demo = record.startUrl === DEMO_PAGE && target === DEMO_API && row.method === "GET";
  const seller = record.startUrl === SELLER_PAGE && target === SELLER_API && row.method === "POST";
  const generic = !demo && !seller && allowGeneric && (row.method === "GET" || row.method === "POST");
  const { example } = row;
  if ((!demo && !seller && !generic) || !example) return null;
  if ((example.headers ?? []).some(([key, header]) => /authorization|csrf|xsrf|api-key/i.test(key)
    || (header !== null && key !== "origin" && !REPLAY_HEADER.test(key)))) return null;

  const shorthand = typeof input === "string" ? lookupReplayEdit(row, input) : undefined;
  const edits = typeof input === "string" ? (shorthand ? [shorthand] : []) : input;
  if (!edits.length) return null;
  const edited = editRecordedApiFields(example, edits);
  if (!edited) return null;
  const { query, body } = edited;
  const url = new URL(target);
  if (url.pathname !== row.path) return null;
  for (const [key, value] of query) url.searchParams.append(key, value);
  const headers = Object.fromEntries((example.headers ?? []).filter(([key, value]) => REPLAY_HEADER.test(key) && typeof value === "string"));
  const declaration = { url: url.href, method: row.method, credentials: demo ? "omit" : "browser", response: "json", headers, timeoutMs: 12_000 };
  const queryEdits = new Set(edits.filter(edit => edit.location === "query" && edit.operation === "set").map(edit => edit.name));
  const queryInput = Object.fromEntries(query.filter(([key]) => queryEdits.has(key) && url.searchParams.getAll(key).length === 1));
  if (demo) {
    if (example.signature || example.runtimeFields.length || body.kind !== "none" || query.length !== 1
      || !/^DEMO-00[12]$/.test(url.searchParams.get("itemId") ?? "")) return null;
  } else if (seller) {
    const original = example.body.fields;
    if (!example.signature || example.body.kind !== "form" || original?.length !== 1 || original[0][0] !== "data" || !validSellerBody(original[0][1])
      || body.kind !== "form" || body.fields?.length !== 1 || body.fields[0][0] !== "data" || !validSellerBody(body.fields[0][1])
      || url.searchParams.get("api") !== "mtop.tmall.sell.pc.manage.async"
      || query.some(([key]) => !["jsv", "api", "v", "ttid", "type", "dataType"].includes(key))
      || new Set(query.map(([key]) => key)).size !== query.length) return null;
  } else {
    if ((row.method === "GET" && body.kind !== "none") || (row.method === "POST" && !["none", "json", "form"].includes(body.kind))) return null;
  }
  if (body.kind === "form" && (!body.fields || new Set(body.fields.map(([key]) => key)).size !== body.fields.length)) return null;
  // The native transport sets the content type when it serializes a form or JSON.
  if (body.kind === "form" || body.kind === "json") {
    const expected = body.kind === "form" ? "application/x-www-form-urlencoded" : "application/json";
    const type = headers["content-type"];
    if (type && type.split(";", 1)[0].trim().toLowerCase() !== expected) return null;
    delete headers["content-type"];
  }
  return { declaration: example.signature ? { ...declaration, signature: example.signature } : declaration,
    input: { ...(Object.keys(queryInput).length ? { query: queryInput } : {}),
      ...(body.kind === "form" ? { form: Object.fromEntries(body.fields ?? []) } : body.kind === "json" ? { json: body.value } : {}) },
    edits, query, body, demo, generic };
}

type Ticket = { expires: number; payload: string };
const shared = globalThis as typeof globalThis & { __recordingApiTickets?: Map<string, Ticket> };
const tickets = shared.__recordingApiTickets ??= new Map();

export async function issueRecordingApiTicket(record: RecordingArtifact, requestIndex: number, input: string | readonly ReplayParameterEdit[], browserId: string, allowGeneric = false) {
  if (!/^automation:recording:[a-f0-9-]{36}$/i.test(browserId)) throw new Error("网页录制会话无效。");
  const plan = prepareRecordedLookup(record, record.requests[requestIndex - 1], input, allowGeneric);
  if (!plan) throw new Error("这条录制没有通过 API 直连条件。请使用已识别的只读查询，或明确选择网页回放。");
  const identity = await automationAccess();
  identity.assertIdentity();
  const payload = JSON.stringify({ kind: "recording-replay", owner: identity.ownerKey, browserId, page: record.startUrl,
    declaration: plan.declaration, input: plan.input });
  if (Buffer.byteLength(payload) > 32_000) throw new Error("查询参数超过 API 回放上限。");
  return { ticket: storeRecordingTicket(payload), payload, plan };
}

export async function issueArchiveTicket(browserId: string, operation: "capture" | "replay" | "page-replay", input: Record<string, unknown>) {
  if (!/^automation:recording:[a-f0-9-]{36}$/i.test(browserId)) throw new Error("网页录制会话无效。");
  const identity = await automationAccess();
  identity.assertIdentity();
  const payload = JSON.stringify({ kind: "recording-archive", operation, owner: identity.ownerKey, browserId, ...input });
  if (Buffer.byteLength(payload) > 100_000) throw new Error("网页录制授权超过本地服务上限。");
  return { ticket: storeRecordingTicket(payload, operation === "replay" ? 30_000 : 90_000), payload };
}

function storeRecordingTicket(payload: string, lifetime = 30_000) {
  const now = Date.now();
  for (const [token, ticket] of tickets) if (ticket.expires <= now) tickets.delete(token);
  if (tickets.size >= 128) throw new Error("API 回放正忙，请稍后再试。");
  const ticket = randomBytes(32).toString("hex");
  tickets.set(ticket, { expires: now + lifetime, payload });
  return ticket;
}

export function revokeRecordingApiTicket(token: string) { tickets.delete(token); }

export function consumeRecordingApiTicket(token: string, payload: string) {
  const ticket = tickets.get(token);
  if (!ticket || ticket.expires <= Date.now() || ticket.payload !== payload) throw new Error("录制请求授权无效或过期。");
  tickets.delete(token);
}
