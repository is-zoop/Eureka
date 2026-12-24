"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDownIcon,
  EyeIcon,
  FilePlusIcon,
  FolderIcon,
  FolderOpenIcon,
  LibraryIcon,
  Link2Icon,
  MinusCircleIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  Share2Icon,
  Trash2Icon,
  Undo2Icon,
  UploadIcon,
  UsersIcon,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { LabelTooltip, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { haze, KnowledgeError, type KnowledgeDocument, type KnowledgeInfo, type Library } from "../client/haze";
import { basePath, publicationChange } from "../client/management";
import { working } from "../client/sources";
import { DocumentEditorDialog } from "./DocumentEditorDialog";
import { DocumentPreviewSheet } from "./DocumentPreviewSheet";
import { ExternalImport } from "./ExternalImport";
import { PillBadge, RefreshButton, StatusBadge } from "./KnowledgeBadges";
import { DocumentTypeIcon } from "./KnowledgeIcons";
import { LocalFolderSyncDialog, useLocalFolderSync } from "./LocalFolderSync";
import { PublicationDialog } from "./PublicationDialog";
import { Search } from "./Search";
import { ShareDialog } from "./ShareDialog";
import { SourceTasks, useSourceTasks } from "./SourceTasks";
import { useLibraryManagement } from "./useLibraryManagement";

type Action =
  | { mode: "preview" | "replace" | "deleteDocument" | "editDocument"; doc: KnowledgeDocument }
  | { mode: "upload" | "newDocument"; doc?: undefined };

export function Documents({
  library,
  info,
  account,
  onManage,
  onOpenProfiles,
  refresh,
}: {
  library: Library;
  info: KnowledgeInfo;
  account: string;
  onManage: (mode: "edit" | "delete") => void;
  onOpenProfiles?: () => void;
  refresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [docs, setDocs] = useState<KnowledgeDocument[]>();
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pubBusyId, setPubBusyId] = useState<number | null>(null);
  const [action, setAction] = useState<Action>();
  const [external, setExternal] = useState<"tasks" | "import" | "local">();
  const [focusSourceId, setFocusSourceId] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [originFilter, setOriginFilter] = useState("all");
  const [search, setSearch] = useState(false);

  const path = library.document_access === "owner"
    ? "knowledge-bases/" + library.id + "/documents"
    : library.document_access === "shared" && library.share_id
      ? "knowledge-shares/received/" + library.share_id + "/documents"
      : "";

  useEffect(() => {
    if (library.document_access !== "shared") return;
    const recheck = () => {
      setAction(undefined);
      setDocs(undefined);
      setVersion(n => n + 1);
    };
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [library.document_access]);

  const documentPath = (id: number) =>
    library.document_access === "owner" ? "knowledge-documents/" + id : path + "/" + id;
  const writable = library.document_access === "owner" && library.can_edit && info.permissions.can_write;
  const refreshDocs = useCallback(() => setVersion(n => n + 1), []);
  const tasks = useSourceTasks(account, library.id, writable, refreshDocs);
  const localSync = useLocalFolderSync(account, library.id, writable, refreshDocs);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const { data } = await haze<KnowledgeDocument[]>(path, account, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setDocs(data);
        if (data.some(item => ["pending", "running"].includes(item.status))) timer = setTimeout(load, 3000);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setDocs([]);
        setAction(undefined);
        setError(cause instanceof KnowledgeError ? cause.code : "unavailable");
        if (cause instanceof KnowledgeError && ["missing", "denied", "changed", "login", "relogin"].includes(cause.code)) {
          void refresh();
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [account, path, version, refresh]);

  const sourcesById = useMemo(
    () => Object.fromEntries(tasks.sources.map(source => [source.id, source])),
    [tasks.sources],
  );

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (cause) {
      const code = cause instanceof KnowledgeError ? cause.code : "unavailable";
      setError(code);
      if (["missing", "denied", "changed", "login", "relogin", "conflict"].includes(code)) {
        setAction(undefined);
        setVersion(n => n + 1);
        void refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  function open(next: Action) {
    setError("");
    if (next.mode !== "preview" && next.mode !== "editDocument") return setAction(next);
    void run(async () => {
      const { data } = await haze<KnowledgeDocument>(documentPath(next.doc.id), account);
      if (data.content == null) throw new KnowledgeError("notReady");
      if (next.mode === "editDocument" && data.preview_revision !== data.revision) throw new KnowledgeError("notReady");
      setAction({ mode: next.mode, doc: data });
    });
  }

  function submit(form: FormData) {
    if (!action || !writable || action.mode === "preview") return;
    void run(async () => {
      if (action.mode === "newDocument" || action.mode === "editDocument") {
        const title = String(form.get("title") ?? "").trim();
        const content = String(form.get("content") ?? "");
        if (!title || !content.trim() || content.includes("\0")) throw new KnowledgeError("markdownInvalid");
        form.set("title", title);
        form.delete("content");
        form.set("file", new Blob([content], { type: "text/markdown" }), "document.md");
      }
      const file = form.get("file");
      if (file instanceof File && file.size > info.upload.max_file_bytes) throw new KnowledgeError("size");
      const removing = action.mode === "deleteDocument";
      await haze(action.doc ? documentPath(action.doc.id) : path, account, {
        method: removing ? "DELETE" : action.doc ? "PATCH" : "POST",
        body: removing ? undefined : form,
      });
      setAction(undefined);
      setVersion(n => n + 1);
    });
  }

  const management = useLibraryManagement(account, library, info, docs);
  const { publish, share, pub, state, members, counts, checked, setChecked, selected, ready } = management;
  const canSubmitReview = library.can_publish && info.permissions.can_publish;

  async function runQuickPublish(docId: number, op: "submit-review" | "withdraw-review") {
    if (!pub || pubBusyId !== null) return;
    const payload = publicationChange(pub, op, [docId]);
    if (!payload) return;
    setPubBusyId(docId);
    setError("");
    try {
      await haze(`${basePath(library.id)}/${op}`, account, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      management.refresh("publicationSaved");
      refreshDocs();
    } catch (cause) {
      const code = cause instanceof KnowledgeError ? cause.code : "unavailable";
      setError(code === "conflict" ? "publicationConflict" : code);
      management.refresh();
    } finally {
      setPubBusyId(null);
    }
  }

  const visible = useMemo(() => {
    if (!docs) return undefined;
    const q = filter.trim().toLowerCase();
    return docs.filter(doc => {
      if (q && !doc.title.toLowerCase().includes(q)) return false;
      if (statusFilter !== "all" && doc.status !== statusFilter) return false;
      if (originFilter === "local" && doc.source_id != null) return false;
      if (originFilter === "synced" && doc.source_id == null) return false;
      if (state && management.filter !== "allDocs" && state.status(doc.id) !== management.filter) return false;
      return true;
    });
  }, [docs, filter, statusFilter, originFilter, state, management.filter]);

  const hasActiveFilter = filter.trim() !== "" || statusFilter !== "all" || originFilter !== "all" || management.filter !== "allDocs";
  const resetFilters = () => {
    setFilter("");
    setStatusFilter("all");
    setOriginFilter("all");
    management.setFilter("allDocs");
    setChecked([]);
  };

  const selectable = visible?.filter(d => d.status !== "revoked").map(d => d.id) ?? [];
  const allChecked = selectable.length > 0 && selectable.every(id => checked.includes(id));

  const publishableSelectedIds = useMemo(
    () => selected.filter(doc => state?.eligible(doc.id, "submit-review")).map(doc => doc.id),
    [selected, state],
  );
  const unpublishableSelectedIds = useMemo(
    () => selected.filter(doc => state?.eligible(doc.id, "unpublish")).map(doc => doc.id),
    [selected, state],
  );

  const pubStatusLabel = (status: string) =>
    status === "draft" ? t("kb.privateOnly") : t("kb." + status);

  const docOriginLabel = (doc: KnowledgeDocument) => {
    if (doc.source_id == null) return t("kb.localOrigin");
    const source = sourcesById[doc.source_id];
    const name = source?.name?.trim();
    if (source?.provider === "dingtalk" && (!name || name === "#ROOT#")) return t("kb.providerDingtalk");
    return name || t("kb.syncedOrigin");
  };

  const isSharedView = library.document_access === "shared";
  const isSubscriptionView = !path;

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Selected KB Header: Haze FolderOpen + Name + Desc + Retained Figure 4 Right Buttons */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <FolderOpenIcon size={16} className="shrink-0 text-[var(--text)]" aria-hidden="true" />
            <LabelTooltip content={library.name}>
              <h2 className="max-w-[55%] truncate text-base font-bold tracking-tight text-[var(--text)]">
                {library.name}
              </h2>
            </LabelTooltip>
            {isSharedView && <PillBadge>{t("kb.sharedReadOnly")}</PillBadge>}
            {library.description && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="hidden min-w-0 flex-1 truncate text-xs font-normal text-[var(--text-muted)] sm:inline">
                      {library.description}
                    </span>
                  }
                />
                <TooltipContent side="bottom" align="start" className="max-w-md whitespace-pre-wrap break-words">
                  {library.description}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
          {isSharedView && (
            <p className="truncate text-xs text-[var(--text-muted)]">
              {t("kb.sharedBy")} {library.owner_name}
              {library.share_expires_at ? ` · ${t("kb.expires")} ${new Date(library.share_expires_at).toLocaleString()}` : ""}
            </p>
          )}
        </div>

        {/* Retained Figure 4 Buttons: 检索测试 / 分享(下拉) / 编辑知识库 / 删除知识库 */}
        <div className="flex flex-wrap items-center gap-1.5">
          {library.can_search && (
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setSearch(true)}>
              <SearchIcon size={14} aria-hidden="true" />
              <span>{t("kb.search")}</span>
            </Button>
          )}
          {share && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size="sm" variant="outline" className="gap-1.5" disabled={!members}>
                    <Share2Icon size={14} aria-hidden="true" />
                    <span>{t("kb.share")}</span>
                    <ChevronDownIcon size={13} className="opacity-70" aria-hidden="true" />
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="min-w-40 text-xs">
                <DropdownMenuItem
                  className="gap-2 py-2 text-xs font-medium"
                  onClick={() => management.setSharing({ mode: "create", ids: [] })}
                >
                  <Share2Icon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                  <span>{t("kb.share")}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="gap-2 py-2 text-xs font-medium"
                  onClick={() => management.setSharing({ mode: "members" })}
                >
                  <UsersIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                  <span className="tabular-nums">{t("kb.shareManage")} ({counts.total})</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {writable && (
            <>
              <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => onManage("edit")}>
                <PencilIcon size={14} aria-hidden="true" />
                <span>{t("kb.edit")}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="gap-1.5 text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
                onClick={() => onManage("delete")}
              >
                <Trash2Icon size={14} aria-hidden="true" />
                <span>{t("kb.delete")}</span>
              </Button>
            </>
          )}
          {isSharedView && (
            <RefreshButton variant="outline" size="sm" onClick={() => { refreshDocs(); return refresh(); }} label={t("kb.refresh")} />
          )}
        </div>
      </div>

      {/* Main Content Body */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-3.5 pb-4">
        {isSubscriptionView ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-14 text-center">
            <span className="grid size-11 place-items-center rounded-xl bg-[var(--bg-hover)] text-[var(--text-muted)]">
              <LibraryIcon size={20} aria-hidden="true" />
            </span>
            <p className="text-sm font-medium text-[var(--text)]">{library.name}</p>
            <p className="max-w-md text-xs leading-relaxed text-[var(--text-muted)]">{t("kb.subscription")}</p>
          </div>
        ) : isSharedView ? (
          <>
            {/* Haze SharedKnowledge Toolbar & 3-Column Table */}
            <div className="relative w-full sm:max-w-xs">
              <SearchIcon size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
              <Input
                type="search"
                value={filter}
                onChange={event => setFilter(event.target.value)}
                placeholder={t("kb.searchDocs")}
                aria-label={t("kb.searchDocs")}
                className="h-9 pl-9 text-xs"
              />
            </div>

            {error && (
              <div role="alert" className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-2.5 text-xs text-[var(--danger)]">
                {t("kb." + error)}
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
              <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  <tr>
                    <th className="w-[52%] px-4 py-2.5 font-medium">{t("kb.docCol")}</th>
                    <th className="w-[28%] px-3 py-2.5 font-medium">{t("kb.updatedCol")}</th>
                    <th className="w-[20%] px-3 py-2.5 pr-4 font-medium">{t("kb.actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {!docs ? (
                    Array.from({ length: 4 }, (_, idx) => (
                      <tr key={idx}>
                        <td className="px-4 py-3"><Skeleton className="h-5 w-48" /></td>
                        <td className="px-3 py-3"><Skeleton className="h-4 w-32" /></td>
                        <td className="px-3 py-3"><Skeleton className="h-8 w-20" /></td>
                      </tr>
                    ))
                  ) : !visible?.length ? (
                    <tr>
                      <td colSpan={3} className="py-14 text-center text-xs text-[var(--text-muted)]">
                        {t(filter ? "extensions.noMatches" : "kb.noDocuments")}
                      </td>
                    </tr>
                  ) : (
                    visible.map(doc => (
                      <tr key={doc.id} className="transition-colors hover:bg-[var(--bg-hover)]">
                        <td className="px-4 py-3 font-medium">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <DocumentTypeIcon title={doc.title} sourceId={doc.provider ? 1 : null} provider={doc.provider} />
                            <LabelTooltip content={doc.title}>
                              <span className="truncate font-semibold text-[var(--text)]">{doc.title}</span>
                            </LabelTooltip>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 tabular-nums text-[var(--text-muted)]">
                          {doc.created_at ? new Date(doc.created_at).toLocaleString() : `v${doc.revision}`}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 pr-4">
                          <Button size="sm" variant="outline" className="gap-1.5" disabled={busy || doc.can_preview === false} onClick={() => open({ mode: "preview", doc })}>
                            <EyeIcon size={14} aria-hidden="true" />
                            <span>{t("kb.preview")}</span>
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <>
            {/* Haze KnowledgeDocuments Toolbar */}
            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <div className="relative w-full sm:w-[230px]">
                <SearchIcon size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
                <Input
                  type="search"
                  value={filter}
                  onChange={event => setFilter(event.target.value)}
                  placeholder={t("kb.searchDocs")}
                  aria-label={t("kb.searchDocs")}
                  className="h-9 pl-9 text-xs font-medium"
                />
              </div>

              <Select value={statusFilter} onValueChange={value => setStatusFilter(value ?? "all")}>
                <SelectTrigger aria-label={t("kb.allStatus")} className="h-9 w-[124px] bg-[var(--bg-panel)] text-xs font-medium">
                  <SelectValue>
                    {statusFilter === "all"
                      ? t("kb.allStatus")
                      : t(statusFilter === "success" ? "kb.ready" : "kb." + statusFilter)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("kb.allStatus")}</SelectItem>
                  <SelectItem value="success">{t("kb.ready")}</SelectItem>
                  <SelectItem value="pending">{t("kb.pending")}</SelectItem>
                  <SelectItem value="running">{t("kb.running")}</SelectItem>
                  <SelectItem value="failed">{t("kb.failed")}</SelectItem>
                  <SelectItem value="revoked">{t("kb.revoked")}</SelectItem>
                </SelectContent>
              </Select>

              <Select value={originFilter} onValueChange={value => setOriginFilter(value ?? "all")}>
                <SelectTrigger aria-label={t("kb.allOrigin")} className="h-9 w-[124px] bg-[var(--bg-panel)] text-xs font-medium">
                  <SelectValue>
                    {originFilter === "all"
                      ? t("kb.allOrigin")
                      : t(originFilter === "local" ? "kb.localOrigin" : "kb.syncedOrigin")}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("kb.allOrigin")}</SelectItem>
                  <SelectItem value="local">{t("kb.localOrigin")}</SelectItem>
                  <SelectItem value="synced">{t("kb.syncedOrigin")}</SelectItem>
                </SelectContent>
              </Select>

              {publish && (
                <Select
                  value={management.filter}
                  onValueChange={value => {
                    management.setFilter(value ?? "allDocs");
                    setChecked([]);
                  }}
                >
                  <SelectTrigger aria-label={t("kb.pubStatus")} className="h-9 w-[132px] bg-[var(--bg-panel)] text-xs font-medium">
                    <SelectValue>
                      {management.filter === "allDocs"
                        ? t("kb.allVisibility")
                        : management.filter === "draft"
                          ? t("kb.privateOnly")
                          : t("kb." + management.filter)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="allDocs">{t("kb.allVisibility")}</SelectItem>
                    <SelectItem value="live">{t("kb.live")}</SelectItem>
                    <SelectItem value="reviewing">{t("kb.reviewing")}</SelectItem>
                    <SelectItem value="draft">{t("kb.privateOnly")}</SelectItem>
                  </SelectContent>
                </Select>
              )}

              <div className="ml-auto flex flex-wrap items-center gap-2">
                {selected.length > 0 && (publish || share) && (
                  <ButtonGroup>
                    {publish && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!publishableSelectedIds.length || Boolean(pub?.has_reviewing) || !canSubmitReview || pub?.can_submit === false}
                        onClick={() => management.setReview({ ids: publishableSelectedIds })}
                      >
                        {t("kb.batchPublish")}
                        {publishableSelectedIds.length > 0 ? ` (${publishableSelectedIds.length})` : ""}
                      </Button>
                    )}
                    {publish && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!unpublishableSelectedIds.length || !pub?.published_id}
                        onClick={() => management.setReview({ ids: unpublishableSelectedIds })}
                      >
                        {t("kb.batchUnpublish")}
                        {unpublishableSelectedIds.length > 0 ? ` (${unpublishableSelectedIds.length})` : ""}
                      </Button>
                    )}
                    {share && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!members || !ready.length}
                        onClick={() => management.setSharing({ mode: "create", ids: ready })}
                      >
                        {t("kb.share")} ({ready.length})
                      </Button>
                    )}
                  </ButtonGroup>
                )}

                {writable && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button size="sm" className="gap-1.5">
                          <PlusIcon size={15} aria-hidden="true" />
                          <span>{t("kb.addDoc")}</span>
                          <ChevronDownIcon size={14} className="opacity-80" aria-hidden="true" />
                        </Button>
                      }
                    />
                    <DropdownMenuContent align="end" className="min-w-44 text-xs">
                      <DropdownMenuItem className="gap-2 py-2 text-xs font-medium" onClick={() => open({ mode: "upload" })}>
                        <UploadIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                        <span>{t("kb.uploadDoc")}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-2 py-2 text-xs font-medium" onClick={() => setExternal("import")}>
                        <Link2Icon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                        <span>{t("kb.externalSourceMenu")}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className="gap-2 py-2 text-xs font-medium" onClick={() => setExternal("local")}>
                        <FolderIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                        <span>{t("kb.localSync")}</span>
                        {localSync.plans.length > 0 && (
                          <span className="ml-auto tabular-nums text-[11px] text-[var(--text-muted)]">
                            {localSync.plans.length}
                          </span>
                        )}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="gap-2 py-2 text-xs font-medium" onClick={() => open({ mode: "newDocument" })}>
                        <FilePlusIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                        <span>{t("kb.newDocument")}</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>

            {/* Inline Status Banners */}
            {writable && (tasks.sources.some(row => working(row.status)) || localSync.plans.some(plan => plan.status === "syncing")) && (
              <p role="status" className="text-xs text-[var(--text-muted)]">{t("kb.syncing")}</p>
            )}

            {management.notice && (
              <div role="status" className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <span>{t("kb." + management.notice)}</span>
              </div>
            )}

            {(!action && (error || management.error)) && (
              <div role="alert" className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-2 text-xs text-[var(--danger)]">
                <span>{t("kb." + (error || management.error))}</span>
                <div className="flex items-center gap-1.5">
                  {management.error && (
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => management.refresh()}>
                      {t("kb.retry")}
                    </Button>
                  )}
                  {error && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setError("")}>
                      {t("kb.cancel")}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* Main Haze 7-Column Document Table */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
              <div className="min-h-0 flex-1 overflow-auto">
                <table className="w-full min-w-[920px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--bg-subtle)] text-[var(--text-muted)] backdrop-blur-xs">
                    <tr>
                      {(publish || share) && (
                        <th className="w-10 py-2.5 pl-4 pr-1">
                          <Checkbox
                            disabled={!selectable.length}
                            checked={allChecked}
                            onCheckedChange={checkedState => {
                              if (checkedState) setChecked([...new Set([...checked, ...selectable])]);
                              else setChecked(checked.filter(id => !selectable.includes(id)));
                            }}
                            aria-label={t("kb.selectVisible")}
                          />
                        </th>
                      )}
                      <th className="min-w-[230px] px-3 py-2.5 font-medium">{t("kb.docCol")}</th>
                      <th className="min-w-[110px] px-3 py-2.5 font-medium">{t("kb.originCol")}</th>
                      <th className="min-w-[92px] px-3 py-2.5 font-medium">{t("kb.statusCol")}</th>
                      {publish && <th className="min-w-[104px] px-3 py-2.5 font-medium">{t("kb.pubStatus")}</th>}
                      {share && <th className="min-w-[96px] whitespace-nowrap px-3 py-2.5 font-medium">{t("kb.shareStatusCol")}</th>}
                      <th className="min-w-[280px] px-3 py-2.5 pr-4 font-medium">{t("kb.actions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {!docs ? (
                      Array.from({ length: 6 }, (_, rowIdx) => (
                        <tr key={rowIdx} aria-hidden="true">
                          {(publish || share) && <td className="py-3 pl-4 pr-1"><Skeleton className="size-4 rounded" /></td>}
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-2.5">
                              <Skeleton className="size-5 shrink-0 rounded-md" />
                              <Skeleton className="h-4 w-44" />
                            </div>
                          </td>
                          <td className="px-3 py-3"><Skeleton className="h-5 w-16 rounded-md" /></td>
                          <td className="px-3 py-3"><Skeleton className="h-5 w-12 rounded-md" /></td>
                          {publish && <td className="px-3 py-3"><Skeleton className="h-5 w-16 rounded-md" /></td>}
                          {share && <td className="px-3 py-3"><Skeleton className="h-4 w-14" /></td>}
                          <td className="px-3 py-3 pr-4">
                            <div className="flex gap-1.5">
                              <Skeleton className="h-8 w-16" />
                              <Skeleton className="h-8 w-20" />
                              <Skeleton className="h-8 w-20" />
                              <Skeleton className="h-8 w-8" />
                            </div>
                          </td>
                        </tr>
                      ))
                    ) : !visible?.length ? (
                      <tr>
                        <td colSpan={4 + (publish || share ? 1 : 0) + (publish ? 1 : 0) + (share ? 1 : 0)} className="h-64 px-6 py-12 text-center align-middle">
                          <p className="text-xs text-[var(--text-muted)]">{t(hasActiveFilter ? "extensions.noMatches" : "kb.noDocuments")}</p>
                          {hasActiveFilter && (
                            <Button size="sm" variant="outline" className="mt-3" onClick={resetFilters}>
                              {t("kb.reset")}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ) : (
                      visible.map(doc => {
                        const revoked = doc.status === "revoked";
                        const canPreview = revoked ? Boolean(doc.can_preview) : doc.status === "success" || doc.revision > 1;
                        const docPubStatus = state ? state.status(doc.id) : "draft";
                        const isEarlierLive = Boolean(state?.earlier(doc.id));
                        const shareCount = doc.status === "success" ? counts.forDoc(doc.id) : 0;
                        const source = doc.source_id != null ? sourcesById[doc.source_id] : undefined;
                        const origin = docOriginLabel(doc);
                        const isChecked = checked.includes(doc.id);
                        const canQuickPublish = Boolean(pub && canSubmitReview && state?.eligible(doc.id, "submit-review") && !pub.has_reviewing && pub.can_submit !== false);
                        const canQuickWithdraw = Boolean(pub && state?.eligible(doc.id, "withdraw-review"));
                        const canUnpublish = Boolean(pub && pub.published_id && state?.eligible(doc.id, "unpublish"));

                        return (
                          <tr key={doc.id} className="transition-colors hover:bg-[var(--bg-hover)]">
                            {(publish || share) && (
                              <td className="w-10 py-3 pl-4 pr-1">
                                <Checkbox
                                  disabled={revoked}
                                  checked={isChecked}
                                  onCheckedChange={checkedState => {
                                    if (checkedState) setChecked([...new Set([...checked, doc.id])]);
                                    else setChecked(checked.filter(id => id !== doc.id));
                                  }}
                                  aria-label={t("kb.selectDoc", { name: doc.title })}
                                />
                              </td>
                            )}
                            <td className="max-w-[340px] px-3 py-3">
                              <div className="flex min-w-0 items-center gap-2.5">
                                <DocumentTypeIcon title={doc.title} sourceId={doc.source_id} provider={source?.provider} />
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <LabelTooltip content={doc.title}>
                                    <div className="truncate font-semibold text-[var(--text)]">
                                      {doc.title}
                                    </div>
                                  </LabelTooltip>
                                  {doc.error && (
                                    <p role="alert" className="whitespace-normal break-words text-xs text-[var(--danger)]">
                                      {doc.error}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-3">
                              <PillBadge title={origin}>{origin}</PillBadge>
                            </td>
                            <td className="whitespace-nowrap px-3 py-3">
                              <StatusBadge status={doc.status} label={t(doc.status === "success" ? "kb.ready" : "kb." + doc.status)} />
                            </td>
                            {publish && (
                              <td className="whitespace-nowrap px-3 py-3">
                                {revoked ? (
                                  <span className="text-[var(--text-muted)]">—</span>
                                ) : (
                                  <div className="inline-flex items-center gap-1.5">
                                    <StatusBadge status={docPubStatus} label={pubStatusLabel(docPubStatus)} />
                                    {isEarlierLive && (
                                      <span className="text-[11px] text-[var(--text-muted)]">{t("kb.olderLive")}</span>
                                    )}
                                  </div>
                                )}
                              </td>
                            )}
                            {share && (
                              <td className="whitespace-nowrap px-3 py-3 text-[var(--text-muted)]">
                                {!members ? (
                                  "—"
                                ) : shareCount > 0 ? (
                                  <button
                                    type="button"
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                                    onClick={() => management.setSharing({ mode: "members", documentId: doc.id })}
                                  >
                                    <UsersIcon size={13} aria-hidden="true" />
                                    <span className="tabular-nums">{t("kb.shareActive")} ({shareCount})</span>
                                  </button>
                                ) : (
                                  <span>{t("kb.shareInactive")}</span>
                                )}
                              </td>
                            )}
                            <td className="whitespace-nowrap px-3 py-3 pr-4">
                              <ButtonGroup>
                                {writable && doc.source_id == null && doc.status === "failed" && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="gap-1.5"
                                    disabled={busy}
                                    onClick={() => void run(async () => {
                                      await haze(documentPath(doc.id) + "/retry", account, { method: "POST" });
                                      setVersion(n => n + 1);
                                    })}
                                  >
                                    <RefreshCwIcon size={13} aria-hidden="true" />
                                    <span>{t("kb.retry")}</span>
                                  </Button>
                                )}

                                {(canPreview || revoked) && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="gap-1.5"
                                    disabled={busy || !canPreview}
                                    onClick={() => open({ mode: "preview", doc })}
                                  >
                                    <EyeIcon size={14} aria-hidden="true" />
                                    <span>{t("kb.preview")}</span>
                                  </Button>
                                )}

                                {publish && (
                                  <DropdownMenu>
                                    <DropdownMenuTrigger
                                      render={
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          className="gap-1.5"
                                          disabled={revoked || pubBusyId === doc.id}
                                        >
                                          <SendIcon size={13} aria-hidden="true" />
                                          <span>{t("kb.publication")}</span>
                                          <ChevronDownIcon size={13} className="opacity-70" aria-hidden="true" />
                                        </Button>
                                      }
                                    />
                                    <DropdownMenuContent align="end" className="min-w-36 text-xs">
                                      {canQuickWithdraw ? (
                                        <DropdownMenuItem
                                          className="gap-2 py-2 text-xs font-medium"
                                          onClick={() => void runQuickPublish(doc.id, "withdraw-review")}
                                        >
                                          <Undo2Icon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                                          <span>{t("kb.withdraw-review")}</span>
                                        </DropdownMenuItem>
                                      ) : (
                                        <DropdownMenuItem
                                          disabled={!canQuickPublish}
                                          className="gap-2 py-2 text-xs font-medium"
                                          onClick={() => void runQuickPublish(doc.id, "submit-review")}
                                        >
                                          <SendIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                                          <span>{t("kb.publishAction")}</span>
                                        </DropdownMenuItem>
                                      )}
                                      <DropdownMenuItem
                                        className="gap-2 py-2 text-xs font-medium"
                                        onClick={() => management.setReview({ ids: [doc.id] })}
                                      >
                                        <EyeIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                                        <span>{t("kb.publicationDetails")}</span>
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        variant="destructive"
                                        disabled={!canUnpublish}
                                        className="gap-2 py-2 text-xs font-medium"
                                        onClick={() => management.setReview({ ids: [doc.id] })}
                                      >
                                        <MinusCircleIcon size={13} aria-hidden="true" />
                                        <span>{t("kb.unpublish")}</span>
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                )}

                                {writable && (doc.source_id != null ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="gap-1.5"
                                    onClick={() => {
                                      setFocusSourceId(doc.source_id ?? null);
                                      setExternal("tasks");
                                    }}
                                  >
                                    <RefreshCwIcon size={13} aria-hidden="true" />
                                    <span>{t("kb.syncManage")}</span>
                                  </Button>
                                ) : (
                                  <DropdownMenu>
                                    <DropdownMenuTrigger
                                      render={
                                        <Button size="sm" variant="outline" className="gap-1.5" disabled={busy || revoked}>
                                          <PencilIcon size={13} aria-hidden="true" />
                                          <span>{t("kb.editDocMenu")}</span>
                                        </Button>
                                      }
                                    />
                                    <DropdownMenuContent align="end" className="min-w-36 text-xs">
                                      {doc.status === "success" && (
                                        <DropdownMenuItem className="gap-2 py-2 text-xs font-medium" onClick={() => open({ mode: "editDocument", doc })}>
                                          <PencilIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                                          <span>{t("kb.editDocument")}</span>
                                        </DropdownMenuItem>
                                      )}
                                      <DropdownMenuItem className="gap-2 py-2 text-xs font-medium" onClick={() => open({ mode: "replace", doc })}>
                                        <UploadIcon size={13} className="text-[var(--text-muted)]" aria-hidden="true" />
                                        <span>{t("kb.replace")}</span>
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                ))}

                                {writable && (
                                  <Tooltip>
                                    <TooltipTrigger
                                      render={
                                        <Button
                                          size="icon"
                                          variant="outline"
                                          disabled={busy}
                                          className="h-8 w-8 text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
                                          aria-label={t("kb.deleteDocument")}
                                          onClick={() => open({ mode: "deleteDocument", doc })}
                                        >
                                          <Trash2Icon size={14} aria-hidden="true" />
                                        </Button>
                                      }
                                    />
                                    <TooltipContent>{t("kb.deleteDocument")}</TooltipContent>
                                  </Tooltip>
                                )}
                              </ButtonGroup>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Dialogs & Sheets */}
      {publish && management.review && (
        <PublicationDialog
          library={library}
          account={account}
          ids={management.review.ids}
          canSubmit={canSubmitReview}
          onClose={() => management.setReview(undefined)}
          onChanged={saved => {
            management.refresh(saved ? "publicationSaved" : "");
            refreshDocs();
          }}
        />
      )}

      {share && members && management.sharing && (
        <ShareDialog
          library={library}
          account={account}
          members={members}
          documents={docs ?? []}
          view={management.sharing}
          onClose={() => management.setSharing(undefined)}
          onChanged={saved => {
            management.refresh(saved ? "shareSaved" : "");
            if (!saved) refreshDocs();
          }}
        />
      )}

      {writable && external === "local" && (
        <LocalFolderSyncDialog
          account={account}
          baseId={library.id}
          sync={localSync}
          onChanged={refreshDocs}
          onClose={() => setExternal(undefined)}
        />
      )}

      {writable && external === "import" && (
        <ExternalImport
          account={account}
          base={library.id}
          sources={tasks.sources}
          onChanged={tasks.reload}
          onClose={() => setExternal(undefined)}
        />
      )}

      {writable && external === "tasks" && (
        <SourceTasks
          account={account}
          tasks={tasks}
          documents={docs ?? []}
          focusSourceId={focusSourceId}
          onAddProfile={onOpenProfiles}
          onClose={() => {
            setExternal(undefined);
            setFocusSourceId(null);
          }}
        />
      )}

      {search && <Search account={account} library={library} onClose={() => setSearch(false)} />}

      {action?.mode === "preview" && (
        <DocumentPreviewSheet
          open
          title={action.doc.title}
          status={action.doc.status}
          statusLabel={t(action.doc.status === "success" ? "kb.ready" : "kb." + action.doc.status)}
          baseName={library.name}
          revision={action.doc.preview_revision ?? action.doc.revision}
          content={action.doc.content}
          blockImages={isSharedView}
          busy={busy}
          error={error}
          onClose={() => {
            setAction(undefined);
            setError("");
          }}
        />
      )}

      {action && (action.mode === "upload" || action.mode === "replace" || action.mode === "newDocument" || action.mode === "editDocument") && (
        <DocumentEditorDialog
          key={`${action.mode}:${action.doc?.id ?? "new"}`}
          open
          mode={action.mode}
          docTitle={action.doc?.title}
          initialContent={action.doc?.content ?? ""}
          maxBytes={info.upload.max_file_bytes}
          maxTitleLength={info.upload.max_title_length}
          extensions={info.upload.extensions}
          busy={busy}
          error={error}
          onClose={() => {
            setAction(undefined);
            setError("");
          }}
          onSubmit={submit}
        />
      )}

      {action?.mode === "deleteDocument" && (
        <AlertDialog open onOpenChange={value => { if (!value && !busy) { setAction(undefined); setError(""); } }}>
          <AlertDialogContent className="w-[min(24rem,calc(100vw-2rem))] p-5">
            <AlertDialogTitle className="text-left text-base">{t("kb.deleteDocument")}</AlertDialogTitle>
            <AlertDialogDescription className="mt-2 break-words text-left">
              {t(action.doc.source_id ? "kb.exclude" : "kb.confirm", { name: action.doc.title })}
            </AlertDialogDescription>
            {error && <p role="alert" className="mt-2 text-xs text-[var(--danger)]">{t("kb." + error)}</p>}
            <div className="mt-5 flex items-center justify-end gap-2">
              <AlertDialogCancel disabled={busy} className="flex-none" onClick={() => { setAction(undefined); setError(""); }}>
                {t("kb.cancel")}
              </AlertDialogCancel>
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => submit(new FormData())}>
                {t("kb.deleteDocument")}
              </Button>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}
