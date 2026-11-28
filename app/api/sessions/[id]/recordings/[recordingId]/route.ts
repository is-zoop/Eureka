import { SessionManager } from "@earendil-works/pi-coding-agent";
import { authorizeCreationSessionId } from "@/features/automation/authoring/automation-creation-auth";
import { readAppRequest } from "@/features/automation/runtime/automation-app-server";
import { issueRecordingApiTicket, prepareRecordedLookup } from "@/features/browser-recording/server/recording-api-replay";
import { readRecording } from "@/features/browser-recording/server/recording-store";
import { archiveDownload } from "@/features/browser-recording/server/recording-archive-store";
import { RECORDING_ID_PATTERN } from "@/features/browser-recording/shared/recording-transcript";
import { replayParameterEdits } from "@/features/browser-recording/shared/recording-replay-bridge";
import { resolveSessionPath } from "@/features/sessions/server/session-reader";
import { getRpcSession } from "@/server/agent/rpc-manager";
import { isApiRequestAllowed } from "@/lib/request-security";

type Context = { params: Promise<{ id: string; recordingId: string }> };
const privateHeaders = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ error: "当前会话没有这份录制记录。" }, { status: 404, headers: privateHeaders });

async function loadRecordingSession({ id, recordingId }: Awaited<Context["params"]>) {
  if (!RECORDING_ID_PATTERN.test(id) || !RECORDING_ID_PATTERN.test(recordingId)) return null;
  try {
    await authorizeCreationSessionId(id);
    const live = getRpcSession(id);
    const path = live?.isAlive() ? null : await resolveSessionPath(id);
    return live?.isAlive() ? live.inner.sessionManager : path ? SessionManager.open(path) : null;
  } catch { return null; }
}

export async function GET(_request: Request, { params }: Context) {
  const ref = await params;
  const session = await loadRecordingSession(ref);
  if (!session) return notFound();
  const headers = { ...privateHeaders, "Content-Disposition": `attachment; filename="recording-${ref.recordingId}.json"` };
  try {
    const stream = await archiveDownload(session, ref.recordingId);
    if (stream) return new Response(stream, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
    return Response.json(await readRecording(session, ref.recordingId), { headers });
  } catch { return notFound(); }
}

export async function POST(request: Request, { params }: Context) {
  if (!isApiRequestAllowed(request)) return new Response(null, { status: 403 });
  const ref = await params;
  const session = await loadRecordingSession(ref);
  const record = session ? await readRecording(session, ref.recordingId).catch(() => null) : null;
  if (!record) return notFound();
  try {
    const { value, changes, browserId, requestIndex } = JSON.parse((await readAppRequest(request, 32_000)).toString("utf8"));
    const input = changes === undefined && typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(value) ? value
      : value === undefined ? replayParameterEdits(changes) : null;
    if (!input?.length || typeof browserId !== "string"
      || (requestIndex !== undefined && (!Number.isInteger(requestIndex) || requestIndex < 1))) throw new Error("API 查询输入无效。");
    const choices = record.requests.flatMap((row, index) => prepareRecordedLookup(record, row, input)
      ? [{ index: index + 1, label: `请求 ${index + 1} · ${row.method} ${row.path}` }] : []);
    if (requestIndex === undefined && choices.length > 1) return Response.json({ choices }, { headers: privateHeaders });
    const index = requestIndex ?? choices[0]?.index;
    if (!index || !choices.some(choice => choice.index === index)) throw new Error("这份录制没有可直接执行的已知只读 API，或查询参数不匹配。可以明确选择网页回放。");
    return Response.json({ index, ...await issueRecordingApiTicket(record, index, input, browserId) }, { headers: privateHeaders });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "无法准备 API 回放。" }, { status: 400, headers: privateHeaders });
  }
}
