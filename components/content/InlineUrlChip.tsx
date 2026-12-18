"use client";

import { useEffect, useRef, useState } from "react";
import { PreviewCard } from "@base-ui/react/preview-card";
import { ArrowUpRightIcon, CheckIcon, CopyIcon, GlobeIcon } from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { formatCompactUrl } from "./url-chip";

export interface InlineUrlChipProps {
  href: string;
}

export function InlineUrlChip({ href }: InlineUrlChipProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const parts = formatCompactUrl(href);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!parts) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {href}
      </a>
    );
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard write may fail in restricted contexts.
    }
  }

  return (
    <PreviewCard.Root>
      <PreviewCard.Trigger
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        delay={220}
        closeDelay={180}
        className="markdown-url-chip"
      >
        <GlobeIcon size={13} strokeWidth={1.75} className="markdown-url-chip-icon" aria-hidden="true" />
        <span className="markdown-url-chip-label">
          <span className="markdown-url-chip-host">{parts.host}</span>
          {parts.pathSummary && (
            <span className="markdown-url-chip-path">{parts.pathSummary}</span>
          )}
        </span>
        <ArrowUpRightIcon size={13} strokeWidth={1.75} className="markdown-url-chip-arrow" aria-hidden="true" />
      </PreviewCard.Trigger>
      <PreviewCard.Portal>
        <PreviewCard.Positioner side="top" align="start" sideOffset={6} style={{ zIndex: 1400 }}>
          <PreviewCard.Popup
            data-slot="url-preview-card"
            className="w-[min(390px,calc(100vw-32px))] origin-[var(--transform-origin)] rounded-[var(--radius-popover)] border border-[var(--border)] bg-[var(--bg-panel)] p-2.5 text-[var(--text)] shadow-[var(--shadow-overlay)] outline-none transition-[opacity,transform] duration-150 ease-out data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 motion-reduce:transition-none"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-[var(--text)]">
                <GlobeIcon size={13} strokeWidth={1.75} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                <span className="truncate">{parts.host}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  {copied ? (
                    <CheckIcon size={11} strokeWidth={2} className="text-[var(--status-success)]" aria-hidden="true" />
                  ) : (
                    <CopyIcon size={11} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>{copied ? t("urlChip.copied") : t("urlChip.copy")}</span>
                </button>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg-subtle)] px-2 text-[11px] font-medium text-[var(--text)] no-underline transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <span>{t("urlChip.open")}</span>
                  <ArrowUpRightIcon size={11} strokeWidth={1.75} aria-hidden="true" />
                </a>
              </div>
            </div>
            <p className="m-0 max-h-24 overflow-y-auto break-all rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] px-2 py-1.5 font-mono text-[11px] leading-[1.45] text-[var(--text-muted)] select-all">
              {href}
            </p>
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}
