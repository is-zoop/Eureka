"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  FolderOpenIcon,
  GitBranchIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { notify } from "@/features/workspace/shared/notification-store";
import { appCredentialCommand } from "@/features/automation/runtime/automation-app-secrets";
import { SettingsCard, SettingsLayout, SettingsRow, SettingsSection } from "../../../components/SettingsLayout";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { LabelTooltip } from "@/components/ui/tooltip";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../../components/ui/collapsible";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Skeleton } from "../../../components/ui/skeleton";
import {
  formatStorageBytes,
  type DeviceStorageFolderItem,
  type DeviceStorageMediaTarget,
  type DeviceStorageOldSessionItem,
  type DeviceStorageSnapshot,
  type DeviceStorageWorktreeItem,
} from "../shared/device-storage";

export interface DeviceStorageSettingsProps {
  onOpenArchive?: () => void;
  onSessionDeleted?: (id: string) => void;
}

type ModalKind = "worktrees" | "oldSessions" | "media" | null;
type OldSessionFilter = "all" | "30d" | "90d" | "large";

const DAY_MS = 24 * 60 * 60 * 1000;
const LARGE_SESSION_BYTES = 50 * 1024 * 1024;

const CATEGORY_META = [
  { key: "sessions", color: "#b45309", labelKey: "storage.catSessions" },
  { key: "worktrees", color: "#16a34a", labelKey: "storage.catWorktrees" },
  { key: "media", color: "#2563eb", labelKey: "storage.catMedia" },
  { key: "automation", color: "#7c3aed", labelKey: "storage.catAutomation" },
  { key: "other", color: "#71717a", labelKey: "storage.catOther" },
] as const;

function formatRelativeDate(iso: string, locale: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "—";
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(time));
  } catch {
    return iso.slice(0, 10);
  }
}

function formatScanTime(ts: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(ts));
  } catch {
    return "";
  }
}

export function DeviceStorageSettings({ onOpenArchive, onSessionDeleted }: DeviceStorageSettingsProps) {
  const { locale, t } = useI18n();
  const [snapshot, setSnapshot] = useState<DeviceStorageSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [openModal, setOpenModal] = useState<ModalKind>(null);

  // Worktrees modal state
  const [removingWorktreeId, setRemovingWorktreeId] = useState<string | null>(null);
  const [forceConfirmWorktree, setForceConfirmWorktree] = useState<DeviceStorageWorktreeItem | null>(null);

  // Old sessions modal state
  const [sessionFilter, setSessionFilter] = useState<OldSessionFilter>("all");
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(() => new Set());
  const [confirmingDeleteSessions, setConfirmingDeleteSessions] = useState(false);
  const [deletingSessions, setDeletingSessions] = useState(false);

  // Media & residual modal state
  const [selectedMediaTargets, setSelectedMediaTargets] = useState<Set<DeviceStorageMediaTarget>>(() => new Set());
  const [selectedRetainedAppIds, setSelectedRetainedAppIds] = useState<Set<string>>(() => new Set());
  const [cleaningMedia, setCleaningMedia] = useState(false);

  // Folder open state
  const [openingFolderId, setOpeningFolderId] = useState<string | null>(null);

  const loadStorage = useCallback(async (options?: { silent?: boolean; signal?: AbortSignal }) => {
    const silent = options?.silent === true;
    if (silent) setRefreshing(true);
    else setLoading(true);
    setLoadFailed(false);
    try {
      const url = silent ? "/api/settings/device-storage?refresh=1" : "/api/settings/device-storage";
      const response = await fetch(url, {
        cache: "no-store",
        signal: options?.signal,
      });
      if (!response.ok) throw new Error("storage_scan_failed");
      const data = await response.json() as DeviceStorageSnapshot;
      if (!options?.signal?.aborted) setSnapshot(data);
    } catch {
      if (!options?.signal?.aborted) {
        if (!silent) setLoadFailed(true);
        else notify({ type: "error", message: t("storage.loadFailed") });
      }
    } finally {
      if (!options?.signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [t]);

  useEffect(() => {
    const controller = new AbortController();
    void loadStorage({ signal: controller.signal });
    return () => controller.abort();
  }, [loadStorage]);

  const maxProjectBytes = useMemo(() => {
    if (!snapshot?.projects.length) return 1;
    return Math.max(1, ...snapshot.projects.map((p) => p.bytes));
  }, [snapshot]);

  const cleanableTotalBytes = useMemo(() => {
    if (!snapshot) return 0;
    const retainedBytes = snapshot.cleanable.retainedApps.reduce((sum, item) => sum + item.bytes, 0);
    return snapshot.cleanable.generatedImages.bytes + snapshot.cleanable.recordings.bytes + retainedBytes;
  }, [snapshot]);

  const filteredOldSessions = useMemo(() => {
    if (!snapshot) return [] as DeviceStorageOldSessionItem[];
    const now = snapshot.scannedAt || Date.now();
    return snapshot.oldSessions.filter((item) => {
      if (sessionFilter === "all") return true;
      if (sessionFilter === "large") return item.bytes >= LARGE_SESSION_BYTES;
      const lastMs = Date.parse(item.lastActiveAt);
      if (!Number.isFinite(lastMs)) return false;
      const ageDays = (now - lastMs) / DAY_MS;
      return sessionFilter === "30d" ? ageDays >= 30 : ageDays >= 90;
    });
  }, [snapshot, sessionFilter]);

  const selectedSessionStats = useMemo(() => {
    if (!snapshot) return { count: 0, bytes: 0 };
    let count = 0;
    let bytes = 0;
    for (const item of snapshot.oldSessions) {
      if (selectedSessionIds.has(item.id)) {
        count += 1;
        bytes += item.bytes;
      }
    }
    return { count, bytes };
  }, [snapshot, selectedSessionIds]);

  const allFilteredSelected = filteredOldSessions.length > 0 && filteredOldSessions.every((s) => selectedSessionIds.has(s.id));
  const someFilteredSelected = !allFilteredSelected && filteredOldSessions.some((s) => selectedSessionIds.has(s.id));

  const selectedMediaBytes = useMemo(() => {
    if (!snapshot) return 0;
    let bytes = 0;
    if (selectedMediaTargets.has("generatedImages")) bytes += snapshot.cleanable.generatedImages.bytes;
    if (selectedMediaTargets.has("recordings")) bytes += snapshot.cleanable.recordings.bytes;
    for (const app of snapshot.cleanable.retainedApps) {
      if (selectedRetainedAppIds.has(app.id)) bytes += app.bytes;
    }
    return bytes;
  }, [snapshot, selectedMediaTargets, selectedRetainedAppIds]);

  const selectedMediaCount = selectedMediaTargets.size + selectedRetainedAppIds.size;

  function openOldSessionsModal() {
    setSessionFilter("all");
    setSelectedSessionIds(new Set());
    setConfirmingDeleteSessions(false);
    setOpenModal("oldSessions");
  }

  function openMediaModal() {
    const nextMedia = new Set<DeviceStorageMediaTarget>();
    const nextApps = new Set<string>();
    if (snapshot) {
      if (snapshot.cleanable.generatedImages.bytes > 0) nextMedia.add("generatedImages");
      if (snapshot.cleanable.recordings.bytes > 0) nextMedia.add("recordings");
      for (const app of snapshot.cleanable.retainedApps) nextApps.add(app.id);
    }
    setSelectedMediaTargets(nextMedia);
    setSelectedRetainedAppIds(nextApps);
    setOpenModal("media");
  }

  function openWorktreesModal() {
    setForceConfirmWorktree(null);
    setOpenModal("worktrees");
  }

  function toggleAllFilteredSessions(checked: boolean) {
    setConfirmingDeleteSessions(false);
    setSelectedSessionIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredOldSessions) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  }

  function toggleSessionSelection(id: string, checked: boolean) {
    setConfirmingDeleteSessions(false);
    setSelectedSessionIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function handleRemoveWorktree(wt: DeviceStorageWorktreeItem, force: boolean) {
    if (wt.dirty && !force) {
      setForceConfirmWorktree(wt);
      return;
    }
    setRemovingWorktreeId(wt.id);
    try {
      const response = await fetch("/api/worktrees", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: wt.projectRoot, path: wt.path, force }),
      });
      const data = await response.json().catch(() => ({})) as { error?: string; dirty?: boolean };
      if (response.status === 409 && data.dirty && !force) {
        setForceConfirmWorktree({ ...wt, dirty: true });
        return;
      }
      if (!response.ok) {
        throw new Error(data.error || t("storage.worktreeRemoveFailed"));
      }
      setForceConfirmWorktree(null);
      notify({
        type: "success",
        message: t("storage.worktreeRemoved", { branch: wt.branch || wt.projectName }),
      });
      await loadStorage({ silent: true });
    } catch (error) {
      notify({
        type: "error",
        message: error instanceof Error ? error.message : t("storage.worktreeRemoveFailed"),
      });
    } finally {
      setRemovingWorktreeId(null);
    }
  }

  async function handleDeleteSelectedSessions() {
    if (!snapshot || selectedSessionIds.size === 0) return;
    setDeletingSessions(true);
    const idsToDelete = [...selectedSessionIds];
    let deletedCount = 0;
    let freedBytes = 0;
    const sizeById = new Map(snapshot.oldSessions.map((s) => [s.id, s.bytes]));

    try {
      for (const id of idsToDelete) {
        const response = await fetch(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
        if (response.ok) {
          deletedCount += 1;
          freedBytes += sizeById.get(id) ?? 0;
          onSessionDeleted?.(id);
        }
      }
      if (deletedCount === 0) {
        notify({ type: "error", message: t("storage.sessionsDeleteFailed") });
      } else {
        notify({
          type: "success",
          message: t("storage.sessionsDeleted", {
            count: deletedCount,
            size: formatStorageBytes(freedBytes),
          }),
        });
      }
      setSelectedSessionIds(new Set());
      setConfirmingDeleteSessions(false);
      await loadStorage({ silent: true });
    } catch {
      notify({ type: "error", message: t("storage.sessionsDeleteFailed") });
    } finally {
      setDeletingSessions(false);
    }
  }

  async function handleCleanMediaAndResidual() {
    if (!snapshot || selectedMediaCount === 0) return;
    setCleaningMedia(true);
    let totalFreed = 0;
    let skippedActive = 0;
    let failures = 0;

    try {
      if (selectedMediaTargets.size > 0) {
        const response = await fetch("/api/settings/device-storage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "clean-media",
            targets: [...selectedMediaTargets],
          }),
        });
        const data = await response.json().catch(() => ({})) as {
          removedBytes?: number;
          skippedActive?: number;
          error?: string;
        };
        if (!response.ok) {
          failures += 1;
        } else {
          totalFreed += data.removedBytes ?? 0;
          skippedActive += data.skippedActive ?? 0;
        }
      }

      if (selectedRetainedAppIds.size > 0) {
        const { automationOwnerKey, automationRuntimeId, retainedApps } = snapshot.cleanable;
        const appMap = new Map(retainedApps.map((item) => [item.id, item]));
        for (const appId of selectedRetainedAppIds) {
          const app = appMap.get(appId);
          if (!app) continue;
          try {
            if (automationOwnerKey) {
              await appCredentialCommand(automationOwnerKey, app.id, "clear").catch(() => undefined);
            }
            const response = await fetch("/api/automation/apps", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "clear-data",
                id: app.id,
                revision: 0,
                ownerKey: automationOwnerKey,
                runtimeId: automationRuntimeId,
                confirmAppId: app.id,
              }),
            });
            if (!response.ok) failures += 1;
            else totalFreed += app.bytes;
          } catch {
            failures += 1;
          }
        }
      }

      if (failures > 0 && totalFreed === 0) {
        notify({ type: "error", message: t("storage.cleanMediaFailed") });
      } else if (skippedActive > 0) {
        notify({
          type: "warning",
          message: t("storage.cleanMediaPartial", {
            size: formatStorageBytes(totalFreed),
            count: skippedActive,
          }),
        });
      } else {
        notify({
          type: "success",
          message: t("storage.cleanMediaSuccess", { size: formatStorageBytes(totalFreed) }),
        });
      }
      setOpenModal(null);
      await loadStorage({ silent: true });
    } finally {
      setCleaningMedia(false);
    }
  }

  async function handleOpenFolder(folder: DeviceStorageFolderItem) {
    setOpeningFolderId(folder.id);
    try {
      const response = await fetch("/api/settings/device-storage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "open-folder", folderId: folder.id }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error || t("storage.openFolderFailed"));
      }
    } catch (error) {
      notify({
        type: "error",
        message: error instanceof Error ? error.message : t("storage.openFolderFailed"),
      });
    } finally {
      setOpeningFolderId(null);
    }
  }

  function folderLabel(folder: DeviceStorageFolderItem): string {
    if (folder.kind === "agentDir") return t("storage.folderAgentDir");
    if (folder.kind === "appDataDir") return t("storage.folderAppDataDir");
    return t("storage.folderWorktreesRoot", { name: folder.name });
  }

  return (
    <SettingsLayout
      title={t("storage.title")}
      description={t("storage.description")}
      actions={
        <Button
          variant="outline"
          size="sm"
          disabled={loading || refreshing}
          onClick={() => void loadStorage({ silent: Boolean(snapshot) })}
        >
          <RefreshCwIcon
            size={14}
            strokeWidth={1.75}
            className={loading || refreshing ? "animate-spin" : ""}
            aria-hidden="true"
          />
          {t("storage.refresh")}
        </Button>
      }
    >
      {loading && !snapshot ? (
        <div className="space-y-4">
          <SettingsCard className="space-y-4 p-5">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-3.5 w-full rounded-full" />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {Array.from({ length: 5 }, (_, idx) => (
                <Skeleton key={idx} className="h-10 w-full" />
              ))}
            </div>
          </SettingsCard>
          <SettingsCard className="divide-y divide-[var(--border)] px-4">
            {Array.from({ length: 4 }, (_, idx) => (
              <div key={idx} className="flex items-center justify-between gap-4 py-3.5">
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3.5 w-64" />
                </div>
                <Skeleton className="h-7 w-16" />
              </div>
            ))}
          </SettingsCard>
        </div>
      ) : loadFailed || !snapshot ? (
        <SettingsCard className="flex flex-col items-start gap-3 p-5">
          <p className="text-sm text-[var(--text-muted)]">{t("storage.loadFailed")}</p>
          <Button variant="outline" size="sm" onClick={() => void loadStorage()}>
            {t("storage.retry")}
          </Button>
        </SettingsCard>
      ) : (
        <>
          {/* Overview Card */}
          <SettingsCard className="p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-medium text-[var(--text-muted)]">
                  {t("storage.usageSummaryLabel")}
                </span>
                <span className="text-xl font-semibold tracking-tight tabular-nums text-[var(--text)]">
                  {formatStorageBytes(snapshot.totalBytes)}
                </span>
              </div>
              <span className="text-xs tabular-nums text-[var(--text-muted)]">
                {t("storage.lastScanned", { time: formatScanTime(snapshot.scannedAt, locale) })}
              </span>
            </div>

            {/* 5-category segmented bar */}
            <div
              className="mt-4 flex h-3.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]"
              role="img"
              aria-label={t("storage.usageBarLabel", { total: formatStorageBytes(snapshot.totalBytes) })}
            >
              {snapshot.totalBytes > 0 && CATEGORY_META.map((cat) => {
                const value = snapshot.categories[cat.key];
                if (value <= 0) return null;
                const pct = (value / snapshot.totalBytes) * 100;
                return (
                  <LabelTooltip key={cat.key} content={`${t(cat.labelKey)}: ${formatStorageBytes(value)} (${pct.toFixed(1)}%)`}>
                    <div
                      style={{ width: `${pct}%`, backgroundColor: cat.color }}
                      className="h-full min-w-[3px] transition-[width] duration-300"
                    />
                  </LabelTooltip>
                );
              })}
            </div>

            {/* Legend */}
            <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-5">
              {CATEGORY_META.map((cat) => (
                <div key={cat.key} className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: cat.color }}
                      aria-hidden="true"
                    />
                    <span className="truncate text-xs text-[var(--text-muted)]">{t(cat.labelKey)}</span>
                  </div>
                  <p className="mt-0.5 pl-4 text-sm font-medium tabular-nums text-[var(--text)]">
                    {formatStorageBytes(snapshot.categories[cat.key])}
                  </p>
                </div>
              ))}
            </div>

            {/* Collapsible project session breakdown */}
            <div className="mt-4 border-t border-[var(--border)] pt-3">
              <Collapsible open={projectsOpen} onOpenChange={setProjectsOpen}>
                <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-xs font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text)]">
                  <ChevronRightIcon
                    size={14}
                    strokeWidth={1.75}
                    className={`shrink-0 transition-transform duration-150 ${projectsOpen ? "rotate-90" : ""}`}
                    aria-hidden="true"
                  />
                  <span>{t("storage.projectBreakdown")}</span>
                  <span className="ml-1 tabular-nums text-[var(--text-muted)]">
                    ({snapshot.projects.length})
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-3">
                  {snapshot.projects.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">{t("storage.noProjectSessions")}</p>
                  ) : (
                    <div className="space-y-2.5">
                      {snapshot.projects.map((project) => {
                        const pct = Math.max(2, Math.round((project.bytes / maxProjectBytes) * 100));
                        const displayName = project.isSubagent ? t("storage.subagentProject") : project.name;
                        return (
                          <div key={project.key} className="flex items-center gap-3 text-xs">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <LabelTooltip content={project.path || displayName}>
                                  <span className="truncate font-medium text-[var(--text)]">
                                    {displayName}
                                  </span>
                                </LabelTooltip>
                                <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                                  {t("storage.sessionCount", { count: project.sessionCount })} · {formatStorageBytes(project.bytes)}
                                </span>
                              </div>
                              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                                <div
                                  className="h-full rounded-full"
                                  style={{ width: `${pct}%`, backgroundColor: "#b45309" }}
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </div>
          </SettingsCard>

          {/* This Device Section */}
          <SettingsSection
            title={t("storage.thisDevice")}
            description={t("storage.thisDeviceDescription")}
          >
            <SettingsCard className="divide-y divide-[var(--border)] px-4">
              <SettingsRow
                label={t("storage.manageWorktrees")}
                description={
                  snapshot.worktrees.length > 0
                    ? t("storage.manageWorktreesSummary", {
                        count: snapshot.worktrees.length,
                        size: formatStorageBytes(snapshot.categories.worktrees),
                      })
                    : t("storage.manageWorktreesEmpty")
                }
              >
                <Button variant="outline" size="sm" onClick={openWorktreesModal}>
                  {t("storage.manage")}
                </Button>
              </SettingsRow>

              <SettingsRow
                label={t("storage.archivedSessions")}
                description={
                  snapshot.archived.count > 0
                    ? t("storage.archivedSessionsSummary", {
                        count: snapshot.archived.count,
                        size: formatStorageBytes(snapshot.archived.bytes),
                      })
                    : t("storage.archivedSessionsEmpty")
                }
              >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!onOpenArchive}
                  onClick={() => onOpenArchive?.()}
                >
                  {t("storage.goToManage")}
                  <ArrowRightIcon size={13} strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </SettingsRow>

              <SettingsRow
                label={t("storage.cleanOldSessions")}
                description={t("storage.cleanOldSessionsDescription")}
              >
                <Button variant="outline" size="sm" onClick={openOldSessionsModal}>
                  {t("storage.inspect")}
                </Button>
              </SettingsRow>

              <SettingsRow
                label={t("storage.cleanMediaResidual")}
                description={
                  cleanableTotalBytes > 0
                    ? t("storage.cleanMediaResidualSummary", {
                        size: formatStorageBytes(cleanableTotalBytes),
                      })
                    : t("storage.cleanMediaResidualEmpty")
                }
              >
                <Button variant="outline" size="sm" onClick={openMediaModal}>
                  {t("storage.clean")}
                </Button>
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>

          {/* Folder Usage Section */}
          <SettingsSection title={t("storage.folderUsage")}>
            <SettingsCard className="divide-y divide-[var(--border)] px-4">
              {snapshot.folders.map((folder) => (
                <SettingsRow
                  key={folder.id}
                  label={folderLabel(folder)}
                  description={folder.path}
                >
                  <span className="text-sm font-medium tabular-nums text-[var(--text-muted)]">
                    {formatStorageBytes(folder.bytes)}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!folder.exists || openingFolderId === folder.id}
                    onClick={() => void handleOpenFolder(folder)}
                  >
                    <FolderOpenIcon size={13} strokeWidth={1.75} aria-hidden="true" />
                    {t("storage.browse")}
                  </Button>
                </SettingsRow>
              ))}
            </SettingsCard>
          </SettingsSection>

          {/* Modal 1: Worktrees Manager */}
          <Dialog
            open={openModal === "worktrees"}
            onOpenChange={(open) => {
              if (!open) {
                setForceConfirmWorktree(null);
                setOpenModal(null);
              }
            }}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("storage.worktreesModalTitle")}</DialogTitle>
                <DialogDescription>{t("storage.worktreesModalDescription")}</DialogDescription>
              </DialogHeader>
              <DialogBody className="space-y-3">
                {forceConfirmWorktree && (
                  <div
                    role="alert"
                    className="flex flex-col gap-2.5 rounded-[var(--radius-control)] border border-[var(--danger)]/35 bg-[var(--danger)]/10 p-3 text-xs text-[var(--text)]"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangleIcon size={15} className="mt-0.5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
                      <p className="leading-relaxed">
                        {t("storage.worktreeDirtyWarning", {
                          branch: forceConfirmWorktree.branch || forceConfirmWorktree.projectName,
                        })}
                      </p>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={removingWorktreeId !== null}
                        onClick={() => setForceConfirmWorktree(null)}
                      >
                        {t("storage.cancel")}
                      </Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={removingWorktreeId !== null}
                        onClick={() => void handleRemoveWorktree(forceConfirmWorktree, true)}
                      >
                        {t("storage.forceRemove")}
                      </Button>
                    </div>
                  </div>
                )}

                {snapshot.worktrees.length === 0 ? (
                  <p className="py-6 text-center text-sm text-[var(--text-muted)]">
                    {t("storage.manageWorktreesEmpty")}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border)] rounded-[var(--radius-control)] border border-[var(--border)]">
                    {snapshot.worktrees.map((wt) => {
                      const busy = removingWorktreeId === wt.id;
                      return (
                        <div key={wt.id} className="flex items-center justify-between gap-3 p-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-medium text-[var(--text)]">
                                {wt.projectName}
                              </span>
                              {wt.branch && (
                                <span className="inline-flex max-w-[200px] items-center gap-1 truncate rounded bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                  <GitBranchIcon size={11} aria-hidden="true" />
                                  <span className="truncate">{wt.branch}</span>
                                </span>
                              )}
                              <span
                                className={
                                  wt.dirty
                                    ? "inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-[var(--danger)]/12 text-[var(--danger)]"
                                    : "inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-[var(--status-success-bg)] text-[var(--status-success)]"
                                }
                              >
                                {wt.dirty ? t("storage.worktreeDirty") : t("storage.worktreeClean")}
                              </span>
                            </div>
                            <LabelTooltip content={wt.path}>
                              <p className="mt-1 truncate font-mono text-xs text-[var(--text-muted)]">
                                {wt.path}
                              </p>
                            </LabelTooltip>
                          </div>
                          <div className="flex shrink-0 items-center gap-2.5">
                            <span className="text-xs font-medium tabular-nums text-[var(--text-muted)]">
                              {formatStorageBytes(wt.bytes)}
                            </span>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={removingWorktreeId !== null}
                              onClick={() => void handleRemoveWorktree(wt, false)}
                            >
                              {busy ? t("storage.removing") : t("storage.remove")}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </DialogBody>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpenModal(null)}>
                  {t("storage.close")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Modal 2: Old Sessions Cleanup */}
          <Dialog
            open={openModal === "oldSessions"}
            onOpenChange={(open) => {
              if (!open && !deletingSessions) {
                setConfirmingDeleteSessions(false);
                setOpenModal(null);
              }
            }}
          >
            <DialogContent className="w-[min(700px,calc(100vw-32px))]">
              <DialogHeader>
                <DialogTitle>{t("storage.oldSessionsModalTitle")}</DialogTitle>
                <DialogDescription>{t("storage.oldSessionsModalDescription")}</DialogDescription>
              </DialogHeader>
              <DialogBody className="space-y-3">
                {/* Filter pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    { id: "all", labelKey: "storage.filterAll" },
                    { id: "30d", labelKey: "storage.filter30d" },
                    { id: "90d", labelKey: "storage.filter90d" },
                    { id: "large", labelKey: "storage.filterLarge" },
                  ] as const).map((pill) => {
                    const active = sessionFilter === pill.id;
                    return (
                      <Button
                        key={pill.id}
                        variant={active ? "default" : "outline"}
                        size="sm"
                        disabled={deletingSessions}
                        onClick={() => {
                          setSessionFilter(pill.id);
                          setConfirmingDeleteSessions(false);
                        }}
                      >
                        {t(pill.labelKey)}
                      </Button>
                    );
                  })}
                </div>

                {filteredOldSessions.length === 0 ? (
                  <p className="py-8 text-center text-sm text-[var(--text-muted)]">
                    {t("storage.noMatchingSessions")}
                  </p>
                ) : (
                  <div className="overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)]">
                    <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-hover)]/50 px-3 py-2">
                      <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--text)]">
                        <Checkbox
                          checked={allFilteredSelected}
                          indeterminate={someFilteredSelected}
                          disabled={deletingSessions}
                          onCheckedChange={(checked) => toggleAllFilteredSessions(Boolean(checked))}
                        />
                        <span>{t("storage.selectAllFiltered", { count: filteredOldSessions.length })}</span>
                      </label>
                    </div>
                    <div className="max-h-[340px] divide-y divide-[var(--border)] overflow-y-auto">
                      {filteredOldSessions.map((item) => {
                        const checked = selectedSessionIds.has(item.id);
                        return (
                          <label
                            key={item.id}
                            className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-[var(--bg-hover)]/40"
                          >
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <Checkbox
                                className="mt-0.5"
                                checked={checked}
                                disabled={deletingSessions}
                                onCheckedChange={(next) => toggleSessionSelection(item.id, Boolean(next))}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-[var(--text)]">
                                    {item.title}
                                  </span>
                                  {item.kind === "subagent" && (
                                    <span className="shrink-0 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                                      {t("storage.kindSubagent")}
                                    </span>
                                  )}
                                  {item.archived && (
                                    <span className="shrink-0 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                                      {t("storage.badgeArchived")}
                                    </span>
                                  )}
                                </div>
                                <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                                  {item.projectName} · {formatRelativeDate(item.lastActiveAt, locale)}
                                </p>
                              </div>
                            </div>
                            <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--text-muted)]">
                              {formatStorageBytes(item.bytes)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {confirmingDeleteSessions && selectedSessionStats.count > 0 && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--danger)]/35 bg-[var(--danger)]/10 p-3 text-xs text-[var(--text)]"
                  >
                    <AlertTriangleIcon size={15} className="mt-0.5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
                    <p className="leading-relaxed">
                      {t("storage.confirmDeleteSessionsWarning", {
                        count: selectedSessionStats.count,
                        size: formatStorageBytes(selectedSessionStats.bytes),
                      })}
                    </p>
                  </div>
                )}
              </DialogBody>
              <DialogFooter className="items-center justify-between">
                <span className="text-xs tabular-nums text-[var(--text-muted)]">
                  {t("storage.selectedSummary", {
                    count: selectedSessionStats.count,
                    size: formatStorageBytes(selectedSessionStats.bytes),
                  })}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    disabled={deletingSessions}
                    onClick={() => {
                      if (confirmingDeleteSessions) setConfirmingDeleteSessions(false);
                      else setOpenModal(null);
                    }}
                  >
                    {t("storage.cancel")}
                  </Button>
                  {confirmingDeleteSessions ? (
                    <Button
                      variant="destructive"
                      disabled={deletingSessions || selectedSessionStats.count === 0}
                      onClick={() => void handleDeleteSelectedSessions()}
                    >
                      <Trash2Icon size={14} strokeWidth={1.75} aria-hidden="true" />
                      {deletingSessions ? t("storage.deleting") : t("storage.confirmPermanentDelete")}
                    </Button>
                  ) : (
                    <Button
                      variant="destructive"
                      disabled={deletingSessions || selectedSessionStats.count === 0}
                      onClick={() => setConfirmingDeleteSessions(true)}
                    >
                      <Trash2Icon size={14} strokeWidth={1.75} aria-hidden="true" />
                      {t("storage.permanentDelete")}
                    </Button>
                  )}
                </div>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Modal 3: Media & Residual Cleanup */}
          <Dialog
            open={openModal === "media"}
            onOpenChange={(open) => {
              if (!open && !cleaningMedia) setOpenModal(null);
            }}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("storage.mediaModalTitle")}</DialogTitle>
                <DialogDescription>{t("storage.mediaModalDescription")}</DialogDescription>
              </DialogHeader>
              <DialogBody className="space-y-2.5">
                {cleanableTotalBytes === 0 && snapshot.cleanable.retainedApps.length === 0 ? (
                  <p className="py-6 text-center text-sm text-[var(--text-muted)]">
                    {t("storage.cleanMediaResidualEmpty")}
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--border)] rounded-[var(--radius-control)] border border-[var(--border)]">
                    {/* Generated Images */}
                    <label
                      className={`flex items-center justify-between gap-3 p-3 ${
                        snapshot.cleanable.generatedImages.bytes > 0
                          ? "cursor-pointer hover:bg-[var(--bg-hover)]/40"
                          : "opacity-55"
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <Checkbox
                          className="mt-0.5"
                          checked={selectedMediaTargets.has("generatedImages")}
                          disabled={cleaningMedia || snapshot.cleanable.generatedImages.bytes === 0}
                          onCheckedChange={(checked) => {
                            setSelectedMediaTargets((prev) => {
                              const next = new Set(prev);
                              if (checked) next.add("generatedImages");
                              else next.delete("generatedImages");
                              return next;
                            });
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-[var(--text)]">
                            {t("storage.mediaGeneratedImages")}
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                            {t("storage.mediaGeneratedImagesDesc", {
                              count: snapshot.cleanable.generatedImages.count,
                            })}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--text-muted)]">
                        {formatStorageBytes(snapshot.cleanable.generatedImages.bytes)}
                      </span>
                    </label>

                    {/* Browser Recordings */}
                    <label
                      className={`flex items-center justify-between gap-3 p-3 ${
                        snapshot.cleanable.recordings.bytes > 0
                          ? "cursor-pointer hover:bg-[var(--bg-hover)]/40"
                          : "opacity-55"
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <Checkbox
                          className="mt-0.5"
                          checked={selectedMediaTargets.has("recordings")}
                          disabled={cleaningMedia || snapshot.cleanable.recordings.bytes === 0}
                          onCheckedChange={(checked) => {
                            setSelectedMediaTargets((prev) => {
                              const next = new Set(prev);
                              if (checked) next.add("recordings");
                              else next.delete("recordings");
                              return next;
                            });
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-[var(--text)]">
                            {t("storage.mediaRecordings")}
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                            {t("storage.mediaRecordingsDesc", {
                              count: snapshot.cleanable.recordings.count,
                            })}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--text-muted)]">
                        {formatStorageBytes(snapshot.cleanable.recordings.bytes)}
                      </span>
                    </label>

                    {/* Retained uninstalled automation app data */}
                    {snapshot.cleanable.retainedApps.map((app) => (
                      <label
                        key={app.id}
                        className="flex cursor-pointer items-center justify-between gap-3 p-3 hover:bg-[var(--bg-hover)]/40"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <Checkbox
                            className="mt-0.5"
                            checked={selectedRetainedAppIds.has(app.id)}
                            disabled={cleaningMedia}
                            onCheckedChange={(checked) => {
                              setSelectedRetainedAppIds((prev) => {
                                const next = new Set(prev);
                                if (checked) next.add(app.id);
                                else next.delete(app.id);
                                return next;
                              });
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-[var(--text)]">
                              {t("storage.mediaRetainedApp", { name: app.displayName })}
                            </p>
                            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                              {t("storage.mediaRetainedAppDesc")}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 text-xs font-medium tabular-nums text-[var(--text-muted)]">
                          {formatStorageBytes(app.bytes)}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </DialogBody>
              <DialogFooter className="items-center justify-between">
                <span className="text-xs tabular-nums text-[var(--text-muted)]">
                  {t("storage.estimatedFree", { size: formatStorageBytes(selectedMediaBytes) })}
                </span>
                <div className="flex items-center gap-2">
                  <Button variant="outline" disabled={cleaningMedia} onClick={() => setOpenModal(null)}>
                    {t("storage.cancel")}
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={cleaningMedia || selectedMediaCount === 0}
                    onClick={() => void handleCleanMediaAndResidual()}
                  >
                    {cleaningMedia ? t("storage.cleaning") : t("storage.confirmClean")}
                  </Button>
                </div>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
    </SettingsLayout>
  );
}
