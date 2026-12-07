import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { TaskTurnView, phaseExpanded } = await jiti.import("../../features/chat/ui/TaskTurnView.tsx");
const { SubagentReplyPending } = await jiti.import("../../features/chat/ui/SubagentReply.tsx");
const { buildTaskPhases } = await jiti.import("@/features/chat/shared/task-phases");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const sources = [
  { messageIndex: 1, entryId: "original-entry", message: { role: "assistant", provider: "test", model: "test", content: [
    { type: "text", text: "Inspect the project." }, { type: "thinking", thinking: "Look at the project config." },
    { type: "toolCall", toolCallId: "a", toolName: "read", input: { path: "deployment.md" } },
  ] } },
];
const toolResults = new Map([["a", { role: "toolResult", toolCallId: "a", content: [], timestamp: 2000 }]]);
const render = (turn, props = {}) => renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(TaskTurnView, { turn, toolResults, ...props })));

test("a pre-compaction continuation is folded and shares its logical user turn without a false unfinished notice", () => {
  const html = render(buildTaskPhases(sources, { running: false, toolResults }), { continuation: true, archived: true, turnId: "original-user" });
  assert.match(html, /data-turn-id="original-user"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /Process details/);
  assert.doesNotMatch(html, /class="task-turn-status"/);
  assert.doesNotMatch(html, /Look at the project config/);
});

test("current stages show commentary, counts, compact thinking and tool rows", () => {
  const html = render(buildTaskPhases(sources, { running: true, toolResults }));
  assert.match(html, /Inspect the project\./);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /1 tool calls/);
  assert.match(html, /1 thinking blocks/);
  assert.match(html, /thinking-activity/);
  assert.match(html, /Read file/);
  assert.doesNotMatch(html, /Message information|task-phase-message-info/);
  assert.doesNotMatch(html, /Process details/);
});

test("long process lists retain every record inside a bounded scroll region", () => {
  const content = [{ type: "thinking", thinking: "Reviewing the task" }, ...Array.from({ length: 35 }, (_, index) => ({
    type: "toolCall", toolCallId: `call-${index}`, toolName: "read", input: { path: `step-${index}.ts` },
  }))];
  const turn = buildTaskPhases([{ messageIndex: 1, message: { role: "assistant", content } }], { running: true, toolResults: new Map() });
  const html = render(turn, { toolResults: new Map() });
  assert.match(html, /class="task-process-list" role="region" tabindex="0"/);
  assert.match(html, /aria-label="Tool calls and thinking"/);
  assert.match(html, /data-running="true" data-visible-rows="12"/);
  assert.match(html, /step-0\.ts/);
  assert.match(html, /step-34\.ts/);
  assert.equal((html.match(/class="tool-activity(?: thinking-activity)?"/g) ?? []).length, 36);
});

test("unfinished history is scrollable without being treated as a live list", () => {
  const html = render(buildTaskPhases(sources, { running: false, toolResults }));
  assert.match(html, /data-running="false" data-visible-rows="12"/);
});

test("success folds all commentary and steps beneath processing details", () => {
  const final = { messageIndex: 3, message: { role: "assistant", provider: "test", model: "test", content: [{ type: "text", text: "Done." }] } };
  const turn = buildTaskPhases([...sources, final], { running: false, toolResults });
  const html = render(turn);
  assert.match(html, /Process details/);
  assert.match(html, /1 stages/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Inspect the project|Read file|thinking-activity/);
  assert.equal(turn.answerSource, final);
});

test("subagent replies keep live processing behind an icon", () => {
  const html = render(buildTaskPhases(sources, { running: true, toolResults }), { subagentReply: {} });
  assert.match(html, /aria-label="Process details" aria-expanded="false"/);
  assert.doesNotMatch(html, />Process details<|Inspect the project|Read file|thinking-activity/);
});

test("subagent replies only show a processing action once there is processing to inspect", () => {
  const waiting = render(buildTaskPhases([], { running: true }), { subagentReply: {} });
  assert.doesNotMatch(waiting, /subagent-reply-action/);

  const failedSource = { ...sources[0], message: { ...sources[0].message, stopReason: "error" } };
  const failed = render(buildTaskPhases([failedSource], { running: false, toolResults }), { subagentReply: {} });
  assert.match(failed, /class="task-turn-status" role="alert"/);
  assert.match(failed, /aria-label="Process details" aria-expanded="false"/);
});

test("subagent waiting feedback starts from the request and uses public progress once available", () => {
  const renderPending = (turn, waitingForInput = false) => renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(SubagentReplyPending, {
      request: "有哪些 MCP 以及分别有哪些工具", turn, waitingForInput,
    })),
  );
  const pending = renderPending(buildTaskPhases([], { running: true }));
  assert.match(pending, /agent-activity-text-shimmer[^>]*>.*check which connectors are available/);
  assert.doesNotMatch(pending, /<i>|subagent-typing-dots/);
  const current = buildTaskPhases(sources, { running: true, toolResults });
  assert.match(renderPending(current), /Inspect the project/);
  assert.doesNotMatch(renderPending(current), /Look at the project config/);
  assert.doesNotMatch(renderPending(current, true), /Inspect the project|agent-activity-text-shimmer/);
});

test("subagent waiting feedback focuses on current request and switches to live tool/thinking state", () => {
  const renderPending = (request, props = {}) => renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(SubagentReplyPending, {
      request, turn: buildTaskPhases([], { running: true }), ...props,
    })),
  );
  const connectorTurn = { request: "那还有吗", reply: "我查到市场上还有两个可用的 MCP。" };
  // Short subject follow-up focuses on the subject without assuming previous-turn MCP connectors.
  const platform = renderPending("那抖音呢？", { previousTurn: connectorTurn });
  assert.match(platform, /Let me look into 抖音\./);
  assert.doesNotMatch(platform, /MCP connectors/);
  assert.match(renderPending("What about TikTok?", { previousTurn: connectorTurn }), /Let me look into TikTok\./);

  const model = renderPending("ok 那你现在是什么模型呢?", { previousTurn: connectorTurn });
  assert.match(model, /check which model this conversation is using/);
  assert.doesNotMatch(model, /MCP|connectors/);
  assert.doesNotMatch(renderPending("那怎么登录呢？", { previousTurn: connectorTurn }), /Let me look into/);
  // Topic change ignores prior MCP context and uses neutral current-request feedback.
  const newTopic = renderPending("帮我写一段本周工作总结", { previousTurn: connectorTurn });
  assert.match(newTopic, /Understanding your request/);
  assert.doesNotMatch(newTopic, /MCP|connectors/);
  // Brief context-dependent follow-up uses neutral context phrasing.
  assert.match(renderPending("详细说说", { previousTurn: connectorTurn }), /Checking the context for your follow-up/);
  // Pronoun-only follow-up falls back cleanly instead of echoing the pronoun as a subject.
  assert.doesNotMatch(renderPending("那个呢？", { previousTurn: connectorTurn }), /Let me look into/);

  // Live tool call without commentary reflects the real tool action.
  const knowledgeSources = [{
    messageIndex: 1,
    message: {
      role: "assistant",
      content: [{ type: "toolCall", toolCallId: "k1", toolName: "eureka_subagent_knowledge", input: { query: "退款率" } }],
    },
  }];
  const knowledgeTurn = buildTaskPhases(knowledgeSources, { running: true, runningToolIds: new Set(["k1"]), toolResults: new Map() });
  assert.match(
    renderPending("帮我查一下", { turn: knowledgeTurn, runningToolIds: new Set(["k1"]), toolResults: new Map() }),
    /Searching the knowledge base for “退款率”/,
  );

  // Completed tool call with no final text yet shows synthesis status.
  const doneResults = new Map([["k1", { role: "toolResult", toolCallId: "k1", content: [], timestamp: 2000 }]]);
  const doneTurn = buildTaskPhases(knowledgeSources, { running: true, runningToolIds: new Set(), toolResults: doneResults });
  assert.match(
    renderPending("帮我查一下", { turn: doneTurn, runningToolIds: new Set(), toolResults: doneResults }),
    /Putting together the reply/,
  );

  // Thinking-only stage shows neutral thinking status without leaking private reasoning.
  const thinkingSources = [{
    messageIndex: 1,
    message: { role: "assistant", content: [{ type: "thinking", thinking: "Private reasoning details." }] },
  }];
  const thinkingTurn = buildTaskPhases(thinkingSources, { running: true });
  const thinkingHtml = renderPending("帮我分析", { turn: thinkingTurn });
  assert.match(thinkingHtml, /Thinking…/);
  assert.doesNotMatch(thinkingHtml, /Private reasoning details/);

  // A newer step's active tool call supersedes an earlier step's stale commentary.
  const multiStepSources = [
    ...sources,
    {
      messageIndex: 2,
      message: {
        role: "assistant",
        content: [{ type: "toolCall", toolCallId: "s1", toolName: "eureka_subagent_skill", input: { action: "read", name: "data-analysis" } }],
      },
    },
  ];
  const multiStepTurn = buildTaskPhases(multiStepSources, { running: true, runningToolIds: new Set(["s1"]), toolResults });
  const multiStepHtml = renderPending("分析数据", { turn: multiStepTurn, runningToolIds: new Set(["s1"]), toolResults });
  assert.match(multiStepHtml, /Loading skill “data-analysis”/);
  assert.doesNotMatch(multiStepHtml, /Inspect the project/);

  // Model-generated persona ack takes precedence before first token and while thinking,
  // but yields immediately to real tool progress or waiting-for-input state.
  const ackText = "收到，我先帮你翻一下质检合格率的口径～";
  assert.match(renderPending("查一下质检合格率", { ack: ackText }), /收到，我先帮你翻一下质检合格率的口径～/);
  assert.match(renderPending("查一下质检合格率", { turn: thinkingTurn, ack: ackText }), /收到，我先帮你翻一下质检合格率的口径～/);
  assert.match(
    renderPending("查一下质检合格率", { turn: knowledgeTurn, runningToolIds: new Set(["k1"]), toolResults: new Map(), ack: ackText }),
    /Searching the knowledge base for “退款率”/,
  );
  assert.doesNotMatch(renderPending("查一下质检合格率", { ack: ackText, waitingForInput: true }), /收到，我先帮你翻一下/);
});

test("unfinished runs keep their last stage available", () => {
  const html = render(buildTaskPhases(sources, { running: false, toolResults }));
  assert.match(html, /Not completed/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /Read file/);
});

test("manual overrides apply within a state and reset on stage completion", () => {
  assert.equal(phaseExpanded("running"), true);
  assert.equal(phaseExpanded("completed"), false);
  assert.equal(phaseExpanded("running", { status: "running", expanded: false }), false);
  assert.equal(phaseExpanded("completed", { status: "running", expanded: true }), false);
  assert.equal(phaseExpanded("completed", { status: "completed", expanded: true }), true);
  for (const status of ["failed", "stopped", "incomplete"]) assert.equal(phaseExpanded(status), true);
});

test("initial and between-tool model waits keep the original pixel animation visible", () => {
  for (const turn of [buildTaskPhases([], { running: true }), buildTaskPhases(sources, { running: true, toolResults })]) {
    const html = render(turn, { agentPhase: { kind: "waiting_model" } });
    assert.match(html, /Waiting for model/);
    assert.match(html, /agent-activity-indicator/);
    assert.match(html, /class="task-phase-leading"/);
    assert.match(html, /class="task-phase-status-text">Waiting for model/);
    assert.doesNotMatch(html, /agent-activity-label/);
    assert.equal((html.match(/<i><\/i>/g) ?? []).length, 9);
  }
});

test("live thinking uses its spiral only in the thinking row while the heading stays generic", () => {
  const streaming = { ...sources[0], isStreaming: true, message: { ...sources[0].message, content: [{ type: "thinking", thinking: "Check the config" }] } };
  const html = render(buildTaskPhases([streaming], { running: true }), { agentPhase: null });
  assert.match(html, /tool-activity-label">Thinking</);
  assert.equal((html.match(/class="thinking-activity-indicator"/g) ?? []).length, 1);
  const heading = html.match(/<button[^>]*class="task-phase-toggle"[\s\S]*?<\/button>/)[0];
  assert.match(heading, /In progress/);
  assert.doesNotMatch(heading, /Thinking|thinking-activity-indicator/);
  assert.match(html, /thinking-activity" data-status="running"/);
});

test("parallel tools animate their individual rows with generic status and separate counts in the heading", () => {
  const liveSources = [{ ...sources[0], message: { ...sources[0].message, content: [
    ...sources[0].message.content, { type: "toolCall", toolCallId: "b", toolName: "bash", input: { command: "npm test" } },
  ] } }];
  const runningToolIds = new Set(["a", "b"]);
  const turn = buildTaskPhases(liveSources, { running: true, runningToolIds, toolResults: new Map() });
  const html = render(turn, { toolResults: new Map(), runningToolIds, agentPhase: { kind: "running_tools", tools: [{ id: "a", name: "read" }, { id: "b", name: "bash" }] } });
  const heading = html.match(/<button[^>]*class="task-phase-toggle"[\s\S]*?<\/button>/)[0];
  assert.match(heading, /task-phase-status">In progress/);
  assert.match(heading, /task-phase-count">· 2 tool calls/);
  assert.match(heading, /task-phase-count">· 1 thinking blocks/);
  assert.doesNotMatch(heading, /Running read|bash|agent-activity-indicator/);
  assert.equal((html.match(/class="agent-activity-indicator"/g) ?? []).length, 2);
  assert.equal((html.match(/class="tool-activity" data-status="running"/g) ?? []).length, 2);
});

test("a streaming reply completes and collapses the previous process stage without settling the logical run", () => {
  const final = { messageIndex: 3, isStreaming: true, message: { role: "assistant", provider: "test", model: "test", content: [
    { type: "thinking", thinking: "Prepare the final summary." }, { type: "text", text: "The result is ready." },
  ] } };
  const turn = buildTaskPhases([...sources, final], { running: true, toolResults });
  const html = render(turn, { agentPhase: { kind: "waiting_model" } });
  assert.equal(turn.status, "running");
  assert.match(html, /Completed/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /thinking-activity|Prepare the final summary|The result is ready|Waiting for model/);
  assert.equal(turn.answerSource, final);
});

test("settled history does not replay model or tool activity", () => {
  const final = { messageIndex: 3, message: { role: "assistant", provider: "test", model: "test", content: [{ type: "text", text: "Done." }] } };
  const html = render(buildTaskPhases([...sources, final], { running: false, toolResults }), { agentPhase: { kind: "waiting_model" } });
  assert.doesNotMatch(html, /agent-activity-indicator|thinking-activity-indicator|Waiting for model/);
});
