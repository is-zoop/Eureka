import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { currentScheduleOwner, readScheduleChatOwner, withScheduleRequest } from "@/features/subagents/server/subagent-schedule-owner";
import {
  attachSessionProjectInfo,
  listAllSessions,
  mergeSessionLists,
} from "@/features/sessions/server/session-reader";
import { getRpcSessionInfos, getRunningRpcSessionIds } from "@/server/agent/rpc-session-registry";
import { readSessionArchives } from "@/features/sessions/server/session-archives";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const force = new URL(req.url).searchParams.get("force") === "1";
    const [persistedSessions, runtimeSessions] = await Promise.all([
      listAllSessions({ force }),
      attachSessionProjectInfo(getRpcSessionInfos()),
    ]);
    const archives = readSessionArchives();
    let owner: string | undefined;
    try { owner = withScheduleRequest(req, currentScheduleOwner); } catch { /* Unowned sessions retain their existing access policy. */ }
    const sessions = mergeSessionLists(persistedSessions, runtimeSessions).filter(session => {
      const sessionOwner = session.subagent ? readScheduleChatOwner(getAgentDir(), session.id) : null;
      return !sessionOwner || sessionOwner === owner;
    }).map((session) => ({
      ...session,
      archivedAt: archives.get(session.id)?.archivedAt,
    }));
    return NextResponse.json(
      { sessions, runningSessionIds: getRunningRpcSessionIds() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { error: String(error) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
