import { getAuthConfig } from "@/lib/auth/config";
import { readRuntimeHazeSession } from "@/lib/auth/runtime-session";
import type { AuthSession } from "@/lib/auth/types";
import { forwardKnowledge, knowledgeAccount } from "@/features/knowledge/server/forward";
import type { Library } from "@/features/knowledge/client/haze";
import { SubagentError } from "./subagent-store";
import { libraryBindings, validScopes } from "./subagent-knowledge";
import type { LibraryScope, CatalogDocument } from "../shared/subagent-knowledge";

export function searchPayload(scopes: LibraryScope[], query: string) {
  const filters = scopes.filter(row => row.documents !== null);
  return { knowledge_base_ids: scopes.map(row => row.id), query, limit: 5,
    ...(filters.length ? { document_ids_by_base: Object.fromEntries(filters.map(row => [row.id, row.documents])) } : {}) };
}

export function hazeKnowledgeClient(binding: AuthSession | null, signal: AbortSignal, check?: () => void) {
  const issuer = getAuthConfig()?.issuer;
  if (!issuer || !binding?.runtimeId) throw new SubagentError("login", 401);
  const account = knowledgeAccount(issuer, binding);
  function current() {
    signal.throwIfAborted();
    check?.();
    if (readRuntimeHazeSession()?.runtimeId !== binding?.runtimeId || getAuthConfig()?.issuer !== issuer) {
      throw new SubagentError("changed", 401);
    }
  }
  async function call<T>(resource: string, payload?: object) {
    current();
    const request = new Request(issuer + "/api/" + resource, {
      method: payload ? "POST" : "GET", signal,
      headers: { "x-knowledge-account": account, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const response = await forwardKnowledge(request, resource.split("/"), binding, current);
    const result = await response.json();
    current();
    if (!response.ok) throw new SubagentError(result.error, response.status);
    if (result.account !== account) throw new SubagentError("changed", 401);
    return result.data as T;
  }
  return {
    current, account, issuer, subject: binding.principal.subject,
    available: async () => (await call<Library[]>("knowledge-bases/available")).filter(row => row.can_search),
    catalog: (ids: number[]) => call<CatalogDocument[]>("knowledge/catalog", { knowledge_base_ids: ids }),
    search: (scopes: LibraryScope[], query: string, reference?: string) => reference
      ? call<SearchResult>("knowledge/context", { reference })
      : call<SearchResult>("knowledge/search", searchPayload(scopes, query)),
  };
}

export type SearchResult = {
  libraries: { id: number; name: string }[];
  results: { document_id: number; knowledge_base_id: number; title: string; version: number; revision: number; heading: string;
    content: string; line_start: number; line_end: number; reference?: string | null }[];
};

export async function bindingClient(request: Request) {
  const { readAuthSession } = await import("@/lib/auth/session");
  const client = hazeKnowledgeClient(await readAuthSession(), request.signal);
  client.current();
  return client;
}

export async function prepareBindings(agentDir: string, request: Request, input: unknown) {
  if (!input || typeof input !== "object") throw new SubagentError("invalidInput", 400);
  const { scopes, expected, account } = input as Record<string, unknown>;
  if (!validScopes(scopes) || !validScopes(expected)) throw new SubagentError("invalidInput", 400);
  const client = await bindingClient(request);
  if (account !== client.account || request.headers.get("x-knowledge-account") !== account) {
    throw new SubagentError("editConflict", 409);
  }
  const changed = scopes.filter(s => !expected.some(old => old.id === s.id
    && JSON.stringify(old.documents) === JSON.stringify(s.documents)));
  if (changed.length) {
    const allowed = new Set((await client.available()).map(row => row.id));
    if (changed.some(s => !allowed.has(s.id))) throw new SubagentError("accessDenied", 403);
    const partial = changed.filter(s => s.documents);
    if (partial.length) {
      const docs = await client.catalog(partial.map(s => s.id));
      const allowedDocs = new Set(docs.map(d => d.knowledge_base_id + ":" + d.id));
      if (partial.some(s => s.documents!.some(n => !allowedDocs.has(s.id + ":" + n)))) {
        throw new SubagentError("accessDenied", 403);
      }
    }
  }
  return (id: string) => {
    client.current();
    const store = libraryBindings(agentDir, id, client.issuer, client.subject);
    store.save(scopes, expected);
    return () => store.save(expected, scopes);
  };
}
