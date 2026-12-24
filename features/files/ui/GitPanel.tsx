"use client";

import { browserPreferenceStorage } from "../../settings/client/browser-preference-storage";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  GitBranchIcon,
  LayoutListIcon,
  ListTreeIcon,
  LoaderCircleIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { Dialog } from "@base-ui/react/dialog";
import { ContextMenu } from "@base-ui/react/context-menu";
import { useI18n } from "@/hooks/useI18n";
import { notify } from "@/features/workspace/shared/notification-store";
import { NotificationNotice } from "../../workspace/ui/Notifications";
import { getFileName } from "@/features/files/shared/file-paths";
import {
  buildCompactChangeTree,
  filterChangedFiles,
  formatTrailingDirectory,
  splitRelativePath,
  type CompactChangeTreeNode,
} from "@/features/files/shared/file-change-tree";
import type { GitDiffMode, GitMutation, GitWorkspace, GitWorkspaceFile } from "@/features/files/shared/git-types";
import styles from "./GitPanel.module.css";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { FileListSkeleton } from "./FileListSkeleton";
import { Collapse } from "../../../components/content/Collapse";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

interface Props {
  cwd: string;
  refreshKey: number;
  onChanged: () => void;
  onOpenFile?: (filePath: string, name: string, options: { modeHint: "diff"; gitDiffMode: GitDiffMode }) => void;
}

export function GitPanel({ cwd, refreshKey, onChanged, onOpenFile }: Props) {
  const { t, locale } = useI18n();
  const [workspace, setWorkspace] = useState<GitWorkspace | null>(null);
  const [message, setMessage] = useState("");
  const [remote, setRemote] = useState("");
  const [busy, setBusy] = useState<GitMutation["action"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMode, setCommitMode] = useState<"commit" | "commitPush">("commit");
  const [showHistory, setShowHistory] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState({ staged: false, unstaged: false });
  const [filterQuery, setFilterQuery] = useState("");
  const [viewMode, setViewMode] = useState<"flat" | "tree">("flat");
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const groupId = useId();
  const [discard, setDiscard] = useState<{ file: GitWorkspaceFile; revision: string } | null>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const cancelDiscardRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const draftKey = `eureka:git-message:${cwd}`;

  const errorText = useCallback((body: { code?: string; error?: string }) => {
    const key = `git.error.${body.code}`;
    const translated = t(key);
    return translated === key ? body.error || t("git.failed") : translated;
  }, [t]);

  const refresh = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const response = await fetch(`/api/git/workspace?${new URLSearchParams({ cwd })}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(errorText(body));
      if (mountedRef.current && request === requestRef.current) {
        setWorkspace(body);
        setLoadError(null);
        setRemote((current) => body.remote || (body.remotes.includes(current) ? current
          : body.remotes.includes("origin") ? "origin" : body.remotes[0] || ""));
      }
    } catch (failure) {
      if (mountedRef.current && request === requestRef.current) {
        setLoadError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (mountedRef.current && request === requestRef.current) setLoading(false);
    }
  }, [cwd, errorText]);

  useEffect(() => {
    mountedRef.current = true;
    setShowHistory(false);
    setFilterQuery("");
    setCollapsedFolders(new Set());
    try { setMessage(browserPreferenceStorage.getItem(draftKey) || ""); } catch { /* Storage is optional. */ }
    return () => { mountedRef.current = false; };
  }, [draftKey]);

  useEffect(() => {
    const load = () => {
      if (!busyRef.current && document.visibilityState === "visible") void refresh();
    };
    load();
    const timer = setInterval(load, 5000);
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [refresh, refreshKey]);

  const saveMessage = (value: string) => {
    setMessage(value);
    try {
      if (value) browserPreferenceStorage.setItem(draftKey, value);
      else browserPreferenceStorage.removeItem(draftKey);
    } catch { /* Storage is optional. */ }
  };

  const mutate = async (action: GitMutation["action"], paths?: string[], options?: { remote?: string; revision?: string; expectedContentHash?: string }) => {
    if (!workspace || busyRef.current) return;
    busyRef.current = true;
    requestRef.current++;
    setBusy(action);
    setError(null);
    const shouldPush = action === "commit" && commitMode === "commitPush";
    let committed = false;
    try {
      const send = async (command: GitMutation["action"], revision: string) => {
        const response = await fetch("/api/git/workspace", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd, action: command, paths, revision, message, remote: options?.remote ?? remote,
            stageAllIfEmpty: command === "commit" ? true : undefined, expectedContentHash: options?.expectedContentHash }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(errorText(result));
        return result;
      };
      const body = await send(action, options?.revision ?? workspace.revision);
      if (action === "commit") {
        committed = true;
        // Also clear the saved draft if the user switched panels while Git was running.
        try { browserPreferenceStorage.removeItem(draftKey); } catch { /* Storage is optional. */ }
      }
      if (mountedRef.current) {
        if (action === "commit") {
          setMessage("");
          setCommitOpen(false);
        }
      }
      if (action === "commit" && !shouldPush) notify({ type: "success", message: `${t("git.committed")} · ${body.commit.slice(0, 7)}` });
      if (action === "push") notify({ type: "success", message: t("git.pushed") });
      onChanged();
      if (shouldPush) {
        if (mountedRef.current) setBusy("push");
        const response = await fetch(`/api/git/workspace?${new URLSearchParams({ cwd })}`, { cache: "no-store" });
        const latest = await response.json();
        if (!response.ok) throw new Error(errorText(latest));
        if (latest.head !== body.commit || latest.branch !== workspace.branch || latest.upstream !== workspace.upstream
          || latest.remote !== workspace.remote || latest.remoteBranch !== workspace.remoteBranch) {
          throw new Error(t("git.error.stale"));
        }
        await send("push", latest.revision);
        notify({ type: "success", message: `${t("git.committed")} · ${body.commit.slice(0, 7)} · ${t("git.pushed")}` });
      }
    } catch (failure) {
      if (mountedRef.current) {
        const detail = failure instanceof Error ? failure.message : String(failure);
        setError(committed && shouldPush ? `${t("git.pushFailedAfterCommit")}\n${detail}` : detail);
      }
    } finally {
      if (mountedRef.current) {
        await refresh();
        setBusy(null);
        if (action === "discard") setDiscard(null);
      }
      busyRef.current = false;
    }
  };

  const staged = useMemo(
    () => workspace?.files.filter((file) => file.indexStatus !== " " && file.indexStatus !== "?") ?? [],
    [workspace],
  );
  const unstaged = useMemo(
    () => workspace?.files.filter((file) => file.worktreeStatus !== " ") ?? [],
    [workspace],
  );
  const hasFilter = filterQuery.trim().length > 0;
  const visibleStaged = useMemo(
    () => filterChangedFiles(staged, filterQuery, (file) => file.relativePath),
    [staged, filterQuery],
  );
  const visibleUnstaged = useMemo(
    () => filterChangedFiles(unstaged, filterQuery, (file) => file.relativePath),
    [unstaged, filterQuery],
  );
  const blocked = !!loadError || !workspace?.branch || workspace.operationInProgress || workspace.files.some((file) => file.status === "conflict");
  const commitCount = staged.length || workspace?.files.length || 0;
  const canCommit = !blocked && commitCount > 0;
  const openCommit = (mode: "commit" | "commitPush", targetRemote?: string) => {
    if (targetRemote) setRemote(targetRemote);
    setCommitMode(mode);
    setError(null);
    setCommitOpen(true);
  };

  const toggleFolder = (folderKey: string) => {
    setCollapsedFolders((current) => {
      const next = new Set(current);
      if (next.has(folderKey)) next.delete(folderKey);
      else next.add(folderKey);
      return next;
    });
  };

  const renderFileRow = (file: GitWorkspaceFile, selected: boolean, options: { showDirectory: boolean; depth?: number }) => {
    const { baseName, directory } = splitRelativePath(file.relativePath);
    const displayDir = options.showDirectory ? formatTrailingDirectory(directory) : "";
    const statusCode = file.status === "conflict" ? "!"
      : selected ? file.indexStatus : file.worktreeStatus === "?" ? "U" : file.worktreeStatus;
    const canQuickStage = !busy && !loadError && file.canStage;
    const canQuickDiscard = !busy && !blocked && file.canDiscard && !selected;
    const hasQuickActions = canQuickStage || canQuickDiscard;
    const paddingLeft = options.depth !== undefined ? 10 + options.depth * 14 : 10;

    return <ContextMenu.Root key={file.relativePath}>
      <ContextMenu.Trigger render={<div className={styles.fileRow} data-disabled={busy ? "true" : undefined} />}>
        <Tooltip>
          <TooltipTrigger render={
            <button
              type="button"
              className={styles.fileRowMain}
              style={{ paddingLeft }}
              aria-label={file.relativePath}
              disabled={!!busy}
              onClick={() => {
                onOpenFile?.(file.filePath, getFileName(file.filePath), {
                  modeHint: "diff", gitDiffMode: selected ? "staged" : "unstaged",
                });
              }}
            />
          }>
            {getFileIcon(baseName, 16)}
            <span className={styles.fileName}>
              <span className={styles.fileBaseName}>{baseName}</span>
              {displayDir && <span className={styles.fileDirectory}>{displayDir}</span>}
            </span>
            <span className={styles.code} data-kind={file.status}>{statusCode}</span>
          </TooltipTrigger>
          <TooltipContent side="right" className="break-all">{file.relativePath}</TooltipContent>
        </Tooltip>
        {hasQuickActions && (
          <div className={styles.rowActions}>
            {canQuickDiscard && (
              <LabelTooltip content={t("git.discard")} side="top">
                <button
                  type="button"
                  className={styles.rowActionButton}
                  data-variant="danger"
                  aria-label={`${t("git.discard")}: ${file.relativePath}`}
                  disabled={!!busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    setError(null);
                    setDiscard({ file, revision: workspace!.revision });
                  }}
                >
                  <Undo2Icon size={14} strokeWidth={1.65} aria-hidden="true" />
                </button>
              </LabelTooltip>
            )}
            {canQuickStage && (
              <LabelTooltip content={t(selected ? "git.unstage" : "git.stage")} side="top">
                <button
                  type="button"
                  className={styles.rowActionButton}
                  aria-label={t(selected ? "git.unstageFile" : "git.stageFile", { path: file.relativePath })}
                  disabled={!!busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    void mutate(selected ? "unstage" : "stage", [file.relativePath]);
                  }}
                >
                  {selected
                    ? <MinusIcon size={14} strokeWidth={1.65} aria-hidden="true" />
                    : <PlusIcon size={14} strokeWidth={1.65} aria-hidden="true" />}
                </button>
              </LabelTooltip>
            )}
          </div>
        )}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className={styles.contextPositioner}>
          <ContextMenu.Popup className={styles.contextMenu}>
            <ContextMenu.Item className={styles.contextItem} disabled={!!busy || !!loadError || !file.canStage}
              onClick={() => void mutate(selected ? "unstage" : "stage", [file.relativePath])}>
              {t(selected ? "git.unstage" : "git.stage")}
            </ContextMenu.Item>
            <ContextMenu.Item className={styles.contextItem} disabled={!!busy || blocked || !file.canDiscard}
              onClick={() => { setError(null); setDiscard({ file, revision: workspace!.revision }); }}>
              {t("git.discard")}
            </ContextMenu.Item>
            <ContextMenu.Item className={styles.contextItem} disabled={!!busy || blocked || !file.canIgnore}
              onClick={() => void mutate("ignore", [file.relativePath])}>
              {t("git.ignore")}
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>;
  };

  const renderTreeNodes = (nodes: CompactChangeTreeNode<GitWorkspaceFile>[], selected: boolean, group: string, depth: number): React.ReactNode => (
    nodes.map((node) => {
      if (node.kind === "file") {
        return renderFileRow(node.item, selected, { showDirectory: false, depth });
      }
      const folderKey = `${group}:${node.path}`;
      const folderOpen = !collapsedFolders.has(folderKey);
      return <div key={folderKey}>
        <button
          type="button"
          className={styles.treeFolderRow}
          style={{ paddingLeft: 10 + depth * 14 }}
          aria-expanded={folderOpen}
          onClick={() => toggleFolder(folderKey)}
        >
          <ChevronDownIcon size={14} strokeWidth={1.65} className={styles.groupChevron} data-open={folderOpen} aria-hidden="true" />
          <FolderIcon size={15} open={folderOpen} />
          <span className={styles.treeFolderLabel}>{node.label}</span>
          <span className={styles.treeFolderCount}>{node.fileCount}</span>
        </button>
        {folderOpen && renderTreeNodes(node.children, selected, group, depth + 1)}
      </div>;
    })
  );

  const renderGroup = (allFiles: GitWorkspaceFile[], filteredFiles: GitWorkspaceFile[], selected: boolean) => {
    if (selected && !allFiles.length) return null;
    if (hasFilter && filteredFiles.length === 0) return null;
    const group = selected ? "staged" : "unstaged";
    const open = !collapsedGroups[group];
    const contentId = `${groupId}-${group}`;
    const countLabel = hasFilter ? `${filteredFiles.length}/${allFiles.length}` : String(allFiles.length);
    const treeNodes = viewMode === "tree"
      ? buildCompactChangeTree(filteredFiles, (file) => file.relativePath)
      : null;

    return <div className={styles.group}>
      <div className={styles.groupHeader}>
        <button type="button" className={styles.groupToggle} aria-expanded={open} aria-controls={contentId}
          onClick={() => setCollapsedGroups((current) => ({ ...current, [group]: !current[group] }))}>
          <ChevronDownIcon size={14} strokeWidth={1.65} className={styles.groupChevron} data-open={open} />
          <span>{t(selected ? "git.selected" : "git.other")}</span>
          <span className={styles.groupCount}>{countLabel}</span>
        </button>
        {filteredFiles.length > 0 && <button type="button" className={styles.groupAction} disabled={!!busy || !!loadError || filteredFiles.some((file) => !file.canStage)}
          onClick={() => void mutate(selected ? "unstage" : "stage", filteredFiles.map((file) => file.relativePath))}>
          {t(selected ? "git.unstageAll" : "git.stageAll")}
        </button>}
      </div>
      <div id={contentId} className={styles.groupBody}>
        <Collapse open={open}>
          {treeNodes
            ? renderTreeNodes(treeNodes, selected, group, 0)
            : filteredFiles.map((file) => renderFileRow(file, selected, { showDirectory: true }))}
        </Collapse>
      </div>
    </div>;
  };

  const hasMatches = visibleStaged.length > 0 || visibleUnstaged.length > 0;

  return <section className={styles.panel} aria-label="Git" aria-busy={loading || !!busy}>
    {loading && <div className={styles.history} style={{ padding: "10px 12px" }}>
      <FileListSkeleton label={t("i18n.loading")} />
    </div>}
    {workspace && <>
      {!showHistory && workspace.files.length > 0 && (
        <div className={styles.toolbar}>
          <div className={styles.filterBox}>
            <SearchIcon size={14} strokeWidth={1.65} className={styles.filterIcon} aria-hidden="true" />
            <input
              type="text"
              className={styles.filterInput}
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && filterQuery) {
                  event.stopPropagation();
                  setFilterQuery("");
                }
              }}
              placeholder={t("git.filterFiles")}
              aria-label={t("git.filterFiles")}
            />
            {filterQuery && (
              <button
                type="button"
                className={styles.filterClear}
                aria-label={t("git.clearFilter")}
                onClick={() => setFilterQuery("")}
              >
                <XIcon size={14} strokeWidth={1.65} aria-hidden="true" />
              </button>
            )}
          </div>
          <LabelTooltip content={t(viewMode === "tree" ? "git.viewList" : "git.viewTree")} side="top">
            <button
              type="button"
              className={styles.viewToggle}
              aria-pressed={viewMode === "tree"}
              aria-label={t(viewMode === "tree" ? "git.viewList" : "git.viewTree")}
              onClick={() => setViewMode((mode) => (mode === "flat" ? "tree" : "flat"))}
            >
              {viewMode === "tree"
                ? <LayoutListIcon size={14} strokeWidth={1.65} aria-hidden="true" />
                : <ListTreeIcon size={14} strokeWidth={1.65} aria-hidden="true" />}
            </button>
          </LabelTooltip>
        </div>
      )}
      {showHistory ? <div className={styles.history} aria-label={t("git.history")}>
        {workspace.commits.length ? <ol className={styles.commitList}>
          {workspace.commits.map((commit, index) => <li key={commit.hash} className={styles.commitRow}>
            <span className={styles.commitDot} aria-hidden="true" />
            <div className={styles.commitInfo}>
              <LabelTooltip content={commit.subject}><div className={styles.commitSubject}>{commit.subject}</div></LabelTooltip>
              <div className={styles.commitMeta}>
                <LabelTooltip content={commit.hash}><code>{commit.hash.slice(0, 7)}</code></LabelTooltip>
                <LabelTooltip content={commit.author}><span>{commit.author}</span></LabelTooltip>
                <LabelTooltip content={new Date(commit.date).toLocaleString(locale)}><time className={styles.commitDate} dateTime={commit.date}>
                  {new Date(commit.date).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                </time></LabelTooltip>
                {index === 0 && <small className={styles.head}>HEAD</small>}
              </div>
            </div>
          </li>)}
        </ol> : <div className={styles.empty}>{t("git.noHistory")}</div>}
      </div> : <div className={styles.history} aria-label={t("git.changes")}>
        {workspace.files.length === 0
          ? <div className={styles.empty}><CheckIcon size={16} strokeWidth={1.65} />{t("git.clean")}</div>
          : hasMatches
            ? <>{renderGroup(staged, visibleStaged, true)}{renderGroup(unstaged, visibleUnstaged, false)}</>
            : <div className={styles.empty}>{t("git.noMatchingFiles")}</div>}
      </div>}
      <div className={styles.branch}>
        <LabelTooltip content={workspace.repositoryRoot}>
          <span className={styles.branchInfo}>
            <GitBranchIcon size={14} strokeWidth={1.65} aria-hidden="true" />
            <span>{workspace.branch ?? "Detached HEAD"}</span>
          </span>
        </LabelTooltip>
        <button type="button" className={styles.historyToggle} aria-pressed={showHistory}
          onClick={() => setShowHistory((value) => !value)}>{t("git.history")}</button>
        <DropdownMenu>
          <div className={styles.splitButton}>
            <button type="button" className={styles.splitMain} disabled={!!busy || !canCommit}
              onClick={() => openCommit("commit")}>
              {busy ? <LoaderCircleIcon size={14} strokeWidth={1.65} className={styles.spinner} /> : <CheckIcon size={14} strokeWidth={1.65} />}
              {t("git.commit")}{commitCount > 0 ? ` (${commitCount})` : ""}
            </button>
            <DropdownMenuTrigger render={<button type="button" className={styles.splitToggle} disabled={!!busy || !!loadError}
              aria-label={t("git.actions")}><ChevronDownIcon size={14} strokeWidth={1.65} /></button>} />
          </div>
          <DropdownMenuContent align="end" className={styles.commitMenu}>
            <DropdownMenuGroup>
              <DropdownMenuItem disabled={!canCommit} onClick={() => openCommit("commit")}>{t("git.commit")}</DropdownMenuItem>
              {!workspace.upstream && workspace.remotes.length > 1 ? <DropdownMenuSub>
                <DropdownMenuSubTrigger disabled={!canCommit}>{t("git.commitPush")}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className={styles.commitMenu}>
                  {workspace.remotes.map((name) => <DropdownMenuItem key={name} onClick={() => openCommit("commitPush", name)}>{name}</DropdownMenuItem>)}
                </DropdownMenuSubContent>
              </DropdownMenuSub> : <DropdownMenuItem disabled={!workspace.remotes.length || !canCommit}
                onClick={() => openCommit("commitPush")}>{t("git.commitPush")}</DropdownMenuItem>}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {workspace.upstream ? <DropdownMenuItem disabled={blocked || !workspace.head || !remote} onClick={() => void mutate("push")}>
                {t("git.push")}{workspace.ahead !== null && workspace.ahead > 0 ? ` (${workspace.ahead})` : ""}
              </DropdownMenuItem> : workspace.remotes.map((name) => <DropdownMenuItem key={name} disabled={blocked || !workspace.head}
                onClick={() => void mutate("push", undefined, { remote: name })}>{t("git.publishTo", { remote: name })}</DropdownMenuItem>)}
              {!workspace.remotes.length && <DropdownMenuItem disabled>{t("git.error.noRemote")}</DropdownMenuItem>}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Dialog.Root open={commitOpen} onOpenChange={(open) => { if (!busyRef.current) setCommitOpen(open); }}>
        <Dialog.Portal>
          <Dialog.Backdrop className={styles.backdrop} />
          <Dialog.Popup className={`${styles.dialog} ${styles.commitDialog}`} initialFocus={messageRef}>
            <header className={styles.dialogHeader}>
              <Dialog.Title className={styles.dialogTitle}>{t("git.messageLabel")}</Dialog.Title>
              <Dialog.Close className={styles.close} disabled={!!busy} aria-label={t("git.close")}><XIcon size={16} strokeWidth={1.65} /></Dialog.Close>
            </header>
            <form className={styles.dialogForm} onSubmit={(event) => { event.preventDefault(); if (!busy && canCommit && message.trim()) void mutate("commit"); }}>
              <div className={styles.composer}>
                {(workspace.operationInProgress || !workspace.branch || workspace.files.some((file) => file.status === "conflict"))
                  && <div className={styles.muted}>{t(workspace.operationInProgress ? "git.error.inProgress"
                    : !workspace.branch ? "git.error.detached" : "git.error.conflicts")}</div>}
                <Textarea id="git-commit-message" ref={messageRef} className={styles.messageInput} aria-label={t("git.messageLabel")} placeholder={t("git.message")} value={message}
                  disabled={!!busy} rows={4} maxLength={20000} onChange={(event) => saveMessage(event.target.value)} />
                {(error || loadError) && <div role="alert" className={styles.error}>{error || loadError}</div>}
                <div className={styles.commitActions}>
                  <Dialog.Close render={<Button type="button" variant="outline" size="sm" />} disabled={!!busy}>{t("sidebar.cancel")}</Dialog.Close>
                  <Button type="submit" variant="outline" size="sm" className={styles.commitSubmit} disabled={!!busy || !canCommit || !message.trim()}>
                    {busy === "commit" && <LoaderCircleIcon size={14} strokeWidth={1.65} className={styles.spinner} />}
                    {t(commitMode === "commitPush" ? "git.commitPush" : "git.commit")}{commitCount > 0 ? ` (${commitCount})` : ""}
                  </Button>
                </div>
              </div>
            </form>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={!!discard} onOpenChange={(open) => { if (!open && !busyRef.current) setDiscard(null); }}>
        <Dialog.Portal>
          <Dialog.Backdrop className={styles.backdrop} />
          <Dialog.Popup className={styles.dialog} initialFocus={cancelDiscardRef}>
            <header className={styles.dialogHeader}><Dialog.Title className={styles.dialogTitle}>{t("git.discard")}</Dialog.Title></header>
            <div className={styles.composer}>
              <Dialog.Description className={styles.discardDescription}>{t("git.discardConfirm", { path: discard?.file.relativePath ?? "" })}</Dialog.Description>
              <div className={`${styles.actions} ${styles.dialogActions}`}>
                <Dialog.Close ref={cancelDiscardRef} disabled={!!busy}>{t("sidebar.cancel")}</Dialog.Close>
                <button type="button" disabled={!!busy} onClick={() => {
                  if (discard) void mutate("discard", [discard.file.relativePath], {
                    revision: discard.revision, expectedContentHash: discard.file.contentHash ?? undefined,
                  });
                }}>{busy === "discard" && <LoaderCircleIcon size={14} strokeWidth={1.65} className={styles.spinner} />}{t("git.discard")}</button>
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>}
    {!commitOpen && <NotificationNotice message={error || loadError} />}
  </section>;
}
