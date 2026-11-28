import { replayEditKey, type ReplayParameterEdit, type ReplayScalar } from "../shared/recording-replay-bridge";
import type { RecordingArtifact } from "./recording-store";

type Example = NonNullable<RecordingArtifact["requests"][number]["example"]>;
type Field = Pick<ReplayParameterEdit, "location" | "name"> & { value: ReplayScalar; editable: boolean };
const OMIT = Symbol("omitted request field");
const routingField = /^(?:api|appkey|sign|url|uri|endpoint|route|path|action|method|operation|operationname|extensions|redirect|callback|__proto__|prototype|constructor)$/i;
const credentialField = /auth|cookie|passwd|password|captcha|token|secret|credential|signature|session[-_]?id|csrf|api[-_]?key|签名|密码|验证码/i;

function objectJson(value: string): unknown {
  if (!/^[{[]/.test(value.trimStart())) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
}

function changedValue(original: ReplayScalar, replacement: ReplayScalar): ReplayScalar {
  if (replacement === null || original === null) return replacement;
  if (typeof original === "string") return String(replacement);
  if (typeof original === "boolean" && (replacement === "true" || replacement === "false")) return replacement === "true";
  if (typeof original === "number" && typeof replacement === "string" && /^-?\d+(?:\.\d+)?$/.test(replacement)) {
    const number = Number(replacement);
    if (Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER) return number;
  }
  if (typeof original !== typeof replacement) throw new Error("类型与录制参数不同");
  return replacement;
}

function transform(example: Example, edits: readonly ReplayParameterEdit[]) {
  const fields = new Map<string, Field>();
  const pending = new Map(edits.map(edit => [replayEditKey(edit), edit]));
  let touched = 0;
  let valid = true;

  function walk(value: unknown, location: Field["location"], name: string, locked: boolean, depth: number, wireScalar = false): unknown {
    if (depth > 16) return value;
    if (typeof value === "string") {
      const parsed = objectJson(value);
      if (parsed && typeof parsed === "object") {
        const count = touched;
        const updated = walk(parsed, location, name, locked, depth + 1);
        return touched === count ? value : JSON.stringify(updated);
      }
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => walk(item, location, `${name}[${index}]`, locked, depth + 1)).filter(item => item !== OMIT);
    }
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
        const graphDocument = location === "body" && !name && key === "query" && isGraphDocument(item);
        const updated = walk(item, location, name ? `${name}.${key}` : key, locked || routingField.test(key) || credentialField.test(key) || graphDocument, depth + 1);
        return updated === OMIT ? [] : [[key, updated]];
      }));
    }
    if (!name || (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) return value;
    const field = { location, name, value, editable: !locked };
    const key = replayEditKey(field);
    if (fields.has(key)) {
      fields.get(key)!.editable = false;
      if (edits.some(edit => replayEditKey(edit) === key)) valid = false;
      return value;
    }
    fields.set(key, field);
    const edit = pending.get(key);
    if (!edit || locked) return value;
    pending.delete(key);
    touched++;
    if (edit.operation === "omit") return OMIT;
    if (wireScalar && edit.value === null) throw new Error("字符串参数不能设为 null，请省略或传空字符串");
    return changedValue(value, edit.value);
  }

  function pairs(values: readonly (readonly [string, string])[], location: Field["location"]): [string, string][] {
    return values.flatMap(([name, value]) => {
      const locked = routingField.test(name) || credentialField.test(name) || name === "query" && isGraphDocument(value)
        || location === "query" && Boolean(example.signature);
      const updated = walk(value, location, name, locked, 0, true);
      return updated === OMIT ? [] : [[name, String(updated)]];
    });
  }

  const query = pairs(example.query, "query");
  const body = example.body.kind === "form" ? { kind: "form" as const, fields: pairs(example.body.fields ?? [], "body") }
    : example.body.kind === "json" ? { kind: "json" as const, value: walk(example.body.value, "body", "", false, 0) } : example.body;
  return { query, body, fields: [...fields.values()], valid: valid && pending.size === 0 };
}

function isGraphDocument(value: unknown) {
  return typeof value === "string" && /^(?:\s*(?:query|mutation|subscription|fragment)\b|\s*\{)/.test(value) && !objectJson(value);
}

export function recordedApiFields(example: Example | undefined) {
  return example ? transform(example, []).fields : [];
}

export function editRecordedApiFields(example: Example, edits: readonly ReplayParameterEdit[]) {
  try {
    const updated = transform(example, edits);
    return updated.valid ? updated : null;
  } catch { return null; }
}
