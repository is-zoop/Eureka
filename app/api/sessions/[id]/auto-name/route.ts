import { NextResponse } from "next/server";
import { existsSync } from "node:fs";
import { authorizeCreationSessionId } from "@/features/automation/authoring/automation-creation-auth";
import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { generateSessionTitle } from "@/features/sessions/server/session-title";
import { getRpcSession, startRpcSession } from "@/server/agent/rpc-manager";
import { invalidateSessionListCache, resolveSessionPath } from "@/features/sessions/server/session-reader";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const initial = new URL(req.url).searchParams.get("initial") === "1";
  try{await authorizeCreationSessionId(id);}catch{return NextResponse.json({error:"请登录创建该自动化的 Haze 账号"},{status:403});}

  try {
    const existing = getRpcSession(id);
    let session = existing?.isAlive() ? existing : undefined;
    if (!session || !initial) {
      const filePath = await resolveSessionPath(id);
      if (!filePath) return NextResponse.json({ error: "Session not found" }, { status: 404 });
      session ??= (await startRpcSession(id, filePath, undefined)).session;
    }

    // globalThis keeps wrappers alive across dev hot reloads; older instances
    // may predate waitUntilReady(), but those have already completed startup.
    await session.waitUntilReady?.();
    const source = session.inner as unknown as AgentSession;
    const manager = source.sessionManager;
    const currentName = () => {
      // Sidebar renames can write to disk while the title provider is running.
      const path = manager.getSessionFile();
      return (path && existsSync(path) ? SessionManager.open(path).getSessionName() : undefined) ?? manager.getSessionName();
    };
    if (initial) {
      // A new prompt is accepted before its JSONL necessarily exists.
      await source.waitForIdle();
      const name = currentName();
      if (name) return NextResponse.json({ title: name });
    }
    const result = await generateSessionTitle(source);

    if (!session.isAlive() || session.inner.sessionId !== id) {
      return NextResponse.json(
        { error: "The session was closed while its title was being generated. Please try again." },
        { status: 409 },
      );
    }

    const name = initial ? currentName() : undefined;
    if (name) return NextResponse.json({ title: name });
    session.inner.setSessionName(result.title);
    invalidateSessionListCache();
    return NextResponse.json({ title: result.title, usage: result.usage ?? null });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
