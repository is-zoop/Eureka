import { createHash } from "node:crypto";
import { allowedKnowledgePath } from "@/features/knowledge/server/paths";
import { knowledgeScopes } from "@/lib/auth/knowledge-scope";
import { getAuthConfig } from "@/lib/auth/config";
import type { AuthSession } from "@/lib/auth/types";
import { readRuntimeHazeSession, refreshRuntimeHazeSession } from "@/lib/auth/runtime-session";

const headers = { "Cache-Control": "private, no-store" };
const failure = (status: number, error: string, request_id?: string) =>
  Response.json({ error, request_id }, { status, headers });

export function knowledgeAccount(issuer: string, binding: AuthSession) {
  return createHash("sha256").update(JSON.stringify([issuer, binding.principal.subject, binding.runtimeId])).digest("hex");
}

export async function forwardKnowledge(request: Request, path: string[], binding: AuthSession | null, check?: () => void) {
  const method = request.method;
  if (!allowedKnowledgePath(method, path)) return failure(404, "missing");
  const config = getAuthConfig();
  if (!binding?.runtimeId || !config) return failure(401, "login");
  const account = knowledgeAccount(config.issuer, binding);
  const resource = path.join("/");
  const target = new URL(config.issuer + "/api/" + resource);
  if (method === "GET" && path[0] === "knowledge-bases" && path[2] === "shares") {
    const query = new URL(request.url).searchParams;
    if (path[3] === "users") {
      const term = query.get("q")?.trim();
      if (!term || term.length > 100) return failure(422, "invalid");
      target.searchParams.set("q", term);
    } else {
      const after = query.get("after") ?? "0";
      if (!/^(0|[1-9]\d*)$/.test(after) || !Number.isSafeInteger(Number(after))) return failure(422, "invalid");
      target.searchParams.set("after", after);
    }
  }
  if (method === "GET" && path[0] === "marketplace") {
    const query = new URL(request.url).searchParams;
    const key = path.length === 2 ? "page" : "version";
    const value = query.get(key) ?? (key === "page" ? "1" : "");
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return failure(422, "invalid");
    target.searchParams.set(key, value);
  }
  if (resource !== "knowledge/context-info" && resource !== "knowledge-bases/available" &&
      request.headers.get("x-knowledge-account") !== account) return failure(401, "changed");

  try {
    let session = await refreshRuntimeHazeSession(binding, true);
    if (!session?.accessToken) return failure(401, "login");
    const current = () => readRuntimeHazeSession()?.runtimeId === binding.runtimeId;
    const type = request.headers.get("content-type");
    // A single Haze file is at most 10 MiB, plus multipart framing.
    const maxBytes = 11 * 1024 * 1024;
    if (Number(request.headers.get("content-length")) > maxBytes) return failure(413, "size");
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    if (request.body) {
      const reader = request.body.getReader();
      let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          return failure(413, "size");
        }
        chunks.push(new Uint8Array(value));
      }
    }
    const body = chunks.length ? new Blob(chunks) : undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!current() || !session?.accessToken) return failure(401, "changed");
      const scopes = session.scope?.split(" ") ?? [];
      if (!knowledgeScopes.every(scope => scopes.includes(scope))) return failure(403, "relogin");
      check?.();
      const response = await fetch(target, {
        method, body, redirect: "error", cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(60000)]),
        headers: { Authorization: "Bearer " + session.accessToken, Accept: "application/json",
          ...(type && body ? { "Content-Type": type } : {}) },
      });
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel();
        session = await refreshRuntimeHazeSession(binding, true, session.accessToken);
        continue;
      }
      // Older Haze deployments accept personal credentials on GET /api/business-categories
      // before OAuth knowledge.read support is rolled out; resolve per-request without storing.
      if (response.status === 401 && method === "GET" && resource === "business-categories") {
        await response.body?.cancel();
        const credResp = await fetch(new URL(config.issuer + "/api/auth/me/mcp-credential"), {
          method: "GET", redirect: "error", cache: "no-store",
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
          headers: { Authorization: "Bearer " + session.accessToken, Accept: "application/json" },
        });
        const credPayload = await credResp.json().catch(() => null);
        const key = typeof credPayload?.data?.key === "string" && credPayload.data.key.startsWith("haze_")
          ? credPayload.data.key
          : "";
        if (credResp.ok && key && current()) {
          const fallbackResp = await fetch(target, {
            method: "GET", redirect: "error", cache: "no-store",
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
            headers: { Authorization: "Bearer " + key, Accept: "application/json" },
          });
          const fallbackJson = await fallbackResp.json().catch(() => null);
          if (!current()) return failure(401, "changed");
          if (fallbackResp.ok && fallbackJson?.code === 0 && "data" in fallbackJson) {
            return Response.json({ data: fallbackJson.data, account, request_id: fallbackJson.request_id }, { headers });
          }
        }
        return failure(401, "login");
      }
      const result = await response.json().catch(() => null);
      if (!current()) return failure(401, "changed");
      if (!response.ok || result?.code !== 0 || !("data" in result)) {
        const status = response.ok ? 502 : response.status;
        const sourceError = ({ 4616: "sourceInvalid", 4617: "sourceAccess", 4618: "sourceUnavailable",
          4619: "sourceConflict", 4608: "sourceBound" } as Record<number, string>)[result?.code];
        if (sourceError && (path[0].startsWith("knowledge-source") || path[2] === "sources")) {
          return failure(status, sourceError, result.request_id);
        }
        if (status === 403 && knowledgeScopes.includes(result?.data?.required_scope)) {
          return failure(status, "relogin", result.request_id);
        }
        return failure(status, ({ 401: "login", 403: "denied", 404: "missing", 409: "conflict",
          400: "invalid", 413: "size", 422: "invalid" } as Record<number, string>)[status] ?? "unavailable", result?.request_id);
      }
      return Response.json({ data: result.data, account, request_id: result.request_id }, { headers });
    }
    return failure(401, "login");
  } catch {
    return failure(503, "unavailable");
  }
}
