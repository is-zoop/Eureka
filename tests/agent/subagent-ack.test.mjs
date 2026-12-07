import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  buildSubagentAckContext,
  extractRecentSubagentContext,
  generateSubagentAck,
  resetSubagentAckModelCache,
  sanitizeSubagentAck,
} = await jiti.import("../../features/subagents/server/subagent-ack.ts");

test("extractRecentSubagentContext keeps only recent completed user/assistant text turns", () => {
  const entries = [
    { type: "message", message: { role: "user", content: "第一轮问题" } },
    { type: "message", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", toolCallId: "t1", toolName: "eureka_subagent_knowledge", input: {} }] } },
    { type: "message", message: { role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "huge tool output" }] } },
    { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "thinking", thinking: "secret" }, { type: "text", text: "第一轮回复" }] } },
    { type: "message", message: { role: "user", content: "第二轮问题" } },
    { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "第二轮回复" }] } },
    { type: "message", message: { role: "user", content: "第三轮问题" } },
    { type: "message", message: { role: "assistant", stopReason: "error", content: [{ type: "text", text: "不应包含的错误" }] } },
  ];
  assert.deepEqual(extractRecentSubagentContext(entries, 2), [
    { user: "第二轮问题", assistant: "第二轮回复" },
    { user: "第三轮问题" },
  ]);
});

test("sanitizeSubagentAck cleans formatting, strips quotes, and rejects empty output", () => {
  assert.equal(sanitizeSubagentAck("  「收到，我先帮你查一下质检口径～」\n多余第二行  "), "收到，我先帮你查一下质检口径～");
  assert.equal(sanitizeSubagentAck("- **Sure, let me check that right away.**"), "Sure, let me check that right away.");
  assert.equal(sanitizeSubagentAck("   "), null);
  assert.equal(sanitizeSubagentAck("好"), null);
});

test("generateSubagentAck reuses the current model with reasoning off and degrades silently on failure", async () => {
  const calls = [];
  const model = { provider: "fixture", id: "fixture-model", api: "openai-completions" };
  const profile = { name: "数据小助手", description: "负责分析店铺经营和质检指标" };
  const recentContext = [{ user: "有没有天猫的", assistant: "有天猫数据查询 MCP。" }];
  const runtime = {
    async completeSimple(calledModel, context, options) {
      calls.push({ calledModel, context, options });
      return {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "收到，我先帮你翻一下质检合格率的口径～" }],
      };
    },
  };

  const controller = new AbortController();
  const ack = await generateSubagentAck({
    modelRuntime: runtime,
    model,
    profile,
    prompt: "帮我查一下质检合格率的定义",
    recentContext,
    signal: controller.signal,
  });
  assert.equal(ack, "收到，我先帮你翻一下质检合格率的口径～");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].calledModel, model);
  assert.equal(calls[0].options.reasoning, undefined);
  assert.equal(calls[0].options.maxRetries, 0);
  assert.equal(calls[0].options.cacheRetention, "none");
  assert.match(calls[0].context.messages[0].content, /数据小助手/);
  assert.match(calls[0].context.messages[1].content, /帮我查一下质检合格率的定义/);

  // Context prompt separates recent context from latest message clearly.
  const promptContext = buildSubagentAckContext(profile, "抖音呢", recentContext);
  assert.match(promptContext.messages[1].content, /Recent context[\s\S]*有没有天猫的[\s\S]*User's latest message:\n抖音呢/);

  // Errors and aborts silently degrade to null.
  const failing = {
    async completeSimple() {
      throw new Error("upstream unavailable");
    },
  };
  assert.equal(await generateSubagentAck({
    modelRuntime: failing, model, profile, prompt: "hello", recentContext: [], signal: new AbortController().signal,
  }), null);

  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await generateSubagentAck({
    modelRuntime: runtime, model, profile, prompt: "hello", recentContext: [], signal: aborted.signal,
  }), null);
});

test("generateSubagentAck falls back to lowest reasoning level when a reasoning model refuses off and caches it", async () => {
  resetSubagentAckModelCache();
  const seen = [];
  const model = {
    provider: "workbuddy-global",
    id: "gpt-6.2-sol",
    api: "workbuddy-api",
    reasoning: true,
    thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: "high", off: "off" },
  };
  const profile = { name: "文案搭子", description: "负责商品文案" };
  const runtime = {
    async completeSimple(_calledModel, _context, options) {
      seen.push(options?.reasoning ?? "off");
      if (!options?.reasoning) {
        return { role: "assistant", stopReason: "error", errorMessage: "Connection error.", content: [] };
      }
      return { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "收到，正在为你准备天猫商品文案。" }] };
    },
  };

  const first = await generateSubagentAck({
    modelRuntime: runtime, model, profile, prompt: "那可以帮我生成天猫商品文案吗", recentContext: [], signal: new AbortController().signal,
  });
  assert.equal(first, "收到，正在为你准备天猫商品文案。");
  assert.deepEqual(seen, ["off", "low"]);

  const second = await generateSubagentAck({
    modelRuntime: runtime, model, profile, prompt: "再写个京东版", recentContext: [], signal: new AbortController().signal,
  });
  assert.equal(second, "收到，正在为你准备天猫商品文案。");
  // Cached: skips `off` on the next turn.
  assert.deepEqual(seen, ["off", "low", "low"]);
  resetSubagentAckModelCache();
});
