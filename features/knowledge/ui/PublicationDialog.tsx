"use client";

import { useEffect, useRef, useState } from "react";
import { CircleHelpIcon, FileTextIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LabelTooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { haze, KnowledgeError, type Library } from "../client/haze";
import { basePath, knowledgeError, publicationChange, publicationState, type Publication, type PublicationAction } from "../client/management";
import { PillBadge, StatusBadge } from "./KnowledgeBadges";

export function PublicationDialog({ account, library, ids, canSubmit, onClose, onChanged }: {
  account: string; library: Library; ids?: number[]; canSubmit: boolean; onClose: () => void; onChanged: (saved: boolean) => void;
}) {
  const { t } = useI18n();
  const path = basePath(library.id);
  const [pub, setPub] = useState<Publication>();
  const [action, setAction] = useState<PublicationAction>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = request.current = new AbortController();
    const { signal } = controller;
    haze<Publication>(path + "/publication", account, { signal }).then(({ data }) => {
      if (!signal.aborted) setPub(data);
    }).catch(cause => { if (!signal.aborted) setError(knowledgeError(cause)); });
    return () => request.current?.abort();
  }, [account, path, revision]);

  function refresh() {
    setPub(undefined);
    setAction(undefined);
    setError("");
    reload(n => n + 1);
  }

  const state = pub && publicationState(pub);
  const selected = ids && new Set(ids);
  const documents = pub?.documents.filter(doc => !selected || selected.has(doc.id)) ?? [];
  const stale = selected && selected.size !== documents.length;
  const targets = (op: PublicationAction) => documents.filter(doc => state?.eligible(doc.id, op)).map(doc => doc.id);
  const wholeOffline = pub && action === "unpublish" && (!ids || targets(action).length >= pub.published_document_ids.length);

  const availableActions = pub
    ? (["withdraw-review", "unpublish", "submit-review"] as const).flatMap(op => {
        const affected = ids ? targets(op) : undefined;
        const allowed = (!stale && (op !== "submit-review" || canSubmit)) && Boolean(publicationChange(pub, op, affected));
        if (!allowed) return [];
        return [{ op, count: affected?.length }];
      })
    : [];

  async function apply() {
    if (!action || !pub || busy || stale || (action === "submit-review" && !canSubmit)) return;
    const affected = ids ? targets(action) : undefined;
    const body = publicationChange(pub, action, affected);
    if (!body) return;
    const controller = request.current = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError("");
    try {
      const { data } = await haze<Publication>(path + "/publication", account, { signal });
      if (signal.aborted) return;
      if (JSON.stringify(data) !== JSON.stringify(pub)) {
        setPub(data);
        throw new KnowledgeError("conflict");
      }
      await haze(path + "/" + action, account, { method: "POST", body: JSON.stringify(body), signal });
      if (signal.aborted) return;
      onChanged(true);
      onClose();
    } catch (cause) {
      if (signal.aborted) return;
      const code = knowledgeError(cause);
      setAction(undefined);
      if (code === "conflict") { refresh(); onChanged(false); }
      setError(code === "conflict" ? "publicationConflict" : code);
    } finally { setBusy(false); }
  }

  const visibleDocs = documents.filter(doc => !action || state?.eligible(doc.id, action));

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader className="border-b border-[var(--border)] px-5 py-4 pr-11">
          <div className="flex min-w-0 items-center gap-1.5">
            <DialogTitle className="shrink-0 text-base font-bold text-[var(--text)]">{t("kb.publication")}</DialogTitle>
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0 text-[var(--text-muted)]"
                    aria-label={t("kb.pubRulesTitle")}
                  >
                    <CircleHelpIcon size={14} aria-hidden="true" />
                  </Button>
                }
              />
              <PopoverContent side="bottom" align="start" className="w-80 space-y-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                <p className="font-semibold text-[var(--text)]">{t("kb.pubRulesTitle")}</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>{t("kb.pubRule1")}</li>
                  <li>{t("kb.pubRule2")}</li>
                  <li>{t("kb.pubRule3")}</li>
                </ul>
              </PopoverContent>
            </Popover>
          </div>
        </DialogHeader>

        <DialogBody className="space-y-4 px-5 py-4 text-xs">
          {!pub && !error && <p role="status" className="py-8 text-center text-[var(--text-muted)]">{t("kb.loading")}</p>}
          {pub && state && (
            <>
              {/* 2-Column Version & Market Status Summary Card */}
              <div className="grid grid-cols-2 divide-x divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)]">
                <div className="space-y-0.5 px-4 py-3">
                  <span className="text-[11px] text-[var(--text-muted)]">{t("kb.currentDraft")}</span>
                  <p className="text-sm font-bold tabular-nums text-[var(--text)]">v{pub.number}</p>
                </div>
                <div className="space-y-0.5 px-4 py-3">
                  <span className="text-[11px] text-[var(--text-muted)]">{t("kb.marketStatus")}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {pub.published_id ? (
                      <span className="text-sm font-bold text-emerald-700 dark:text-emerald-400">
                        {t("kb.live")} v{pub.published_number}
                      </span>
                    ) : pub.has_reviewing ? (
                      <span className="text-sm font-bold text-sky-700 dark:text-sky-400">
                        {t("kb.reviewing")}
                      </span>
                    ) : (
                      <span className="text-sm font-bold text-amber-700 dark:text-amber-400">
                        {t("kb.notLive")}
                      </span>
                    )}
                    {pub.published_id && pub.has_reviewing && (
                      <StatusBadge status="reviewing" label={t("kb.reviewing")} />
                    )}
                  </div>
                </div>
              </div>

              {pub.last && (
                <div className={pub.last.status === "rejected"
                  ? "space-y-1 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-3 text-[var(--danger)]"
                  : "space-y-1 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3 text-[var(--text-muted)]"}>
                  <div className="font-semibold">
                    {t("kb.lastReview")} · v{pub.last.number} · {t("kb." + (pub.last.status === "published" ? "live" : pub.last.status))}
                  </div>
                  {pub.last.comment && <p className="whitespace-pre-wrap break-words leading-relaxed">{pub.last.comment}</p>}
                </div>
              )}

              {stale && <p role="alert" className="text-[var(--danger)]">{t("kb.conflict")}</p>}

              {action && (
                <div className={action === "unpublish" || action === "withdraw-review"
                  ? "space-y-1 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-3 text-[var(--danger)]"
                  : "space-y-1 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-4 py-3 text-[var(--text)]"}>
                  <p className="font-semibold">{t("kb.confirm_" + action, { count: targets(action).length })}</p>
                  {wholeOffline && <p className="leading-relaxed">{t("kb.wholeOffline")}</p>}
                </div>
              )}

              {/* Documents List */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text)]">{t("kb.selectedDocs")}</span>
                  <PillBadge className="tabular-nums">{t("kb.docCount", { count: visibleDocs.length })}</PillBadge>
                </div>
                <div className="max-h-56 divide-y divide-[var(--border)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                  {visibleDocs.map(doc => {
                    const docStatus = state.status(doc.id);
                    return (
                      <div key={doc.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <FileTextIcon size={14} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                          <LabelTooltip content={doc.title}>
                            <span className="truncate font-medium text-[var(--text)]">{doc.title}</span>
                          </LabelTooltip>
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">v{doc.revision}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {state.earlier(doc.id) && (
                            <span className="text-[11px] text-[var(--text-muted)]">{t("kb.olderLive")}</span>
                          )}
                          <StatusBadge status={docStatus} label={docStatus === "draft" ? t("kb.privateOnly") : t("kb." + docStatus)} />
                        </div>
                      </div>
                    );
                  })}
                  {!visibleDocs.length && <p className="py-6 text-center text-[var(--text-muted)]">{t("kb.noDocuments")}</p>}
                </div>
              </div>

              {!action && (!canSubmit || !pub.can_submit) && (
                <p className="text-xs leading-relaxed text-[var(--text-muted)]">{t("kb.noSubmit")}</p>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-[var(--danger)]">
              {t("kb." + error)}
            </p>
          )}
        </DialogBody>

        <DialogFooter className="flex-wrap border-t border-[var(--border)] bg-[var(--bg-subtle)]/50 px-5 py-3.5">
          {action ? (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setAction(undefined)}>{t("kb.back")}</Button>
              <Button size="sm" disabled={busy} variant={action === "submit-review" ? "default" : "destructive"} onClick={() => void apply()}>
                {t("kb." + action)}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" className="mr-auto" disabled={busy} onClick={onClose}>
                {t("kb.close")}
              </Button>
              {availableActions.map(({ op, count }) => (
                <Button
                  key={op}
                  size="sm"
                  disabled={busy}
                  variant={op === "submit-review" ? "default" : "outline"}
                  className={op === "unpublish" || op === "withdraw-review"
                    ? "text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
                    : undefined}
                  onClick={() => setAction(op)}
                >
                  {t("kb." + op)}{count !== undefined ? ` (${count})` : ""}
                </Button>
              ))}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
