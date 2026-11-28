import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { MessageView, ProcessBlockView, replaceUserMessageText, formatPlanCompletionMarkers } = await jiti.import("../../features/chat/ui/MessageView.tsx");
const { observeThinkingEvent, rememberThinkingDuration } = await jiti.import("@/features/chat/shared/thinking-timing");
const { observeThinkingPreviewEvent, rememberMessageThinkingPreviews } = await jiti.import("@/features/chat/shared/thinking-preview-cache");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ChatTextRevealContext } = await jiti.import("@/features/chat/client/useTextReveal");
const { ChatTextReveals } = await jiti.import("@/features/chat/shared/stream-reveal");
const { ClarificationGroupCard } = await jiti.import("../../features/chat/ui/ClarificationGroupCard.tsx");
const { clarificationToolResult } = await jiti.import("@/features/chat/shared/clarification-display");

function renderMessage(message, props = {}) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MessageView, { message, ...props }),
    ),
  );
}

test("recording instructions stay out of the chat and execution details", () => {
  const hidden = renderMessage({ role: "custom", customType: "eureka-browser-recording-instructions",
    display: false, content: "Internal recording instructions", timestamp: 1793059200000 });
  assert.doesNotMatch(hidden, /Internal recording instructions|eureka-browser-recording-instructions/);
  const summary = renderMessage({ role: "custom", customType: "eureka-browser-recording",
    display: true, content: "录制完成", timestamp: 1793059200000 });
  assert.match(summary, /录制完成/);
});

test("submitted recording commands retain the composer label and command arguments", () => {
  for (const content of ["/record-replay Open https://example.test and record", [{ type: "text", text: "/record-replay Open https://example.test and record" }]]) {
    const message = renderMessage({ role: "user", content, timestamp: 1793059200000 });
    assert.match(message, /class="composer-command-chip" data-builtin="true"[^>]*>[\s\S]*?<circle[^>]*r="9"[\s\S]*?Browser Record &amp; Replay/);
    assert.doesNotMatch(message, /Remove command/);
    assert.match(message, /Open .*example\.test.* and record/);
    assert.doesNotMatch(message, /\/record-replay/);
  }
  assert.match(renderMessage({ role: "user", content: "/record-replay" }), /Browser Record &amp; Replay/);
});

test("sent built-in and installed slash commands use their composer labels and preserve the prompt", () => {
  const builtIn = renderMessage({ role: "user", content: "/compact Keep these notes" });
  assert.match(builtIn, /class="composer-command-chip" data-builtin="true"[\s\S]*?Compact context[\s\S]*?Keep these notes/);
  const extension = renderMessage({ role: "user", content: "/custom-command With arguments" }, {
    slashCommands: [{ name: "custom-command", source: "extension" }],
  });
  assert.match(extension, /class="composer-command-chip message-resource-tag message-resource-capability"[\s\S]*?>custom-command<\/span>[\s\S]*?With arguments/);
  assert.doesNotMatch(extension, /\/custom-command/);
  assert.doesNotMatch(renderMessage({ role: "user", content: "/usr/local/sdk notes" }), /composer-command-chip/);
});

test("a saved browser recording provides an in-app JSON file trigger", () => {
  const html = renderMessage({ role: "custom", customType: "eureka-browser-recording", display: true,
    details: { recordingId: "00000000-0000-4000-8000-000000000002" },
    content: "API request and response saved.", timestamp: 1793059200000 },
  { sessionId: "00000000-0000-4000-8000-000000000001" });
  assert.match(html, /class="markdown-body recording-receipt py-2"/);
  assert.match(html, /API request and response saved\.<\/p><\/div> <button[^>]*class="inline [^"]*"[^>]*>Recording JSON<\/button>/);
});

test("a replay receipt follows the answer inside the reply, before its copy and time row", () => {
  const timestamp = Date.now();
  const receipt = React.createElement(MessageView, {
    message: { role: "custom", customType: "eureka-browser-recording", display: true, content: "API request and response saved.",
      details: { recordingId: "00000000-0000-4000-8000-000000000002" } },
    sessionId: "00000000-0000-4000-8000-000000000001",
  });
  const html = renderMessage({ role: "assistant", provider: "fixture", model: "Sample model", stopReason: "stop", timestamp,
    content: [{ type: "text", text: "Lookup complete." }] }, { showTimestamp: true, replyAppendix: receipt });
  assert.match(html, /Lookup complete\.<\/p>[\s\S]*?API request and response saved\.<\/p>[\s\S]*?Recording JSON<\/button>[\s\S]*?Copy<\/button>[\s\S]*?margin-left:auto/);
  assert.equal((html.match(/Recording JSON/g) ?? []).length, 1);
});

test("new recording results fade in batches and reopened history renders the same text immediately", () => {
  const recordingId = "01234567-89ab-cdef-0123-456789abcdef";
  const text = [
    "录制完成，共 1 个步骤。",
    "1. 填写 toggle\\_input",
    "| 步骤 | 请求 | 参数 |\n| --- | --- | --- |\n| 1 | GET https://example.test/api/items | page=1 |",
    "录制 JSON 可查看完整参数。",
    "候选请求与导航",
    "| 请求 | 状态码 |\n| --- | --- |\n| GET https://example.test/other | 200 |",
    "API 复查待确认。",
  ].join("\n\n");
  const message = { role: "custom", customType: "eureka-browser-recording", display: true, content: text, details: { recordingId } };
  const live = new ChatTextReveals();
  live.observe("recording:" + recordingId);
  const markup = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ChatTextRevealContext.Provider, { value: live }, React.createElement(MessageView, { message })),
  ));
  assert.ok((markup.match(/class="stream-reveal-batch"/g) ?? []).length > 1);
  assert.equal((markup.match(/<tr class="stream-reveal-batch"/g) ?? []).length, 4);
  const body = markup.replace(/<[^>]+>/g, "");
  assert.match(body, /录制完成，共 1 个步骤。/);
  assert.match(body, /toggle_input/);
  assert.match(body, /API 复查待确认。/);
  assert.match(markup, /href="https:\/\/example\.test\/api\/items"/);
  const history = renderMessage(message);
  assert.doesNotMatch(history, /stream-reveal-batch/);
  assert.equal(history.replace(/<[^>]+>/g, ""), body);
});

test("compaction is a quiet collapsed separator without rendering its Markdown or file details", () => {
  const html = renderMessage({ role: "custom", customType: "compaction", content: "## PRIVATE_SUMMARY\n\nThis summary is deliberately long.\n\n<read-files>\nsecret-path.txt\n</read-files>",
    display: true, details: { tokensBefore: 12000 }, timestamp: 1793059200000 });
  assert.match(html, /compaction-marker/);
  assert.match(html, /Context compacted/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-controls=/);
  assert.doesNotMatch(html, /PRIVATE_SUMMARY|secret-path|markdown-compaction-message|Conversation compacted/);
});

test("read-only historical user messages retain copying without edit or fork controls", () => {
  const html = renderMessage({ role: "user", content: "Archived request", timestamp: 1793059200000 }, { entryId: "archived" });
  assert.match(html, /Archived request/);
  assert.match(html, /Copy/);
  assert.doesNotMatch(html, /Edit from here|New session/);
});

test("clarification answers appear in the tool row and answered groups render no separate card", () => {
  const question = { id: "q", toolCallId: "ask", title: "查询月份", question: "8月指哪个年份？", options: [
    { id: "2026", label: "2026年8月", description: "今年" }, { id: "2025", label: "2025年8月", description: "去年" },
  ], status: "answered", answer: { text: "2026年8月", optionId: "2026", custom: false } };
  const group = { id: "ask", status: "answered", continuation: "completed", source: "general", task: { plugins: [] }, questions: [question] };
  const result = clarificationToolResult(group, { role: "toolResult", toolCallId: "ask", content: [] }, { waiting: "等待回答", skipped: "已跳过", cancelled: "已取消" });
  const html = renderMessage({ role: "assistant", content: [{ type: "toolCall", toolCallId: "ask", toolName: "request_user_input", input: { questions: [question] } }] }, { toolResults: new Map([["ask", result]]) });
  assert.match(html, /查询月份：2026年8月/);
  assert.doesNotMatch(html, /\[object Object\]/);
  const history = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ClarificationGroupCard, { group, history: true })));
  assert.doesNotMatch(history, /8月指哪个年份|2026年8月|plan-question/);
  const pending = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ClarificationGroupCard, { group: { ...group, status: "pending", questions: [{ ...question, status: "pending", answer: undefined }] } })));
  assert.match(pending, /8月指哪个年份/);
});

function renderThinkingRecord(message, blockIndex, props = {}) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ProcessBlockView, {
      reference: { block: message.content[blockIndex], blockIndex,
        source: { message, entryId: "thought-entry", completedAt: props.completedAt, isStreaming: props.isStreaming } },
      sessionId: props.sessionId,
    })));
}

test("reopened thinking uses original entry completion without a navigation tree timestamp", () => {
  const message = { role: "assistant", model: "test", timestamp: 1791875229811,
    generationCompletedAt: 1791875232152, content: [{ type: "thinking", thinking: "", deferred: true,
      preview: "Formulating query for shop and category metrics" }] };
  for (let reopen = 0; reopen < 2; reopen++) {
    const html = renderThinkingRecord(message, 0, { sessionId: "original-completion" });
    assert.match(html, /class="tool-activity-duration"[^>]*>~2s/);
    assert.match(html, /Formulating query for shop and category metrics/);
    assert.doesNotMatch(html, /Time not recorded/);
  }
});

test("thinking records display completed wording and the measured original block duration", () => {
  const message = { role: "assistant", model: "test", timestamp: 123,
    content: [{ type: "text", text: "phase" }, { type: "thinking", thinking: "private detail" }] };
  observeThinkingEvent("render-exact", 123, { type: "thinking_start", contentIndex: 1 }, 1000);
  observeThinkingEvent("render-exact", 123, { type: "thinking_end", contentIndex: 1 }, 6200);
  const html = renderThinkingRecord(message, 1, { sessionId: "render-exact", isStreaming: true });
  assert.match(html, /Thinking complete/);
  assert.match(html, /data-status="completed"/);
  assert.match(html, /class="tool-activity-duration">5s/);
  assert.doesNotMatch(html, /thinking-activity-content|task-phase-message-info/);
});

test("historical thinking duration is approximate and missing timing is explicit", () => {
  const message = { role: "assistant", model: "test", timestamp: 1000,
    content: [{ type: "thinking", thinking: "one" }] };
  const estimated = renderThinkingRecord(message, 0, { completedAt: 4900 });
  assert.match(estimated, /~4s/);
  assert.match(estimated, /class="tool-activity-duration"[^>]*data-slot="tooltip-trigger"/);
  assert.doesNotMatch(estimated, /title=/);
  const multi = renderThinkingRecord({ ...message, content: [...message.content, { type: "thinking", thinking: "two" }] }, 1, { completedAt: 4900 });
  assert.match(multi, /Time not recorded/);
  assert.doesNotMatch(multi, /~4s/);
});

test("remounted deferred thinking retains its summary and completed duration without loading full content", () => {
  const sessionId = "remounted-thought";
  const message = { role: "assistant", model: "test", timestamp: 1500,
    content: [{ type: "thinking", thinking: "**Querying 2025 platform category data**" }] };
  observeThinkingEvent(sessionId, 1500, { type: "thinking_start", contentIndex: 0 }, 1000);
  observeThinkingEvent(sessionId, 1500, { type: "thinking_end", contentIndex: 0 }, 8200);
  const first = renderThinkingRecord(message, 0, { sessionId });
  const remounted = renderThinkingRecord({ ...message, content: [{ type: "thinking", thinking: "", deferred: true,
    preview: "Querying 2025 platform category data" }] }, 0, { sessionId });
  for (const html of [first, remounted]) {
    assert.match(html, /tool-activity-duration">7s/);
    assert.match(html, /tool-activity-preview">Querying 2025 platform category data/);
    assert.match(html, /class="tool-activity-summary"[^>]*data-slot="tooltip-trigger"/);
    assert.doesNotMatch(html, /title=/);
    assert.doesNotMatch(html, /\*\*|Time not recorded|thinking-activity-content/);
  }
  rememberThinkingDuration("estimate-retained:1500:0", 4);
  assert.match(renderThinkingRecord(message, 0, { sessionId: "estimate-retained" }), /~4s/);
});

test("reopening a stage restores streamed summaries when history has no preview or contains an empty preview", () => {
  const sessionId = "fold-without-detail";
  observeThinkingPreviewEvent(sessionId, 2500, { type: "thinking_start", contentIndex: 0 });
  observeThinkingPreviewEvent(sessionId, 2500, { type: "thinking_delta", contentIndex: 0, delta: "**Formulating query for shop and category metrics**" });
  observeThinkingPreviewEvent(sessionId, 2500, { type: "thinking_end", contentIndex: 0, content: "**Formulating query for shop and category metrics**" });
  const message = { role: "assistant", model: "test", timestamp: 2500,
    content: [{ type: "thinking", thinking: "", deferred: true }] };
  const previousFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = () => { fetched = true; throw new Error("Summary must not load full thinking"); };
  try {
    for (const block of [message.content[0], { ...message.content[0], preview: "" }]) {
      const saved = { ...message, content: [block] };
      rememberMessageThinkingPreviews(sessionId, saved, "thought-entry");
      for (let reopen = 0; reopen < 2; reopen++) {
        const html = renderThinkingRecord(saved, 0, { sessionId });
        assert.match(html, /tool-activity-preview">Formulating query for shop and category metrics/);
        assert.match(html, /class="tool-activity-summary"[^>]*data-slot="tooltip-trigger"/);
        assert.doesNotMatch(html, /thinking-activity-content|\*\*/);
      }
    }
    assert.equal(fetched, false);
  } finally { globalThis.fetch = previousFetch; }
});

const COMPLETE_SKILL_EXPANSION = `<skill name="review" location="/skills/review/SKILL.md">
References are relative to /skills/review.

Review the supplied files.
</skill>

src/main.ts`;

function renderTool(toolName, input, { result = true, isError = false, isStreaming = false, runningToolIds } = {}) {
  const toolCallId = "test-tool";
  return renderMessage({
    role: "assistant", provider: "test", model: "test", timestamp: 1000,
    content: [{ type: "toolCall", toolCallId, toolName, input }],
  }, {
    isStreaming,
    runningToolIds,
    toolResults: result ? new Map([[toolCallId, {
      role: "toolResult", toolCallId, content: [{ type: "text", text: "Detailed output stays collapsed" }], isError, timestamp: 2000,
    }]]) : new Map(),
  });
}

test("completed read, edit, and write tools render file icons in their basename chips", () => {
  for (const [tool, input, label] of [
    ["read", { path: "C:\\work\\deployment.md" }, "Read file"],
    ["edit", { path: "/work/deployment.md", oldText: "old", newText: "new" }, "Edit file"],
    ["write", { file_path: "/work/deployment.md", content: "hello" }, "Write file"],
  ]) {
    const html = renderTool(tool, input);
    assert.match(html, /class="tool-activity" data-status="completed"/);
    assert.match(html, /class="tool-activity-filename">deployment\.md<\/span>/);
    const fileIcon = /class="tool-activity-file"><span aria-hidden="true" class="material-file-icon"[^>]*><\/span>/;
    assert.match(html, fileIcon);
    assert.match(html, new RegExp(label));
    assert.match(html, /class="tool-activity-summary"[^>]*data-slot="tooltip-trigger"/);
    assert.doesNotMatch(html, /title=/);
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /class="tool-activity-duration">1s/);
    assert.doesNotMatch(html, /Detailed output stays collapsed|tool-activity-details|rgba\(34,197,94/);
  }
});

test("terminal and MCP summaries preserve their command or tool identity", () => {
  const command = "python -c 'print(1)' " + "argument ".repeat(30);
  const terminal = renderTool("bash", { command });
  assert.match(terminal, /Terminal command/);
  assert.ok(terminal.includes("argument ".repeat(30)));
  assert.match(terminal, /class="tool-activity-preview"/);
  const mcp = renderTool("plugin_site.prepare_site", { slug: "my-site" });
  assert.match(mcp, /Use tool/);
  assert.match(mcp, /plugin_site\.prepare_site · my-site/);
});

test("running, failed, and missing-result calls have distinct accessible statuses", () => {
  const running = renderTool("bash", { command: "npm test" }, { result: false, isStreaming: true });
  assert.match(running, /data-status="running"/);
  assert.match(running, /Running: /);
  const failed = renderTool("bash", { command: "npm test" }, { isError: true });
  assert.match(failed, /data-status="error"/);
  assert.match(failed, /Failed: /);
  const missing = renderTool("read", { path: "README.md" }, { result: false });
  assert.match(missing, /data-status="unknown"/);
  assert.match(missing, /No result yet: /);
  assert.doesNotMatch(missing, /data-status="completed"/);
});

test("failed automation writes show the schema error instead of the files object's generic string", () => {
  const error = "应用包无效：ai/rules.json → rules.clothing：缺少 classifier 对象";
  const html = renderMessage({ role: "assistant", provider: "test", model: "test", content: [{ type: "toolCall", toolCallId: "author-write", toolName: "eureka_app_write", input: { files: { "ai/rules.json": "unexpanded private source" } } }] }, {
    toolResults: new Map([["author-write", { role: "toolResult", toolCallId: "author-write", isError: true, content: [{ type: "text", text: error }] }]]),
  });
  assert.match(html, /data-status="error"/);
  assert.match(html, /ai\/rules\.json/);
  assert.match(html, /rules\.clothing/);
  assert.match(html, /缺少 classifier 对象/);
  assert.doesNotMatch(html, /\[object Object\]|unexpanded private source/);
});

test("execution events keep committed tool calls running after model streaming ends", () => {
  const running = renderTool("read", { path: "README.md" }, { result: false, runningToolIds: new Set(["test-tool"]) });
  assert.match(running, /data-status="running"/);
  const unrelated = renderTool("read", { path: "README.md" }, { result: false, runningToolIds: new Set(["other-tool"]) });
  assert.match(unrelated, /data-status="unknown"/);
  const completed = renderTool("read", { path: "README.md" }, { runningToolIds: new Set(["test-tool"]) });
  assert.match(completed, /data-status="completed"/);
});

test("user-run terminal commands use the same compact rows and statuses", () => {
  const completed = renderMessage({ role: "bashExecution", command: "pwd", output: "/work", exitCode: 0 });
  assert.match(completed, /data-status="completed"/);
  assert.match(completed, /Terminal command/);
  const running = renderMessage({ role: "bashExecution", command: "pwd", output: "" });
  assert.match(running, /data-status="running"/);
});

test("renders a provider error when the assistant message has no content", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [],
    stopReason: "error",
    errorMessage: "OpenAI API error (403): <html>request forbidden</html>",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /Error: OpenAI API error \(403\)/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
});

test("renders partial assistant content before the provider error", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Partial response" }],
    stopReason: "error",
    errorMessage: "Connection closed",
  });

  assert.match(html, /Partial response/);
  assert.match(html, /Error: Connection closed/);
});

test("renders plan completion markers as checked numbered tasks without altering stored protocol text", () => {
  const source = "Completed work:\n- [DONE:1] Update the component\n- [DONE:12] Verify the result";
  const display = formatPlanCompletionMarkers(source);

  assert.equal(source.includes("[DONE:1]"), true);
  assert.equal(display, "Completed work:\n- [x] 1. Update the component\n- [x] 12. Verify the result");

  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: source }],
  });
  assert.match(html, /type="checkbox"[^>]*checked/);
  assert.match(html, /1\. Update the component/);
  assert.doesNotMatch(html, /\[DONE:1\]|<del>/);
});

test("renders a complete SDK skill expansion as a compact command", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION,
  });

  assert.match(html, /\/skill:review/);
  assert.match(html, /src\/main\.ts/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /Review the supplied files/);
});

test("plugin and Windows file references share a bold resource row above the original request", async () => {
  const { selectionEnvelope } = await jiti.import("@/features/extensions/shared/plugin-selection");
  const text = '@"C:/Users/Test/新建 XLSX 工作表 (2).xlsx" 使用这个表格查询销售';
  const message = { role: "user", content: selectionEnvelope(text, [{ source: "https://haze.example", capabilityId: "42", digest: "a", name: "千牛商品查询" }]) };
  const html = renderMessage(message);
  assert.match(html, /message-resource-tags/); assert.match(html, /message-resource-capability/);
  assert.match(html, /src="\/api\/organization-extensions\/42\/icon\?source=https%3A%2F%2Fhaze.example"/);
  assert.match(html, /新建 XLSX 工作表 \(2\).xlsx<\/span>/);
  assert.match(html, /使用这个表格查询销售/);
  assert.doesNotMatch(html, /@&quot;C:|eureka-selected-plugins/);
  assert.equal(message.content, selectionEnvelope(text, [{ source: "https://haze.example", capabilityId: "42", digest: "a", name: "千牛商品查询" }]));
});

test("file references preceding a skill remain visible as chips and do not leak skill instructions", () => {
  const html = renderMessage({ role: "user", content: '@"C:/work/sheet.xlsx" ' + COMPLETE_SKILL_EXPANSION });
  assert.match(html, /sheet.xlsx<\/span>/); assert.match(html, /aria-label="\/skill:review"/);
  assert.match(html, />review<\/span>/); assert.doesNotMatch(html, /Review the supplied files/);
});

test("does not collapse incomplete skill-looking user text", () => {
  const html = renderMessage({
    role: "user",
    content: '<skill name="review" location="/skills/review/SKILL.md">\nordinary user text',
  });

  assert.match(html, /ordinary user text/);
  assert.doesNotMatch(html, /aria-expanded/);
});

test("keeps attached images when restoring a compact command for editing", () => {
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "QUJDRA==" },
  };
  const restored = replaceUserMessageText({
    role: "user",
    content: [{ type: "text", text: COMPLETE_SKILL_EXPANSION }, image],
  }, "/skill:review src/main.ts");

  assert.deepEqual(restored.content, [
    { type: "text", text: "/skill:review src/main.ts" },
    image,
  ]);
});

test("renders user-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "user",
    content: [
      { type: "text", text: "inspect this" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});

test("renders custom-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "custom",
    customType: "extension",
    content: [{ type: "image", data: "YWJj", mimeType: "image/png" }],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});
