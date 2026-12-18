import { join,relative,resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { assertLocalAutomationNamespace } from "../runtime/automation-local-context";
import { resolveSessionPath,readSessionHeader } from "../../sessions/server/session-reader";
import { observeContextSnapshots } from "../../chat/shared/context-snapshot";
import { peekRpcSession } from "../../../server/agent/rpc-session-registry";
import { authorizeScheduleChat } from "../../subagents/server/subagent-schedule-owner";
/** Ordinary Pi sessions keep their existing access behavior; creation workspaces are owner scoped. */
export function creationOwnerFromCwd(cwd:string){const name=relative(join(getAgentDir(),"eureka-automation-drafts","creation-workspace"),resolve(cwd));return /^[a-f0-9]{64}$/.test(name)?name:null;}
export async function authorizeCreationSessionId(id:string){
  await authorizeScheduleChat(getAgentDir(), id);
  const live = peekRpcSession(id);
  // A live wrapper may have survived a hot reload of the snapshot code.
  if (live) observeContextSnapshots(live);
  const path = live ? null : await resolveSessionPath(id);
  const cwd = live?.cwd ?? (path ? readSessionHeader(path)?.cwd : undefined);
  if (!cwd) return;
  const owner=creationOwnerFromCwd(cwd);if(owner)assertLocalAutomationNamespace(owner);
}
