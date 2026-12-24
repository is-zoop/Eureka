export type Library = {
  id: number; name: string; description: string | null; owner_name: string;
  sources: ("owned" | "shared" | "subscribed")[];
  document_access: "owner" | "shared" | "none"; share_id?: number; share_expires_at?: string;
  can_edit: boolean; can_search: boolean; can_publish: boolean; can_manage_publication: boolean; can_share: boolean;
};

export type KnowledgeInfo = {
  permissions: { can_create: boolean; can_write: boolean; can_publish: boolean; can_manage_publication: boolean; can_share: boolean };
  upload: { extensions: string[]; max_title_length: number; max_file_bytes: number };
};
export type KnowledgeDocument = {
  id: number; title: string; status: string; revision: number; source_id?: number | null;
  can_preview?: boolean; content?: string; error?: string; preview_revision?: number;
  created_at?: string; provider?: string | null;
};

export class KnowledgeError extends Error {
  constructor(public code: string, public requestId?: string) { super(code); }
}

export async function haze<T>(path: string, account?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (account) headers.set("x-knowledge-account", account);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  const response = await fetch("/api/haze-knowledge/" + path, { ...init, headers, cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new KnowledgeError(result.error ?? "unavailable", result.request_id);
  if (!result.account || (account && result.account !== account)) throw new KnowledgeError("changed");
  return result as { account: string; data: T };
}
