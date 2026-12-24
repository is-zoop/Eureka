import { KnowledgeError } from "./haze";
import type { LocalSyncPlanView } from "../shared/local-sync";

async function callLocalSync<T>(path: string, account: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("x-knowledge-account", account);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  const response = await fetch("/api/knowledge-local-sync" + path, { ...init, headers, cache: "no-store" });
  const payload = await response.json().catch(() => null) as { data?: T; error?: string; account?: string } | null;
  if (!response.ok || !payload) throw new KnowledgeError(payload?.error ?? "unavailable");
  if (!payload.account || payload.account !== account) throw new KnowledgeError("changed");
  return payload.data as T;
}

export function listLocalSyncPlans(account: string, baseId: number, options?: { signal?: AbortSignal; catchUp?: boolean }) {
  const query = new URLSearchParams({ baseId: String(baseId), ...(options?.catchUp ? { catchUp: "1" } : {}) });
  return callLocalSync<LocalSyncPlanView[]>("?" + query.toString(), account, { signal: options?.signal });
}

export function bindLocalSyncFolder(account: string, baseId: number, folderPath: string, signal?: AbortSignal) {
  return callLocalSync<LocalSyncPlanView>("", account, {
    method: "POST",
    body: JSON.stringify({ baseId, folderPath }),
    signal,
  });
}

export function runLocalSyncAction(account: string, planId: string, action: "scan" | "pause" | "resume", signal?: AbortSignal) {
  return callLocalSync<LocalSyncPlanView>("/" + encodeURIComponent(planId), account, {
    method: "POST",
    body: JSON.stringify({ action }),
    signal,
  });
}

export function unbindLocalSyncFolder(account: string, planId: string, signal?: AbortSignal) {
  return callLocalSync<null>("/" + encodeURIComponent(planId), account, {
    method: "DELETE",
    signal,
  });
}
