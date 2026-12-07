import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cacheSessionPath, attachSessionProjectInfo, invalidateSessionListCache, listAllSessions, readSessionHeader } from "@/features/sessions/server/session-reader";
import { readSessionArchives } from "@/features/sessions/server/session-archives";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import type { SessionInfo } from "@/lib/types";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { readSubagentChat, type SubagentChat } from "../shared/subagent";
import { ensureSubagentWorkspace } from "./subagent-workspace";

async function createSubagentChat(cwd: string, subagent: SubagentChat, bind: (id: string) => void): Promise<SessionInfo> {
  const manager = SessionManager.create(cwd);
  const path = manager.getSessionFile();
  const header = manager.getHeader();
  if (!path || !header) throw new Error("Unable to create the subagent session");
  const { name } = subagent;
  manager.appendSessionInfo(name);
  // The SDK normally waits for the first prompt to flush a new session. Seed
  // its header and metadata so an empty chat is addressable and can be reopened.
  // Reserve the id before writing the transcript so an interrupted creation
  // can be retried without selecting a different legacy conversation.
  bind(header.id);
  writePrivateFileAtomicSync(path, [{ ...header, eurekaSubagent: subagent }, ...manager.getEntries()].map(entry => JSON.stringify(entry)).join("\n") + "\n");
  cacheSessionPath(header.id, path);
  invalidateSessionListCache();
  const [info] = await attachSessionProjectInfo([{
    path, id: header.id, cwd: header.cwd, name, created: header.timestamp, modified: header.timestamp,
    messageCount: 0, firstMessage: "(no messages)", subagent,
  }]);
  return info;
}

function readBinding(path: string): string | null {
  try {
    if (!lstatSync(path).isFile()) throw new Error("Invalid subagent chat binding file");
    const binding = JSON.parse(readFileSync(path, "utf8"));
    if (binding.version !== 1 || typeof binding.sessionId !== "string" || !binding.sessionId) {
      throw new Error("Invalid subagent chat binding");
    }
    return binding.sessionId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function readChatIdentity(session: SessionInfo) {
  try {
    const header = readSessionHeader(session.path);
    return header?.id === session.id ? readSubagentChat(header) : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function openSubagentChat(
  agentDir: string,
  { id, name }: SubagentChat,
  create: boolean,
): Promise<{ session: SessionInfo | null; created: boolean }> {
  const directory = join(agentDir, "eureka-subagent-chats");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error("Invalid subagent chat directory");
  const bindingPath = join(directory, `${id}.json`);
  const release = await lockfile.lock(bindingPath, {
    realpath: false,
    retries: { retries: 10, minTimeout: 25, maxTimeout: 250 },
  });
  try {
    const pinnedId = readBinding(bindingPath);
    const bind = (sessionId: string) => writePrivateFileAtomicSync(bindingPath, JSON.stringify({ version: 1, sessionId }));
    const subagent = { id, name };
    if (pinnedId) {
      let pinned = (await listAllSessions()).find(session => session.id === pinnedId);
      // A different server process may have written the binding and transcript.
      if (!pinned) pinned = (await listAllSessions({ force: true })).find(session => session.id === pinnedId);
      if (pinned && readChatIdentity(pinned)?.id === id) {
        return { session: { ...pinned, subagent, archivedAt: readSessionArchives().get(pinned.id)?.archivedAt }, created: false };
      }
      if (pinned && lstatSync(pinned.path, { throwIfNoEntry: false })) throw new Error("Subagent chat binding does not match the transcript");
    } else {
      const sessions = await listAllSessions({ force: true });
      const archives = readSessionArchives();
      const legacy = sessions
        .filter(session => session.messageCount > 0 && !archives.has(session.id))
        .sort((a, b) => b.modified.localeCompare(a.modified) || b.created.localeCompare(a.created))
        .find(session => readChatIdentity(session)?.id === id);
      if (legacy) {
        bind(legacy.id);
        return { session: { ...legacy, subagent }, created: false };
      }
    }
    if (!create) return { session: null, created: false };
    return { session: await createSubagentChat(ensureSubagentWorkspace(agentDir), subagent, bind), created: true };
  } finally {
    await release();
  }
}

const CHAT_COMMANDS = new Set([
  "prompt", "steer", "follow_up", "abort", "clear_queue", "get_state", "get_tools", "get_commands", "get_plan_mode",
  "get_clarification", "get_session_stats", "get_last_assistant_text", "set_session_name", "compact", "abort_compaction", "navigate_tree",
  "extension_ui_response",
]);

export function subagentChatCommand(command: Record<string, unknown>): Record<string, unknown> {
  const { type, message, images, streamingBehavior } = command;
  if (typeof type !== "string" || !CHAT_COMMANDS.has(type)) throw new Error("子代理对话的模型和能力由子代理配置决定。");
  if (type === "prompt" || type === "steer" || type === "follow_up") {
    if (typeof message !== "string") throw new Error("请输入要发送给子代理的消息。");
    return { type, message, images, streamingBehavior };
  }
  if (type === "extension_ui_response") {
    if (typeof command.id !== "string" || typeof command.confirmed !== "boolean") throw new Error("无效的子代理确认响应。");
    return { type, id: command.id, confirmed: command.confirmed };
  }
  return command;
}
