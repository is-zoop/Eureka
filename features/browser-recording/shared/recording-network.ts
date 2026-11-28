export const RECORDING_CANDIDATE_REASONS = {
  "input-not-matched": "时间接近，参数未匹配到网页输入",
  "outside-action": "不在操作的匹配时间内",
  "no-action": "附近没有录到网页操作",
  "common-input": "参数只命中常见输入值，关联待确认",
  "input-changed": "参数匹配输入时的中间值，关联待确认",
  "document": "主页面导航",
  "url-change": "页面更新了地址栏",
  "redirected": "请求发生了重定向",
  "preflight": "浏览器预检请求",
} as const;

export type RecordingMatchEvidence = {
  location: "query" | "body";
  name: string;
  inputStep: number;
  offsetMs: number;
  finalValue: boolean;
};

export type RecordingAssociation = { offsetMs: number; evidence: RecordingMatchEvidence[] };

export type RecordingNetworkCandidate = {
  kind: "fetch" | "xhr" | "document" | "url-change";
  reason: keyof typeof RECORDING_CANDIDATE_REASONS;
  origin: string;
  path: string;
  method: string | null;
  status: number | null;
  step: number | null;
  offsetMs: number | null;
  evidence?: RecordingMatchEvidence[];
  queryFields: string[];
  bodyFields: string[];
};

export type RecordingNetwork = {
  observed: number;
  truncated: boolean;
  candidates: RecordingNetworkCandidate[];
};
