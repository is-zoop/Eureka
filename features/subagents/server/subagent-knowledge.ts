import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { SUBAGENT_KNOWLEDGE_DIRECTORY, SUBAGENT_KNOWLEDGE_LIMITS as limits, type SubagentKnowledgeDocument } from "../shared/subagent-knowledge";
import { getSubagent, SubagentError } from "@/features/subagents/server/subagent-store";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const supportedExtension = /\.(?:md|txt)$/i;
const maxStoreBytes = limits.documents * (2 * limits.bytesPerDocument + 2048);

interface StoredDocument extends SubagentKnowledgeDocument {
  text: string;
  digest: string;
}

function metadata({ id, name, size, importedAt }: StoredDocument): SubagentKnowledgeDocument {
  return { id, name, size, importedAt };
}

function containsControl(value: string, allowFormatting = false) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 32 && (code < 127 || code > 159)) continue;
    if (!allowFormatting || (code !== 9 && code !== 10 && code !== 13)) return true;
  }
  return false;
}

function storagePath(agentDir: string, id: string) {
  if (!uuid.test(id)) throw new SubagentError("notFound", 404);
  const directory = join(agentDir, SUBAGENT_KNOWLEDGE_DIRECTORY);
  return { directory, path: join(directory, `${id}.json`) };
}

function lstatIfExists(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function validDocument(doc: unknown): doc is StoredDocument {
  if (!doc || typeof doc !== "object") return false;
  const { id, name, size, importedAt, text, digest } = doc as Partial<StoredDocument>;
  return typeof id === "string" && uuid.test(id)
    && typeof name === "string" && name.length > 0 && name.length <= 255
    && typeof size === "number" && Number.isInteger(size) && size > 0 && size <= limits.bytesPerDocument
    && typeof importedAt === "string" && Number.isFinite(Date.parse(importedAt))
    && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)
    && typeof text === "string" && Buffer.byteLength(text, "utf8") <= size;
}

function readDocuments(agentDir: string, id: string): StoredDocument[] {
  const { directory, path } = storagePath(agentDir, id);
  const root = lstatIfExists(directory);
  if (!root) return [];
  if (!root.isDirectory()) throw new SubagentError("knowledgeStorageError", 500);
  const file = lstatIfExists(path);
  if (!file) return [];
  if (!file.isFile() || file.size > maxStoreBytes) throw new SubagentError("knowledgeStorageError", 500);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  if (stored?.version !== 1 || !Array.isArray(stored.documents)
    || stored.documents.length > limits.documents || !stored.documents.every(validDocument)) {
    throw new SubagentError("knowledgeStorageError", 500);
  }
  return stored.documents;
}

function writeDocuments(agentDir: string, id: string, documents: StoredDocument[]) {
  const { directory, path } = storagePath(agentDir, id);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(path, JSON.stringify({ version: 1, documents }));
}

export function listSubagentKnowledge(agentDir: string, id: string) {
  getSubagent(agentDir, id);
  return readDocuments(agentDir, id).map(metadata);
}

export function importSubagentKnowledge(agentDir: string, id: string, input: { name?: unknown; content?: unknown }) {
  getSubagent(agentDir, id);
  const name = typeof input.name === "string" ? input.name.normalize("NFC").trim() : "";
  if (name.length > 255 || !supportedExtension.test(name) || /[\\/:]/.test(name) || containsControl(name)) {
    throw new SubagentError("knowledgeFormat", 415);
  }
  if (typeof input.content !== "string" || !input.content) throw new SubagentError("knowledgeFormat", 415);
  if (input.content.length > 4 * Math.ceil(limits.bytesPerDocument / 3)) throw new SubagentError("knowledgeFileSize", 413);
  const bytes = Buffer.from(input.content, "base64");
  if (bytes.length > limits.bytesPerDocument) throw new SubagentError("knowledgeFileSize", 413);
  if (bytes.toString("base64") !== input.content) throw new SubagentError("knowledgeFormat", 415);
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new SubagentError("knowledgeFormat", 415);
  }
  if (!content.trim() || containsControl(content, true)) {
    throw new SubagentError("knowledgeFormat", 415);
  }

  const digest = createHash("sha256").update(bytes).digest("hex");
  const documents = readDocuments(agentDir, id);
  const existing = documents.find(doc => doc.name.toLowerCase() === name.toLowerCase());
  if (existing?.digest === digest) return metadata(existing);
  if (existing) throw new SubagentError("knowledgeNameConflict", 409);
  if (documents.length >= limits.documents) throw new SubagentError("knowledgeDocumentLimit", 409);
  const document = {
    id: randomUUID(), name, size: bytes.length, importedAt: new Date().toISOString(),
    digest, text: content.replace(/\r\n?/g, "\n"),
  };
  // Keep the read/modify/write synchronous so concurrent requests cannot overwrite
  // each other's updates in the local server.
  writeDocuments(agentDir, id, [...documents, document]);
  return metadata(document);
}

export function removeSubagentKnowledge(agentDir: string, id: string, documentId: string) {
  getSubagent(agentDir, id);
  if (!uuid.test(documentId)) throw new SubagentError("knowledgeNotFound", 404);
  const documents = readDocuments(agentDir, id);
  const removed = documents.find(doc => doc.id === documentId);
  if (!removed) throw new SubagentError("knowledgeNotFound", 404);
  writeDocuments(agentDir, id, documents.filter(doc => doc.id !== documentId));
  return metadata(removed);
}

interface Excerpt {
  name: string;
  startLine: number;
  endLine: number;
  text: string;
}

function* excerpts({ name, text }: StoredDocument): Generator<Excerpt> {
  let startLine = 1;
  let buffer = "";
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;
    if (buffer && buffer.length + 1 + line.length > limits.excerptLength) {
      yield { name, startLine, endLine: index, text: buffer };
      buffer = "";
    }
    if (line.length > limits.excerptLength) {
      for (let offset = 0; offset < line.length;) {
        let end = Math.min(offset + limits.excerptLength, line.length);
        const last = line.charCodeAt(end - 1);
        if (end < line.length && last >= 0xd800 && last <= 0xdbff) end--;
        yield { name, startLine: lineNumber, endLine: lineNumber, text: line.slice(offset, end) };
        offset = end;
      }
      continue;
    }
    if (buffer) buffer += "\n" + line;
    else {
      startLine = lineNumber;
      buffer = line;
    }
  }
  if (buffer) yield { name, startLine, endLine: lines.length, text: buffer };
}

function searchTerms(phrase: string) {
  const words = phrase.replace(/([\u3400-\u9fff]+)/g, " $1 ").match(/[a-z0-9]+|[\u3400-\u9fff]+/g) ?? [];
  const terms = new Set<string>();
  for (const word of words) {
    if (word.length < 2 || !/^[\u3400-\u9fff]/.test(word)) terms.add(word);
    else for (let index = 0; index < word.length - 1; index++) terms.add(word.slice(index, index + 2));
  }
  return [...terms].slice(0, 40);
}

const compareMatches = (a: { score: number; excerpt: Excerpt }, b: { score: number; excerpt: Excerpt }) =>
  b.score - a.score || a.excerpt.name.localeCompare(b.excerpt.name) || a.excerpt.startLine - b.excerpt.startLine;

export function searchSubagentKnowledge(agentDir: string, id: string, query: string) {
  // Read the current library for every call, including already running sessions.
  getSubagent(agentDir, id);
  const documents = readDocuments(agentDir, id);
  const phrase = query.slice(0, limits.queryLength).normalize("NFC").trim().toLowerCase();
  if (!phrase) return { documents: documents.map(({ name }) => name), excerpts: [] };

  const tokens = searchTerms(phrase);
  const matches: { score: number; excerpt: Excerpt }[] = [];
  for (const document of documents) {
    const title = document.name.toLowerCase();
    let firstExcerpt: Excerpt | undefined;
    let hasBodyMatch = false;
    for (const excerpt of excerpts(document)) {
      if (!excerpt.text.trim()) continue;
      firstExcerpt ??= excerpt;
      const text = excerpt.text.normalize("NFC").toLowerCase();
      const score = (text.includes(phrase) ? 100 : 0) + tokens.filter(token => text.includes(token)).length;
      if (score === 0) continue;
      hasBodyMatch = true;
      matches.push({ score, excerpt });
    }
    if (!hasBodyMatch && firstExcerpt && (title.includes(phrase) || tokens.some(token => title.includes(token)))) {
      matches.push({ score: title.includes(phrase) ? 50 : 1, excerpt: firstExcerpt });
    }
  }
  return { excerpts: matches.sort(compareMatches).slice(0, limits.results).map(match => match.excerpt) };
}
