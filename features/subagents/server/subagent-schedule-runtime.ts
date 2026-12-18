import { createAgentSessionFromServices, getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { assertDesktopUpdateIdle } from "@/server/desktop/desktop-update-gate";
import { resolveVisibleModels } from "@/server/models/model-scope";
import { readSessionArchives } from "@/features/sessions/server/session-archives";
import { readSessionHeader, resolveSessionPath } from "@/features/sessions/server/session-reader";
import { readRuntimeHazeSession } from "@/lib/auth/runtime-session";
import { HazeMcpAuthError } from "@/server/mcp/haze-native-mcp-auth";
import { type ScheduledRunReason, SCHEDULE_TEXT_LIMIT } from "../shared/subagent-schedule";
import { readSubagentChat } from "../shared/subagent";
import { withSubagentIdentity } from "./subagent-capability-identity";
import { createSubagentCapabilities, subagentConnectorAllowed } from "./subagent-capability-runtime";
import { createSubagentKnowledgeTool } from "./subagent-knowledge-tool";
import { listSubagentConnectors } from "./subagent-mcp-sources";
import { selectSubagentModel } from "./subagent-model";
import { needsScheduledAtlasData, trackScheduledAtlasData } from "./subagent-schedule-atlas";
import { assertScheduleOwner, readScheduleChatOwner } from "./subagent-schedule-owner";
import { claimDuePartnerSchedules, finishPartnerSchedule, scheduleRunTimeout, type ScheduleClaim } from "./subagent-schedule-store";
import { scheduleTimeZone } from "./subagent-schedule-time";
import { createSubagentSessionServices, SUBAGENT_SCHEDULE_ALLOWED_TOOLS } from "./subagent-session-services";
import { getSubagent, SubagentError } from "./subagent-store";
import { ensureSubagentWorkspace } from "./subagent-workspace";

class ScheduleBlocked extends Error {
  constructor(readonly reason: ScheduledRunReason) { super(reason); }
}

export async function assertScheduleDestination(agentDir: string, botId: string, sessionId: string, owner: string) {
  const file = await resolveSessionPath(sessionId);
  if (!file || readSubagentChat(readSessionHeader(file))?.id !== botId || readSessionArchives().has(sessionId)) {
    throw new SubagentError("scheduleChatUnavailable", 409);
  }
  const binding = readScheduleChatOwner(agentDir, sessionId);
  if (binding && binding !== owner) throw new SubagentError("scheduleIdentity", 403);
  assertScheduleOwner(owner);
  return file;
}

async function executeClaim(agentDir: string, claim: ScheduleClaim) {
  const { task } = claim;
  const controller = new AbortController();
  let profileRevision: string | undefined;
  let file: string | undefined;
  let child: Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"] | undefined;
  const assertCurrent = () => {
    controller.signal.throwIfAborted();
    try { assertScheduleOwner(task.owner); } catch { throw new ScheduleBlocked("identity"); }
    if (file) {
      try {
        if (readScheduleChatOwner(agentDir, task.sessionId) !== task.owner
          || readSubagentChat(readSessionHeader(file))?.id !== task.botId || readSessionArchives().has(task.sessionId)) throw new Error();
      } catch { throw new ScheduleBlocked("chat"); }
    }
    let bot;
    try { bot = getSubagent(agentDir, task.botId); } catch { throw new ScheduleBlocked("settings"); }
    if (task.timeZone !== scheduleTimeZone()) throw new ScheduleBlocked("settings");
    if (profileRevision !== undefined && bot.updatedAt !== profileRevision) throw new ScheduleBlocked("toolsChanged");
    return bot;
  };
  const abort = () => { void child?.abort().catch(() => {}); };
  controller.signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => controller.abort(new ScheduleBlocked("timeout")), scheduleRunTimeout(task));
  const guard = setInterval(() => {
    try { assertCurrent(); } catch (error) { controller.abort(error); }
  }, 500);
  try {
    assertDesktopUpdateIdle();
    const bot = assertCurrent();
    profileRevision = bot.updatedAt;
    file = await assertScheduleDestination(agentDir, bot.id, task.sessionId, task.owner);
    assertCurrent();
    let text = task.input.instructions;
    if (task.input.mode === "task") {
      const atlasSources = listSubagentConnectors(agentDir).filter(source => source.atlas && bot.capabilities?.some(grant =>
        grant.kind === "mcp" && grant.serverId === source.id));
      const requiresAtlas = needsScheduledAtlasData(task.input, atlasSources.length > 0);
      if (requiresAtlas && !atlasSources.some(source => subagentConnectorAllowed(source, bot)
        && bot.capabilities?.some(grant => grant.kind === "mcp" && grant.serverId === source.id && grant.label === "query_data"))) {
        throw new ScheduleBlocked("atlasUnavailable");
      }
      const atlasData = trackScheduledAtlasData(requiresAtlas);
      const cwd = ensureSubagentWorkspace(agentDir);
      const capabilities = createSubagentCapabilities(agentDir, bot.id, {
        assertCurrent,
        onAtlasCall: atlasData.observe,
      }, [], { includeLocalTools: true });
      const services = await createSubagentSessionServices(agentDir, cwd, bot, capabilities);
      const scope = await resolveVisibleModels(services.modelRuntime, services.settingsManager.getEnabledModels());
      const selection = selectSubagentModel(bot, scope, services.settingsManager);
      assertCurrent();
      if (!selection.model) throw new ScheduleBlocked("model");
      ({ session: child } = await createAgentSessionFromServices({
        services, sessionManager: SessionManager.inMemory(cwd), model: selection.model,
        thinkingLevel: selection.thinkingLevel, scopedModels: [...selection.scopedModels],
        tools: [...SUBAGENT_SCHEDULE_ALLOWED_TOOLS],
        customTools: [createSubagentKnowledgeTool(agentDir, bot.id, assertCurrent), ...capabilities.tools],
      }));
      await child.bindExtensions({ mode: "rpc" });
      assertCurrent();
      await child.prompt([
        "Run this approved local scheduled task. Use the available tools. Return the actual result in Markdown, with the key findings and figures first, then detailed evidence. Identify any missing data or failed queries. Never invent results.",
        ...(requiresAtlas ? ["This task requires actual Atlas metrics fetched in this run. List the authorized plugin tools with eureka_subagent_mcp (action: list), create an Atlas query session, check semantic definitions, and use query_data. If a query is still running, retrieve its result with get_query_result. Report only verified results for the requested scope."] : []),
        "Scheduled time: " + claim.run.at + " (" + task.timeZone + "). Actual start: " + new Date().toISOString() + ". Resolve relative dates in the task using the scheduled time.",
        task.input.instructions,
      ].join("\n\n"), { source: "rpc" });
      assertCurrent();
      const response = child.messages.findLast(message => message.role === "assistant");
      if (!response || response.role !== "assistant" || response.stopReason !== "stop") throw new ScheduleBlocked("model");
      const missingData = atlasData.failure();
      if (missingData) throw new ScheduleBlocked(missingData);
      text = response.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n\n").trim();
      if (!text || text.length > SCHEDULE_TEXT_LIMIT) throw new ScheduleBlocked("model");
    }
    await finishPartnerSchedule(agentDir, claim, { text, assertCurrent });
  } catch (error) {
    const failure = controller.signal.reason ?? error;
    const reason = failure instanceof ScheduleBlocked ? failure.reason
      : failure instanceof HazeMcpAuthError ? "identity"
      : SubagentError.is(failure) && failure.code === "scheduleChatUnavailable" ? "chat" : "model";
    await finishPartnerSchedule(agentDir, claim, {
      status: reason === "identity" || reason === "settings" || reason === "chat" || reason === "permission" ? "blocked" : "failed",
      reason,
    });
  } finally {
    clearTimeout(timeout);
    clearInterval(guard);
    controller.signal.removeEventListener("abort", abort);
    child?.dispose();
  }
}

export function dispatchPartnerSchedule(agentDir: string, claim: ScheduleClaim) {
  return withSubagentIdentity(readRuntimeHazeSession(), () => executeClaim(agentDir, claim));
}

const globals = globalThis as typeof globalThis & { __eurekaPartnerScheduleTimer?: ReturnType<typeof setInterval> };
export function startSubagentScheduler() {
  if (globals.__eurekaPartnerScheduleTimer) return;
  let busy = false;
  let previous: number | undefined;
  const tick = async () => {
    if (busy) return;
    busy = true;
    const now = Date.now();
    const offline = previous === undefined || now - previous > 60_000;
    previous = now;
    try {
      const agentDir = getAgentDir();
      for (const claim of await claimDuePartnerSchedules(agentDir, now, offline)) {
        void dispatchPartnerSchedule(agentDir, claim).catch(() => console.error("Could not finalize a partner scheduled run."));
      }
    } catch {
      console.error("Could not check local partner schedules.");
    } finally {
      busy = false;
    }
  };
  globals.__eurekaPartnerScheduleTimer = setInterval(() => void tick(), 5_000);
  globals.__eurekaPartnerScheduleTimer.unref?.();
  void tick();
}
