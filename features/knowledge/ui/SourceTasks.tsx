"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LabelTooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { haze, type KnowledgeDocument } from "../client/haze";
import { formatIntervalLabel, intervals, sourceError, sourcePath, working, type Source } from "../client/sources";
import { PillBadge, StatusBadge } from "./KnowledgeBadges";
import { ProviderIcon } from "./KnowledgeIcons";
import { useProfiles } from "./SourceProfiles";

export function IntervalSelect({ value, disabled, onChange }: {
  value: number; disabled: boolean; onChange: (minutes: number) => void;
}) {
  const { t } = useI18n();
  const labelFor = (n: number) => formatIntervalLabel(n, t);
  const hasStandard = (intervals as readonly number[]).includes(value);

  return (
    <div className="inline-flex items-center gap-2">
      <span className="text-xs text-[var(--text-muted)]">{t("kb.interval")}</span>
      <Select value={String(value)} disabled={disabled} onValueChange={next => { if (next != null) onChange(Number(next)); }}>
        <SelectTrigger className="h-8 w-[124px] bg-[var(--bg-panel)] text-xs">
          <SelectValue>{labelFor(value)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {intervals.map(n => (
            <SelectItem key={n} value={String(n)}>{labelFor(n)}</SelectItem>
          ))}
          {!hasStandard && (
            <SelectItem value={String(value)}>{labelFor(value)}</SelectItem>
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

export function useSourceTasks(account: string, base: number, writable: boolean, refreshDocs: () => void) {
  const [sources, setSources] = useState<Source[]>([]);
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  useEffect(() => {
    if (!writable) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    async function load() {
      try {
        const { data } = await haze<{ sources: Source[] }>(sourcePath(base), account, { signal });
        if (signal.aborted) return;
        setSources(data.sources);
        setError("");
        if (polling || revision) refreshDocs();
        if (data.sources.some(row => working(row.status))) {
          polling = true;
          timer = setTimeout(load, 3000);
        }
      } catch (cause) { if (!signal.aborted) setError(sourceError(cause)); }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [account, base, writable, revision, refreshDocs]);
  return { sources, error, reload: () => reload(n => n + 1) };
}

type Run = { id?: number; status: string; started_at: string; finished_at?: string; error_code?: string; changed: number; removed: number };

export function SourceTasks({
  account,
  tasks,
  documents,
  focusSourceId = null,
  onAddProfile,
  onClose,
}: {
  account: string;
  documents: KnowledgeDocument[];
  tasks: ReturnType<typeof useSourceTasks>;
  focusSourceId?: number | null;
  onAddProfile?: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const list = useProfiles(account);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revokeTarget, setRevokeTarget] = useState<Source | null>(null);
  const [selectedProfile, setSelectedProfile] = useState<Record<number, string>>({});
  const [runsBySource, setRunsBySource] = useState<Record<number, Run[]>>({});
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const visibleSources = focusSourceId != null
    ? tasks.sources.filter(row => row.id === focusSourceId)
    : tasks.sources;

  // Automatically load sync runs for visible sources (matching Haze KnowledgeSources)
  const visibleIdsKey = visibleSources.map(row => `${row.id}:${row.status}:${row.last_success_at ?? ""}`).join("|");
  useEffect(() => {
    if (!visibleSources.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all(
      visibleSources.map(async row => {
        try {
          const { data } = await haze<Run[]>(`knowledge-sources/${row.id}/runs`, account, { signal });
          return [row.id, data] as const;
        } catch {
          return [row.id, [] as Run[]] as const;
        }
      }),
    ).then(entries => {
      if (!signal.aborted) setRunsBySource(Object.fromEntries(entries));
    });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, visibleIdsKey]);

  async function runAction(id: number, action: "sync" | "restore" | "interval" | "revoke", payload?: object) {
    if (busy) return false;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const method = { sync: "POST", restore: "POST", interval: "PATCH", revoke: "DELETE" }[action];
      const path = "knowledge-sources/" + id + (method === "POST" ? "/" + action : "");
      await haze(path, account, { method, body: payload ? JSON.stringify(payload) : undefined, signal: controller.signal });
      if (controller.signal.aborted) return false;
      tasks.reload();
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) setError(sourceError(cause));
      return false;
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
        <DialogContent className="max-w-xl">
          <DialogHeader className="border-b border-[var(--border)] px-6 py-4 pr-10">
            <DialogTitle className="text-base font-bold text-[var(--text)]">
              {focusSourceId != null ? t("kb.syncManage") : t("kb.tasks")}
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4 px-6 py-4 text-xs">
            {(error || tasks.error || list.error) && (
              <div role="alert" className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-2.5 text-xs text-[var(--danger)]">
                {t("kb." + (error || tasks.error || list.error))}
              </div>
            )}

            {!visibleSources.length && !tasks.error && (
              <div className="rounded-xl border border-dashed border-[var(--border)] py-12 text-center text-xs text-[var(--text-muted)]">
                {t("kb.noTasks")}
              </div>
            )}

            {visibleSources.map(row => {
              const sourceRuns = runsBySource[row.id];
              const isSyncing = working(row.status);
              const options = list.profiles?.filter(p => p.provider === row.provider) ?? [];
              const selectedProfileObj = options.find(p => p.id === selectedProfile[row.id]);
              const profileId = selectedProfileObj?.id ?? "";
              const linkedDocNames = documents.filter(doc => doc.source_id === row.id).map(doc => doc.title).join(" · ");

              return (
                <div key={row.id} className="space-y-4">
                  <section className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <ProviderIcon provider={row.provider} />
                          <h3 className="break-words text-sm font-semibold text-[var(--text)]">{row.name}</h3>
                          <PillBadge>{t("kb." + row.provider)}</PillBadge>
                          <StatusBadge status={row.status} label={t("kb." + row.status)} />
                        </div>
                        {linkedDocNames && (
                          <LabelTooltip content={linkedDocNames}>
                            <p className="truncate text-xs text-[var(--text-muted)]">{linkedDocNames}</p>
                          </LabelTooltip>
                        )}
                        <p className="tabular-nums text-xs text-[var(--text-muted)]">
                          {t("kb.lastSync")} <span className="text-[var(--text)]">{row.last_success_at ? new Date(row.last_success_at).toLocaleString() : "—"}</span>
                        </p>
                      </div>

                      {row.status !== "revoked" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 shrink-0 px-2.5 text-xs text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
                          disabled={busy}
                          onClick={() => setRevokeTarget(row)}
                        >
                          {t("kb.revoke")}
                        </Button>
                      )}
                    </div>

                    {row.status === "revoked" ? (
                      <div className="space-y-2 border-t border-[var(--border)] pt-3">
                        <p className="text-xs text-[var(--text-muted)]">{t("kb.restoreHint")}</p>
                        <div className="flex flex-wrap items-center gap-2">
                          {options.length > 0 && (
                            <Select value={profileId} disabled={busy} onValueChange={id => setSelectedProfile(prev => ({ ...prev, [row.id]: id ?? "" }))}>
                              <SelectTrigger className="h-8 min-w-0 flex-1 bg-[var(--bg-panel)] text-xs" aria-label={t("kb.chooseProfile")}>
                                <SelectValue>{selectedProfileObj ? selectedProfileObj.name : t("kb.chooseProfile")}</SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                {options.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          )}
                          {onAddProfile && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => {
                                onClose();
                                onAddProfile();
                              }}
                            >
                              {t("kb.addProfile")}
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy || !profileId}
                            onClick={() => void runAction(row.id, "restore", { provider: row.provider, profile_id: profileId })}
                          >
                            {t("kb.restore")}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                        <IntervalSelect
                          value={row.interval_minutes}
                          disabled={busy || isSyncing}
                          onChange={interval_minutes => void runAction(row.id, "interval", { interval_minutes })}
                        />
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 gap-1.5 px-3 text-xs"
                          disabled={busy || isSyncing}
                          onClick={() => void runAction(row.id, "sync")}
                        >
                          <RefreshCwIcon size={13} className={isSyncing ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
                          <span>{row.status === "failed" ? t("kb.retry") : t("kb.syncNow")}</span>
                        </Button>
                      </div>
                    )}
                  </section>

                  <section className="space-y-2">
                    <h4 className="px-0.5 text-xs font-semibold text-[var(--text)]">{t("kb.runs")}</h4>
                    <div className="max-h-[210px] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                      {!sourceRuns ? (
                        <p className="py-8 text-center text-xs text-[var(--text-muted)]">{t("kb.loading")}</p>
                      ) : !sourceRuns.length ? (
                        <p className="py-8 text-center text-xs text-[var(--text-muted)]">{t("kb.noRuns")}</p>
                      ) : (
                        <ul className="divide-y divide-[var(--border)] text-xs">
                          {sourceRuns.map((item, idx) => (
                            <li key={item.id ?? idx} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)]">
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <StatusBadge status={item.status} label={t("kb." + item.status)} />
                                <span className="font-mono tabular-nums text-[var(--text-muted)]">
                                  {new Date(item.started_at).toLocaleString()}
                                </span>
                                {item.error_code && (
                                  <span className="font-medium text-[var(--danger)]">{item.error_code}</span>
                                )}
                              </div>
                              <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                                {t("kb.runChanges", { count: item.changed, removed: item.removed })}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </section>
                </div>
              );
            })}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(revokeTarget)} onOpenChange={open => { if (!open && !busy) setRevokeTarget(null); }}>
        <AlertDialogContent className="w-[min(24rem,calc(100vw-2rem))] p-5">
          <AlertDialogTitle className="text-left text-base">{t("kb.revoke")}</AlertDialogTitle>
          <AlertDialogDescription className="mt-2 text-left">{t("kb.taskWarning")}</AlertDialogDescription>
          <div className="mt-5 flex items-center justify-end gap-2">
            <AlertDialogCancel disabled={busy} className="flex-none" onClick={() => setRevokeTarget(null)}>
              {t("kb.cancel")}
            </AlertDialogCancel>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (!revokeTarget) return;
                void runAction(revokeTarget.id, "revoke").then(ok => {
                  if (ok) {
                    setRevokeTarget(null);
                    if (focusSourceId != null) onClose();
                  }
                });
              }}
            >
              {t("kb.revoke")}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
