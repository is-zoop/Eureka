import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { SUBAGENT_KNOWLEDGE_DIRECTORY, SUBAGENT_KNOWLEDGE_LIMITS as limits, type LibraryScope } from "../shared/subagent-knowledge";
import { SubagentError } from "@/features/subagents/server/subagent-store";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const maxStoreBytes = 6 * 1024 * 1024;

function lstatIfExists(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function validId(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 2147483647;
}

export function validScopes(value: unknown): value is LibraryScope[] {
  return Array.isArray(value) && value.length <= limits.hazeLibraries
    && value.every(row => row && validId(row.id) && Object.keys(row).length === 2
      && (row.documents === null || (Array.isArray(row.documents) && row.documents.length > 0
        && row.documents.every(validId) && new Set(row.documents).size === row.documents.length)))
    && new Set(value.map(row => row.id)).size === value.length;
}

export function permits(scopes: LibraryScope[], libraryId: number, documentId: number) {
  return validId(documentId) && scopes.some(s => s.id === libraryId && (s.documents === null || s.documents.includes(documentId)));
}

// A new login for the same issuer and subject recovers the same bindings.
export function libraryBindings(agentDir: string, id: string, issuer: string, subject: string) {
  if (!uuid.test(id)) throw new SubagentError("notFound", 404);
  const directory = join(agentDir, SUBAGENT_KNOWLEDGE_DIRECTORY);
  const key = createHash("sha256").update(JSON.stringify([issuer, subject])).digest("hex");
  const path = join(directory, id + ".haze.json");
  function read(): Record<string, LibraryScope[]> {
    const root = lstatIfExists(directory);
    if (!root) return {};
    if (!root.isDirectory()) throw new SubagentError("knowledgeStorageError", 500);
    const file = lstatIfExists(path);
    if (!file) return {};
    if (!file.isFile() || file.size > maxStoreBytes) throw new SubagentError("knowledgeStorageError", 500);
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new SubagentError("knowledgeStorageError", 500);
    for (const [hash, value] of Object.entries(data)) {
      // Existing accounts stored whole-library IDs only.
      if (Array.isArray(value) && value.every(validId)) data[hash] = value.map(id => ({ id, documents: null }));
      if (!/^[a-f0-9]{64}$/.test(hash) || !validScopes(data[hash])) throw new SubagentError("knowledgeStorageError", 500);
    }
    return data;
  }
  return {
    scopes: () => read()[key] ?? [],
    hasBindings: () => Object.keys(read()).length > 0,
    save(scopes: LibraryScope[], expected: LibraryScope[]) {
      if (!validScopes(scopes) || !validScopes(expected)) throw new SubagentError("invalidInput", 400);
      const data = read();
      if (JSON.stringify(data[key] ?? []) !== JSON.stringify(expected)) throw new SubagentError("editConflict", 409);
      if (scopes.length) data[key] = scopes;
      else delete data[key];
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const serialized = JSON.stringify(data);
      if (Buffer.byteLength(serialized) > maxStoreBytes) throw new SubagentError("knowledgeStorageError", 500);
      writePrivateFileAtomicSync(path, serialized);
    },
  };
}
