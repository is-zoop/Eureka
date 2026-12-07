import { readClarificationState } from "@/features/chat/shared/clarification";
import { readAutomationMode } from "@/features/automation/shared/automation-mode";
import { creationBinding } from "@/features/automation/authoring/automation-creation";
import { authorizeCreationSessionId } from "@/features/automation/authoring/automation-creation-auth";
import { closeSessionBrowsers } from "@/server/browser/browser-runtime";
import { NextResponse } from "next/server";
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  resolveSessionPath,
  resolveSessionIdByPath,
  invalidateSessionPathCache,
  invalidateSessionListCache,
  buildSessionContext,
  buildSessionHistory,
  readSessionHeader,
} from "@/features/sessions/server/session-reader";
import { sessionPathKey } from "@/features/sessions/server/session-path";
import { peekRpcSession } from "@/server/agent/rpc-session-registry";
import { projectTreeForResponse } from "@/features/sessions/shared/project-tree";
import { computeSessionTotalActiveMs } from "@/features/sessions/shared/session-timing";
import { readPlanState } from "@/features/chat/shared/plan-mode";
import { readSessionArchives, updateSessionArchive } from "@/features/sessions/server/session-archives";
import { readSubagentChat } from "@/features/subagents/shared/subagent";
import { subagentWorkspacePath } from "@/features/subagents/server/subagent-workspace";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (new URL(req.url).searchParams.get("reload") === "1") { invalidateSessionPathCache(id); invalidateSessionListCache(); }
  try{await authorizeCreationSessionId(id);}catch{return NextResponse.json({error:"请登录创建该自动化的 Haze 账号"},{status:403});}
  try {
    const liveRpc = peekRpcSession(id);
    const resolvedPath = liveRpc ? null : await resolveSessionPath(id);
    if (!liveRpc && !resolvedPath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const sm = liveRpc?.inner.sessionManager ?? SessionManager.open(resolvedPath!);
    const filePath = liveRpc?.sessionFile || sm.getSessionFile() || resolvedPath || "";
    const entries = sm.getEntries();
    const leafId = sm.getLeafId();
    const tree = projectTreeForResponse(sm.getTree());
    const searchParams = new URL(req.url).searchParams;
    const deferThinking = searchParams.has("deferThinking");
    const deferToolResultImages = searchParams.has("deferMedia");
    const context = buildSessionContext(entries as never, leafId, { deferThinking, deferToolResultImages });
    // A closed session has no live AgentSession state endpoint. Restore its
    // persisted plan snapshots here so historical plan cards remain available.
    const planMode = readPlanState(entries as never);
    const totalActiveMs = computeSessionTotalActiveMs(entries);
    const automationMode = readAutomationMode(sm.getBranch());

    const header = sm.getHeader();
    const subagent = readSubagentChat(header);
    const subagentCwd = subagent ? subagentWorkspacePath(getAgentDir()) : undefined;
    let modified = header?.timestamp ?? new Date().toISOString();
    try { modified = statSync(filePath).mtime.toISOString(); } catch { /* use header timestamp */ }
    const parentSessionId = header?.parentSession
      ? await resolveSessionIdByPath(header.parentSession)
      : undefined;
    const info = header ? {
      path: filePath,
      id: header.id,
      cwd: subagentCwd ?? header.cwd ?? "",
      ...(subagentCwd ? { projectRoot: subagentCwd } : {}),
      name: sm.getSessionName(),
      subagent,
      created: header.timestamp,
      modified,
      messageCount: context.messages.length,
      firstMessage: context.messages.find((m) => m.role === "user")
        ? (() => {
            const msg = context.messages.find((m) => m.role === "user")!;
            const c = (msg as { content: unknown }).content;
            return typeof c === "string" ? c : (Array.isArray(c) ? (c.find((b: { type: string }) => b.type === "text") as { text: string } | undefined)?.text ?? "" : "") || "(no messages)";
          })()
        : "(no messages)",
      parentSessionId,
      transient: !filePath || !existsSync(filePath),
      archivedAt: readSessionArchives().get(id)?.archivedAt,
    } : null;

    return NextResponse.json({
      sessionId: id,
      filePath,
      info,
      leafId,
      tree,
      context,
      planMode,
      ...(searchParams.get("includeHistory") === "1" ? { history: buildSessionHistory(entries as never, leafId, { deferThinking, deferToolResultImages }) } : {}),
      clarification: readClarificationState(sm.getBranch() as never),
      totalActiveMs,
      hasAutomationTask: Boolean(automationMode && automationMode.status !== "exited"),
      legacyAutomationCreation: Boolean(creationBinding(entries)),
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// PATCH /api/sessions/[id]  body: { name: string }
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try{await authorizeCreationSessionId(id);}catch{return NextResponse.json({error:"请登录创建该自动化的 Haze 账号"},{status:403});}
  try {
    const { name } = await req.json() as { name?: string };
    if (typeof name !== "string") {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    const sm = SessionManager.open(filePath);
    sm.appendSessionInfo(name.trim());
    invalidateSessionListCache();
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// DELETE /api/sessions/[id]
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try{await authorizeCreationSessionId(id);}catch{return NextResponse.json({error:"请登录创建该自动化的 Haze 账号"},{status:403});}
  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Read only the bounded header before deleting.
    const parentSessionPath = readSessionHeader(filePath)?.parentSession;

    // Re-attach all direct children to this session's parent (cascade re-parent)
    // Scan sibling files in the same directory
    const targetPathKey = sessionPathKey(filePath);
    const dir = dirname(filePath);
    try {
      const files = readdirSync(dir).filter(
        (file) => file.endsWith(".jsonl") && sessionPathKey(join(dir, file)) !== targetPathKey,
      );
      for (const file of files) {
        const childPath = join(dir, file);
        try {
          const content = readFileSync(childPath, "utf8");
          const lines = content.split("\n");
          const header = JSON.parse(lines[0]) as { type?: string; parentSession?: string };
          if (
            header.type === "session" &&
            header.parentSession &&
            sessionPathKey(header.parentSession) === targetPathKey
          ) {
            // Rewrite header with new parentSession
            header.parentSession = parentSessionPath;
            lines[0] = JSON.stringify(header);
            writeFileSync(childPath, lines.join("\n"));
          }
        } catch { /* skip malformed */ }
      }
    } catch { /* skip if dir unreadable */ }

    await closeSessionBrowsers(id);
    await peekRpcSession(id)?.shutdown();
    unlinkSync(filePath);
    try { unlinkSync(`${filePath}.context-usage.json`); } catch { /* Optional numeric snapshot. */ }
    invalidateSessionPathCache(id);
    invalidateSessionListCache();
    try {
      if (readSessionArchives().has(id)) await updateSessionArchive(id, () => null);
    } catch { /* A stale archive record is ignored when its session is gone. */ }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
