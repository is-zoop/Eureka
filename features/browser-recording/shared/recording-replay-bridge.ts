import type { RecordingBrowserTask } from "./recording-archive";

export type RecordingReplayDispatch = {
  browserId: string;
  page: string;
  payload: string;
  ticket: string;
  allowLoginRetry: boolean;
  archive?: boolean;
};

export type RecordingDesktopDispatch = RecordingReplayDispatch | RecordingBrowserTask;

export type RecordingReplayReply =
  | { response: { status: number | null; body: unknown; issue?: string; captured?: boolean }; businessSuccess: boolean }
  | { archived: true; status: number | null; captured: boolean; issue?: string; failure?: RecordingReplayFailure }
  | { retryAfterLogin: true; failure?: RecordingReplayFailure }
  | { error: string; failure?: RecordingReplayFailure };

export const replayFailureStageLabels = {
  browser: "浏览器准备", authorization: "本地授权", prepare: "准备请求",
  transport: "发送请求或等待响应", redirect: "收到跳转", session: "登录态或权限检查",
  http: "收到 HTTP 响应", response: "读取或解析响应", unknown: "未能确定",
};

type ReplayFailureStage = keyof typeof replayFailureStageLabels;
export type RecordingReplayFailure = {
  stage: ReplayFailureStage;
  status: number | null;
  location: string | null;
  dispatched: boolean | null;
};

// Match the static routes kept by the native replay diagnostics.
const safeRedirectSegment = /^(?:\[redacted\]|login(?:\.(?:html?|jsp|jhtml|aspx|php))?|sign-?in|auth|oauth2?|authorize|sso|passport|accounts?|verify|verification|captcha|challenge|security|error|denied|forbidden|redirect)?$/i;

function redactedLocation(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const path = url.pathname.slice(1).split("/").slice(0, 16)
      .map(segment => safeRedirectSegment.test(segment) ? segment : "[redacted]").join("/");
    return `${url.origin}/${path}`;
  } catch { return null; }
}

export function replayFailure(stage: ReplayFailureStage = "unknown", dispatched: boolean | null = null): RecordingReplayFailure {
  return { stage, status: null, location: null, dispatched };
}

export function normalizeReplayFailure(value: unknown): RecordingReplayFailure | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { stage, status, location, dispatched } = value as Partial<RecordingReplayFailure>;
  if (typeof stage !== "string" || !Object.hasOwn(replayFailureStageLabels, stage)) return undefined;
  const code = typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 999 ? status : null;
  return { stage, status: code, location: code !== null && code >= 300 && code < 400 ? redactedLocation(location) : null,
    dispatched: code !== null ? true : typeof dispatched === "boolean" ? dispatched : null };
}

export const RECORDING_REPLAY_CLIENT_PATTERN = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function suppliedReplayValue(prompt: string, value: string) {
  const tokens = prompt.match(/[a-z0-9][a-z0-9_.-]*/gi) ?? [];
  return tokens.some(token => token === value || token.replace(/\.+$/, "") === value);
}

export type ReplayScalar = string | number | boolean | null;
type ReplayFieldName = { location: "query" | "body"; name: string };
export type ReplayParameterEdit = ReplayFieldName & ({ operation: "set"; value: ReplayScalar } | { operation: "omit" });

export function replayEditKey(edit: ReplayFieldName) { return `${edit.location}:${edit.name}`; }

export function replayParameterEdits(value: unknown): ReplayParameterEdit[] | null {
  if (!Array.isArray(value) || value.length > 48) return null;
  const edits: ReplayParameterEdit[] = [];
  const keys = new Set<string>();
  for (const raw of value) {
    const edit = raw as Partial<ReplayParameterEdit> | null | undefined;
    if (!edit || (edit.location !== "query" && edit.location !== "body") || typeof edit.name !== "string"
      || !edit.name || edit.name.length > 256 || /[\u0000-\u001f]/u.test(edit.name) || keys.has(replayEditKey(edit as ReplayFieldName))) return null;
    const field = { location: edit.location, name: edit.name };
    if (edit.operation === "omit") edits.push({ ...field, operation: "omit" });
    else if (edit.operation === "set" && (edit.value === null || typeof edit.value === "boolean"
      || typeof edit.value === "number" && Number.isFinite(edit.value) && Math.abs(edit.value) <= Number.MAX_SAFE_INTEGER
      || typeof edit.value === "string" && edit.value.length <= 1024 && !/[\u0000-\u001f]/u.test(edit.value))) {
      edits.push({ ...field, operation: "set", value: edit.value });
    } else return null;
    keys.add(replayEditKey(field));
  }
  return edits;
}

function chineseInteger(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 9999) return undefined;
  if (value === 0) return "零";
  const digits = "零一二三四五六七八九", units = ["", "十", "百", "千"];
  let text = "";
  for (let place = 3; place >= 0; place--) {
    const divisor = 10 ** place, digit = Math.floor(value / divisor) % 10;
    if (digit) text += (digit === 1 && place === 1 && !text ? "" : digits[digit]) + units[place];
    else if (text && value % divisor && !text.endsWith("零")) text += "零";
  }
  return text;
}

export function suppliedReplayEdit(prompt: string, edit: ReplayParameterEdit) {
  if (edit.operation === "omit") return /不传|不加|不带|去掉|取消|移除|删除|省略|不要|清空|不按|omit|exclude|remove|without|drop/i.test(prompt);
  const { value } = edit;
  if (value === null || value === "") return /空|null|empty|blank/i.test(prompt);
  if (typeof value === "boolean") return value ? /开启|启用|打开|设为真|\btrue\b|enable|turn on/i.test(prompt) : /关闭|停用|禁用|设为假|\bfalse\b|disable|turn off/i.test(prompt);
  if (typeof value === "string" && !/^[a-z0-9_.-]+$/i.test(value)) return prompt.includes(value);
  const token = String(value);
  if (suppliedReplayValue(prompt, token)) return true;
  if (token.startsWith("-") && prompt.match(/(?<![a-z0-9_.-])-\d+(?:\.\d+)?(?![a-z0-9_.-])/gi)?.some(match => match === token)) return true;
  const integer = typeof value === "number" ? value : /^\d+$/.test(value) ? Number(value) : -1;
  const chinese = chineseInteger(integer);
  return Boolean(chinese && new RegExp(`(?:^|[^零一二三四五六七八九十百千万亿])${chinese}(?![零一二三四五六七八九十百千万亿])`, "u").test(prompt));
}
