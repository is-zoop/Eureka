import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isScheduleId } from "@/features/subagents/shared/subagent-schedule";
import { readSubagentRequest, respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { currentScheduleOwner, withScheduleRequest } from "@/features/subagents/server/subagent-schedule-owner";
import { assertScheduleDestination, dispatchPartnerSchedule, startSubagentScheduler } from "@/features/subagents/server/subagent-schedule-runtime";
import { changeSubagentSchedule, claimManualPartnerSchedule, confirmSubagentSchedule,
  listSubagentSchedules, readScheduledReport } from "@/features/subagents/server/subagent-schedule-store";
import { parseSubagentScheduleInput } from "@/features/subagents/server/subagent-schedule-time";
import { getSubagent, SubagentError } from "@/features/subagents/server/subagent-store";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

function withScheduleRuntime<T>(request: Request, action: () => T): T {
  return withScheduleRequest(request, () => {
    // Next only runs instrumentation once per process. A refreshed API route
    // also has to start the timer if the existing dev process predates it.
    startSubagentScheduler();
    return action();
  });
}

export function GET(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, () => withScheduleRuntime(request, async () => {
    const agentDir = getAgentDir();
    const bot = getSubagent(agentDir, (await params).id);
    const owner = currentScheduleOwner();
    const query = new URL(request.url).searchParams;
    if (!query.has("runId")) return listSubagentSchedules(agentDir, bot.id, owner);
    const runId = query.get("runId"), sessionId = query.get("sessionId");
    if (!isScheduleId(runId) || !isScheduleId(sessionId)) throw new SubagentError("notFound", 404);
    return { text: readScheduledReport(agentDir, bot.id, sessionId, owner, runId) };
  }));
}

export function POST(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, () => withScheduleRuntime(request, async () => {
    const agentDir = getAgentDir();
    const bot = getSubagent(agentDir, (await params).id);
    const owner = currentScheduleOwner();
    const body = await readSubagentRequest(request, 48 * 1024);
    if (body.action === "confirm") {
      if (!isScheduleId(body.draftId) || !isScheduleId(body.sessionId)) throw new SubagentError("scheduleInvalid", 400);
      const input = parseSubagentScheduleInput(body.input);
      await assertScheduleDestination(agentDir, bot.id, body.sessionId, owner);
      const task = await confirmSubagentSchedule(agentDir, bot.id, body.sessionId, owner, body.draftId, input);
      return { task };
    }
    if (!isScheduleId(body.taskId) || typeof body.revision !== "number" || !Number.isSafeInteger(body.revision)) {
      throw new SubagentError("scheduleInvalid", 400);
    }
    if (body.action === "run") {
      const claim = await claimManualPartnerSchedule(agentDir, bot.id, owner, body.taskId, body.revision);
      void dispatchPartnerSchedule(agentDir, claim).catch(() => console.error("Could not finalize a partner scheduled run."));
      return { run: claim.run };
    }
    if (body.action !== "edit" && body.action !== "pause" && body.action !== "resume") throw new SubagentError("scheduleInvalid", 400);
    const task = await changeSubagentSchedule(agentDir, bot.id, owner, body.taskId, body.revision, body.action,
      body.action === "edit" ? parseSubagentScheduleInput(body.input) : undefined);
    return { task };
  }));
}
