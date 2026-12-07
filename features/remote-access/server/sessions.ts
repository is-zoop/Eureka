import { SessionManager } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import type { SessionInfo } from "../../../lib/types";
import type { AgentSessionWrapper } from "../../../server/agent/rpc-manager";
import { peekRpcSession } from "../../../server/agent/rpc-session-registry";
import { creationBinding } from "../../automation/authoring/automation-creation";
import { creationOwnerFromCwd } from "../../automation/authoring/automation-creation-auth";
import { activeAutomationTask } from "../../automation/runtime/automation-mode-store";
import { skillExpansionToCommand } from "../../chat/shared/slash-display";
import { splitPluginSelection } from "../../extensions/shared/plugin-selection";
import { readSessionArchives } from "../../sessions/server/session-archives";
import { invalidateSessionListCache, readSessionHeader, resolveSessionPath } from "../../sessions/server/session-reader";
import { getSessionDisplayTitle } from "../../sessions/shared/session-display-title";
import { readSubagentChat } from "../../subagents/shared/subagent";
import type { RemoteMessage, RemoteModel, RemoteSessionDetails, RemoteSessionInfo, RemoteWorkspaceOptions } from "../shared/types";
import { isRemoteThinkingLevel } from "../shared/types";
import { withRemoteAction } from "./action-scope";
import { REMOTE_COMMAND_NAME, remoteCommandOptions } from "./command-options";
import { getRemoteProject, projectId, remoteSessionCandidates } from "./projects";
import { RemoteAccessError } from "./store";

const PAGE_SIZE = 40;
const MAX_TEXT = 24_000;

export function remoteSessionText(message: unknown, role: RemoteMessage["role"]): string {
  if (!message || typeof message !== "object" || !("role" in message) || message.role !== role || !("content" in message)) return "";
  const content = message.content;
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("\n")
    : "";
  const visible = role === "user" ? skillExpansionToCommand(text) ?? splitPluginSelection(text).text : text;
  return visible.length > MAX_TEXT ? `${visible.slice(0, MAX_TEXT)}…` : visible;
}

function sessionInfo(session: Pick<SessionInfo, "id" | "modified" | "name" | "firstMessage">, archived: boolean): RemoteSessionInfo {
  return {
    id: session.id,
    title: getSessionDisplayTitle(session, "", 100).slice(0, 140),
    modified: session.modified,
    running: peekRpcSession(session.id)?.isRunning() ?? false,
    archived,
  };
}

export async function listRemoteSessions(offset: number, project: string | null = null, showArchived = false) {
  const archives = readSessionArchives();
  const visible = (await remoteSessionCandidates()).filter(session =>
    (!project || projectId(session.projectRoot ?? session.cwd) === project) && (showArchived || !archives.has(session.id)));
  return {
    sessions: visible.slice(offset, offset + PAGE_SIZE).map(session => ({
      ...sessionInfo(session, archives.has(session.id)), project: projectId(session.projectRoot ?? session.cwd),
    })),
    next: offset + PAGE_SIZE < visible.length ? offset + PAGE_SIZE : null,
  };
}

export async function openRemoteSession(id: string) {
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(id)) throw new RemoteAccessError(404, "session_missing");
  const filePath = peekRpcSession(id)?.sessionFile || await resolveSessionPath(id);
  const live = peekRpcSession(id);
  const header = live?.inner.sessionManager.getHeader() ?? (filePath ? readSessionHeader(filePath) : null);
  const cwd = live?.cwd ?? header?.cwd;
  if (readSubagentChat(header)) throw new RemoteAccessError(404, "session_missing");
  if (!cwd || creationOwnerFromCwd(cwd) || (!live && !filePath)) throw new RemoteAccessError(404, "session_missing");
  const manager = live?.inner.sessionManager ?? SessionManager.open(filePath!);
  if (manager.getSessionId() !== id || readSubagentChat(manager.getHeader())
    || creationBinding(manager.getEntries()) || activeAutomationTask(manager)) {
    throw new RemoteAccessError(404, "session_missing");
  }
  return { live, manager, filePath, cwd };
}

export async function readRemoteSession(id: string, before: string | null): Promise<RemoteSessionDetails> {
  const { manager } = await openRemoteSession(id);
  const branch = manager.getBranch();
  const end = before ? branch.findIndex(entry => entry.id === before) : branch.length;
  if (end < 0) throw new RemoteAccessError(409, "history_changed");
  const messages: RemoteMessage[] = [];
  let index = end - 1;
  for (; index >= 0 && messages.length < PAGE_SIZE; index--) {
    const entry = branch[index];
    if (entry.type !== "message") continue;
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant") continue;
    const text = remoteSessionText(entry.message, role);
    if (text) messages.push({ id: entry.id, role, text });
  }
  const firstUser = branch.find(entry => entry.type === "message" && entry.message.role === "user");
  return {
    session: sessionInfo({
      id,
      name: manager.getSessionName(),
      firstMessage: firstUser?.type === "message" ? remoteSessionText(firstUser.message, "user") : "",
      modified: branch.at(-1)?.timestamp ?? manager.getHeader()?.timestamp ?? new Date().toISOString(),
    }, readSessionArchives().has(id)),
    messages: messages.reverse(),
    before: index >= 0 ? branch[index + 1].id : null,
  };
}

export function parseRemoteAction(body: Record<string, unknown>) {
  if (body.action === "stop" && Object.keys(body).length === 1) return { type: "abort" as const };
  if (body.action === "thinking" && Object.keys(body).length === 2 && isRemoteThinkingLevel(body.level)) {
    return { type: "set_thinking_level" as const, level: body.level };
  }
  if (body.action === "model" && Object.keys(body).length === 3) {
    const { provider, modelId } = body;
    if (typeof provider === "string" && typeof modelId === "string" && provider.length > 0 && provider.length <= 128
      && modelId.length > 0 && modelId.length <= 256) return { type: "set_model" as const, provider, modelId };
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (body.action === "command" && Object.keys(body).length === 3 && typeof body.command === "string" && typeof body.message === "string"
    && REMOTE_COMMAND_NAME.test(body.command) && message.length <= 8_000 && !message.includes("<eureka-selected-plugins>")) {
    if (body.command === "compact") return { type: "compact" as const, customInstructions: message || undefined };
    if (body.command === "name") {
      if (!message || message.length > 140) throw new RemoteAccessError(400, "invalid_name");
      return { type: "set_session_name" as const, name: message };
    }
    return { type: "prompt" as const, message: `/${body.command}${message ? ` ${message}` : ""}`, selectedPlugins: [] };
  }
  if (body.action !== "send" || Object.keys(body).length !== 2 || !message || message.length > 8_000
    || /^[!/]/.test(message) || message.includes("<eureka-selected-plugins>")) {
    throw new RemoteAccessError(400, "invalid_message");
  }
  return { type: "prompt" as const, message, selectedPlugins: [] };
}

async function projectModels(cwd: string) {
  const [{ loadModels }, { loadModelsWithCache }] = await Promise.all([
    import("../../../server/models/available-models"), import("../../../server/models/models-cache"),
  ]);
  return loadModelsWithCache(cwd, () => loadModels(cwd));
}

async function assertModelAvailable(cwd: string, selection: RemoteModel) {
  const models = await projectModels(cwd);
  if (!models.modelList.some(model => model.provider === selection.provider && model.id === selection.modelId)) {
    throw new RemoteAccessError(409, "model_unavailable");
  }
}

async function sendRemoteCommand(session: AgentSessionWrapper, command: ReturnType<typeof parseRemoteAction>, authorize: () => void) {
  if (command.type === "prompt" && command.message.startsWith("/")) {
    await session.waitUntilReady();
    authorize();
    const name = command.message.slice(1).split(" ", 1)[0];
    if (!remoteCommandOptions(session.getCommandSnapshot().commands).some(item => item.name === name)) {
      throw new RemoteAccessError(400, "command_unavailable");
    }
  }
  authorize();
  await withRemoteAction(authorize, () => session.send(command));
}

export async function readRemoteOptions(sessionId: string | null, project: string | null): Promise<RemoteWorkspaceOptions> {
  const existing = sessionId ? await openRemoteSession(sessionId) : null;
  const cwd = existing?.cwd ?? (await getRemoteProject(project)).root;
  const modelChange = existing?.manager.getBranch().findLast(entry => entry.type === "model_change");
  const thinkingChange = existing?.manager.getBranch().findLast(entry => entry.type === "thinking_level_change");
  const liveModel = existing?.live?.inner.model;
  const [models, commands] = await Promise.all([
    projectModels(cwd),
    existing?.live?.isAlive()
      ? existing.live.getCommandSnapshot()
      : import("../../../server/agent/command-catalog").then(({ loadCommandResources }) => loadCommandResources(cwd)),
  ]);
  return {
    models: models.modelList.map(({ provider, id, name }) => ({
      provider, modelId: id, name, thinkingLevels: models.thinkingLevels[`${provider}:${id}`] ?? [],
      thinkingLevelMap: models.thinkingLevelMaps[`${provider}:${id}`],
    })),
    model: liveModel ? { provider: liveModel.provider, modelId: liveModel.id }
      : modelChange ? { provider: modelChange.provider, modelId: modelChange.modelId } : models.defaultModel,
    thinkingLevel: existing?.live?.inner.agent.state?.thinkingLevel ?? thinkingChange?.thinkingLevel ?? null,
    commands: [
      ...(existing ? [{ name: "compact" }, { name: "name" }] : []),
      ...remoteCommandOptions(commands.commands).filter(command => !["compact", "name", "copy"].includes(command.name))
        .map(({ name, description }) => ({ name, description: description?.slice(0, 240) })),
    ],
  };
}

export async function createRemoteSession(body: Record<string, unknown>, authorize: () => void) {
  const { project: projectKey, action, command: name, message, model, thinkingLevel, ...extra } = body;
  if (Object.keys(extra).length || (action !== "send" && action !== "command") || (action === "send" && name !== undefined)) {
    throw new RemoteAccessError(400, "invalid_request");
  }
  const command = parseRemoteAction(action === "command" ? { action, command: name, message } : { action, message });
  if (command.type !== "prompt") throw new RemoteAccessError(400, "invalid_message");
  const { root, defaultWorkspace } = await getRemoteProject(projectKey);
  authorize();
  if (defaultWorkspace) await mkdir(root, { recursive: true });
  if (!await stat(root).then(info => info.isDirectory()).catch(() => false)) throw new RemoteAccessError(404, "project_missing");
  let initialModel: RemoteModel | undefined;
  if (model !== undefined) {
    if (!model || typeof model !== "object" || Array.isArray(model)) throw new RemoteAccessError(400, "invalid_request");
    const parsed = parseRemoteAction({ ...model, action: "model" });
    if (parsed.type !== "set_model") throw new RemoteAccessError(400, "invalid_request");
    initialModel = { provider: parsed.provider, modelId: parsed.modelId };
    await assertModelAvailable(root, initialModel);
  }
  if (thinkingLevel !== undefined) {
    if (!isRemoteThinkingLevel(thinkingLevel)) throw new RemoteAccessError(400, "invalid_thinking");
    const catalog = await projectModels(root);
    const selected = initialModel ?? catalog.defaultModel;
    if (!selected || !catalog.thinkingLevels[`${selected.provider}:${selected.modelId}`]?.includes(thinkingLevel)) {
      throw new RemoteAccessError(409, "invalid_thinking");
    }
  }
  const { startRpcSession } = await import("../../../server/agent/rpc-manager");
  authorize();
  return withRemoteAction(authorize, async () => {
    const { session, realSessionId } = await startRpcSession(`__new__${randomUUID()}`, "", root, { initialModel, thinkingLevel });
    try {
      authorize();
      await sendRemoteCommand(session, command, authorize);
    } catch (error) {
      await session.shutdown().catch(() => {});
      if (RemoteAccessError.is(error)) throw error;
      throw new RemoteAccessError(409, "task_rejected");
    }
    invalidateSessionListCache();
    return { session: { ...sessionInfo({ id: realSessionId, modified: new Date().toISOString(), firstMessage: command.message }, false), project: projectId(root) } };
  });
}

export async function commandRemoteSession(id: string, body: Record<string, unknown>, authorize: () => void) {
  const command = parseRemoteAction(body);
  const { live, filePath, cwd } = await openRemoteSession(id);
  const assertAccess = () => {
    authorize();
    if (readSessionArchives().has(id)) throw new RemoteAccessError(409, "session_archived");
    const current = peekRpcSession(id);
    if (current && (current.sessionId !== id || activeAutomationTask(current.inner.sessionManager))) {
      throw new RemoteAccessError(404, "session_missing");
    }
    if (command.type !== "abort" && current?.isRunning()) throw new RemoteAccessError(409, "session_busy");
  };
  assertAccess();
  if (command.type === "abort" && !live?.isRunning()) return;
  if (command.type === "set_model") await assertModelAvailable(cwd, command);
  let session = live;
  if (!session) {
    const { startRpcSession } = await import("../../../server/agent/rpc-manager");
    assertAccess();
    if (!filePath) throw new RemoteAccessError(404, "session_missing");
    ({ session } = await withRemoteAction(assertAccess, () => startRpcSession(id, filePath, undefined)));
  }
  assertAccess();
  if (!session.isAlive() || session.sessionId !== id || activeAutomationTask(session.inner.sessionManager)) {
    throw new RemoteAccessError(409, "session_changed");
  }
  if (command.type === "set_thinking_level" && !session.inner.getAvailableThinkingLevels?.().includes(command.level)) {
    throw new RemoteAccessError(409, "invalid_thinking");
  }
  await sendRemoteCommand(session, command, assertAccess);
  if (command.type === "set_model" || command.type === "set_thinking_level") return { thinkingLevel: session.inner.agent.state?.thinkingLevel };
}
