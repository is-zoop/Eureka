import type { AgentMessage, ToolResultMessage } from "@/lib/types";

type Passage = { startLine: number; endLine: number; text: string };
export type KnowledgeCitation = {
  library: string;
  name: string;
  version: number;
  revision: number;
  passages: Passage[];
};

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function knowledgeCitations(messages: readonly AgentMessage[], start: number, end: number) {
  const calls = new Set<string>();
  const documents = new Map<string, KnowledgeCitation>();
  for (let i = start; i < end; i++) {
    const message = messages[i];
    if (message.role === "assistant") {
      for (const block of message.content) {
        if (block.type === "toolCall" && block.toolName === "eureka_subagent_knowledge") calls.add(block.toolCallId);
      }
      continue;
    }
    if (message.role !== "toolResult" || !calls.has(message.toolCallId) || message.isError
      || (message.toolName && message.toolName !== "eureka_subagent_knowledge")) continue;
    collectPassages(message, documents);
  }
  // A title alone cannot identify a document across libraries or revisions.
  const byTitle = new Map<string, KnowledgeCitation | null>();
  for (const document of documents.values()) {
    document.passages.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
    byTitle.set(document.name, byTitle.has(document.name) ? null : document);
  }
  return byTitle;
}

function collectPassages(result: ToolResultMessage, documents: Map<string, KnowledgeCitation>) {
  for (const block of result.content) {
    if (block.type !== "text") continue;
    let payload;
    try { payload = JSON.parse(block.text); } catch { continue; }
    if (!Array.isArray(payload?.excerpts)) continue;
    for (const hit of payload.excerpts) {
      if (hit?.source !== "haze" || !positive(hit.libraryId) || !positive(hit.documentId)
        || !positive(hit.version) || !positive(hit.revision) || !positive(hit.startLine)
        || !positive(hit.endLine) || hit.endLine < hit.startLine
        || typeof hit.name !== "string" || !hit.name || typeof hit.library !== "string"
        || typeof hit.text !== "string" || !hit.text.trim()) continue;
      const { libraryId, documentId, name, library, version, revision, startLine, endLine, text } = hit;
      const key = [libraryId, documentId, version, revision].join(":");
      let document = documents.get(key);
      if (!document) {
        document = { name, library, version, revision, passages: [] };
        documents.set(key, document);
      }
      if (!document.passages.some(p => p.startLine === startLine && p.endLine === endLine && p.text === text)) {
        document.passages.push({ startLine, endLine, text });
      }
    }
  }
}
