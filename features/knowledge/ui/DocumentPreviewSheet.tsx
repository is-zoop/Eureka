"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "@/hooks/useI18n";
import { KnowledgePreview } from "./KnowledgePreview";
import { StatusBadge } from "./KnowledgeBadges";

export function DocumentPreviewSheet({
  open,
  title,
  status,
  statusLabel,
  baseName,
  revision,
  content,
  passages,
  blockImages = false,
  busy,
  error,
  onClose,
}: {
  open: boolean;
  title: string;
  status: string;
  statusLabel: string;
  baseName: string;
  revision?: number;
  content?: string;
  passages?: { label: string; text: string }[];
  blockImages?: boolean;
  busy: boolean;
  error?: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"rendered" | "raw">("rendered");

  return (
    <Dialog open={open} onOpenChange={value => { if (!value && !busy) onClose(); }}>
      <DialogContent className="right-0 left-auto h-dvh max-h-dvh w-full translate-x-0 rounded-none border-l border-[var(--border)] sm:max-w-2xl">
        <DialogHeader className="border-b border-[var(--border)] px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <DialogTitle className="break-words text-sm font-bold text-[var(--text)]">
                {title}{revision ? ` · v${revision}` : ""}
              </DialogTitle>
              <StatusBadge status={status} label={statusLabel} />
            </div>
            <Tabs value={mode} onValueChange={value => setMode(value as "rendered" | "raw")}>
              <TabsList className="h-7">
                <TabsTrigger value="rendered" className="h-5 px-2.5 text-xs">{t("kb.renderedView")}</TabsTrigger>
                <TabsTrigger value="raw" className="h-5 px-2.5 text-xs">{t("kb.rawView")}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <p className="mt-1 truncate text-xs text-[var(--text-muted)]">{baseName}</p>
        </DialogHeader>
        <DialogBody className="p-5">
          {error ? (
            <p role="alert" className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-[var(--danger)]">
              {t("kb." + error)}
            </p>
          ) : busy ? (
            <p className="py-10 text-center text-xs text-[var(--text-muted)]">{t("kb.loading")}</p>
          ) : passages?.length ? (
            <div className="space-y-6">
              {passages.map(({ label, text }, index) => (
                <section key={index}>
                  <h3 className="mb-2 text-xs font-medium text-[var(--text-muted)] tabular-nums">{label}</h3>
                  <KnowledgePreview content={text} raw={mode === "raw"} blockImages={blockImages} />
                </section>
              ))}
            </div>
          ) : !content ? (
            <p className="py-10 text-center text-xs text-[var(--text-muted)]">{statusLabel}</p>
          ) : (
            <KnowledgePreview content={content} raw={mode === "raw"} blockImages={blockImages} />
          )}
        </DialogBody>
        <DialogFooter className="border-t border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-3">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>
            {t("kb.back")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
