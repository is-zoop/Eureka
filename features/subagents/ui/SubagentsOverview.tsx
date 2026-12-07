"use client";

import { ArrowUpRightIcon, LayersIcon, LoaderCircleIcon, PlusIcon, SlidersHorizontalIcon, SparklesIcon } from "lucide-react";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/useI18n";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { NotificationNotice } from "@/features/workspace/ui/Notifications";
import type { SubagentSummary } from "../shared/subagent";
import { subagentAvatarUrl, subagentPresetAvatarUrl } from "../shared/subagent-avatar";
import { SubagentAvatar } from "./SubagentAvatar";

const SHOWCASE_PRESETS = [
  { id: "01-vermeer-girl", size: "size-9", z: "z-0" },
  { id: "07-ada", size: "size-10", z: "z-10" },
  { id: "16-athena", size: "size-12", z: "z-20" },
  { id: "09-frida", size: "size-10", z: "z-10" },
  { id: "10-van-gogh", size: "size-9", z: "z-0" },
] as const;

export function SubagentsOverview({
  subagents,
  listFailed,
  openingId,
  onSelect,
  onCreate,
  onRetry,
}: {
  subagents: SubagentSummary[] | null;
  listFailed: boolean;
  openingId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRetry: () => void;
}) {
  const { t } = useI18n();

  if (openingId) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center bg-[var(--chat-bg)] p-6">
        <div role="status" className="flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
          <LoaderCircleIcon size={16} className="animate-spin" aria-hidden="true" />
          <span>{t("subagents.opening")}</span>
        </div>
      </div>
    );
  }

  if (listFailed) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center bg-[var(--chat-bg)] p-6">
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <NotificationNotice message={t("subagents.listError")} />
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {t("subagents.retry")}
          </Button>
        </div>
      </div>
    );
  }

  if (subagents === null) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center bg-[var(--chat-bg)] p-6">
        <div role="status" className="flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
          <LoaderCircleIcon size={16} className="animate-spin" aria-hidden="true" />
          <span>{t("subagents.loading")}</span>
        </div>
      </div>
    );
  }

  const features = [
    {
      icon: SlidersHorizontalIcon,
      title: t("subagents.overviewFeaturePersonaTitle"),
      description: t("subagents.overviewFeaturePersonaDesc"),
    },
    {
      icon: LayersIcon,
      title: t("subagents.overviewFeatureKnowledgeTitle"),
      description: t("subagents.overviewFeatureKnowledgeDesc"),
    },
    {
      icon: SparklesIcon,
      title: t("subagents.overviewFeatureInvokeTitle"),
      description: t("subagents.overviewFeatureInvokeDesc"),
    },
  ];

  const hasPartners = subagents.length > 0;

  return (
    <div className="h-full min-h-0 w-full overflow-y-auto bg-[var(--chat-bg)] text-[var(--text)] [scrollbar-gutter:stable]">
      <div className="mx-auto flex min-h-full w-full max-w-[780px] flex-col justify-center px-6 py-10 sm:px-10">
        {hasPartners ? (
          <div className="flex flex-col gap-7">
            <header className="flex flex-wrap items-end justify-between gap-4">
              <div className="min-w-0">
                <h1 className="m-0 text-[24px] font-semibold leading-[30px] tracking-[-0.02em]">
                  {t("subagents.overviewHeading")}
                </h1>
                <p className="mb-0 mt-2 text-[13px] leading-[20px] text-[var(--text-muted)]">
                  {t("subagents.overviewSubtitle")}
                </p>
              </div>
              <Button type="button" size="sm" className="shrink-0 gap-1.5" onClick={onCreate}>
                <PlusIcon size={14} aria-hidden="true" />
                {t("subagents.new")}
              </Button>
            </header>

            <section aria-label={t("subagents.overviewMyPartners")}>
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h2 className="m-0 text-xs font-medium text-[var(--text-muted)]">
                  {t("subagents.overviewMyPartners")}
                  <span className="ml-1.5 text-[var(--text-dim)]">{subagents.length}</span>
                </h2>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {subagents.map((partner) => {
                  const modelLabel = partner.model
                    ? `${partner.model.provider} · ${partner.model.modelId}`
                    : undefined;
                  return (
                    <button
                      key={partner.id}
                      type="button"
                      onClick={() => onSelect(partner.id)}
                      className="group flex min-w-0 items-start gap-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)] p-3.5 text-left transition-[background-color,border-color,box-shadow] duration-150 hover:border-[var(--input-focus-border)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                    >
                      <span className="relative inline-flex shrink-0">
                        <SubagentAvatar
                          src={subagentAvatarUrl(partner)}
                          className="size-10 border border-[var(--border)] bg-[var(--bg-subtle)]"
                          iconSize={20}
                        />
                        {partner.model && (
                          <LabelTooltip content={modelLabel}>
                            <span
                              className="subagent-delegation-provider-badge"
                              data-provider={partner.model.provider}
                              aria-label={modelLabel}
                            >
                              <ProviderIcon id={partner.model.provider} size={10} />
                            </span>
                          </LabelTooltip>
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-[var(--text)]">
                            {partner.name}
                          </span>
                          <ArrowUpRightIcon
                            size={14}
                            aria-hidden="true"
                            className="shrink-0 text-[var(--text-dim)] opacity-0 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--text)] group-hover:opacity-100 group-focus-visible:opacity-100"
                          />
                        </div>
                        <p className="mb-0 mt-1 line-clamp-2 text-xs leading-[18px] text-[var(--text-muted)]">
                          {partner.description?.trim() || t("subagents.overviewCardFallback")}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {features.map(({ icon: Icon, title, description }) => (
                <div
                  key={title}
                  className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-3"
                >
                  <div className="flex items-center gap-2 text-xs font-medium text-[var(--text)]">
                    <Icon size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
                    <span>{title}</span>
                  </div>
                  <p className="mb-0 mt-1.5 text-[11px] leading-[17px] text-[var(--text-muted)]">
                    {description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-7 text-center">
            <div className="flex flex-col items-center gap-4">
              <div className="flex items-center justify-center -space-x-2.5" aria-hidden="true">
                {SHOWCASE_PRESETS.map(({ id, size, z }) => (
                  <span
                    key={id}
                    className={`${size} ${z} inline-flex items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] ring-2 ring-[var(--chat-bg)] transition-transform duration-200 hover:-translate-y-1 motion-reduce:hover:translate-y-0`}
                  >
                    <SubagentAvatar src={subagentPresetAvatarUrl(id)} className="size-full" />
                  </span>
                ))}
              </div>
              <div className="max-w-md">
                <h1 className="m-0 text-[22px] font-semibold leading-[28px] tracking-[-0.02em]">
                  {t("subagents.overviewEmptyTitle")}
                </h1>
                <p className="mb-0 mt-2 text-[13px] leading-[20px] text-[var(--text-muted)]">
                  {t("subagents.overviewEmptySubtitle")}
                </p>
              </div>
              <Button type="button" size="sm" className="mt-1 gap-1.5 px-4" onClick={onCreate}>
                <PlusIcon size={14} aria-hidden="true" />
                {t("subagents.new")}
              </Button>
            </div>

            <div className="grid w-full grid-cols-1 gap-3 text-left sm:grid-cols-3">
              {features.map(({ icon: Icon, title, description }) => (
                <div
                  key={title}
                  className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)] px-4 py-3.5"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
                    <Icon size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
                    <span>{title}</span>
                  </div>
                  <p className="mb-0 mt-1.5 text-xs leading-[18px] text-[var(--text-muted)]">
                    {description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
