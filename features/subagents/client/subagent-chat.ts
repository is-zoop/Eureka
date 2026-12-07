import type { SessionInfo } from "@/lib/types";

export async function requestSubagentChat(id: string, { create = false, signal }: { create?: boolean; signal?: AbortSignal } = {}): Promise<{ session: SessionInfo | null; cwd: string }> {
  const response = await fetch(`/api/subagents/${encodeURIComponent(id)}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ create }),
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(data?.error === "chatDirectoryUnavailable" || data?.error === "notFound" ? data.error : "chatOpenFailed");
  }
  const { session, cwd } = await response.json() as { session: SessionInfo | null; cwd: string };
  if (typeof cwd === "string" && cwd && (session?.subagent?.id === id || (session === null && !create))) return { session, cwd };
  throw new Error("chatOpenFailed");
}
