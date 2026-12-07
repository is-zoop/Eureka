"use client";

import type { ReactNode } from "react";
import { MarkdownBody } from "@/components/content/MarkdownBody";
import { SubagentReplyAvatar } from "@/features/subagents/ui/SubagentReplyAvatar";
import type { SubagentAvatar } from "@/features/subagents/shared/subagent-avatar";
import type { SubagentGreeting } from "@/features/subagents/shared/subagent-greeting";
import type { TaskBlockReference, TaskTurnView } from "@/features/chat/shared/task-phases";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";

export function SubagentReply({ id, avatar, running, blink = false, waitingForInput, children }: {
  id: string;
  avatar?: SubagentAvatar;
  running: boolean;
  blink?: boolean;
  waitingForInput?: boolean;
  children?: ReactNode;
}) {
  return <div className="subagent-reply">
    <SubagentReplyAvatar id={id} avatar={avatar} running={running && !waitingForInput} blink={blink} />
    <div className="subagent-reply-body">{children}</div>
  </div>;
}

export function SubagentGreetingBubble({
  id,
  avatar,
  loading,
  greeting,
  blink = false,
}: {
  id: string;
  avatar?: SubagentAvatar;
  loading: boolean;
  greeting: SubagentGreeting | null;
  blink?: boolean;
}) {
  const { t } = useI18n();
  if (!loading && !greeting) return null;
  return (
    <SubagentReply id={id} avatar={avatar} running={loading} blink={!loading && blink}>
      {loading ? (
        <div className="subagent-reply-bubble subagent-progress" role="status">
          <span className="agent-activity-text-shimmer">{t("subagents.greetingLoading")}</span>
        </div>
      ) : greeting ? (
        <div className="subagent-reply-bubble subagent-greeting-bubble">
          <MarkdownBody remote>{greeting.greeting}</MarkdownBody>
        </div>
      ) : null}
    </SubagentReply>
  );
}

function excerpt(text: string, limit: number) {
  const characters = Array.from(text.replace(/\s+/g, " ").trim());
  return characters.length > limit ? characters.slice(0, limit).join("") + "…" : characters.join("");
}

function isConnectorLookup(text = "") {
  return /\bMCP\b|连接器|\bconnectors?\b/i.test(text)
    && /哪些|列出|列表|分别|有没有|市场|查到|搜索|可用|\b(?:list|which|what|search|available|marketplace|found)\b/i.test(text);
}

function isKnowledgeLookup(text = "") {
  return /知识库|参考资料|上传的?(?:文件|文档)|\bknowledge(?:\s+base)?\b/i.test(text);
}

function isSkillLookup(text = "") {
  return /(?:技能|\bskills?\b)/i.test(text)
    && /哪些|列出|列表|分别|有没有|可用|使用|调用|读取|加载|启用|\b(?:list|which|what|available|use|read|load|enabled)\b/i.test(text);
}

function isContinueRequest(text = "") {
  return /^(?:继续(?:吧|一下)?|接着(?:说|来|做|处理)?|往下(?:说|看)?|continue|go on|keep going)[。.!！]?$/i.test(text);
}

function isShortFollowUp(text = "") {
  return /^(?:还有(?:吗|哪些|别的吗)?|详细(?:说说|讲讲|介绍一下)?|展开(?:说说|讲讲)?|再具体(?:一点|点)?|举个例子|为什么|为啥|怎么说|然后呢|接下来呢|具体呢|原因呢|举例说明|anything else|more details?|explain more|elaborate|why|how so|and then)[？?。.!！]?$/i.test(text);
}

function followUpSubject(request: string) {
  const chinese = request.match(/^(?:那\s*)?([\p{L}\p{N}][\p{L}\p{N}·-]{1,7})\s*呢[？?。]?$/u)?.[1];
  const english = request.match(/^(?:what|how)\s+about\s+([a-z\d][a-z\d.-]{1,23})\??$/i)?.[1];
  const subject = chinese ?? english;
  if (!subject || /^(?:[这那](?:个|些|件事|边)|[它他她](?:们)?|其他|其它|剩下的|更多|还有|然后|接下来|具体|原因|this|that|it|them|now|here|others?)$/i.test(subject)) return;
  if (chinese && /^[你我]|什么|怎么|如何|为什么|为啥|哪个|哪款|有没有|是不是|能不能|可以吗|是谁/.test(chinese)) return;
  return subject;
}

function asksAboutCurrentModel(request: string) {
  return /(?:什么|啥|哪个|哪款)模型|模型(?:的名字)?(?:是|叫)(?:什么|啥)|\b(?:what|which)\s+model\b/i.test(request);
}

function describeToolCall(
  block: ToolCallContent,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const input = block.input ?? {};
  if (block.toolName === "eureka_subagent_knowledge") {
    const query = typeof input.query === "string" ? excerpt(input.query, 40) : "";
    return query ? t("subagents.progressToolKnowledgeQuery", { query }) : t("subagents.progressToolKnowledge");
  }
  if (block.toolName === "eureka_subagent_skill") {
    const name = typeof input.name === "string" ? excerpt(input.name, 40) : "";
    return input.action === "read" && name
      ? t("subagents.progressToolSkillRead", { name })
      : t("subagents.progressToolSkillList");
  }
  if (block.toolName === "eureka_subagent_mcp") {
    const action = typeof input.action === "string" ? input.action : "";
    if (action === "connectors" || action === "list") return t("subagents.progressToolMcpList");
    if (action === "tools" || action === "schema") return t("subagents.progressToolMcpTools");
    return t("subagents.progressToolMcpCall");
  }
  if (block.toolName === "eureka_subagent_script") {
    return input.action === "list" ? t("subagents.progressToolScriptList") : t("subagents.progressToolScriptRun");
  }
  return t("subagents.progressToolGeneric");
}

function resolveLiveActivity(
  turn: TaskTurnView,
  runningToolIds: ReadonlySet<string> | undefined,
  toolResults: ReadonlyMap<string, ToolResultMessage> | undefined,
  t: (key: string, params?: Record<string, string | number>) => string,
): { text: string; kind: "progress" | "thinking" } | undefined {
  const latestPhase = turn.phases.at(-1);
  if (!latestPhase) return undefined;

  const toolRefs = latestPhase.items.filter(
    (ref): ref is TaskBlockReference & { block: ToolCallContent } => ref.block.type === "toolCall",
  );
  const activeTool = toolRefs.findLast(
    ref => runningToolIds?.has(ref.block.toolCallId) || (toolResults && !toolResults.has(ref.block.toolCallId)),
  ) ?? (toolResults === undefined && !runningToolIds?.size ? toolRefs.at(-1) : undefined);

  const latestUpdate = latestPhase.summary.findLast(
    (ref): ref is TaskBlockReference & { block: { type: "text"; text: string } } =>
      ref.block.type === "text" && Boolean(ref.block.text.trim()),
  );

  if (activeTool) {
    if (latestUpdate && latestUpdate.source.messageIndex === activeTool.source.messageIndex) {
      return { text: excerpt(latestUpdate.block.text, 160), kind: "progress" };
    }
    return { text: describeToolCall(activeTool.block, t), kind: "progress" };
  }
  if (latestUpdate) return { text: excerpt(latestUpdate.block.text, 160), kind: "progress" };
  if (toolRefs.length > 0 || turn.phases.some(phase => phase.toolCallCount > 0)) {
    return { text: t("subagents.progressSynthesizing"), kind: "progress" };
  }
  if (latestPhase.thinkingCount > 0 || turn.phases.some(phase => phase.thinkingCount > 0)) {
    return { text: t("subagents.progressThinking"), kind: "thinking" };
  }
  return undefined;
}

export function SubagentReplyPending({ request, previousTurn, turn, runningToolIds, toolResults, ack, waitingForInput }: {
  request?: string | null;
  previousTurn?: { request: string | null; reply: string | null };
  turn: TaskTurnView;
  runningToolIds?: ReadonlySet<string>;
  toolResults?: ReadonlyMap<string, ToolResultMessage>;
  ack?: string | null;
  waitingForInput?: boolean;
}) {
  const { t } = useI18n();
  const prompt = request?.trim() ?? "";
  const hasContext = Boolean(previousTurn?.request?.trim() || previousTurn?.reply?.trim());
  const subject = followUpSubject(prompt);
  const liveActivity = waitingForInput ? undefined : resolveLiveActivity(turn, runningToolIds, toolResults, t);
  const liveAck = ack?.trim() || undefined;

  let status: string;
  if (waitingForInput) status = t("taskPhase.waiting_input");
  else if (liveActivity?.kind === "progress") status = liveActivity.text;
  else if (liveAck) status = liveAck;
  else if (liveActivity?.kind === "thinking") status = liveActivity.text;
  else if (asksAboutCurrentModel(prompt)) status = t("subagents.progressCurrentModel");
  else if (isConnectorLookup(prompt)) status = t("subagents.progressConnectors");
  else if (isKnowledgeLookup(prompt)) status = t("subagents.progressKnowledge");
  else if (isSkillLookup(prompt)) status = t("subagents.progressSkills");
  else if (isContinueRequest(prompt)) status = t("subagents.progressContinue");
  else if (subject) status = t("subagents.progressSubjectFollowUp", { subject });
  else if (hasContext && isShortFollowUp(prompt)) status = t("subagents.progressFollowUp");
  else status = t("subagents.progressDefault");

  return <div className="subagent-reply-bubble subagent-progress" role="status">
    <span className={waitingForInput ? undefined : "agent-activity-text-shimmer"}>{status}</span>
  </div>;
}
