import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SubagentsOverview } = await jiti.import("../../features/subagents/ui/SubagentsOverview.tsx");

function renderOverview(props) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(SubagentsOverview, {
        listFailed: false,
        openingId: null,
        onSelect: () => {},
        onCreate: () => {},
        onRetry: () => {},
        ...props,
      }),
    ),
  );
}

test("SubagentsOverview renders welcoming empty hero when no partners exist", () => {
  const html = renderOverview({ subagents: [] });
  assert.match(html, /Create your first partner/);
  assert.match(html, /Create partner/);
  assert.match(html, /\/icons\/bot-avatars\/01-vermeer-girl\.svg/);
  assert.match(html, /Dedicated persona &amp; model/);
  assert.match(html, /Summon with \/ anywhere/);
});

test("SubagentsOverview renders clickable partner cards with provider badge when partners exist", () => {
  const html = renderOverview({
    subagents: [
      {
        id: "bot-1",
        name: "测试bot",
        description: "负责指标查询和文案生成",
        updatedAt: "2026-12-02T00:00:00Z",
        avatar: { kind: "preset", id: "01-vermeer-girl" },
        model: { provider: "deepseek", modelId: "deepseek-chat" },
      },
    ],
  });
  assert.match(html, /Your partners/);
  assert.match(html, /测试bot/);
  assert.match(html, /负责指标查询和文案生成/);
  assert.match(html, /subagent-delegation-provider-badge[^>]*data-provider="deepseek"/);
  assert.match(html, /Create partner/);
});

test("SubagentsOverview renders opening and retry states cleanly", () => {
  assert.match(renderOverview({ subagents: [], openingId: "bot-1" }), /Opening partner/);
  assert.match(renderOverview({ subagents: null, listFailed: true }), /Try again/);
});
