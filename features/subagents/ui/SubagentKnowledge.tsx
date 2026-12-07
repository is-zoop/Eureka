"use client";

import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/useI18n";
import { notify } from "@/features/workspace/shared/notification-store";
import { SUBAGENT_KNOWLEDGE_LIMITS as limits, type SubagentKnowledgeDocument } from "../shared/subagent-knowledge";

const documentErrors = new Set([
  "knowledgeFormat", "knowledgeFileSize", "knowledgeNameConflict", "knowledgeDocumentLimit", "knowledgeNotFound",
]);

async function encodeFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function errorKey(code: unknown) {
  return typeof code === "string" && documentErrors.has(code) ? code : "knowledgeSaveError";
}

export function SubagentKnowledge({ subagentId, disabled, onBusyChange }: {
  subagentId?: string;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const [documents, setDocuments] = useState<SubagentKnowledgeDocument[]>();
  const [attempt, setAttempt] = useState(0);
  const [listError, setListError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<{ name: string; error: string }[]>([]);
  const [remove, setRemove] = useState<SubagentKnowledgeDocument | null>(null);
  const endpoint = subagentId ? `/api/subagents/${subagentId}/knowledge` : null;

  useEffect(() => {
    if (!endpoint) return;
    const controller = new AbortController();
    const { signal } = controller;
    fetch(endpoint, { signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error();
        const result: { documents: SubagentKnowledgeDocument[] } = await response.json();
        if (!signal.aborted) setDocuments(result.documents);
      })
      .catch(() => { if (!signal.aborted) setListError(true); });
    return () => controller.abort();
  }, [endpoint, attempt]);

  function setMutationBusy(next: boolean) {
    inFlight.current = next;
    setBusy(next);
    onBusyChange(next);
  }

  async function importFiles(files: File[]) {
    if (!endpoint || !files.length || inFlight.current) return;
    setMutationBusy(true);
    setFailures([]);
    const failed = [];
    let successful = 0;
    try {
      for (const file of files) {
        let error: string | undefined;
        if (file.size > limits.bytesPerDocument) error = "knowledgeFileSize";
        else if (!file.size || !/\.(md|txt)$/i.test(file.name)) error = "knowledgeFormat";
        else {
          try {
            const response = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: file.name, content: await encodeFile(file) }),
            });
            const result: { document?: SubagentKnowledgeDocument; error?: string } = await response.json();
            if (response.ok && result.document) {
              const document = result.document;
              setDocuments(current => current?.some(item => item.id === document.id) ? current : [...(current ?? []), document]);
              successful++;
            } else error = errorKey(result.error);
          } catch {
            error = "knowledgeSaveError";
          }
        }
        if (error) failed.push({ name: file.name, error });
      }
      if (successful) notify({ type: "success", message: t("subagents.knowledgeImported", { count: successful }) });
      setFailures(failed);
    } finally {
      setMutationBusy(false);
    }
  }

  async function removeDocument(document: SubagentKnowledgeDocument) {
    if (!endpoint || inFlight.current) return;
    setRemove(null);
    setMutationBusy(true);
    setFailures([]);
    try {
      const response = await fetch(`${endpoint}/${document.id}`, { method: "DELETE" });
      const result: { error?: string } = await response.json();
      if (!response.ok && result.error !== "knowledgeNotFound") {
        setFailures([{ name: document.name, error: errorKey(result.error) }]);
        return;
      }
      setDocuments(current => current?.filter(item => item.id !== document.id));
      notify({ type: "success", message: t("subagents.knowledgeRemoved", { name: document.name }) });
    } catch {
      setFailures([{ name: document.name, error: "knowledgeSaveError" }]);
    } finally {
      setMutationBusy(false);
    }
  }

  const timeFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const sizeFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-[var(--text-muted)]">{t("subagents.knowledgeDescription")}</p>
          {endpoint && (
            <>
              <input ref={inputRef} type="file" multiple accept=".md,.txt" hidden onChange={event => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void importFiles(files);
              }} />
              <Button type="button" variant="outline" size="sm" disabled={disabled || busy || !documents} onClick={() => inputRef.current?.click()}>
                {t("subagents.knowledgeAdd")}
              </Button>
            </>
          )}
        </div>
        {endpoint ? (
          <>
            <p className="text-xs text-[var(--text-muted)]">{t("subagents.knowledgeLimits", { count: limits.documents, size: limits.bytesPerDocument / 1024 })}</p>
            {listError ? (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-sm text-[var(--danger)]">{t("subagents.knowledgeListError")}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => { setListError(false); setAttempt(value => value + 1); }}>{t("subagents.retry")}</Button>
              </div>
            ) : !documents ? (
              <p role="status" className="text-sm text-[var(--text-muted)]">{t("subagents.knowledgeLoading")}</p>
            ) : documents.length === 0 ? (
              <p className="text-sm text-[var(--text-muted)]">{t("subagents.knowledgeEmpty")}</p>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {documents.map(document => (
                  <li key={document.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <span className="block break-all text-sm">{document.name}</span>
                      <span className="text-xs text-[var(--text-muted)]">
                        {document.size < 1024 ? `${sizeFormat.format(document.size)} B` : `${sizeFormat.format(document.size / 1024)} KiB`} · {timeFormat.format(new Date(document.importedAt))}
                      </span>
                    </div>
                    <Button type="button" variant="ghost" size="sm" disabled={disabled || busy}
                      aria-label={t("subagents.knowledgeRemoveFile", { name: document.name })} onClick={() => setRemove(document)}>
                      {t("subagents.knowledgeRemove")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {busy && <p role="status" className="text-sm text-[var(--text-muted)]">{t("subagents.knowledgeWorking")}</p>}
            {failures.length > 0 && (
              <ul role="alert" className="space-y-1 text-sm text-[var(--danger)]">
                {failures.map(({ name, error }, index) => <li key={index} className="break-all">{t("subagents.knowledgeFileError", { name, message: t(`subagents.${error}`) })}</li>)}
              </ul>
            )}
          </>
        ) : <p className="text-sm text-[var(--text-muted)]">{t("subagents.knowledgeSaveFirst")}</p>}
      </div>
      <AlertDialog open={remove !== null} onOpenChange={open => { if (!open) setRemove(null); }}>
        <AlertDialogContent className="gap-3 p-5">
          <AlertDialogTitle>{t("subagents.knowledgeRemoveFile", { name: remove?.name ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>{t("subagents.knowledgeRemoveDescription")}</AlertDialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel>{t("chat.cancel")}</AlertDialogCancel>
            <Button type="button" size="sm" variant="destructive" onClick={() => { if (remove) void removeDocument(remove); }}>
              {t("subagents.knowledgeRemove")}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
