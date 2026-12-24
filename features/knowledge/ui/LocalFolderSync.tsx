"use client";

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CircleHelpIcon, FolderIcon, PlayIcon, PlusIcon, RefreshCwIcon, SquareIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LabelTooltip, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DirectoryPicker } from "@/features/workspace/ui/DirectoryPicker";
import { useI18n } from "@/hooks/useI18n";
import { KnowledgeError } from "../client/haze";
import {
  bindLocalSyncFolder,
  listLocalSyncPlans,
  runLocalSyncAction,
  unbindLocalSyncFolder,
} from "../client/local-sync";
import type { LocalSyncPlanView } from "../shared/local-sync";
import { StatusBadge } from "./KnowledgeBadges";

function errorCode(cause: unknown) {
  return cause instanceof KnowledgeError ? cause.code : "unavailable";
}

function folderBaseName(folderPath: string): string {
  const cleaned = folderPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || folderPath;
}

export function useLocalFolderSync(account: string, baseId: number, writable: boolean, refreshDocs: () => void) {
  const [plans, setPlans] = useState<LocalSyncPlanView[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const catchUpRef = useRef(false);
  const lastSignatureRef = useRef("");

  useEffect(() => {
    if (!writable) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load(catchUp = false) {
      try {
        const data = await listLocalSyncPlans(account, baseId, { signal, catchUp });
        if (signal.aborted) return;
        setPlans(data);
        setError("");
        const signature = data.map(item => `${item.id}:${item.lastSuccessAt ?? ""}:${item.summary.syncedFiles}`).join("|");
        if (lastSignatureRef.current && signature !== lastSignatureRef.current) {
          refreshDocs();
        }
        lastSignatureRef.current = signature;
        if (data.some(item => item.status === "syncing")) {
          timer = setTimeout(() => { void load(false); }, 3000);
        }
      } catch (cause) {
        if (!signal.aborted) setError(errorCode(cause));
      }
    }
    const shouldCatchUp = catchUpRef.current;
    catchUpRef.current = false;
    void load(shouldCatchUp);
    const onRecover = () => {
      catchUpRef.current = true;
      setRevision(n => n + 1);
    };
    window.addEventListener("online", onRecover);
    window.addEventListener("focus", onRecover);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("online", onRecover);
      window.removeEventListener("focus", onRecover);
    };
  }, [account, baseId, writable, revision, refreshDocs]);

  return {
    plans,
    error,
    reload: (catchUp = false) => {
      catchUpRef.current = catchUp;
      setRevision(n => n + 1);
    },
  };
}

export function LocalFolderSyncDialog({
  account,
  baseId,
  sync,
  onChanged,
  onClose,
}: {
  account: string;
  baseId: number;
  sync: ReturnType<typeof useLocalFolderSync>;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmUnbind, setConfirmUnbind] = useState<string>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function openFolderPicker() {
    if (busy) return;
    setError("");
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      setPickerOpen(true);
      return;
    }
    try {
      const folderPath = await invoke<string | null>("desktop_select_directory", { cwd: null });
      if (folderPath) await handleBind(folderPath);
    } catch {
      setError("folderInvalid");
    }
  }

  async function handleBind(folderPath: string) {
    if (busy) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      await bindLocalSyncFolder(account, baseId, folderPath, controller.signal);
      if (controller.signal.aborted) return;
      setPickerOpen(false);
      sync.reload(false);
      onChanged();
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorCode(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleAction(planId: string, action: "scan" | "pause" | "resume") {
    if (busy) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    setConfirmUnbind(undefined);
    try {
      await runLocalSyncAction(account, planId, action, controller.signal);
      if (controller.signal.aborted) return;
      sync.reload(false);
      if (action !== "pause") onChanged();
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorCode(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleUnbind(planId: string) {
    if (busy) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      await unbindLocalSyncFolder(account, planId, controller.signal);
      if (controller.signal.aborted) return;
      setConfirmUnbind(undefined);
      sync.reload(false);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorCode(cause));
    } finally {
      setBusy(false);
    }
  }

  const formatError = (code: string) => {
    const key = "kb." + code;
    const translated = t(key);
    return translated === key ? t("kb.unavailable") : translated;
  };

  return (
    <>
      <Dialog open={!pickerOpen} onOpenChange={open => { if (!open && !busy && !pickerOpen) onClose(); }}>
        <DialogContent className="max-w-xl">
          <DialogHeader className="border-b border-[var(--border)] px-5 py-4 pr-11">
            <div className="flex min-w-0 items-center gap-2">
              <FolderIcon size={16} className="shrink-0 text-[var(--text)]" aria-hidden="true" />
              <DialogTitle className="truncate text-base font-bold text-[var(--text)]">
                {t("kb.localSync")}
              </DialogTitle>
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-6 shrink-0 text-[var(--text-muted)]"
                      aria-label={t("kb.localSyncRulesTitle")}
                    >
                      <CircleHelpIcon size={14} aria-hidden="true" />
                    </Button>
                  }
                />
                <PopoverContent side="bottom" align="start" className="w-80 space-y-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                  <p className="font-semibold text-[var(--text)]">{t("kb.localSyncRulesTitle")}</p>
                  <ul className="list-disc space-y-1 pl-4">
                    <li>{t("kb.localSyncRule1")}</li>
                    <li>{t("kb.localSyncRule2")}</li>
                    <li>{t("kb.localSyncRule3")}</li>
                  </ul>
                </PopoverContent>
              </Popover>
            </div>
          </DialogHeader>

          <DialogBody className="space-y-3 px-5 py-4 text-xs">
            {!sync.plans.length && !sync.error ? (
              <div className="space-y-2 rounded-xl border border-dashed border-[var(--border)] px-6 py-10 text-center">
                <span className="mx-auto grid size-10 place-items-center rounded-xl bg-[var(--bg-hover)] text-[var(--text-muted)]">
                  <FolderIcon size={18} aria-hidden="true" />
                </span>
                <p className="font-semibold text-[var(--text)]">{t("kb.localEmptyTitle")}</p>
                <p className="mx-auto max-w-sm leading-relaxed text-[var(--text-muted)]">{t("kb.localSyncHint")}</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {sync.plans.map(plan => {
                  const syncing = plan.status === "syncing";
                  const badgeStatus = plan.status === "syncing" ? "testing" : plan.status === "error" ? "fail" : plan.status === "paused" ? "offline" : "active";
                  const folderName = folderBaseName(plan.folderPath);
                  const deltas: { key: string; label: string; danger?: boolean }[] = [];
                  if (plan.summary.uploaded > 0) deltas.push({ key: "up", label: t("kb.localDeltaUploaded", { count: plan.summary.uploaded }) });
                  if (plan.summary.updated > 0) deltas.push({ key: "upd", label: t("kb.localDeltaUpdated", { count: plan.summary.updated }) });
                  if (plan.summary.unlinked > 0) deltas.push({ key: "unl", label: t("kb.localDeltaUnlinked", { count: plan.summary.unlinked }) });
                  if (plan.summary.failed > 0) deltas.push({ key: "fail", label: t("kb.localDeltaFailed", { count: plan.summary.failed }), danger: true });

                  return (
                    <section
                      key={plan.id}
                      className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 transition-colors hover:bg-[var(--bg-hover)]/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <LabelTooltip content={folderName}>
                            <span className="truncate text-sm font-bold text-[var(--text)]">
                              {folderName}
                            </span>
                          </LabelTooltip>
                          <StatusBadge status={badgeStatus} label={t("kb.localStatus_" + plan.status)} />
                        </div>

                        <ButtonGroup className="shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 px-2.5 text-xs"
                            disabled={busy || syncing || plan.paused}
                            onClick={() => void handleAction(plan.id, "scan")}
                          >
                            <RefreshCwIcon size={12} className={syncing ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
                            <span>{t("kb.localScanShort")}</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 px-2.5 text-xs"
                            disabled={busy || syncing}
                            onClick={() => void handleAction(plan.id, plan.paused ? "resume" : "pause")}
                          >
                            {plan.paused ? <PlayIcon size={12} aria-hidden="true" /> : <SquareIcon size={11} aria-hidden="true" />}
                            <span>{t(plan.paused ? "kb.localResumeShort" : "kb.localPauseShort")}</span>
                          </Button>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="outline"
                                  className="h-7 w-7 text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
                                  disabled={busy}
                                  aria-label={t("kb.localUnbind")}
                                  onClick={() => setConfirmUnbind(prev => prev === plan.id ? undefined : plan.id)}
                                >
                                  <Trash2Icon size={13} aria-hidden="true" />
                                </Button>
                              }
                            />
                            <TooltipContent>{t("kb.localUnbind")}</TooltipContent>
                          </Tooltip>
                        </ButtonGroup>
                      </div>

                      <LabelTooltip content={plan.folderPath}>
                        <p className="truncate font-mono text-xs text-[var(--text-muted)]">
                          {plan.folderPath}
                        </p>
                      </LabelTooltip>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums text-xs text-[var(--text-muted)]">
                        <span>{t("kb.localSyncedCount", { count: plan.summary.syncedFiles })}</span>
                        {plan.lastScanAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{t("kb.localLastScan")} {new Date(plan.lastScanAt).toLocaleTimeString()}</span>
                          </>
                        )}
                        {deltas.map(item => (
                          <span
                            key={item.key}
                            className={item.danger
                              ? "rounded-md bg-rose-500/12 px-1.5 py-0.5 text-[11px] font-medium text-[var(--danger)]"
                              : "rounded-md bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text)]"}
                          >
                            {item.label}
                          </span>
                        ))}
                      </div>

                      {plan.lastError && (
                        <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-1.5 text-xs text-[var(--danger)]">
                          {formatError(plan.lastError)}
                        </p>
                      )}

                      {confirmUnbind === plan.id && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs">
                          <p className="text-[var(--danger)]">{t("kb.localUnbindHint")}</p>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button type="button" size="sm" variant="outline" className="h-7 px-2.5 text-xs" disabled={busy} onClick={() => setConfirmUnbind(undefined)}>
                              {t("kb.cancel")}
                            </Button>
                            <Button type="button" size="sm" variant="destructive" className="h-7 px-2.5 text-xs" disabled={busy} onClick={() => void handleUnbind(plan.id)}>
                              {t("kb.localConfirmUnbind")}
                            </Button>
                          </div>
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}

            {(error || sync.error) && (
              <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-[var(--danger)]">
                {formatError(error || sync.error)}
              </p>
            )}
          </DialogBody>

          <DialogFooter className="flex items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-subtle)]/50 px-5 py-3.5">
            <span className="text-xs text-[var(--text-muted)]">{t("kb.localSafeNote")}</span>
            <Button type="button" size="sm" className="gap-1.5" disabled={busy} onClick={() => void openFolderPicker()}>
              <PlusIcon size={14} aria-hidden="true" />
              <span>{t("kb.localBind")}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {pickerOpen && (
        <DirectoryPicker
          busy={busy}
          error={error ? formatError(error) : null}
          onCancel={() => { if (!busy) setPickerOpen(false); }}
          onSelect={folderPath => void handleBind(folderPath)}
        />
      )}
    </>
  );
}
