import path from "node:path";
import { getAuthConfig } from "@/lib/auth/config";
import { readRuntimeHazeSession } from "@/lib/auth/runtime-session";
import type { AuthSession } from "@/lib/auth/types";
import type { KnowledgeDocument, KnowledgeInfo, Library } from "../client/haze";
import { forwardKnowledge, knowledgeAccount } from "./forward";
import { FolderSyncError, type FolderSyncTransport } from "./folder-sync";

const DEFAULT_EXTENSIONS = [".md", ".markdown", ".txt", ".docx", ".pdf", ".xlsx"];
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_TITLE = 255;

function mimeForFile(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".md" || ext === ".markdown") return "text/markdown";
  if (ext === ".txt") return "text/plain";
  if (ext === ".pdf") return "application/pdf";
  if (ext === ".docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === ".xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "application/octet-stream";
}

export function createHazeFolderSyncTransport(binding: AuthSession): FolderSyncTransport {
  const config = getAuthConfig();
  if (!config || !binding?.runtimeId) throw new FolderSyncError("login", 401);
  const issuer = config.issuer;
  const account = knowledgeAccount(issuer, binding);

  function verifyActive() {
    if (readRuntimeHazeSession()?.runtimeId !== binding.runtimeId || getAuthConfig()?.issuer !== issuer) {
      throw new FolderSyncError("changed", 401);
    }
  }

  async function callJson<T>(method: string, resource: string, signal: AbortSignal, body?: FormData): Promise<T> {
    verifyActive();
    const request = new Request(issuer + "/api/" + resource, {
      method,
      signal,
      headers: { "x-knowledge-account": account },
      body,
    });
    const response = await forwardKnowledge(request, resource.split("/"), binding, verifyActive);
    const payload = await response.json().catch(() => null) as { data?: T; error?: string; account?: string } | null;
    verifyActive();
    if (!response.ok || !payload) {
      throw new FolderSyncError(payload?.error ?? "unavailable", response.status);
    }
    if (payload.account !== account) throw new FolderSyncError("changed", 401);
    return payload.data as T;
  }

  return {
    async checkWritable(baseId, signal) {
      const [info, libraries] = await Promise.all([
        callJson<KnowledgeInfo>("GET", "knowledge/context-info", signal),
        callJson<Library[]>("GET", "knowledge-bases/available", signal),
      ]);
      if (!info?.permissions?.can_write) throw new FolderSyncError("denied", 403);
      const target = libraries.find(item => item.id === baseId);
      if (!target) throw new FolderSyncError("missing", 404);
      if (target.document_access !== "owner" || !target.can_edit) throw new FolderSyncError("denied", 403);
      return {
        uploadExtensions: info.upload?.extensions?.length ? info.upload.extensions : DEFAULT_EXTENSIONS,
        maxFileBytes: info.upload?.max_file_bytes > 0 ? info.upload.max_file_bytes : DEFAULT_MAX_BYTES,
        maxTitleLength: info.upload?.max_title_length > 0 ? info.upload.max_title_length : DEFAULT_MAX_TITLE,
      };
    },
    async uploadDocument(baseId, title, fileName, bytes, signal) {
      const form = new FormData();
      form.set("title", title);
      form.set("file", new Blob([new Uint8Array(bytes)], { type: mimeForFile(fileName) }), fileName);
      const doc = await callJson<KnowledgeDocument>("POST", `knowledge-bases/${baseId}/documents`, signal, form);
      return { id: doc.id, revision: doc.revision };
    },
    async updateDocument(documentId, title, fileName, bytes, signal) {
      const form = new FormData();
      form.set("title", title);
      form.set("file", new Blob([new Uint8Array(bytes)], { type: mimeForFile(fileName) }), fileName);
      const doc = await callJson<KnowledgeDocument>("PATCH", `knowledge-documents/${documentId}`, signal, form);
      return { id: doc.id, revision: doc.revision };
    },
  };
}
