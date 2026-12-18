import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTH_SESSION_COOKIE, getAuthConfig } from "@/lib/auth/config";
import { GUEST_SESSION_COOKIE, isGuestSessionValue } from "@/lib/auth/guest";
import { readRuntimeHazeSession } from "@/lib/auth/runtime-session";
import { readAuthSessionValue } from "@/lib/auth/session-value";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { isScheduleId } from "../shared/subagent-schedule";
import { assertSubagentRequestIdentity, currentSubagentIdentity, withSubagentIdentity } from "./subagent-capability-identity";
import { SubagentError } from "./subagent-store";

export function subagentScheduleDirectory(agentDir: string, create = false) {
  const path = join(agentDir, "eureka-subagent-schedules");
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new SubagentError("storageError", 500);
  return path;
}

export function currentScheduleOwner() {
  try { assertSubagentRequestIdentity(); }
  catch { throw new SubagentError("scheduleIdentity", 403); }
  const identity = currentSubagentIdentity();
  if (!identity && readRuntimeHazeSession()) throw new SubagentError("scheduleIdentity", 403);
  return createHash("sha256").update(JSON.stringify(identity ? [identity.source, identity.providerId, identity.subject] : ["local-guest"])).digest("hex");
}

export function assertScheduleOwner(owner: string) {
  if (currentScheduleOwner() !== owner) throw new SubagentError("scheduleIdentity", 403);
}

export function withScheduleRequest<T>(request: Request, action: () => T): T {
  const cookie = (name: string) => {
    const value = request.headers.get("cookie")?.split(";").map(part => part.trim()).find(part => part.startsWith(name + "="));
    if (!value) return undefined;
    try { return decodeURIComponent(value.slice(name.length + 1)); } catch { return undefined; }
  };
  const guest = isGuestSessionValue(cookie(GUEST_SESSION_COOKIE));
  const session = guest ? null : readAuthSessionValue(cookie(AUTH_SESSION_COOKIE));
  if (!guest && (!session?.runtimeId || !getAuthConfig())) throw new SubagentError("scheduleIdentity", 403);
  return withSubagentIdentity(session, () => {
    currentScheduleOwner();
    return action();
  });
}

function ownerPath(agentDir: string, sessionId: string, create: boolean) {
  if (!isScheduleId(sessionId)) return;
  const directory = join(subagentScheduleDirectory(agentDir, create), "chats");
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new SubagentError("storageError", 500);
  return join(directory, sessionId + ".json");
}

export function readScheduleChatOwner(agentDir: string, sessionId: string) {
  const path = ownerPath(agentDir, sessionId, false);
  const file = path && lstatSync(path, { throwIfNoEntry: false });
  if (!file) return null;
  if (!file.isFile() || file.size > 512) throw new SubagentError("storageError", 500);
  const { owner } = JSON.parse(readFileSync(path, "utf8")) as { owner?: string };
  if (!owner || !/^[a-f0-9]{64}$/.test(owner)) throw new SubagentError("storageError", 500);
  return owner;
}

/** The schedule registry lock serializes the first use of a legacy chat. */
export function claimScheduleChat(agentDir: string, sessionId: string, owner: string) {
  const path = ownerPath(agentDir, sessionId, true);
  if (!path) throw new SubagentError("scheduleInvalid", 400);
  const previous = readScheduleChatOwner(agentDir, sessionId);
  if (previous && previous !== owner) throw new SubagentError("scheduleIdentity", 403);
  if (!previous) writePrivateFileAtomicSync(path, JSON.stringify({ owner }));
}

export async function authorizeScheduleChat(agentDir: string, sessionId: string) {
  const owner = readScheduleChatOwner(agentDir, sessionId);
  if (!owner) return;
  const { readAppSession } = await import("@/lib/auth/session");
  const caller = await readAppSession();
  if (!caller || (!caller.guest && !caller.session.runtimeId)) throw new SubagentError("scheduleIdentity", 403);
  withSubagentIdentity(caller.guest ? null : caller.session, () => assertScheduleOwner(owner));
}
