import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { phaseExpanded } = await jiti.import("../../features/chat/ui/TaskTurnView.tsx");
const { buildTaskPhases, isTaskTurnAnchor } = await jiti.import("../../features/chat/shared/task-phases.ts");
const { BROWSER_RECORDING_MESSAGE } = await jiti.import("../../features/browser-recording/shared/recording-transcript.ts");

const source = await readFile(new URL("../../features/chat/ui/ChatWindow.tsx", import.meta.url), "utf8");

test("keeps unfinished phases expanded when a settled turn has no final answer", () => {
  assert.equal(phaseExpanded("incomplete"), true);
  assert.match(source, /<TaskTurnView/);
});

test("a saved API replay belongs to the same turn as the tool call and model answer", () => {
  const saved = { role: "custom", customType: BROWSER_RECORDING_MESSAGE, display: true, content: "本次 API 请求与响应已保存。",
    details: { recordingId: "45444342-4140-4938-8736-353433323130", apiSource: { id: "01020304-0506-4708-890a-0b0c0d0e0f10", requestIndex: 1 } } };
  const call = { role: "assistant", content: [{ type: "toolCall", toolCallId: "call-1", toolName: "eureka_replay_recorded_api", input: {} }] };
  const result = { role: "toolResult", toolCallId: "call-1", content: [] };
  const answer = { role: "assistant", content: [{ type: "text", text: "查询完成。" }] };
  const failed = { ...saved, content: "API 回放未完成。实际返回 HTTP 302。", details: { ...saved.details, replayFailed: true } };
  const messages = [call, result, failed, saved, answer, { role: "user", content: "继续查" }];
  const end = messages.findIndex(isTaskTurnAnchor);
  assert.equal(end, 5);
  const sources = messages.slice(0, end).flatMap((message, messageIndex) => message.role === "assistant" ? [{ message, messageIndex }] : []);
  const toolResults = new Map([[result.toolCallId, result]]);
  assert.equal(buildTaskPhases(sources.slice(0, 1), { running: true, toolResults }).status, "running");
  assert.equal(buildTaskPhases(sources.slice(0, 1), { running: false, toolResults }).status, "incomplete", "a real missing answer still shows as unfinished");
  const finished = buildTaskPhases(sources, { running: false, toolResults });
  assert.equal(finished.status, "completed");
  assert.equal(finished.answerSource.message, answer);
  assert.ok(isTaskTurnAnchor({ ...saved, details: { recordingId: saved.details.recordingId } }), "ordinary recording summaries remain standalone");
  assert.match(source, /const replayResults = isLiveTail \? \[\] : replayResultIndices\.map\(/);
  assert.match(source, /keyPrefix: "final-answer", replyAppendix: replayResults.length \? replayResults : undefined/);
  assert.match(source, /replyAppendix=\{options.replyAppendix\}/);
});

test("read-only replay confirmation uses the conversation card and not the extension modal", () => {
  assert.match(source, /readonlyConfirmation \? <UserInputCardFrame label=\{readonlyConfirmation\.title\}>/);
  assert.match(source, /respondToExtensionUi\(readonlyConfirmation, \{ confirmed: false \}\)/);
  assert.match(source, /respondToExtensionUi\(readonlyConfirmation, \{ confirmed: true \}\)/);
  assert.match(source, /!archived && extensionDialog && !readonlyConfirmation && \(\s*<ExtensionDialog/);
});

test("the first message in a new chat and a Skill command bind the desktop recording tool", async () => {
  const hook = await readFile(new URL("../../features/chat/client/useAgentSession.ts", import.meta.url), "utf8");
  assert.match(hook, /const replayClientId[^;]+skill:/);
  assert.match(hook, /if \(isNew && newSessionCwd\) \{\s*const selectedModel = newSessionModel;[\s\S]*?recordingReplays\.current\.add\(replayClientId, sid\)[\s\S]*?recordingReplayClient: replayClientId[\s\S]*?\} else if \(session\)/);
  assert.match(hook, /return \(\) => submissions\.clear\(\);\s*\}, \[\]\);/);
  assert.match(hook, /if \(recordedSessionId\) recordingReplays\.current\.retainSession\(recordedSessionId\)/);
});

test("keeps every persisted plan viewable after plan mode ends", () => {
  assert.match(source, /const currentPlanAction = Boolean\(sourcePlan && onOpenPlanReview\)/);
  assert.match(source, /!sourcePlanIsCurrent \|\| sourcePlan\.phase !== "reviewing"/);
});

test("does not render a plan card inside a split final response's process details", () => {
  assert.match(source, /options\.renderPlan === false \|\| !entryIds\[idx\]\s*\? undefined/);
  assert.match(source, /summaryExcludedMessageIndices: protectedPlanIndices/);
  assert.match(source, /keyPrefix: "final-answer"/);
});

test("only offers submission for a reviewable assistant plan, not clarification prose", () => {
  assert.match(source, /const canSubmitPlan[\s\S]*?isReviewablePlan\(getAssistantText\(msg as AssistantMessage\)\)/);
});
