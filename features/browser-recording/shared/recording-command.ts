export const RECORD_REPLAY_COMMAND = "record-replay";

export function isRecordReplayCommand(text: string) {
  return /^\/record-replay(?:\s|$)/i.test(text.trim());
}
