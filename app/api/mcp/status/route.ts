import { NextResponse } from "next/server";
import { getMcpRuntime } from "@/server/mcp/mcp-runtime";
import { peekRpcSession } from "@/server/agent/rpc-session-registry";
import { readSessionArchives } from "@/features/sessions/server/session-archives";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { authorizeCreationSessionId } from "@/features/automation/authoring/automation-creation-auth";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/features/files/server/file-access";
import type { McpConfiguredServer } from "@/lib/api-types";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sessionId = searchParams.get("sessionId");
  const cwd = searchParams.get("cwd");
  if (!sessionId && !cwd) return NextResponse.json({ error: "sessionId or cwd required" }, { status: 400 });
  const snapshot = () => ({
    status: sessionId ? getMcpRuntime(sessionId) : null,
    hasRuntime: Boolean(sessionId && peekRpcSession(sessionId)),
  });
  try {
    const current = snapshot();
    if (current.status && !current.hasRuntime) return NextResponse.json(current);
    const { listDormantSessionMcpServers, listConfiguredMcpServers } = await import("@/server/mcp/mcp-inventory");
    let configuredServers: McpConfiguredServer[] | null = null;
    if (sessionId) {
      try { await authorizeCreationSessionId(sessionId); }
      catch { return NextResponse.json({ error: "Access denied" }, { status: 403 }); }
      const live = peekRpcSession(sessionId);
      if (live) {
        const { sessionMcpPreferences } = await import("@/server/mcp/session-mcp");
        const manager = live.inner.sessionManager;
        configuredServers = await listConfiguredMcpServers(live.cwd, sessionMcpPreferences(manager));
      } else {
        configuredServers = await listDormantSessionMcpServers(sessionId);
      }
    } else if (cwd) {
      if (!isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) {
        return NextResponse.json({ error: "Access denied" }, { status: 403 });
      }
      configuredServers = await listConfiguredMcpServers(cwd);
    }
    return NextResponse.json({ ...snapshot(), configuredServers });
  } catch {
    const latest = snapshot();
    if (latest.status) return NextResponse.json(latest);
    return NextResponse.json({ error: "Unable to read MCP status" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(request)) return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  const body = await request.json().catch(() => null) as { sessionId?: unknown; name?: unknown; enabled?: unknown } | null;
  if (typeof body?.sessionId !== "string" || typeof body.name !== "string" || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "Invalid MCP preference" }, { status: 400 });
  }
  try { await authorizeCreationSessionId(body.sessionId); }
  catch { return NextResponse.json({ error: "Access denied" }, { status: 403 }); }
  if (readSessionArchives().has(body.sessionId) || peekRpcSession(body.sessionId)?.isRunning()) {
    return NextResponse.json({ error: "MCP session is unavailable or busy" }, { status: 409 });
  }
  try {
    const { sendSessionMcpCommand } = await import("@/server/agent/rpc-manager");
    return NextResponse.json(await sendSessionMcpCommand(body.sessionId, body.name, body.enabled));
  } catch {
    return NextResponse.json({ error: "Unable to change MCP session preference" }, { status: 409 });
  }
}
