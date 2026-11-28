import { NextResponse } from "next/server";
import { observeContextSnapshots } from "@/features/chat/shared/context-snapshot";
import { peekRpcSession } from "@/server/agent/rpc-session-registry";
import { readSessionHeader, resolveSessionPath } from "@/features/sessions/server/session-reader";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/features/files/server/file-access";
import { loadCommandResources } from "@/server/agent/command-catalog";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const sessionId = params.get("sessionId");
  try {
    let cwd = params.get("cwd");
    if (sessionId) {
      const live = peekRpcSession(sessionId);
      if (live) {
        observeContextSnapshots(live);
        // Existing global wrappers can outlive this module during hot reload.
        const snapshot = typeof live.getCommandSnapshot === "function" ? live.getCommandSnapshot() : await live.send({ type: "get_commands" });
        return NextResponse.json(snapshot, { headers: { "Cache-Control": "no-store" } });
      }
      const file = await resolveSessionPath(sessionId);
      if (!file) return NextResponse.json({ error: "Session not found" }, { status: 404 });
      cwd = readSessionHeader(file)?.cwd ?? null;
    }
    if (!cwd) return NextResponse.json({ error: "cwd required" }, { status: 400 });
    if (!isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) return NextResponse.json({ error: "Access denied" }, { status: 403 });
    const { commands } = await loadCommandResources(cwd, params.get("force") === "1");
    return NextResponse.json({ commands }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
