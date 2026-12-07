import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, join, parse, resolve } from "node:path";
import { getRpcSessionInfos, peekRpcSession } from "../../../server/agent/rpc-session-registry";
import { creationOwnerFromCwd } from "../../automation/authoring/automation-creation-auth";
import { listAllSessions, mergeSessionLists, readSessionHeader } from "../../sessions/server/session-reader";
import { resolveProject } from "../../sessions/server/worktree";
import { readSubagentChat } from "../../subagents/shared/subagent";
import type { RemoteProject } from "../shared/types";
import { RemoteAccessError } from "./store";

export function projectId(root: string) {
  const normalized = resolve(root);
  return createHash("sha256").update(process.platform === "win32" ? normalized.toLowerCase() : normalized).digest("hex");
}

export async function remoteSessionCandidates() {
  const sessions = mergeSessionLists(await listAllSessions(), getRpcSessionInfos())
    .filter(session => {
      if (!session.cwd || creationOwnerFromCwd(session.cwd)) return false;
      try {
        const live = peekRpcSession(session.id);
        const header = live?.inner.sessionManager.getHeader() ?? (session.path ? readSessionHeader(session.path) : null);
        return Boolean(header && !readSubagentChat(header));
      } catch {
        return false;
      }
    });
  return Promise.all(sessions.map(async session => session.projectRoot ? session : {
    ...session, projectRoot: (await resolveProject(session.cwd)).projectRoot,
  }));
}

async function projectCatalog() {
  const projects = new Map<string, Omit<RemoteProject, "path"> & { root: string; defaultWorkspace?: boolean }>();
  for (const session of await remoteSessionCandidates()) {
    const root = session.projectRoot ?? session.cwd;
    if (creationOwnerFromCwd(root)) continue;
    const id = projectId(root);
    if (!projects.has(id)) projects.set(id, { id, name: basename(root) || parse(root).root, root });
  }
  if (!projects.size) {
    const root = join(homedir(), "Eureka");
    const id = projectId(root);
    projects.set(id, { id, name: "Eureka", root, defaultWorkspace: true });
  }
  return projects;
}

export async function listRemoteProjects(): Promise<RemoteProject[]> {
  return [...(await projectCatalog()).values()].map(({ id, name, root }) => ({ id, name, path: root }));
}

export async function getRemoteProject(id: unknown) {
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new RemoteAccessError(404, "project_missing");
  const project = (await projectCatalog()).get(id);
  if (!project) throw new RemoteAccessError(404, "project_missing");
  return project;
}
