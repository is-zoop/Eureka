import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { readRuntimeHazeSession } from "@/lib/auth/runtime-session";
import { SUBAGENT_KNOWLEDGE_LIMITS as limits } from "../shared/subagent-knowledge";
import { currentSubagentIdentity } from "./subagent-capability-identity";
import { hazeKnowledgeClient, type SearchResult } from "./subagent-haze";
import { libraryBindings, permits } from "./subagent-knowledge";
import { SubagentError } from "./subagent-store";

type HazeExcerpt = {
  documentId: number; name: string; text: string; startLine: number; endLine: number;
  source: "haze"; libraryId: number; library: string; version: number; revision: number;
  heading: string; reference?: string;
};
type Remote = { status?: "offline" | "login_required" | "access_denied" | "partial_access" | "no_hits" | "ok" | "reference_expired";
  hits: HazeExcerpt[]; libraries?: { id: number; name: string }[] };

export function knowledgeResult(remote: Remote) {
  const excerpts: HazeExcerpt[] = [];
  const seen = new Set<string>();
  let remaining: number = limits.totalCharacters;
  for (const hit of remote.hits) {
    if (excerpts.length === limits.results) break;
    const key = hit.text.trim().normalize("NFC");
    const length = Array.from(hit.text).length;
    if (!key || seen.has(key) || length > remaining) continue;
    seen.add(key);
    remaining -= length;
    excerpts.push(hit);
  }
  const result = { excerpts,
    ...(remote.status ? { haze: remote.status } : {}),
    ...(remote.libraries ? { libraries: [...remote.libraries] } : {}), truncated: undefined as true | undefined };
  // Include citation metadata and empty-query catalogs in the SDK's shared estimate.
  while (estimateTokens({ role: "user", content: JSON.stringify(result), timestamp: 0 }) > limits.estimatedTokens) {
    result.truncated = true;
    if (result.excerpts.length) result.excerpts.pop();
    else if (result.libraries?.length) result.libraries.pop();
    else break;
  }
  return result;
}

function passage(row: SearchResult["results"][number], library: string): HazeExcerpt {
  return { source: "haze", documentId: row.document_id, libraryId: row.knowledge_base_id, library, name: row.title, heading: row.heading,
    startLine: row.line_start, endLine: row.line_end, version: row.version, revision: row.revision, text: row.content,
    ...(row.reference ? { reference: row.reference } : {}) };
}

export function createHazeLookup(agentDir: string, id: string) {
  // Context reads only accept references previously issued to this tool, never model-supplied library IDs.
  const references = new Map<string, { account: string; libraryId: number; documentId: number; expires: number }>();
  return async function lookup(query: string, reference: string | undefined, signal: AbortSignal | undefined,
    check: () => void): Promise<Remote> {
    const fail = (status?: Remote["status"]): Remote => ({ status, hits: [] });
    try {
      const identity = currentSubagentIdentity();
      if (!identity) return fail(libraryBindings(agentDir, id, "", "").hasBindings() ? "login_required" : undefined);
      const store = libraryBindings(agentDir, id, identity.source, identity.subject);
      const scopes = store.scopes();
      if (!scopes.length) return fail(reference ? "reference_expired" : undefined);
      const binding = readRuntimeHazeSession();
      if (!binding || binding.runtimeId !== identity.runtimeId) return fail("login_required");
      const deadline = AbortSignal.timeout(10000);
      const client = hazeKnowledgeClient(binding, signal ? AbortSignal.any([signal, deadline]) : deadline, () => {
        check();
        if (JSON.stringify(store.scopes()) !== JSON.stringify(scopes)) throw new SubagentError("denied", 403);
      });
      const issued = reference ? references.get(reference) : undefined;
      if (reference && (!issued || issued.account !== client.account || issued.expires <= Date.now()
        || !permits(scopes, issued.libraryId, issued.documentId))) return fail("reference_expired");
      const available = await client.available();
      const names = new Map(available.map(row => [row.id, row.name]));
      const allowed = scopes.filter(s => names.has(s.id));
      if (!allowed.length || (issued && !names.has(issued.libraryId))) return fail("access_denied");
      // Haze silently omits inaccessible libraries. Check availability separately to distinguish that from zero matches.
      const result = await client.search(allowed, query, reference);
      client.current();
      const hits = result.results.filter(row => permits(allowed, row.knowledge_base_id, row.document_id)
        && (!issued || (row.knowledge_base_id === issued.libraryId && row.document_id === issued.documentId))).slice(0, limits.results)
        .map(row => passage(row, names.get(row.knowledge_base_id)!));
      for (const row of hits) {
        if (!row.reference) continue;
        if (references.size >= 100) references.delete(references.keys().next().value!);
        references.set(row.reference, { account: client.account, libraryId: row.libraryId, documentId: row.documentId, expires: Date.now() + 900000 });
      }
      const libraries = !query && !reference ? result.libraries.filter(row => allowed.some(s => s.id === row.id))
        .map(({ id, name }) => ({ id, name })) : undefined;
      const status = allowed.length !== scopes.length ? "partial_access" : hits.length || libraries?.length ? "ok" : "no_hits";
      return { status, hits, libraries };
    } catch (cause) {
      signal?.throwIfAborted();
      if (SubagentError.is(cause)) {
        if (["login", "relogin", "changed"].includes(cause.code)) return fail("login_required");
        if (cause.code === "missing" && reference) return fail("reference_expired");
        if (cause.status === 403 || cause.status === 404) return fail("access_denied");
      }
      return fail("offline");
    }
  };
}
