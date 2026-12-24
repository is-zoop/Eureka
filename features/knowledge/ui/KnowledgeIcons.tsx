"use client";

import type { ReactElement } from "react";
import { FileCode2Icon, FileSpreadsheetIcon, FileTextIcon, Link2Icon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";

function wrapWithTooltip(badge: ReactElement, label: string, enabled: boolean) {
  if (!enabled) return badge;
  return (
    <Tooltip>
      <TooltipTrigger render={badge} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function ProviderIcon({ provider, withTooltip = false }: { provider?: string | null; withTooltip?: boolean }) {
  const { t } = useI18n();

  if (provider === "dingtalk") {
    return wrapWithTooltip(
      <span
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-sky-500 text-white shadow-2xs"
        aria-label={t("kb.providerDingtalk")}
      >
        <svg className="size-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M19.8 6.4c-1.8-.8-5.1-2-7.8-2.4-2.5-.4-5.1-.5-6.6 1-.8.8-.9 2-.3 3.2.8 1.5 2.7 3 4.8 4.1l-1.9.4c-1.2.2-1.8.8-1.6 1.5.2.8 1.2 1.2 2.4 1.3l2.6.2-1.3 4.2c-.2.6.3 1 .8.6l7.5-6.3c.7-.6.5-1.5-.3-1.8l-1.8-.6c2.2-.8 3.9-2 4.3-3.4.3-.9-.1-1.6-.8-2Z" />
        </svg>
      </span>,
      t("kb.providerDingtalk"),
      withTooltip,
    );
  }

  if (provider === "feishu") {
    return wrapWithTooltip(
      <span
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-teal-500 text-white shadow-2xs"
        aria-label={t("kb.providerFeishu")}
      >
        <svg className="size-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M5 5.2c4.2 1.2 8.2 3.8 11.4 7.4l2.6-2.2c-1.7-3.4-5.2-5.9-9.5-6.8L5 5.2Zm-.5 3.6c2.5 3.1 4.1 6.7 4.7 10.6l9.8-6.4c-3.9-2.7-8.9-4.1-14.5-4.2Z" />
        </svg>
      </span>,
      t("kb.providerFeishu"),
      withTooltip,
    );
  }

  if (provider === "notion") {
    return wrapWithTooltip(
      <span
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text)] shadow-2xs"
        aria-label={t("kb.providerNotion")}
      >
        <svg className="size-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M5.5 4.5h3.3l6.9 10.3V4.5H18.5v15h-3.1L8.3 9v10.5H5.5v-15Z" />
        </svg>
      </span>,
      t("kb.providerNotion"),
      withTooltip,
    );
  }

  return wrapWithTooltip(
    <span
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-[var(--bg-hover)] text-[var(--text-muted)]"
      aria-label={t("kb.syncedOrigin")}
    >
      <Link2Icon className="size-3.5" aria-hidden="true" />
    </span>,
    t("kb.syncedOrigin"),
    withTooltip,
  );
}

export function DocumentTypeIcon({ title, sourceId, provider }: { title: string; sourceId?: number | null; provider?: string | null }) {
  const { t } = useI18n();
  if (sourceId != null) {
    return <ProviderIcon provider={provider} withTooltip />;
  }

  const lower = title.toLowerCase();
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    return wrapWithTooltip(
      <span
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
        aria-label="Excel"
      >
        <FileSpreadsheetIcon className="size-3.5" aria-hidden="true" />
      </span>,
      "Excel",
      true,
    );
  }

  if (lower.endsWith(".docx") || lower.endsWith(".doc")) {
    return wrapWithTooltip(
      <span
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-blue-500/25 bg-blue-500/10 text-blue-700 dark:text-blue-400"
        aria-label="Word"
      >
        <FileTextIcon className="size-3.5" aria-hidden="true" />
      </span>,
      "Word",
      true,
    );
  }

  if (lower.endsWith(".pdf")) {
    return wrapWithTooltip(
      <span
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400"
        aria-label="PDF"
      >
        <FileTextIcon className="size-3.5" aria-hidden="true" />
      </span>,
      "PDF",
      true,
    );
  }

  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return wrapWithTooltip(
      <span
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-hover)] text-[var(--text-muted)]"
        aria-label="Markdown"
      >
        <FileCode2Icon className="size-3.5" aria-hidden="true" />
      </span>,
      "Markdown",
      true,
    );
  }

  return wrapWithTooltip(
    <span
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-[var(--bg-hover)] text-[var(--text-muted)]"
      aria-label={lower.endsWith(".txt") ? "TXT" : t("kb.localOrigin")}
    >
      <FileTextIcon className="size-3.5" aria-hidden="true" />
    </span>,
    lower.endsWith(".txt") ? "TXT" : t("kb.localOrigin"),
    true,
  );
}
