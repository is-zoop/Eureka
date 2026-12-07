import { requiresCloudPluginSelection } from "@/features/extensions/shared/plugin-selection";
import { readAuthSession } from "@/lib/auth/session";
import { automationAccess } from "@/features/automation/runtime/automation-access";
import { parseAutomationTaskRef } from "@/features/automation/shared/automation-mode";
import { assertAutomationTaskIdentity } from "@/features/automation/runtime/automation-mode-store";
import { authorizeCreationSessionId } from "@/features/automation/authoring/automation-creation-auth";
import { NextResponse } from "next/server";
import { resolveSessionPath } from "@/features/sessions/server/session-reader";
import { readSessionArchives } from "@/features/sessions/server/session-archives";
import { peekRpcSession } from "@/server/agent/rpc-session-registry";
import { withSubagentIdentity } from "@/features/subagents/server/subagent-capability-identity";

// POST /api/agent/[id] - Send a command to an existing session
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let commandType: string | undefined;
  let promptAccepted = false;

  try {
    try{await authorizeCreationSessionId(id);}catch{return NextResponse.json({error:"本地自动化创建目录不可用",accepted:false,code:"prompt_rejected"},{status:403});}
    const body = await req.json() as { type: string; [key: string]: unknown };
    if (body.automationTask !== undefined) { const auth = await automationAccess(), ref = parseAutomationTaskRef(body.automationTask); auth.assertIdentity(); assertAutomationTaskIdentity(ref); }
    if (body.selectedPlugins && requiresCloudPluginSelection(body.selectedPlugins) && !await readAuthSession()) return NextResponse.json({ error: "请先登录 Haze", code: "prompt_rejected", accepted: false }, { status: 401 });
    commandType = typeof body.type === "string" ? body.type : undefined;
    const isPromptCommand = body.type === "prompt" || body.type === "execute_plan";
    const archiveRejection = () => {
      if (commandType?.startsWith("get_") || !readSessionArchives().has(id)) return null;
      return NextResponse.json({ error: "Unarchive this session to continue.", code: "session_archived", accepted: false }, { status: 409 });
    };
    const archived = archiveRejection();
    if (archived) return archived;

    const { startRpcSession, getRpcSession, sendSessionToolCommand, readSessionCommands, appendSessionRecording } = await import("@/server/agent/rpc-manager");
    const hasDelegation = body.delegateSubagentId !== undefined || body.delegateSubagentIds !== undefined;
    // Fast path: already-running session
    const existing = getRpcSession(id);
    if (existing?.isAlive()) {
      const result = existing.isSubagentSession || hasDelegation
        ? await withSubagentIdentity(await readAuthSession(), () => existing.send(body))
        : await existing.send(body);
      promptAccepted = isPromptCommand;
      return NextResponse.json({ success: true, data: result });
    }

    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({
        error: "Session not found",
        ...(isPromptCommand
          ? { code: "prompt_rejected", accepted: false }
          : {}),
      }, { status: 404 });
    }

    const archivedAfterLookup = archiveRejection();
    if (archivedAfterLookup) return archivedAfterLookup;

    if (body.type === "append_browser_recording") {
      return NextResponse.json({ success: true, data: await appendSessionRecording(id, filePath, body) });
    }

    if (body.type === "get_tools" || body.type === "set_tools") {
      const result = await sendSessionToolCommand(id, filePath, body);
      return NextResponse.json({ success: true, data: result });
    }

    if (body.type === "get_commands") {
      return NextResponse.json({ success: true, data: await readSessionCommands(id, filePath) });
    }

    const { session } = await startRpcSession(id, filePath, undefined);
    const archivedAfterStartup = archiveRejection();
    if (archivedAfterStartup) return archivedAfterStartup;
    const result = session.isSubagentSession || hasDelegation
      ? await withSubagentIdentity(await readAuthSession(), () => session.send(body))
      : await session.send(body);
    promptAccepted = isPromptCommand;

    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    console.error(`[agent/${id}] Failed to command AgentSession:`, error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : String(error),
      ...((commandType === "prompt" || commandType === "execute_plan") && !promptAccepted
        ? { code: "prompt_rejected", accepted: false }
        : {}),
    }, { status: 500 });
  }
}

// GET /api/agent/[id] - Get current agent state
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    try{await authorizeCreationSessionId(id);}catch{return NextResponse.json({error:"本地自动化创建目录不可用"},{status:403});}
    const session = peekRpcSession(id);
    if (!session) {
      return NextResponse.json({ running: false });
    }

    const query = new URL(_req.url).searchParams;
    if (query.has("observations")) return NextResponse.json({ running: true, state: session.getObservationSnapshot() });
    const recordingClient = query.get("recordingReplayClient");
    if (recordingClient) return NextResponse.json({ request: session.getPendingRecordingBrowserTask?.(recordingClient) ?? null }, { headers: { "Cache-Control": "no-store" } });
    const state = await session.send({ type: "get_state" });
    return NextResponse.json({ running: true, state });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
