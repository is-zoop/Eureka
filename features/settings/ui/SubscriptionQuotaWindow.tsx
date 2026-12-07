"use client";

import { ClockIcon } from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { cn } from "@/lib/utils";
import type { SubscriptionWindow } from "@/features/settings/shared/subscription-quotas";

export function formatDate(timestamp: number, locale: string, time = true) {
  const date = new Date(timestamp * 1000);
  if (!Number.isFinite(date.valueOf())) return "";
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", ...(time && { hour: "2-digit", minute: "2-digit", hour12: false }) }).format(date);
}

export function QuotaWindow({ window: quota, showGroup }: { window: SubscriptionWindow; showGroup: boolean }) {
  const { t, locale } = useI18n();
  const label = quota.windowMinutes === 300 ? t("subscriptions.fiveHours")
    : quota.windowMinutes === 10_080 ? t("subscriptions.weekly") : quota.label;
  const reset = quota.resetsAt ? formatDate(quota.resetsAt, locale) : "";
  const remaining = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(quota.remainingPercent);
  return <div className="min-w-0 space-y-1.5">
    <div className="flex items-baseline justify-between gap-2 text-[13px]">
      <span>{label}{showGroup && quota.group && <span className="ml-1.5 text-xs text-[var(--text-muted)]">{quota.group}</span>}</span>
      <span className="shrink-0 whitespace-nowrap text-xs text-[var(--text-muted)]">{t("subscriptions.remaining")} <strong className="ml-1 tabular-nums text-[16px] font-semibold text-[var(--text)]">{remaining}%</strong></span>
    </div>
    <div role="progressbar" aria-label={showGroup && quota.group ? `${quota.group} ${label}` : label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={quota.remainingPercent} className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-hover)]">
      <div className={cn("h-full rounded-full", quota.remainingPercent <= 20 ? "bg-amber-600 dark:bg-amber-400" : "bg-emerald-600 dark:bg-emerald-400")} style={{ width: `${quota.remainingPercent}%` }} />
    </div>
    {reset && <div className="flex items-center gap-1 text-xs tabular-nums text-[var(--text-muted)]"><ClockIcon size={13} strokeWidth={1.75} aria-hidden="true" />{t("subscriptions.resetsAt", { date: reset })}</div>}
  </div>;
}
