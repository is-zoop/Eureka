import { createAgentEventStream } from "@/server/agent/agent-event-stream";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { assertScheduleOwner, readScheduleChatOwner, withScheduleRequest } from "@/features/subagents/server/subagent-schedule-owner";
import { authorizeCreationSessionId } from "@/features/automation/authoring/automation-creation-auth";
import { resolveSessionPath } from "@/features/sessions/server/session-reader";
import { getRpcSession, startRpcSession } from "@/server/agent/rpc-manager";

export const dynamic = "force-dynamic";

// GET /api/agent/[id]/events - SSE stream of agent events
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (req.signal.aborted) return new Response(null, { status: 204 });
  try{await authorizeCreationSessionId(id);}catch{return new Response("本地自动化创建目录不可用",{status:403});}

  // Fast path: already-running session
  const session = getRpcSession(id);
  let sessionPromise;
  if (session?.isAlive()) {
    sessionPromise = Promise.resolve(session);
  } else {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return new Response("Session not found", { status: 404 });
    }
    if (req.signal.aborted) return new Response(null, { status: 204 });
    sessionPromise = startRpcSession(id, filePath, undefined).then((result) => result.session);
  }

  let isSubagent = false;
  const stream = createAgentEventStream(req, id, sessionPromise.then(current => {
    isSubagent = current.isSubagentSession;
    return current;
  }), () => {
    if (!isSubagent) return;
    const owner = readScheduleChatOwner(getAgentDir(), id);
    if (owner) withScheduleRequest(req, () => assertScheduleOwner(owner));
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
