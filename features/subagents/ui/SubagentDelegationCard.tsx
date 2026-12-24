"use client";

import { ChevronDownIcon } from "lucide-react";
import { MarkdownBody } from "@/components/content/MarkdownBody";
import { ProviderIcon } from "@/components/ProviderIcon";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { useI18n } from "@/hooks/useI18n";
import type { SubagentDelegationActivity, SubagentDelegationCard as Delegation } from "../shared/subagent-delegation";
import { SubagentReplyAvatar } from "./SubagentReplyAvatar";

function describeDelegationActivity(
  activity: SubagentDelegationActivity | undefined,
  text: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (activity) {
    if (activity.kind === "thinking") return t("subagents.progressThinking");
    if (activity.kind === "synthesizing") return t("subagents.progressSynthesizing");
    if (activity.kind === "text") return activity.text;
    if (activity.kind === "tool") {
      if (activity.toolName === "eureka_subagent_knowledge") {
        return activity.target
          ? t("subagents.progressToolKnowledgeQuery", { query: activity.target })
          : t("subagents.progressToolKnowledge");
      }
      if (activity.toolName === "eureka_subagent_skill") {
        return activity.action === "read" && activity.target
          ? t("subagents.progressToolSkillRead", { name: activity.target })
          : t("subagents.progressToolSkillList");
      }
      if (activity.toolName === "eureka_subagent_mcp") {
        if (activity.action === "connectors" || activity.action === "list") return t("subagents.progressToolMcpList");
        if (activity.action === "tools" || activity.action === "schema") return t("subagents.progressToolMcpTools");
        return t("subagents.progressToolMcpCall");
      }
      if (activity.toolName === "eureka_subagent_script") {
        return activity.action === "list" ? t("subagents.progressToolScriptList") : t("subagents.progressToolScriptRun");
      }
      return t("subagents.progressToolGeneric");
    }
  }
  const fallback = text.replace(/\s+/g, " ").trim();
  if (fallback) {
    const characters = Array.from(fallback);
    return characters.length > 100 ? characters.slice(0, 100).join("") + "…" : fallback;
  }
  return t("subagents.progressDefault");
}

function describeDelegationModel(model?: Delegation["model"]): string | undefined {
  if (!model) return undefined;
  return model.name ? `${model.provider} · ${model.name}` : `${model.provider} · ${model.modelId}`;
}

export function SubagentDelegationCard({ delegation }: { delegation: Delegation }) {
  const { t } = useI18n();
  const running = delegation.status === "running";
  const queued = delegation.status === "queued";
  const active = running || queued;
  const activityText = running
    ? describeDelegationActivity(delegation.activity, delegation.text, t)
    : queued
      ? t("subagents.delegationWaitingTask")
      : undefined;
  const modelTooltip = describeDelegationModel(delegation.model);

  return <details className="group/subagent mb-3 min-w-0 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)]" data-subagent-delegation={delegation.status}>
    <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-[var(--radius-card)] px-3 py-2 hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden">
      <span className="relative inline-flex shrink-0">
        <SubagentReplyAvatar
          id={delegation.botId}
          avatar={delegation.avatar}
          running={running}
          className="subagent-delegation-avatar shrink-0 rounded-[var(--radius-control)] bg-[var(--bg-subtle)]"
          iconSize={17}
        />
        {delegation.model && (
          <LabelTooltip content={modelTooltip}>
            <span
              className="subagent-delegation-provider-badge"
              data-provider={delegation.model.provider}
              aria-label={modelTooltip}
            >
              <ProviderIcon id={delegation.model.provider} size={10} />
            </span>
          </LabelTooltip>
        )}
      </span>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className={active ? "max-w-[45%] shrink-0 truncate text-sm font-medium" : "min-w-0 truncate text-sm font-medium"}>
          {delegation.name}
        </span>
        {activityText && (
          <LabelTooltip content={activityText}>
            <span className="subagent-delegation-activity agent-activity-text-shimmer min-w-0 flex-1 truncate text-xs">
              {activityText}
            </span>
          </LabelTooltip>
        )}
      </div>
      <span role="status" className="inline-flex shrink-0 items-center gap-1.5 text-xs text-[var(--text-muted)]">
        <span className="subagent-delegation-dot" data-status={delegation.status} aria-hidden="true" />
        <span className={active ? "agent-activity-text-shimmer" : undefined}>
          {t(`subagents.delegationStatus.${delegation.status}`)}
        </span>
      </span>
      <ChevronDownIcon size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--text-muted)] transition-transform group-open/subagent:rotate-180" />
    </summary>
    {(delegation.task || delegation.text || delegation.status === "failed") && <div className="min-w-0 break-words border-t border-[var(--border)] px-3 py-2.5">
      {delegation.task && (
        <div className="mb-2 rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-muted)]">
          <span className="font-medium text-[var(--text)]">{t("subagents.delegationAssignedTask")}</span>
          <span>{delegation.task}</span>
        </div>
      )}
      {delegation.text
        ? <MarkdownBody remote isStreaming={running} pacedReveal deferIncompleteTable>{delegation.text}</MarkdownBody>
        : delegation.status === "failed"
          ? <p className="text-sm text-[var(--text-muted)]">{t("subagents.delegationFailed")}</p>
          : null}
    </div>}
  </details>;
}
