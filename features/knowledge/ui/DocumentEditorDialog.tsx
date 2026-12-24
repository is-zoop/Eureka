"use client";

import { useState, type FormEvent } from "react";
import { UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/useI18n";
import { KnowledgePreview } from "./KnowledgePreview";

export function DocumentEditorDialog({
  open,
  mode,
  docTitle,
  initialContent = "",
  maxBytes,
  maxTitleLength,
  extensions,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: "upload" | "replace" | "newDocument" | "editDocument";
  docTitle?: string;
  initialContent?: string;
  maxBytes: number;
  maxTitleLength: number;
  extensions: string[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (form: FormData) => void;
}) {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState(docTitle ?? "");
  const [content, setContent] = useState(initialContent);
  const [preview, setPreview] = useState(false);

  const isUpload = mode === "upload" || mode === "replace";
  const oversize = Boolean(file && file.size > maxBytes);
  const invalid = isUpload
    ? !file || oversize
    : !title.trim() || !content.trim();
  const maxMiB = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || invalid) return;
    const form = new FormData();
    if (isUpload) {
      if (!file) return;
      form.set("file", file);
    } else {
      form.set("title", title.trim());
      form.set("content", content);
    }
    onSubmit(form);
  }

  return (
    <Dialog open={open} onOpenChange={value => { if (!value && !busy) onClose(); }}>
      <DialogContent className={isUpload ? "max-w-md" : "max-w-2xl"}>
        <DialogHeader className="border-b border-[var(--border)] px-6 py-4">
          <DialogTitle className="text-base font-bold text-[var(--text)]">{t("kb." + mode)}</DialogTitle>
        </DialogHeader>
        <form className="flex min-h-0 flex-col" onSubmit={handleSubmit}>
          <DialogBody className="space-y-4 px-6 py-4 text-sm">
            {isUpload ? (
              <div className="space-y-3.5">
                {docTitle && (
                  <p className="break-all text-xs text-[var(--text-muted)]">
                    {docTitle}
                  </p>
                )}
                <label
                  htmlFor="kb-upload-file"
                  onDragOver={event => event.preventDefault()}
                  onDrop={event => {
                    event.preventDefault();
                    if (busy) return;
                    const dropped = event.dataTransfer.files?.[0] ?? null;
                    if (dropped) setFile(dropped);
                  }}
                  className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg-subtle)] px-5 py-7 text-center transition-colors hover:border-[var(--input-focus-border)] hover:bg-[var(--bg-hover)]"
                >
                  <input
                    id="kb-upload-file"
                    type="file"
                    accept={extensions.join(",")}
                    disabled={busy}
                    className="sr-only"
                    onChange={event => setFile(event.target.files?.[0] ?? null)}
                  />
                  <span className="inline-flex size-10 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text-muted)] shadow-2xs">
                    <UploadIcon size={16} aria-hidden="true" />
                  </span>
                  {file ? (
                    <div className="space-y-1">
                      <p className="max-w-xs truncate text-xs font-semibold text-[var(--text)]">{file.name}</p>
                      <p className="text-xs tabular-nums text-[var(--text-muted)]">
                        {file.size < 1024 * 1024
                          ? `${Math.max(1, Math.round(file.size / 1024))} KB`
                          : `${(file.size / (1024 * 1024)).toFixed(2)} MB`} · {t("kb.uploadReplaceFile")}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-[var(--text)]">{t("kb.uploadPickHint")}</p>
                      <p className="text-xs text-[var(--text-muted)]">{t("kb.uploadLimitHint", { size: maxMiB })}</p>
                    </div>
                  )}
                </label>

                <div className="flex flex-wrap items-center gap-1.5">
                  {["Markdown", "TXT", "DOCX", t("kb.pdfTextLabel"), "Excel (.xlsx)"].map(fmt => (
                    <span key={fmt} className="rounded-md bg-[var(--bg-hover)] px-2 py-0.5 text-xs text-[var(--text-muted)]">
                      {fmt}
                    </span>
                  ))}
                </div>

                {file?.name.toLowerCase().endsWith(".xlsx") && (
                  <p className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-xs leading-relaxed text-[var(--text-muted)]">
                    {t("kb.excelHint")}
                  </p>
                )}
                {oversize && <p role="alert" className="text-xs text-[var(--danger)]">{t("kb.size")}</p>}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="kb-doc-title" className="block text-xs font-semibold text-[var(--text)]">
                    {t("kb.title")}
                  </label>
                  <Input
                    id="kb-doc-title"
                    value={title}
                    maxLength={maxTitleLength}
                    required
                    disabled={busy}
                    placeholder={t("kb.title")}
                    onChange={event => setTitle(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="kb-doc-body" className="text-xs font-semibold text-[var(--text)]">
                      Markdown
                    </label>
                    <Button type="button" variant="outline" size="sm" aria-pressed={preview} onClick={() => setPreview(!preview)}>
                      {preview ? t("kb.editDocument") : t("kb.preview")}
                    </Button>
                  </div>
                  <Textarea
                    id="kb-doc-body"
                    hidden={preview}
                    required={!preview}
                    disabled={busy}
                    rows={14}
                    placeholder="Markdown"
                    className="min-h-64 font-mono text-xs leading-relaxed"
                    value={content}
                    onChange={event => setContent(event.target.value)}
                  />
                  {preview && <KnowledgePreview content={content} raw={false} blockImages={false} />}
                </div>
              </div>
            )}
            {error && (
              <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-[var(--danger)]">
                {t("kb." + error)}
              </p>
            )}
          </DialogBody>
          <DialogFooter className="border-t border-[var(--border)] px-6 py-3.5">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>
              {t("kb.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={busy || invalid}>
              {isUpload ? t("kb.upload") : t("kb.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
