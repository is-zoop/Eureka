import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".module.css")) return { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) });", shortCircuit: true };
    return nextLoad(url, context);
  },
});
after(() => cssHook.deregister());

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { ChatInput, ModelErrorBanner, ModelScopeWarningBanner, canRestoreUserMessage, filterModelOptions, getUpwardMenuMaxHeight, getUserMessageText, getUserMessageDraftImages } = await jiti.import("../../features/chat/ui/ChatInput.tsx");
const { clearDraft, getDraft, mergeRestoredSubmissionDraft, mergeRestoredSubmissionText, rekeyDraft, setDraft } = await jiti.import("@/features/chat/shared/draft-store");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("upstream model errors no longer reserve inline layout space", () => {
  const html = renderToStaticMarkup(
    React.createElement(ModelErrorBanner, {
      error: "Invalid models.json schema:\nproviders.custom.models.0.id must not be empty",
    }),
  );

  assert.equal(html, "");
});

test("does not render an empty model error", () => {
  assert.equal(renderToStaticMarkup(React.createElement(ModelErrorBanner, { error: null })), "");
});

test("model scope warnings no longer render an inline banner", () => {
  const html = renderToStaticMarkup(
    React.createElement(ModelScopeWarningBanner, {
      warnings: ['No models match pattern "ghost-gateway/*"'],
    }),
  );

  assert.equal(html, "");
  assert.equal(renderToStaticMarkup(React.createElement(ModelScopeWarningBanner, { warnings: [] })), "");
});

test("keeps the model selector visible when a model error leaves no options", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        modelError: "Invalid models.json schema",
        modelList: [],
        modelNames: {},
      }),
    ),
  );

  assert.match(html, />No models</);
  // Tooltip help is portaled; server markup contains the trigger and visible state.
  assert.match(html, /data-base-ui-tooltip-trigger=""/);
});

test("shows a cold model-list loader and keeps a cached default usable during refresh", () => {
  const render = (props) => renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(ChatInput, { onSend() {}, onAbort() {}, onModelChange() {}, isStreaming: false, ...props }),
  ));
  const cold = render({ modelsLoading: true, isAutoModelSelection: true });
  assert.match(cold, /<button(?=[^>]*disabled="")(?=[^>]*aria-busy="true")[^>]*aria-label="Loading models…"/);
  assert.match(cold, />Loading models…<\/span>/);

  const warm = render({
    modelsLoading: true,
    isAutoModelSelection: true,
    model: { provider: "test", modelId: "cached" },
    modelList: [{ provider: "test", id: "cached", name: "Cached default" }],
  });
  assert.match(warm, /<button(?![^>]*disabled)(?![^>]*aria-busy)[^>]*aria-label="[^"]*Cached default"/);
  assert.doesNotMatch(warm, />Loading models…<\/span>/);
  assert.match(render({ modelsLoading: false, isAutoModelSelection: true }), />No models<\/span>/);
});

test("keeps tool permissions and manual compaction out of the bottom toolbar", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onToolPresetChange() {},
        onCompact() {},
        isStreaming: false,
        toolPreset: "read-only",
      }),
    ),
  );

  assert.doesNotMatch(html, /aria-label="Change tool preset"/);
  assert.doesNotMatch(html, /aria-label="Compact context"/);
  assert.doesNotMatch(html, />Read-only<\/span>/);
  assert.match(html, /aria-label="Add files or commands"/);
});

test("shows and locks the optimistic model while a switch is pending", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        model: { provider: "deepseek", modelId: "deepseek-v4-flash" },
        modelList: [{ provider: "deepseek", id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
        modelSwitching: true,
      }),
    ),
  );

  assert.match(html, /data-base-ui-tooltip-trigger=""/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /disabled=""/);
  assert.match(html, />DeepSeek V4 Flash</);
  assert.match(html, /motion-safe:animate-spin/);
});

test("filters model options by name and id", () => {
  const options = [
    { provider: "ollama", modelId: "qwen3:latest", name: "Qwen 3" },
    { provider: "anthropic", modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    { provider: "openai", modelId: "gpt-5.4", name: "GPT-5.4" },
  ];

  assert.deepEqual(filterModelOptions(options, "QWEN"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "claude-sonnet"), [options[1]]);
  assert.equal(filterModelOptions(options, "OpenAI").length, 0);
  assert.equal(filterModelOptions(options, "anthropic/claude").length, 0);
  assert.equal(filterModelOptions(options, "missing").length, 0);
  assert.equal(filterModelOptions(options, "  "), options);
});

test("caps an upward menu to the visible space above its anchor", () => {
  assert.equal(getUpwardMenuMaxHeight(343, 36), 299);
  assert.equal(getUpwardMenuMaxHeight(40, 36), 0);
});

test("restores text and base64 images when editing a user message", () => {
  const message = {
    role: "user",
    content: [
      { type: "text", text: "Review this image @src/example.ts " },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
    ],
  };

  assert.equal(getUserMessageText(message), "Review this image @src/example.ts ");
  assert.deepEqual(getUserMessageDraftImages(message), [
    { data: "AQID", mimeType: "image/png" },
  ]);
});

test("restores legacy flat image entries when editing a user message", () => {
  const message = {
    role: "user",
    content: [
      { type: "image", data: "AQID", mimeType: "image/jpeg" },
    ],
  };

  assert.deepEqual(getUserMessageDraftImages(message), [
    { data: "AQID", mimeType: "image/jpeg" },
  ]);
});

test("does not restore a historical message over a pending image attachment", () => {
  assert.equal(canRestoreUserMessage("", 0, 0), true);
  assert.equal(canRestoreUserMessage("", 1, 0), false);
  assert.equal(canRestoreUserMessage("", 0, 1), false);
  assert.equal(canRestoreUserMessage("draft", 0, 0), false);
});

test("restores a cleared submission using the queued React state", () => {
  let value = "failed submission";
  const updates = [
    () => "",
    (current) => mergeRestoredSubmissionText("failed submission", current),
  ];

  for (const update of updates) value = update(value);

  assert.equal(value, "failed submission");
  assert.equal(
    mergeRestoredSubmissionText("failed submission", "new draft"),
    "failed submission\n\nnew draft",
  );
  assert.equal(
    mergeRestoredSubmissionText("failed submission", "failed submission"),
    "failed submission\n\nfailed submission",
  );
});

test("keeps a failed first submission recoverable across a composer remount", () => {
  const image = { data: "AQID", mimeType: "image/png" };
  const restored = mergeRestoredSubmissionDraft(
    "failed submission",
    [image],
    "",
    [],
  );

  assert.deepEqual(restored, {
    value: "failed submission",
    images: [image],
  });
  assert.deepEqual(
    mergeRestoredSubmissionDraft("failed submission", [image], "new draft", []),
    {
      value: "failed submission\n\nnew draft",
      images: [image],
    },
  );
});

test("preserves duplicate image attachments when restoring a submission", () => {
  const image = { data: "AQID", mimeType: "image/png" };
  const restored = mergeRestoredSubmissionDraft("", [image, image], "", [image]);

  assert.deepEqual(restored.images, [image, image, image]);
});

test("moves a provisional new-session draft to the real session key", () => {
  const provisionalKey = "new:/tmp/rekey-test";
  const sessionKey = "session-rekey-test";
  clearDraft(provisionalKey);
  clearDraft(sessionKey);
  setDraft(provisionalKey, { value: "queued while preflight ran", images: [] });

  assert.deepEqual(rekeyDraft(provisionalKey, sessionKey), {
    value: "queued while preflight ran",
    images: [],
  });
  assert.equal(getDraft(provisionalKey), null);
  assert.deepEqual(getDraft(sessionKey), {
    value: "queued while preflight ran",
    images: [],
  });

  clearDraft(sessionKey);
});

test("rekey keeps a synchronously restored draft when React state is still empty", () => {
  const provisionalKey = "new:/tmp/rekey-race";
  const sessionKey = "session-rekey-race";
  clearDraft(provisionalKey);
  clearDraft(sessionKey);
  setDraft(provisionalKey, { value: "restored before state flush", images: [] });

  assert.deepEqual(
    rekeyDraft(provisionalKey, sessionKey, { value: "", images: [] }),
    { value: "restored before state flush", images: [] },
  );
  assert.equal(getDraft(provisionalKey), null);
  assert.deepEqual(getDraft(sessionKey), {
    value: "restored before state flush",
    images: [],
  });

  clearDraft(sessionKey);
});

test("compact errors leave the composer available without inserting an inline alert", () => {
  const error = "Compaction failed: OpenAI API error (403): <html>request forbidden</html>";
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onCompact() {},
        isStreaming: false,
        compactError: error,
      }),
    ),
  );

  assert.doesNotMatch(html, /role="alert"/);
  assert.doesNotMatch(html, /Compaction failed: OpenAI API error/);
  assert.match(html, /<textarea/);
});

test("selected built-in commands have a removable row above the message text", () => {
  const draftKey = "built-in-command-row";
  setDraft(draftKey, { value: "/compact 保留待办\n继续处理", images: [] });
  try {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(ChatInput, { onSend() {}, onAbort() {}, isStreaming: false, draftKey }),
    ));
    const commandRow = html.match(/<div class="composer-command-row[^"]*"[^>]*>.*?<\/div>/s)?.[0];
    assert.match(commandRow, /class="composer-command-chip[^"]*"/);
    assert.match(commandRow, /aria-label="Remove command Compact context"/);
    assert.match(commandRow, />Compact context<\/span>/);
    const textarea = html.match(/<textarea[^>]*>保留待办\n继续处理<\/textarea>/)?.[0];
    assert.ok(textarea);
    assert.doesNotMatch(textarea, /text-indent:/);
    assert.ok(html.indexOf(commandRow) + commandRow.length <= html.indexOf(textarea));
  } finally {
    clearDraft(draftKey);
  }
});

test("the subagent composer places its add button and original send action around the named input", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ChatInput, { onSend() {}, onAbort() {}, isStreaming: false, subagentChat: true, subagentName: "Duck" }),
  ));
  const composer = html.slice(html.indexOf('data-subagent-composer="true"'));
  assert.match(composer, /class="composer-add-button [^"]*"[^>]*data-subagent="true"[\s\S]*?<textarea[^>]*placeholder="Message Duck"[\s\S]*?data-composer-actions="true"[\s\S]*?class="eureka-composer-action"[^>]*>.*?Send/s);
  assert.equal((composer.match(/class="composer-add-button /g) ?? []).length, 1);
  assert.doesNotMatch(composer, /microphone|voice input/i);
});

test("text uses the full composer width during both idle and streaming runs", () => {
  const draftKey = "composer-width-regression";
  setDraft(draftKey, { value: "筛选条件固定显示两个条件，多的条件使用滚动条滚动展示", images: [] });
  try {
    for (const isStreaming of [false, true]) {
      const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
        React.createElement(ChatInput, { onSend() {}, onAbort() {}, onSteer() {}, isStreaming, draftKey }),
      ));
      const textarea = html.match(/<textarea[^>]*>/)?.[0];
      assert.match(textarea, /width:100%/);
      assert.match(textarea, /padding-right:0(?:;|")/);
      assert.match(html, /筛选条件固定显示两个条件，多的条件使用滚动条滚动展示<\/textarea>/);
    }
  } finally {
    clearDraft(draftKey);
  }
});

test("a running shell with a draft keeps the stop action instead of staging an undeliverable message", () => {
  const draftKey = "composer-shell-regression";
  setDraft(draftKey, { value: "send after the shell finishes", images: [] });
  try {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(ChatInput, { onSend() {}, onAbort() {}, isStreaming: true, draftKey }),
    ));
    assert.match(html, /aria-label="Stop agent"/);
    assert.doesNotMatch(html, /aria-label="Send"/);
    assert.match(html, /send after the shell finishes<\/textarea>/);
  } finally {
    clearDraft(draftKey);
  }
});
