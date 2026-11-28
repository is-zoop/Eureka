import { SessionManager } from "@earendil-works/pi-coding-agent";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { creationOwnerFromCwd } from "@/features/automation/authoring/automation-creation-auth";
import { appendDormantRecordingTranscript, parseBrowserRecordingTranscript } from "@/features/browser-recording/shared/recording-transcript";
import { allowFileRoot } from "@/features/files/server/file-access";
import { cacheSessionPath, invalidateSessionListCache } from "@/features/sessions/server/session-reader";
import { commandTools, saveSessionCommandEnvironment } from "@/features/settings/shared/command-environment";
import { isApiRequestAllowed } from "@/lib/request-security";
import { readCommandEnvironment } from "@/server/agent/command-environment-store";
import { saveSessionToolNames, validateSessionToolNames } from "@/server/agent/session-tool-permissions";
import { withDesktopUpdateAdmission } from "@/server/desktop/desktop-update-gate";

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return new Response(null, { status: 403 });
  try {
    return await withDesktopUpdateAdmission(async () => {
      const body = await request.json() as Record<string, unknown>;
      const { cwd, provider, modelId, thinkingLevel } = body;
      const transcript = parseBrowserRecordingTranscript(body);
      if (typeof cwd !== "string" || !isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()
        || creationOwnerFromCwd(realpathSync(cwd)) || transcript.request === undefined) {
        return Response.json({ error: "请选择普通项目目录后再开始网页录制。" }, { status: 400 });
      }
      const tools = validateSessionToolNames(body.toolNames);
      if ((provider !== undefined || modelId !== undefined) && (typeof provider !== "string" || !provider || typeof modelId !== "string" || !modelId)) {
        return Response.json({ error: "模型设置无效。" }, { status: 400 });
      }
      if (thinkingLevel !== undefined && (typeof thinkingLevel !== "string" || !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(thinkingLevel))) {
        return Response.json({ error: "推理级别无效。" }, { status: 400 });
      }
      const environment = await readCommandEnvironment();
      const manager = SessionManager.create(cwd);
      saveSessionCommandEnvironment(manager, environment);
      saveSessionToolNames(manager, commandTools(tools, environment));
      if (typeof provider === "string" && typeof modelId === "string") manager.appendModelChange(provider, modelId);
      if (typeof thinkingLevel === "string") manager.appendThinkingLevelChange(thinkingLevel);
      const entries = appendDormantRecordingTranscript(manager, transcript);
      const path = manager.getSessionFile();
      if (!path) throw new Error("会话文件保存失败。");
      const sessionId = manager.getSessionId();
      allowFileRoot(cwd);
      cacheSessionPath(sessionId, path);
      invalidateSessionListCache();
      return Response.json({ sessionId, path, entries }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "会话文件保存失败。" }, { status: 500 });
  }
}
