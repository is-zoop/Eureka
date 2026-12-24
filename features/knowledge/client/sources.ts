import { haze, KnowledgeError } from "./haze";

export const providers = ["dingtalk", "feishu", "notion"] as const;
export type Provider = typeof providers[number];
export type Profile = { id: string; name: string; provider: Provider; app_id: string; version: number };
export type Source = {
  id: number; name: string; provider: Provider; configured_scope?: string;
  interval_minutes: number; status: string; last_success_at?: string;
};
export type Scope = { id: string; name: string; document: boolean; folder_id?: string };
export type Listing = { items: Scope[]; cursor: string };
export type Bindings = { profile: Profile; items: {
  id: number; linked: boolean; base: string; documents: number; title?: string; name: string;
}[] };

export const profilesPath = "knowledge-source-profiles";
export const sourcePath = (base: number) => "knowledge-bases/" + base + "/sources";
export const sourceError = (error: unknown) => error instanceof KnowledgeError ? error.code : "unavailable";
export const working = (status: string) => status === "pending" || status === "running";
export const intervals = [0, 60, 360, 1440, 10080, 43200] as const;

export function formatIntervalLabel(minutes: number, t: (key: string) => string): string {
  switch (minutes) {
    case 0: return t("kb.manual");
    case 60: return t("kb.interval60m");
    case 360: return t("kb.interval6h");
    case 1440: return t("kb.interval24h");
    case 10080: return t("kb.interval1w");
    case 43200: return t("kb.interval1m");
    default: return `${minutes} ${t("kb.minutesUnit")}`;
  }
}

export function profileChange(bindings: Bindings) {
  return { version: bindings.profile.version, linked: bindings.items.filter(row => row.linked).map(row => row.id) };
}

export async function importScope(account: string, base: number, profile: Profile, scope: string,
  interval: number, signal: AbortSignal) {
  const body = JSON.stringify({ provider: profile.provider, profile_id: profile.id, scope, interval_minutes: interval });
  const endpoint = sourcePath(base) + "/setup/";
  await haze(endpoint + "test", account, { method: "POST", body, signal });
  signal.throwIfAborted();
  return haze<{ id: number }>(endpoint + "create", account, { method: "POST", body, signal });
}
