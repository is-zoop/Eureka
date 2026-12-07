import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { SubagentError } from "@/features/subagents/server/subagent-store";

export const SUBAGENT_PROFILE_REQUEST_BYTES = 384 * 1024;

export async function respondToSubagentRequest(request: Request, action: () => unknown, status = 200) {
  const headers = { "Cache-Control": "no-store" };
  if (!isApiRequestAllowed(request)) return Response.json({ error: "accessDenied" }, { status: 403, headers });
  try {
    const result = await action();
    if (result instanceof Response) {
      result.headers.set("Cache-Control", headers["Cache-Control"]);
      return result;
    }
    return Response.json(result, { status, headers });
  } catch (error) {
    return error instanceof SubagentError
      ? Response.json({ error: error.code }, { status: error.status, headers })
      : Response.json({ error: "storageError" }, { status: 500, headers });
  }
}

export async function readSubagentRequest(request: Request, maxBytes = 256 * 1024): Promise<Record<string, unknown>> {
  if (!hasJsonContentType(request)) throw new SubagentError("invalidInput", 415);
  const reader = request.body?.getReader();
  if (!reader) throw new SubagentError("invalidInput", 400);
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new SubagentError("invalidInput", 413);
      }
      chunks.push(value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new SubagentError("invalidInput", 400);
    return value;
  } catch (error) {
    if (error instanceof SubagentError) throw error;
    throw new SubagentError("invalidInput", 400);
  } finally {
    reader.releaseLock();
  }
}
