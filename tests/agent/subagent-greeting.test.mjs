import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const {
  buildSubagentGreetingContext,
  computeGreetingSourceHash,
  generateSubagentGreetingWithModel,
  parseSubagentGreetingResponse,
} = await jiti.import("../../features/subagents/server/subagent-greeting.ts");
const { buildFallbackSubagentGreeting } = await jiti.import("../../features/subagents/shared/subagent-greeting.ts");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SubagentGreetingBubble } = await jiti.import("../../features/chat/ui/SubagentReply.tsx");

const profile = {
  name: "dumi",
  description: "电商爆款文案与卖点提炼专家",
  systemPrompt: "你是一位干练的资深电商文案策划，擅长提炼产品卖点并输出多平台种草文案。",
  skills: [{ id: "copy", name: "copywriting" }],
};

test("parseSubagentGreetingResponse parses plain text and legacy JSON cleanly", () => {
  const direct = parseSubagentGreetingResponse("嗨，我是 dumi，专门帮你打磨高转化的电商文案！把商品卖点丢给我就行。");
  assert.equal(direct, "嗨，我是 dumi，专门帮你打磨高转化的电商文案！把商品卖点丢给我就行。");

  const fenced = parseSubagentGreetingResponse("```json\n{\"greeting\":\"你好，我是 dumi，随时可以开写。\"}\n```");
  assert.equal(fenced, "你好，我是 dumi，随时可以开写。");

  assert.equal(parseSubagentGreetingResponse("   "), null);
});

test("buildSubagentGreetingContext includes role, prompt, skills, and knowledge filenames", () => {
  const context = buildSubagentGreetingContext(profile, ["brand-tone.md"], "zh-CN");
  const userMessage = String(context.messages[1].content);
  assert.match(userMessage, /Name: dumi/);
  assert.match(userMessage, /电商爆款文案与卖点提炼专家/);
  assert.match(userMessage, /资深电商文案策划/);
  assert.match(userMessage, /copywriting/);
  assert.match(userMessage, /brand-tone\.md/);

  const hashA = computeGreetingSourceHash(profile, ["brand-tone.md"], "zh-CN");
  const hashB = computeGreetingSourceHash({ ...profile, description: "营销策略专家" }, ["brand-tone.md"], "zh-CN");
  assert.notEqual(hashA, hashB);
});

test("generateSubagentGreetingWithModel keeps reasoning off and only falls back to lowest reasoning on explicit rejection", async () => {
  const calls = [];
  const model = { provider: "openai-codex", id: "gpt-5.4-greeting-test", reasoning: true };
  const result = await generateSubagentGreetingWithModel({
    modelRuntime: {
      async completeSimple(_model, _context, options) {
        calls.push(options?.reasoning ?? "off");
        if (!options?.reasoning) {
          return { stopReason: "error", content: [] };
        }
        return {
          stopReason: "stop",
          content: [{
            type: "text",
            text: "你好，我是 dumi，擅长把产品卖点变成好读又有转化力的文案。直接把商品信息发给我吧！",
          }],
        };
      },
    },
    model,
    profile,
    knowledgeNames: [],
    locale: "zh-CN",
    sourceHash: "abc123",
  });

  assert.deepEqual(calls, ["off", "low"]);
  assert.equal(result?.generated, true);
  assert.match(result?.greeting ?? "", /dumi/);
});

test("buildFallbackSubagentGreeting and SubagentGreetingBubble render clean greeting bubble without starter pills", () => {
  const fallbackZh = buildFallbackSubagentGreeting(profile, "zh-CN", "h1");
  assert.match(fallbackZh.greeting, /dumi/);
  assert.match(fallbackZh.greeting, /电商爆款文案与卖点提炼专家/);
  assert.equal(fallbackZh.generated, false);

  const loadingHtml = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(SubagentGreetingBubble, {
        id: "bot-1",
        loading: true,
        greeting: null,
        blink: true,
      }),
    ),
  );
  assert.match(loadingHtml, /Preparing greeting/);
  assert.match(loadingHtml, /agent-activity-text-shimmer/);

  const readyHtml = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(SubagentGreetingBubble, {
        id: "bot-1",
        loading: false,
        greeting: fallbackZh,
        blink: true,
      }),
    ),
  );
  assert.match(readyHtml, /subagent-greeting-bubble/);
  assert.doesNotMatch(readyHtml, /subagent-greeting-starters/);
});
