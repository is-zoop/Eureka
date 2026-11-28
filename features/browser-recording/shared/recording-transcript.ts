import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "../../../lib/types";

export const BROWSER_RECORDING_MESSAGE = "eureka-browser-recording";
export const RECORDING_INSTRUCTIONS = "eureka-browser-recording-instructions";
export const RECORDING_ID_PATTERN = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export type RecordingFileRef = { sessionId: string; recordingId: string };
export type RecordingApiSource = { id: string; requestIndex: number };

export function recordingFileName(recordingId: string): string {
  return `recording-${recordingId}.json`;
}

export function recordingFileUrl({ sessionId, recordingId }: RecordingFileRef): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/recordings/${encodeURIComponent(recordingId)}`;
}

export function recordingApiSource(value: unknown): RecordingApiSource | undefined {
  const source = value as Partial<RecordingApiSource> | null | undefined;
  if (!source || typeof source.id !== "string" || !RECORDING_ID_PATTERN.test(source.id) || typeof source.requestIndex !== "number"
    || !Number.isSafeInteger(source.requestIndex) || source.requestIndex < 1) return;
  return { id: source.id, requestIndex: source.requestIndex };
}

export function isRecordingApiReplayResult(message: AgentMessage): boolean {
  if (message.role !== "custom" || message.customType !== BROWSER_RECORDING_MESSAGE) return false;
  const details = message.details as { recordingId?: unknown; apiSource?: unknown; recordingToolResult?: boolean } | null | undefined;
  return typeof details?.recordingId === "string" && RECORDING_ID_PATTERN.test(details.recordingId)
    && (details.recordingToolResult === true || Boolean(recordingApiSource(details.apiSource)));
}

export function parseBrowserRecordingTranscript(command: Record<string, unknown>) {
  const { request, reply } = command;
  if (request !== undefined && (typeof request !== "string" || !request.trim() || request.length > 16_384)) {
    throw new Error("录制指令为空或过长。");
  }
  if (typeof reply !== "string" || !reply.trim() || reply.length > 256_000) {
    throw new Error("录制结果为空或过长。");
  }
  return { request, reply };
}

export type RecordingTranscriptEntry = { id: string; message: AgentMessage };

function recordingText(content: string | readonly { type: string; text?: string }[]) {
  return typeof content === "string" ? content : content.flatMap(part => part.type === "text" && typeof part.text === "string"
    ? [{ type: "text" as const, text: part.text }] : []);
}

export function savedRecordingEntries(manager: SessionManager, ids: readonly (string | undefined)[]): RecordingTranscriptEntry[] {
  return ids.flatMap((id): RecordingTranscriptEntry[] => {
    const entry = id && manager.getEntry(id);
    if (!entry) return [];
    if (entry.type === "message" && entry.message.role === "user") {
      return [{ id: entry.id, message: { role: "user", content: recordingText(entry.message.content), timestamp: entry.message.timestamp } }];
    }
    if (entry.type !== "custom_message" || entry.customType !== BROWSER_RECORDING_MESSAGE) return [];
    return [{ id: entry.id, message: { role: "custom", customType: entry.customType, content: recordingText(entry.content),
      display: entry.display, details: entry.details, timestamp: Date.parse(entry.timestamp) } }];
  });
}

function recordingUserMessage(request: string) {
  return { role: "user" as const, content: [{ type: "text" as const, text: request }], timestamp: Date.now() };
}

/** Only use with a SessionManager that has no live agent context to refresh. */
export function appendDormantRecordingTranscript(
  manager: SessionManager,
  { request, reply }: ReturnType<typeof parseBrowserRecordingTranscript>,
  recordingId?: string,
  apiSource?: RecordingApiSource,
): RecordingTranscriptEntry[] {
  const requestId = request === undefined ? undefined : manager.appendMessage(recordingUserMessage(request));
  const details = recordingId ? { recordingId, ...(apiSource ? { apiSource } : {}) } : undefined;
  const id = manager.appendCustomMessageEntry(BROWSER_RECORDING_MESSAGE, reply, true, details);
  return savedRecordingEntries(manager, [requestId, id]);
}

export async function appendBrowserRecordingTranscript(
  session: Pick<AgentSession, "sessionManager" | "sendCustomMessage">,
  { request, reply }: ReturnType<typeof parseBrowserRecordingTranscript>,
  recordingId?: string,
  apiSource?: RecordingApiSource,
  replayFailed = false,
  recordingToolResult = false,
) {
  const requestId = request === undefined ? undefined : session.sessionManager.appendMessage(recordingUserMessage(request));
  // The SDK refreshes the live context and keeps recording results out of
  // in-flight tool exchanges by deferring them until the turn settles.
  await session.sendCustomMessage({ customType: BROWSER_RECORDING_MESSAGE, content: reply, display: true,
    ...(recordingId ? { details: { recordingId, ...(apiSource ? { apiSource } : {}), ...(replayFailed ? { replayFailed: true } : {}), ...(recordingToolResult ? { recordingToolResult: true } : {}) } } : {}) }, { triggerTurn: false });
  return requestId;
}
