"use client";

import styles from "../../workspace/ui/Sidebar.module.css";

import { NotificationNotice } from "@/features/workspace/ui/Notifications";


import { forwardRef, useState, useCallback, useEffect, useImperativeHandle, useMemo, useRef, type ReactElement, type ReactNode } from "react";
import { ChevronDownIcon, LayoutListIcon, ListTreeIcon, SearchIcon, XIcon } from "lucide-react";
import { getFileIcon, FolderIcon } from "./FileIcons";
import { FileListSkeleton } from "./FileListSkeleton";
import {
  encodeFilePathForApi,
  getFileDirectory,
  getFileName,
  getRelativeFilePath,
  joinFilePath,
  normalizeFilePathSlashes,
} from "@/features/files/shared/file-paths";
import {
  buildCompactChangeTree,
  filterChangedFiles,
  formatTrailingDirectory,
  splitRelativePath,
  type CompactChangeTreeNode,
} from "@/features/files/shared/file-change-tree";
import type { GitFileStatus, GitFileStatusKind, GitStatusResponse } from "@/features/files/shared/git-types";
import { useI18n } from "@/hooks/useI18n";
import { LabelTooltip } from "../../workspace/ui/LabelTooltip";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
type Translate = ReturnType<typeof useI18n>["t"];

function FileTooltip({ content, children }: { content: string; children: ReactElement }) {
  return (
    <LabelTooltip content={content} side="right">{children}</LabelTooltip>
  );
}

interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
}

interface FileNode {
  name: string;
  fullPath: string;
  isDir: boolean;
  size: number;
  children?: FileNode[];
  loaded?: boolean;
}

interface Props {
  cwd: string;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  refreshKey?: number;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  onUploadBusyChange?: (busy: boolean) => void;
  changesCollapsed: boolean;
  onChangesCountChange?: (count: number) => void;
  revealDirectoryPath?: string | null;
}

export interface FileExplorerHandle {
  openUploadPicker: () => void;
}

type UploadPhase = "idle" | "checking" | "uploading";
type UploadConflictStrategy = "error" | "overwrite" | "skip";

interface UploadError {
  name: string;
  error: string;
}

interface UploadResponse {
  uploaded?: string[];
  skipped?: string[];
  errors?: UploadError[];
  conflicts?: string[];
  nonReplaceable?: string[];
  error?: string;
}

interface UploadSummary {
  uploaded: string[];
  skipped: string[];
  errors: UploadError[];
}

interface PendingConflict {
  files: File[];
  conflicts: string[];
  nonReplaceable: string[];
}

async function fetchEntries(dirPath: string): Promise<FileNode[]> {
  const encoded = encodeFilePathForApi(dirPath);
  const res = await fetch(`/api/files/${encoded}?type=list`);
  if (!res.ok) {
    let message = `Failed to load files (HTTP ${res.status})`;
    try {
      const data = await res.json() as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(message);
  }
  const data = await res.json() as { entries?: FileEntry[] };
  return (data.entries ?? []).map((e) => ({
    name: e.name,
    fullPath: joinFilePath(dirPath, e.name),
    isDir: e.isDir,
    size: e.size,
    children: e.isDir ? [] : undefined,
    loaded: !e.isDir,
  }));
}

async function fetchGitStatus(cwd: string): Promise<GitStatusResponse> {
  const params = new URLSearchParams({ cwd });
  const res = await fetch(`/api/git/status?${params.toString()}`);
  if (!res.ok) throw new Error(`Failed to load Git status (HTTP ${res.status})`);
  return res.json() as Promise<GitStatusResponse>;
}

const GIT_STATUS_KEYS: Record<GitFileStatusKind, string> = {
  modified: "files.modified",
  added: "files.added",
  deleted: "files.deleted",
  renamed: "files.renamed",
  untracked: "files.untracked",
  conflict: "files.conflict",
};

const GIT_STATUS_COLORS: Record<GitFileStatusKind, string> = {
  modified: "#d6a84b",
  added: "#4ade80",
  deleted: "#f87171",
  renamed: "#60a5fa",
  untracked: "#4ade80",
  conflict: "#f87171",
};

function GitStatusBadge({ status, t }: { status: GitFileStatus; t: Translate }) {
  const label = t(GIT_STATUS_KEYS[status.status]);
  return (
    <FileTooltip content={label}>
      <span
        aria-label={label}
        style={{
          width: 14,
          height: 14,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: GIT_STATUS_COLORS[status.status],
          fontFamily: "var(--font-mono)",
          fontSize: 11,
          fontWeight: 600,
        }}
      >
        {status.code}
      </span>
    </FileTooltip>
  );
}

function uploadFiles(
  targetDirectory: string,
  files: File[],
  strategy: UploadConflictStrategy,
  onProgress: (progress: number) => void,
): Promise<{ status: number; data: UploadResponse }> {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    files.forEach((file) => formData.append("files", file, file.name));

    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/files/${encodeFilePathForApi(targetDirectory)}?type=upload&conflict=${strategy}`,
    );
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () => reject(new Error("Network error while uploading files"));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    xhr.onload = () => {
      let data: UploadResponse = {};
      try {
        data = JSON.parse(xhr.responseText) as UploadResponse;
      } catch {
        if (xhr.responseText) data.error = xhr.responseText;
      }
      resolve({ status: xhr.status, data });
    };
    xhr.send(formData);
  });
}

function MentionIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  );
}



function TreeNode({
  node,
  cwd,
  onOpenFile,
  selectedPath,
  onAtMention,
  expandedPaths,
  onToggleExpanded,
  refreshToken,
  highlightedPaths,
  gitStatusByPath,
  changedDirectoryPaths,
  t,
}: {
  node: FileNode;
  cwd: string;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  selectedPath: string | null;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  expandedPaths: Set<string>;
  onToggleExpanded: (fullPath: string, open: boolean) => void;
  refreshToken: string;
  highlightedPaths: Set<string>;
  gitStatusByPath: Map<string, GitFileStatus>;
  changedDirectoryPaths: Set<string>;
  t: Translate;
}) {
  const open = expandedPaths.has(node.fullPath);
  const selected = !node.isDir && selectedPath === node.fullPath;
  const highlighted = highlightedPaths.has(node.fullPath);
  const normalizedPath = normalizeFilePathSlashes(node.fullPath);
  const gitStatus = gitStatusByPath.get(normalizedPath);
  const containsGitChanges = node.isDir && (
    gitStatus !== undefined || changedDirectoryPaths.has(normalizedPath)
  );
  const [children, setChildren] = useState<FileNode[]>(node.children ?? []);
  const [loaded, setLoaded] = useState(node.loaded ?? false);
  const [loading, setLoading] = useState(false);
  const [hovered, setHovered] = useState(false);

  const loadChildren = useCallback(async (force = false) => {
    if (loaded && !force) return;
    setLoading(true);
    try {
      const entries = await fetchEntries(node.fullPath);
      setChildren(entries);
      setLoaded(true);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [loaded, node.fullPath]);

  // Re-fetch children when the tree refreshes and the directory is open.
  useEffect(() => {
    if (open && loaded) {
      loadChildren(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const handleOpenChange = useCallback((next: boolean) => {
    onToggleExpanded(node.fullPath, next);
  }, [node.fullPath, onToggleExpanded]);

  useEffect(() => {
    if (open && node.isDir && !loaded) void loadChildren();
  }, [open, node.isDir, loaded, loadChildren]);

  const rowButton = (
    <Button variant="ghost" size="sm" className={styles.treeButton} aria-label={node.name}
      aria-current={selected ? "true" : undefined}
      onClick={node.isDir ? undefined : () => onOpenFile(node.fullPath, node.name)}>
        {node.isDir ? (
          <svg
            width="14" height="14" viewBox="0 0 24 24" fill="none"
            stroke="var(--text-muted)" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"
            className={styles.treeChevron} data-open={open} aria-hidden="true"
          >
            <polyline points="9 6 15 12 9 18" />
          </svg>
        ) : (
          <span className={styles.treeChevronSpacer} aria-hidden="true" />
        )}
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
          {node.isDir ? <FolderIcon size={16} open={open} /> : getFileIcon(node.name, 16)}
        </span>
        <FileTooltip content={node.fullPath}>
          <span className={styles.treeName}>
            {node.name}
          </span>
        </FileTooltip>
        {highlighted && (
          <FileTooltip content={t("files.newlyUploaded")}>
            <span
              aria-label={t("files.newlyUploaded")}
              style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
            >
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3b82f6" }} />
            </span>
          </FileTooltip>
        )}
        {!hovered && !node.isDir && gitStatus && (
          <GitStatusBadge status={gitStatus} t={t} />
        )}
        {!hovered && containsGitChanges && (
          <FileTooltip content={t("files.containsChangedFiles")}>
            <span
              aria-label={t("files.containsChangedFiles")}
              style={{
                width: 14,
                height: 14,
                flexShrink: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#d6a84b" }} />
            </span>
          </FileTooltip>
        )}
        {loading && loaded && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
          </svg>
        )}
    </Button>
  );

  return (
    <Collapsible open={node.isDir && open} onOpenChange={handleOpenChange} className={styles.treeNode}>
      <div className={`${styles.fileRow} ${styles.treeRow}`} data-tree-row={node.fullPath}
        data-selected={selected}
        onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        {node.isDir ? <CollapsibleTrigger render={rowButton} /> : rowButton}
        {hovered && (onAtMention || !node.isDir) && <div className={styles.treeActions}>
        {onAtMention && hovered && (
          <FileTooltip content={t("files.insertPath")}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir);
              }}
              aria-label={t("files.insertPath")}
              className={`${styles.treeAction} ${styles.treeMention}`}
            >
              <MentionIcon />
              {t("files.mention")}
            </button>
          </FileTooltip>
        )}
        {hovered && !node.isDir && (
          <FileTooltip content={t("files.download")}>
          <a
            href={`/api/files/${encodeFilePathForApi(node.fullPath)}?type=download`}
            download
            onClick={(e) => e.stopPropagation()}
            aria-label={t("files.download")}
            className={styles.treeAction}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </a>
          </FileTooltip>
        )}
        </div>}
      </div>
      {node.isDir && <CollapsibleContent className={styles.treeContent}>
        <div className={styles.treeChildren}>
          {loading && !loaded && <FileListSkeleton label={t("files.loading")} rows={3} />}
          {children.map((child) => (
            <TreeNode
              key={child.fullPath}
              node={child}
              cwd={cwd}
              onOpenFile={onOpenFile}
              selectedPath={selectedPath}
              onAtMention={onAtMention}
              expandedPaths={expandedPaths}
              onToggleExpanded={onToggleExpanded}
              refreshToken={refreshToken}
              highlightedPaths={highlightedPaths}
              gitStatusByPath={gitStatusByPath}
              changedDirectoryPaths={changedDirectoryPaths}
              t={t}
            />
          ))}
          {children.length === 0 && loaded && (
            <div className={styles.treeEmpty}>
              empty
            </div>
          )}
        </div>
      </CollapsibleContent>}
    </Collapsible>
  );
}

type OpenFileOptions = { sourceSessionId?: string | null; modeHint?: "diff" };

type OpenFileHandler = (filePath: string, fileName: string, options?: OpenFileOptions) => void;

function ChangeRow({
  status,
  cwd,
  onOpenFile,
  t,
  showDirectory = true,
  depth = 0,
}: {
  status: GitFileStatus;
  cwd: string;
  onOpenFile: OpenFileHandler;
  t: Translate;
  showDirectory?: boolean;
  depth?: number;
}) {
  const name = getFileName(status.filePath);
  const rel = getRelativeFilePath(status.filePath, cwd);
  const { baseName, directory } = splitRelativePath(rel);
  const displayDir = showDirectory ? formatTrailingDirectory(directory) : "";
  const paddingLeft = showDirectory ? 8 : 8 + depth * 14;
  return (
    <FileTooltip content={status.filePath}>
    <button
      type="button"
      className={`${styles.fileRow} ${styles.changeRow}`}
      style={{ paddingLeft }}
      aria-label={rel}
      onClick={() => onOpenFile(status.filePath, name, { modeHint: "diff" })}
    >
      <GitStatusBadge status={status} t={t} />
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.9 }}>
        {getFileIcon(baseName, 16)}
      </span>
      <span className={styles.changeName}>
        <span className={styles.changeBaseName}>{baseName}</span>
        {displayDir && <span className={styles.changeDirectory}>{displayDir}</span>}
      </span>
      {typeof status.additions === "number" && typeof status.deletions === "number" && (
        <span className={styles.changeStats}>
          <span style={{ color: GIT_STATUS_COLORS.added }}>+{status.additions}</span>
          <span style={{ color: GIT_STATUS_COLORS.deleted }}>-{status.deletions}</span>
        </span>
      )}
    </button>
    </FileTooltip>
  );
}

export const FileExplorer = forwardRef<FileExplorerHandle, Props>(function FileExplorer({
  cwd,
  onOpenFile,
  refreshKey,
  onAtMention,
  onAtMentions,
  onUploadBusyChange,
  changesCollapsed,
  onChangesCountChange,
  revealDirectoryPath,
}, ref) {
  const { t } = useI18n();
  const [roots, setRoots] = useState<FileNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [selection, setSelection] = useState<{ cwd: string; path: string } | null>(null);
  const [treeRefreshKey, setTreeRefreshKey] = useState(0);
  const [highlightedPaths, setHighlightedPaths] = useState<Set<string>>(new Set());
  const [gitFiles, setGitFiles] = useState<GitFileStatus[]>([]);
  const [gitLineStats, setGitLineStats] = useState({ additions: 0, deletions: 0 });
  const [changeFilterQuery, setChangeFilterQuery] = useState("");
  const [changeViewMode, setChangeViewMode] = useState<"flat" | "tree">("flat");
  const [collapsedChangeFolders, setCollapsedChangeFolders] = useState<Set<string>>(() => new Set());
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadSummary | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);
  const prevCwdRef = useRef<string | null>(null);
  const loadedCwdRef = useRef<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const refreshToken = `${refreshKey ?? 0}:${treeRefreshKey}`;
  const uploadBusy = uploadPhase !== "idle";

  const handleTreeOpen = useCallback<OpenFileHandler>((filePath, fileName, options) => {
    setSelection({ cwd, path: filePath });
    onOpenFile(filePath, fileName, options);
  }, [cwd, onOpenFile]);

  const gitStatusByPath = useMemo(() => new Map(
    gitFiles.map((status) => [normalizeFilePathSlashes(status.filePath), status]),
  ), [gitFiles]);

  const changedDirectoryPaths = useMemo(() => {
    const directories = new Set<string>();
    const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
    for (const status of gitFiles) {
      let directory = getFileDirectory(normalizeFilePathSlashes(status.filePath));
      while (directory === normalizedCwd || directory.startsWith(`${normalizedCwd}/`)) {
        directories.add(directory);
        if (directory === normalizedCwd) break;
        const parent = getFileDirectory(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    return directories;
  }, [cwd, gitFiles]);

  const handleToggleExpanded = useCallback((fullPath: string, open: boolean) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (open) next.add(fullPath); else next.delete(fullPath);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!revealDirectoryPath) return;
    const normalized = revealDirectoryPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const ancestors = normalized.split("/").filter(Boolean).map((_, index, parts) => joinFilePath(cwd, parts.slice(0, index + 1).join("/")));
    setExpandedPaths((current) => new Set([...current, ...ancestors]));
  }, [cwd, revealDirectoryPath]);

  const applyUploadResult = useCallback((data: UploadResponse) => {
    const uploaded = data.uploaded ?? [];
    const skipped = data.skipped ?? [];
    const errors = data.errors ?? [];
    setUploadSummary({ uploaded, skipped, errors });

    if (uploaded.length > 0) {
      setHighlightedPaths(new Set(uploaded.map((name) => joinFilePath(cwd, name))));
      setTreeRefreshKey((key) => key + 1);
    }
  }, [cwd]);

  const performUpload = useCallback(async (
    files: File[],
    strategy: UploadConflictStrategy,
  ) => {
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);
    setUploadPhase("uploading");

    try {
      const { status, data } = await uploadFiles(cwd, files, strategy, setUploadProgress);
      if (status === 409 && data.conflicts?.length) {
        setPendingConflict({
          files,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
        });
        return;
      }
      if (status < 200 || status >= 300) {
        throw new Error(data.error ?? `Upload failed (HTTP ${status})`);
      }
      setUploadProgress(100);
      applyUploadResult(data);
    } catch (uploadFailure) {
      setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
    } finally {
      setUploadPhase("idle");
    }
  }, [applyUploadResult, cwd]);

  const prepareUpload = useCallback(async (files: File[]) => {
    if (files.length === 0 || uploadBusy) return;
    setUploadSummary(null);
    setHighlightedPaths(new Set());
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);
    setUploadPhase("checking");

    try {
      const res = await fetch(
        `/api/files/${encodeFilePathForApi(cwd)}?type=upload-check`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileNames: files.map((file) => file.name) }),
        },
      );
      const data = await res.json().catch(() => ({})) as UploadResponse;
      if (!res.ok) throw new Error(data.error ?? `Upload check failed (HTTP ${res.status})`);

      if (data.conflicts?.length) {
        setPendingConflict({
          files,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
        });
        return;
      }

      await performUpload(files, "error");
    } catch (uploadFailure) {
      setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
    } finally {
      setUploadPhase("idle");
    }
  }, [cwd, performUpload, uploadBusy]);

  const handleUploadInput = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void prepareUpload(files);
  }, [prepareUpload]);

  useImperativeHandle(ref, () => ({
    openUploadPicker() {
      if (!uploadBusy) uploadInputRef.current?.click();
    },
  }), [uploadBusy]);

  useEffect(() => {
    onUploadBusyChange?.(uploadBusy);
  }, [onUploadBusyChange, uploadBusy]);

  useEffect(() => () => onUploadBusyChange?.(false), [onUploadBusyChange]);

  useEffect(() => {
    const cwdChanged = prevCwdRef.current !== cwd;
    prevCwdRef.current = cwd;

    // Reset expanded state only when cwd changes, not on refreshKey bumps
    if (cwdChanged) {
      setExpandedPaths(new Set());
      setHighlightedPaths(new Set());
      setChangeFilterQuery("");
      setCollapsedChangeFolders(new Set());
      setUploadSummary(null);
      setPendingConflict(null);
      setUploadError(null);
    }

    setLoading(loadedCwdRef.current !== cwd);
    setError(null);
    let cancelled = false;
    fetchEntries(cwd)
      .then((entries) => {
        if (!cancelled) {
          loadedCwdRef.current = cwd;
          setRoots(entries);
        }
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [cwd, refreshKey, treeRefreshKey]);

  useEffect(() => {
    let cancelled = false;
    fetchGitStatus(cwd)
      .then((status) => {
        if (!cancelled) {
          setGitFiles(status.isGitRepository ? status.files : []);
          setGitLineStats(status.isGitRepository
            ? { additions: status.additions, deletions: status.deletions }
            : { additions: 0, deletions: 0 });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGitFiles([]);
          setGitLineStats({ additions: 0, deletions: 0 });
        }
      });
    return () => { cancelled = true; };
  }, [cwd, refreshKey, treeRefreshKey]);

  useEffect(() => {
    onChangesCountChange?.(gitFiles.length);
  }, [gitFiles, onChangesCountChange]);

  const showUploadFeedback = uploadBusy || pendingConflict !== null;

  const addUploadedFilesToChat = useCallback(() => {
    if (!uploadSummary || uploadSummary.uploaded.length === 0) return;
    onAtMentions?.(
      uploadSummary.uploaded.map((name) => getRelativeFilePath(joinFilePath(cwd, name), cwd)),
    );
  }, [cwd, onAtMentions, uploadSummary]);

  return (
    <div style={{ minHeight: "100%" }}>
      <input ref={uploadInputRef} type="file" multiple hidden onChange={handleUploadInput} />
      <NotificationNotice message={uploadError} />
      <NotificationNotice type={uploadSummary?.errors.length ? "error" : uploadSummary?.skipped.length ? "warning" : "success"} title="文件上传" message={uploadSummary ? [`已上传 ${uploadSummary.uploaded.length} 个文件，跳过 ${uploadSummary.skipped.length} 个文件，失败 ${uploadSummary.errors.length} 个文件。`, ...uploadSummary.errors.map((item) => `${item.name}: ${item.error}`)].join("\n") : null} action={uploadSummary?.uploaded.length && onAtMentions ? { label: t("files.mention"), onClick: addUploadedFilesToChat } : undefined} />
      {showUploadFeedback && (
        <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
        {uploadBusy && (
          <div role="status" aria-live="polite" aria-label={uploadPhase === "checking" ? t("files.checking") : t("files.uploading", { progress: uploadProgress })}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 14, color: "var(--text-muted)" }}>
              {uploadPhase === "checking" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite" }} aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-5.7-8.4" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 16V4" />
                  <path d="m7 9 5-5 5 5" />
                  <path d="M5 20h14" />
                </svg>
              )}
              {uploadPhase === "uploading" && <span style={{ fontSize: 10 }}>{uploadProgress}%</span>}
            </div>
            {uploadPhase === "uploading" && (
              <div style={{ height: 3, marginTop: 4, overflow: "hidden", borderRadius: 2, background: "var(--border)" }}>
                <div style={{ width: `${uploadProgress}%`, height: "100%", background: "var(--text-muted)", transition: "width 120ms ease" }} />
              </div>
            )}
          </div>
        )}

        {pendingConflict && (
          <div role="alert" style={{ padding: 7, border: "1px solid color-mix(in srgb, #f59e0b 55%, var(--border))", borderRadius: 4, background: "color-mix(in srgb, #f59e0b 9%, var(--bg-panel))" }}>
            <div style={{ fontSize: 11, color: "var(--text)", lineHeight: 1.35, overflowWrap: "anywhere" }}>
              {t("files.conflictSummary", { count: pendingConflict.conflicts.length, countSuffix: pendingConflict.conflicts.length === 1 ? "" : "s", files: pendingConflict.conflicts.join(", ") })}
            </div>
            {pendingConflict.nonReplaceable.length > 0 && (
              <div style={{ marginTop: 3, fontSize: 10, color: "#f59e0b", lineHeight: 1.35, overflowWrap: "anywhere" }}>
                {t("files.cannotReplace", { files: pendingConflict.nonReplaceable.join(", ") })}
              </div>
            )}
            <div style={{ display: "flex", gap: 5, marginTop: 7 }}>
              <button type="button" onClick={() => void performUpload(pendingConflict.files, "overwrite")} style={{ height: 22, padding: "0 7px", border: "1px solid #ef4444", borderRadius: 4, background: "transparent", color: "#ef4444", cursor: "pointer", fontSize: 10 }}>
                {t("files.replace")}
              </button>
              <button type="button" onClick={() => void performUpload(pendingConflict.files, "skip")} style={{ height: 22, padding: "0 7px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 10 }}>
                {t("files.skipExisting")}
              </button>
              <button type="button" onClick={() => setPendingConflict(null)} style={{ height: 22, padding: "0 7px", border: "none", borderRadius: 4, background: "transparent", color: "var(--text-muted)", cursor: "pointer", fontSize: 10 }}>
                {t("files.cancel")}
              </button>
            </div>
          </div>
        )}




        </div>
      )}

      {!changesCollapsed && gitFiles.length > 0 && (() => {
        const hasFilter = changeFilterQuery.trim().length > 0;
        const visibleChanges = filterChangedFiles(
          gitFiles,
          changeFilterQuery,
          (status) => getRelativeFilePath(status.filePath, cwd),
        );
        const displayStats = hasFilter
          ? visibleChanges.reduce(
              (acc, item) => ({
                additions: acc.additions + (item.additions ?? 0),
                deletions: acc.deletions + (item.deletions ?? 0),
              }),
              { additions: 0, deletions: 0 },
            )
          : gitLineStats;
        const changeTree = changeViewMode === "tree"
          ? buildCompactChangeTree(visibleChanges, (status) => getRelativeFilePath(status.filePath, cwd))
          : null;
        const toggleChangeFolder = (folderPath: string) => {
          setCollapsedChangeFolders((current) => {
            const next = new Set(current);
            if (next.has(folderPath)) next.delete(folderPath);
            else next.add(folderPath);
            return next;
          });
        };
        const renderChangeTreeNodes = (nodes: CompactChangeTreeNode<GitFileStatus>[], depth: number): ReactNode => (
          nodes.map((node) => {
            if (node.kind === "file") {
              return <ChangeRow key={node.item.filePath} status={node.item} cwd={cwd} onOpenFile={onOpenFile} t={t} showDirectory={false} depth={depth} />;
            }
            const folderOpen = !collapsedChangeFolders.has(node.path);
            return (
              <div key={node.path}>
                <button
                  type="button"
                  className={styles.changeFolderRow}
                  style={{ paddingLeft: 8 + depth * 14 }}
                  aria-expanded={folderOpen}
                  onClick={() => toggleChangeFolder(node.path)}
                >
                  <ChevronDownIcon size={14} strokeWidth={1.65} className={styles.changeFolderChevron} data-open={folderOpen} aria-hidden="true" />
                  <FolderIcon size={15} open={folderOpen} />
                  <span className={styles.changeFolderLabel}>{node.label}</span>
                  <span className={styles.changeFolderCount}>{node.fileCount}</span>
                </button>
                {folderOpen && renderChangeTreeNodes(node.children, depth + 1)}
              </div>
            );
          })
        );

        return (
          <div className={styles.changesPanel}>
            <div className={styles.changesStickyHeader}>
              <div className={styles.changesToolbar}>
                <div className={styles.changesFilterBox}>
                  <SearchIcon size={14} strokeWidth={1.65} className={styles.changesFilterIcon} aria-hidden="true" />
                  <input
                    type="text"
                    className={styles.changesFilterInput}
                    value={changeFilterQuery}
                    onChange={(event) => setChangeFilterQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && changeFilterQuery) {
                        event.stopPropagation();
                        setChangeFilterQuery("");
                      }
                    }}
                    placeholder={t("git.filterFiles")}
                    aria-label={t("git.filterFiles")}
                  />
                  {changeFilterQuery && (
                    <button
                      type="button"
                      className={styles.changesFilterClear}
                      aria-label={t("git.clearFilter")}
                      onClick={() => setChangeFilterQuery("")}
                    >
                      <XIcon size={14} strokeWidth={1.65} aria-hidden="true" />
                    </button>
                  )}
                </div>
                <LabelTooltip content={t(changeViewMode === "tree" ? "git.viewList" : "git.viewTree")} side="top">
                  <button
                    type="button"
                    className={styles.changesViewToggle}
                    aria-pressed={changeViewMode === "tree"}
                    aria-label={t(changeViewMode === "tree" ? "git.viewList" : "git.viewTree")}
                    onClick={() => setChangeViewMode((mode) => (mode === "flat" ? "tree" : "flat"))}
                  >
                    {changeViewMode === "tree"
                      ? <LayoutListIcon size={14} strokeWidth={1.65} aria-hidden="true" />
                      : <ListTreeIcon size={14} strokeWidth={1.65} aria-hidden="true" />}
                  </button>
                </LabelTooltip>
              </div>
              <div
                aria-label={t("files.changeStats", {
                  count: visibleChanges.length,
                  additions: displayStats.additions,
                  deletions: displayStats.deletions,
                })}
                className={styles.changesSummary}
              >
                <span style={{ color: "var(--text-dim)" }}>
                  {hasFilter
                    ? t("files.filteredChangedCount", { matched: visibleChanges.length, total: gitFiles.length })
                    : t("files.changedCount", { count: gitFiles.length })}
                </span>
                <span style={{ color: GIT_STATUS_COLORS.added, fontFamily: "var(--font-mono)" }}>+{displayStats.additions}</span>
                <span style={{ color: GIT_STATUS_COLORS.deleted, fontFamily: "var(--font-mono)" }}>-{displayStats.deletions}</span>
              </div>
            </div>
            {visibleChanges.length === 0 ? (
              <div className={styles.changesEmpty}>{t("git.noMatchingFiles")}</div>
            ) : changeTree ? (
              renderChangeTreeNodes(changeTree, 0)
            ) : (
              visibleChanges.map((status) => (
                <ChangeRow key={status.filePath} status={status} cwd={cwd} onOpenFile={onOpenFile} t={t} />
              ))
            )}
          </div>
        );
      })()}

      {(changesCollapsed || gitFiles.length === 0) && (
        <div className={styles.treeList}>
          {loading ? (
            <FileListSkeleton label={t("files.loading")} />
          ) : error ? (
            <NotificationNotice message={error} type="error" />
          ) : (
            roots.map((node) => (
              <TreeNode
                key={node.fullPath}
                node={node}
                cwd={cwd}
                onOpenFile={handleTreeOpen}
                selectedPath={selection?.cwd === cwd ? selection.path : null}
                onAtMention={onAtMention}
                expandedPaths={expandedPaths}
                onToggleExpanded={handleToggleExpanded}
                refreshToken={refreshToken}
                highlightedPaths={highlightedPaths}
                gitStatusByPath={gitStatusByPath}
                changedDirectoryPaths={changedDirectoryPaths}
                t={t}
              />
            ))
          )}
          {!loading && !error && roots.length === 0 && (
            <div style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-muted)" }}>
              {t("files.noFiles")}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
