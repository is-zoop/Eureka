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
const { SubagentDelegationCard } = await jiti.import("../../features/subagents/ui/SubagentDelegationCard.tsx");

function renderCard(delegation) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(SubagentDelegationCard, { delegation }),
    ),
  );
}

test("SubagentDelegationCard defaults collapsed, omits subtitle, and shows breathing status dot and live shimmer activity while running", () => {
  const runningHtml = renderCard({
    id: "del-1",
    botId: "bot-1",
    name: "测试bot",
    avatar: { kind: "preset", id: "vermeer" },
    model: { provider: "deepseek", modelId: "deepseek-chat", name: "DeepSeek V4.1 Flash" },
    request: "查一下准交率",
    status: "running",
    text: "",
    activity: { kind: "tool", toolName: "eureka_subagent_knowledge", target: "准交率" },
    revision: 2,
  });

  assert.doesNotMatch(runningHtml, /<details[^>]*\bopen\b/);
  assert.doesNotMatch(runningHtml, />Subagent</);
  assert.match(runningHtml, /class="subagent-reply-avatar subagent-delegation-avatar/);
  assert.match(runningHtml, /class="subagent-delegation-provider-badge"[^>]*data-provider="deepseek"[^>]*aria-label="deepseek · DeepSeek V4\.1 Flash"/);
  assert.match(runningHtml, /subagent-delegation-activity agent-activity-text-shimmer[^>]*>Searching the knowledge base for “准交率”…/);
  assert.match(runningHtml, /class="subagent-delegation-dot" data-status="running"/);
  assert.match(runningHtml, /class="agent-activity-text-shimmer">Running</);

  const streamingTextHtml = renderCard({
    id: "del-1",
    botId: "bot-1",
    name: "测试bot",
    request: "查一下准交率",
    status: "running",
    text: "准交率计算公式如下",
    activity: { kind: "text", text: "准交率计算公式如下" },
    revision: 3,
  });
  assert.match(streamingTextHtml, /subagent-delegation-activity agent-activity-text-shimmer[^>]*>准交率计算公式如下/);

  const completedHtml = renderCard({
    id: "del-1",
    botId: "bot-1",
    name: "测试bot",
    avatar: { kind: "preset", id: "vermeer" },
    request: "查一下准交率并写复盘",
    task: "查询上月供应商准交率",
    status: "completed",
    text: "准交率计算公式如下",
    revision: 4,
  });

  assert.doesNotMatch(completedHtml, /<details[^>]*\bopen\b/);
  assert.doesNotMatch(completedHtml, /subagent-delegation-activity/);
  assert.doesNotMatch(completedHtml, />Subagent</);
  assert.match(completedHtml, /class="subagent-delegation-dot" data-status="completed"/);
  assert.match(completedHtml, />Completed</);
  assert.match(completedHtml, /Assigned task:.*查询上月供应商准交率/);
  assert.match(completedHtml, /准交率计算公式如下/);

  const failedHtml = renderCard({
    id: "del-2",
    botId: "bot-1",
    name: "测试bot",
    request: "查一下",
    status: "failed",
    text: "",
    revision: 1,
  });
  assert.doesNotMatch(failedHtml, /subagent-delegation-provider-badge/);
  assert.match(failedHtml, /class="subagent-delegation-dot" data-status="failed"/);
  assert.match(failedHtml, />Failed</);

  const queuedHtml = renderCard({
    id: "optimistic:1:bot-2",
    botId: "bot-2",
    name: "营销师",
    request: "写文案再写营销方案",
    status: "queued",
    text: "",
    revision: 0,
  });
  assert.match(queuedHtml, /subagent-delegation-activity agent-activity-text-shimmer[^>]*>Waiting for task assignment…/);
  assert.match(queuedHtml, /class="subagent-delegation-dot" data-status="queued"/);
  assert.match(queuedHtml, /class="agent-activity-text-shimmer">Queued</);

  const stoppedHtml = renderCard({
    id: "del-3",
    botId: "bot-1",
    name: "测试bot",
    request: "查一下",
    status: "stopped",
    text: "",
    revision: 1,
  });
  assert.match(stoppedHtml, /class="subagent-delegation-dot" data-status="stopped"/);
  assert.match(stoppedHtml, />Stopped</);
});
