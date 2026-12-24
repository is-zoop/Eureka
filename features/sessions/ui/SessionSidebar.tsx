"use client";

import { browserPreferenceStorage } from "../../settings/client/browser-preference-storage";
import styles from "../../workspace/ui/Sidebar.module.css";
import { SessionRowTitle } from "./SessionRowTitle";

import { NotificationNotice } from "@/features/workspace/ui/Notifications";
import { dismiss, notify } from "@/features/workspace/shared/notification-store";
import { copyText } from "@/lib/clipboard";
import { invoke } from "@tauri-apps/api/core";


import { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef, useId, type CSSProperties, type ReactNode } from "react";
import type { SessionInfo } from "@/lib/types";
import { loadSidebarPanel, saveSidebarPanel, type SidebarPanel } from "@/features/workspace/shared/sidebar-panel-preference";
import { dispatchSessionRowContextMenu } from "@/features/sessions/shared/session-row-context-menu";
import { getSessionDisplayTitle } from "@/features/sessions/shared/session-display-title";
import { changeSessionArchive } from "@/features/sessions/client/session-archive-client";
import {
  collectArchivableSessionIds,
  groupSessionTreeNodes,
  readPinnedSessionIds,
  togglePinnedSessionId,
  treeContainsSessionId,
  writePinnedSessionIds,
  type SessionTimeGroupKey,
} from "@/features/sessions/shared/session-list-groups";
import { getRecentTraySessions } from "@/features/workspace/platform/desktop-tray";
import { clearLastSelectedProject, getLastSelectedProject, setLastSelectedProject } from "@/features/workspace/shared/workspace-memory";
import { DESKTOP_MENU_COMMAND_EVENT, type DesktopMenuRequest } from "@/features/workspace/platform/desktop-menu";
import { useI18n } from "@/hooks/useI18n";
import { isArchiveShortcut } from "@/features/workspace/client/useKeyboardShortcuts";
import { DirectoryPicker } from "../../workspace/ui/DirectoryPicker";
import { ProjectLabel } from "../../workspace/ui/ProjectLabel";
import { LabelTooltip } from "../../workspace/ui/LabelTooltip";
import { DeleteSessionDialog } from "./DeleteSessionDialog";
import { FileExplorer, type FileExplorerHandle } from "../../files/ui/FileExplorer";
import { GitPanel } from "../../files/ui/GitPanel";
import type { GitDiffMode } from "@/features/files/shared/git-types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ArchiveIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, FileTextIcon, FolderGit2Icon, FolderIcon, FolderPlusIcon, GitBranchIcon, HashIcon, PencilIcon, PinIcon, PinOffIcon, PlusIcon, Trash2Icon, WandIcon } from "lucide-react";

declare global {
  interface Window {
    piDesktop?: {
      selectDirectory: () => Promise<string | null>;
    };
  }
}

function ToolbarIconButton({
  onClick,
  title,
  disabled,
  skipHover,
  color,
  hoverColor = "var(--text-muted)",
  background = "none",
  marginRight,
  ariaPressed,
  children,
}: {
  onClick: () => void;
  title: string;
  disabled?: boolean;
  skipHover?: boolean;
  color: string;
  hoverColor?: string;
  background?: string;
  marginRight?: number;
  ariaPressed?: boolean;
  children: ReactNode;
}) {
  const enter = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled || skipHover) return;
    e.currentTarget.style.color = hoverColor;
    e.currentTarget.style.background = "var(--bg-hover)";
  };
  const leave = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (disabled || skipHover) return;
    e.currentTarget.style.color = color;
    e.currentTarget.style.background = background;
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={title}
            aria-pressed={ariaPressed}
            style={{
              position: "relative",
              display: "flex", alignItems: "center", justifyContent: "center",
              width: 26, height: 26, padding: 0, marginRight,
              background,
              border: "none",
              color,
              cursor: disabled ? "default" : "pointer",
              borderRadius: 5,
              flexShrink: 0,
              opacity: disabled ? 0.6 : 1,
              transition: "color 0.3s, background 0.3s",
            }}
            onMouseEnter={enter}
            onMouseLeave={leave}
          >
            {children}
          </button>
        }
      />
      <TooltipContent side="bottom">{title}</TooltipContent>
    </Tooltip>
  );
}

function SidebarActionTooltip({ content, children }: { content: string; children: React.ReactElement }) {
  return (
    <LabelTooltip content={content} side="right">{children}</LabelTooltip>
  );
}

interface Props {
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean) => void;
  onNewSession?: (sessionId: string, cwd: string) => void;
  initialSessionId?: string | null;
  skipInitialProjectSelection?: boolean;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  onGenerateSessionTitle: (id: string) => Promise<void>;
  onSetSessionArchived: (id: string, archived: boolean) => Promise<boolean>;
  selectedCwd?: string | null;
  onCwdChange?: (cwd: string | null, projectRoot?: string | null) => void;
  onRecentProjectsChange?: (projects: string[]) => void;
  onRecentSessionsChange?: (sessions: SessionInfo[]) => void;
  onOpenFile?: (filePath: string, fileName: string, options?: { sourceSessionId?: string | null; modeHint?: "diff"; gitDiffMode?: GitDiffMode }) => void;
  explorerRefreshKey?: number;
  onExplorerRefresh?: () => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  revealDirectoryPath?: string | null;
  /** Fired when a session that is not currently selected finishes running.
   *  Lets the app play a cross-workspace completion tone. */
  onBackgroundTaskDone?: () => void;
  onRunningSessionIdsChange?: (ids: Set<string>) => void;
  onRequestHide?: () => void;
  onOpenExtensionsCenter?: () => void;
  showExtensionsEntry?: boolean;
}

interface WorktreeEntry {
  path: string;
  branch: string | null;
  isMain: boolean;
}

interface WorktreeState {
  /** The cwd this data was fetched for — guards against stale responses */
  forCwd: string;
  projectRoot: string;
  isGit: boolean;
  branch: string | null;
  /** False when forCwd is a repo subdirectory — the switcher is hidden there
   *  because subdir sessions keep their own project identity */
  isTopLevel: boolean;
  /** Canonical path of the checkout containing forCwd, resolved server-side. */
  currentWorktreePath: string | null;
  worktrees: WorktreeEntry[];
}

const UNREAD_SESSIONS_STORAGE_KEY = "pi-web:unread-session-ids";
const RUNNING_SESSIONS_POLL_MS = 2500;

function loadUnreadSessionIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = browserPreferenceStorage.getItem(UNREAD_SESSIONS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return new Set(parsed.filter((id): id is string => typeof id === "string"));
    return new Set();
  } catch {
    return new Set();
  }
}

function saveUnreadSessionIds(ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    if (ids.size === 0) browserPreferenceStorage.removeItem(UNREAD_SESSIONS_STORAGE_KEY);
    else browserPreferenceStorage.setItem(UNREAD_SESSIONS_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore storage quota / privacy-mode errors
  }
}

function formatRelativeTime(dateStr: string, labels: {
  justNow: string;
  minutesAgo: (count: number) => string;
  hoursAgo: (count: number) => string;
  daysAgo: (count: number) => string;
}): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return labels.justNow;
  if (mins < 60) return labels.minutesAgo(mins);
  if (hours < 24) return labels.hoursAgo(hours);
  return labels.daysAgo(Math.max(days, 1));
}

/**
 * Return all projects (deduped by projectRoot so worktrees collapse into their
 * main repo) sorted by most recent session activity.
 */
function getRecentProjects(sessions: SessionInfo[]): string[] {
  const latestByRoot = new Map<string, string>(); // projectRoot -> most recent modified
  for (const s of sessions) {
    if (s.subagent) continue;
    const root = s.projectRoot ?? s.cwd;
    if (!root) continue;
    const prev = latestByRoot.get(root);
    if (!prev || s.modified > prev) {
      latestByRoot.set(root, s.modified);
    }
  }
  return [...latestByRoot.entries()]
    .sort((a, b) => b[1].localeCompare(a[1]))
    .map(([root]) => root);
}

/** Substitute the home dir prefix with ~ (no path truncation — see PathLabel) */
function displayCwd(cwd: string, homeDir?: string): string {
  return (homeDir && cwd.startsWith(homeDir)) ? "~" + cwd.slice(homeDir.length) : cwd;
}

/**
 * Path label that ellipsizes on the LEFT, keeping the (most relevant) trailing
 * segments visible: "…orkspace/pi-web". Shows as much of the path as fits
 * instead of a fixed number of segments. The rtl container moves the ellipsis
 * to the left edge; the inner plaintext bidi isolation keeps the path itself
 * rendered strictly left-to-right (no punctuation reordering).
 */
function PathLabel({ text, style }: { text: string; style?: CSSProperties }) {
  return (
    <span
      style={{
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        display: "block",
        minWidth: 0,
        lineHeight: 1.35,
        direction: "rtl",
        textAlign: "left",
        ...style,
      }}
    >
      <span style={{ unicodeBidi: "plaintext" }}>{text}</span>
    </span>
  );
}

interface SessionTreeNode {
  session: SessionInfo;
  children: SessionTreeNode[];
}

function buildSessionTree(sessions: SessionInfo[], projectSessions = sessions): SessionTreeNode[] {
  const byId = new Map<string, SessionTreeNode>();
  for (const s of sessions) {
    byId.set(s.id, { session: s, children: [] });
  }

  // Build a map of parentSessionId chains so we can resolve missing ancestors
  const parentOf = new Map<string, string>();
  for (const s of projectSessions) {
    if (s.parentSessionId) parentOf.set(s.id, s.parentSessionId);
  }

  // Walk up the parentSessionId chain to find the nearest ancestor that exists in byId
  function resolveAncestor(id: string): string | null {
    let cur = parentOf.get(id);
    const visited = new Set<string>();
    while (cur) {
      if (visited.has(cur)) return null; // cycle guard
      visited.add(cur);
      if (byId.has(cur)) return cur;
      cur = parentOf.get(cur);
    }
    return null;
  }

  const roots: SessionTreeNode[] = [];
  for (const node of byId.values()) {
    const ancestor = resolveAncestor(node.session.id);
    if (ancestor) {
      byId.get(ancestor)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Sort each level by modified desc
  const sort = (nodes: SessionTreeNode[]) => {
    nodes.sort((a, b) => b.session.modified.localeCompare(a.session.modified));
    nodes.forEach((n) => sort(n.children));
  };
  sort(roots);
  return roots;
}

const SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*";

function useScramble(target: string, running: boolean): string {
  const [display, setDisplay] = useState(target);
  const frameRef = useRef<number | null>(null);
  const iterRef = useRef(0);

  useEffect(() => {
    if (!running) {
      setDisplay(target);
      return;
    }
    iterRef.current = 0;
    const totalFrames = target.length * 4;

    const step = () => {
      iterRef.current += 1;
      const progress = iterRef.current / totalFrames;
      const resolved = Math.floor(progress * target.length);

      setDisplay(
        target
          .split("")
          .map((char, i) => {
            if (char === " ") return " ";
            if (i < resolved) return char;
            return SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
          })
          .join("")
      );

      if (iterRef.current < totalFrames) {
        frameRef.current = requestAnimationFrame(step);
      } else {
        setDisplay(target);
      }
    };

    frameRef.current = requestAnimationFrame(step);
    return () => { if (frameRef.current) cancelAnimationFrame(frameRef.current); };
  }, [target, running]);

  return display;
}

function EurekaTitle() {
  const [showVersion, setShowVersion] = useState(false);
  const [scrambling, setScrambling] = useState(false);
  const revertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const target = showVersion ? `${process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}p${process.env.NEXT_PUBLIC_PI_VERSION ?? "0.0.0"}` : "Eureka";
  const display = useScramble(target, scrambling);

  const triggerScramble = useCallback((toVersion: boolean) => {
    setShowVersion(toVersion);
    setScrambling(true);
    setTimeout(() => setScrambling(false), (toVersion ? 6 : 8) * 4 * (1000 / 60) + 100);
  }, []);

  const handleClick = useCallback(() => {
    if (revertTimerRef.current) clearTimeout(revertTimerRef.current);

    const next = !showVersion;
    triggerScramble(next);

    if (next) {
      revertTimerRef.current = setTimeout(() => triggerScramble(false), 3000);
    }
  }, [showVersion, triggerScramble]);

  useEffect(() => () => { if (revertTimerRef.current) clearTimeout(revertTimerRef.current); }, []);

  return (
    <button
      type="button"
      onClick={handleClick}
      className={styles.agentTitle}
      data-show-version={showVersion || undefined}
      aria-label={target}
    >
      {display}
    </button>
  );
}

export function SessionSidebar({ selectedSessionId, onSelectSession, onNewSession, initialSessionId, skipInitialProjectSelection, refreshKey, onSessionDeleted, onGenerateSessionTitle, onSetSessionArchived, selectedCwd: selectedCwdProp, onCwdChange, onRecentProjectsChange, onRecentSessionsChange, onOpenFile, explorerRefreshKey, onExplorerRefresh, onAtMention, onAtMentions, revealDirectoryPath, onBackgroundTaskDone, onRunningSessionIdsChange, onRequestHide, onOpenExtensionsCenter, showExtensionsEntry = true }: Props) {
  const { t } = useI18n();
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  const [homeDir, setHomeDir] = useState<string>("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [projectFilter, setProjectFilter] = useState("");
  const [projectDeleteConfirm, setProjectDeleteConfirm] = useState<string | null>(null);
  const [projectDeleting, setProjectDeleting] = useState<string | null>(null);
  const [hoveredProject, setHoveredProject] = useState<string | null>(null);
  const [wtFilter, setWtFilter] = useState("");
  const [customPathOpen, setCustomPathOpen] = useState(false);
  const [customPathValue, setCustomPathValue] = useState("");
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [customPathValidating, setCustomPathValidating] = useState(false);
  // Worktree switcher state
  const [worktreeState, setWorktreeState] = useState<WorktreeState | null>(null);
  const [wtDropdownOpen, setWtDropdownOpen] = useState(false);
  const [wtNewOpen, setWtNewOpen] = useState(false);
  const [wtNewBranch, setWtNewBranch] = useState("");
  const [wtError, setWtError] = useState<string | null>(null);
  const [wtBusy, setWtBusy] = useState(false);
  const [wtConfirmRemove, setWtConfirmRemove] = useState<string | null>(null);
  const [worktreeLoadingCwd, setWorktreeLoadingCwd] = useState<string | null>(null);
  const wtNewInputRef = useRef<HTMLInputElement>(null);
  const [sidebarPanel, setSidebarPanel] = useState<SidebarPanel>("tasks");
  const sidebarId = useId();
  const [explorerMode, setExplorerMode] = useState<"files" | "git">("files");
  const [explorerKey, setExplorerKey] = useState(0);
  const [explorerUploadBusy, setExplorerUploadBusy] = useState(false);
  const [changesCount, setChangesCount] = useState(0);
  const [changesCollapsed, setChangesCollapsed] = useState(true);
  const [explorerRefreshDone, setExplorerRefreshDone] = useState(false);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [pinnedSessionIds, setPinnedSessionIds] = useState<Set<string>>(() => new Set());
  const [olderExpanded, setOlderExpanded] = useState(false);
  const [archivingOlder, setArchivingOlder] = useState(false);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => loadUnreadSessionIds());
  const markSessionRead = useCallback((id: string) => {
    setUnreadSessionIds((previous) => {
      if (!previous.has(id)) return previous;
      const next = new Set(previous);
      next.delete(id);
      return next;
    });
  }, []);
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  // Once polling has delivered a snapshot it is the source of truth for
  // running state; late /api/sessions responses must not overwrite it.
  const runningPollAuthoritativeRef = useRef(false);
  const explorerRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileExplorerRef = useRef<FileExplorerHandle>(null);
  const sessionSearchRef = useRef<HTMLInputElement>(null);

  const loadSessions = useCallback(async (showLoading = false, force = false) => {
    try {
      if (showLoading) setLoading(true);
      const res = await fetch(force ? "/api/sessions?force=1" : "/api/sessions", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { sessions: SessionInfo[]; runningSessionIds?: string[] };
      setAllSessions(data.sessions);
      // Treat the fetched running set as an initial fallback only. Once the
      // lightweight poll is live, a slow session-list fetch cannot overwrite it.
      if (!runningPollAuthoritativeRef.current) {
        setRunningSessionIds(new Set(data.runningSessionIds ?? []));
      }
      // Drop unread markers for sessions that no longer exist (e.g. deleted).
      const existingIds = new Set(data.sessions.map((s) => s.id));
      setUnreadSessionIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set([...prev].filter((id) => existingIds.has(id)));
        return next.size === prev.size ? prev : next;
      });
      setPinnedSessionIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set([...prev].filter((id) => existingIds.has(id)));
        if (next.size === prev.size) return prev;
        writePinnedSessionIds(next);
        return next;
      });
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (sessionSearchOpen) sessionSearchRef.current?.focus();
  }, [sessionSearchOpen, sidebarPanel]);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    loadSessions(isFirst, !isFirst);
  }, [loadSessions, refreshKey]);

  // Restore after hydration to keep the server and initial client markup aligned.
  useEffect(() => {
    setSidebarPanel(loadSidebarPanel());
    setPinnedSessionIds(readPinnedSessionIds());
  }, []);

  const togglePinSession = useCallback((id: string) => {
    setPinnedSessionIds((previous) => {
      const next = togglePinnedSessionId(previous, id);
      writePinnedSessionIds(next);
      return next;
    });
  }, []);

  const selectSidebarPanel = useCallback((panel: SidebarPanel) => {
    setSidebarPanel(panel);
    saveSidebarPanel(panel);
  }, []);

  // "Reveal in explorer" should also make the destination visible.
  useEffect(() => {
    if (revealDirectoryPath) {
      selectSidebarPanel("files");
      setExplorerMode("files");
    }
  }, [revealDirectoryPath, selectSidebarPanel]);

  // Persist unread markers so they survive a browser refresh before the user
  // has actually opened the completed session.
  useEffect(() => {
    saveUnreadSessionIds(unreadSessionIds);
  }, [unreadSessionIds]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const schedule = () => {
      clearTimer();
      if (stopped || document.visibilityState !== "visible") return;
      timer = setTimeout(() => void poll(), RUNNING_SESSIONS_POLL_MS);
    };

    const poll = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      const current = new AbortController();
      controller?.abort();
      controller = current;
      try {
        const res = await fetch("/api/agent/running", {
          cache: "no-store",
          signal: current.signal,
        });
        if (!res.ok) return;
        const data = await res.json() as { runningSessionIds?: string[] };
        if (stopped || controller !== current) return;
        runningPollAuthoritativeRef.current = true;
        setRunningSessionIds(new Set(data.runningSessionIds ?? []));
      } catch {
        // Keep the last known state; the next visible-tab poll retries.
      } finally {
        if (controller === current) controller = null;
        schedule();
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void poll();
        return;
      }
      clearTimer();
      controller?.abort();
      controller = null;
    };

    void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    onRunningSessionIdsChange?.(runningSessionIds);
  }, [onRunningSessionIdsChange, runningSessionIds]);

  useEffect(() => {
    const previous = previousRunningSessionIdsRef.current;
    const completedInBackground = [...previous].filter((id) => !runningSessionIds.has(id) && id !== selectedSessionId);
    const newlyRunning = [...runningSessionIds].filter((id) => !previous.has(id));

    if (completedInBackground.length > 0 || newlyRunning.length > 0) {
      setUnreadSessionIds((prev) => {
        const next = new Set(prev);
        runningSessionIds.forEach((id) => next.delete(id));
        completedInBackground.forEach((id) => next.add(id));
        return next;
      });
    }
    const hasUnlistedRunningSession = newlyRunning.some(
      (id) => !allSessions.some((session) => session.id === id),
    );
    if (completedInBackground.length > 0 || hasUnlistedRunningSession) {
      loadSessions(false, true);
    }
    if (completedInBackground.length > 0) {
      onBackgroundTaskDone?.();
    }

    previousRunningSessionIdsRef.current = runningSessionIds;
  }, [runningSessionIds, selectedSessionId, allSessions, loadSessions, onBackgroundTaskDone]);

  useEffect(() => {
    if (!selectedSessionId) return;
    markSessionRead(selectedSessionId);
  }, [markSessionRead, selectedSessionId]);

  useEffect(() => {
    if (explorerRefreshKey !== undefined) setExplorerKey((k) => k + 1);
  }, [explorerRefreshKey]);

  useEffect(() => {
    fetch("/api/home").then((r) => r.json()).then((d: { home?: string }) => {
      if (d.home) setHomeDir(d.home);
    }).catch(() => {});
  }, []);

  const restoredRef = useRef(false);

  /** Resolve the project root for a cwd from the freshest data available */
  const projectRootFor = useCallback((cwd: string | null): string | null => {
    if (!cwd) return null;
    if (worktreeState && worktreeState.forCwd === cwd) return worktreeState.projectRoot;
    // Any path in the loaded worktree list belongs to that project — covers
    // worktrees without sessions, so switching to them keeps the row mounted.
    if (worktreeState?.worktrees.some((w) => w.path === cwd)) return worktreeState.projectRoot;
    const match = allSessions.find((s) => s.cwd === cwd);
    return match?.projectRoot ?? cwd;
  }, [worktreeState, allSessions]);

  // Notify parent only when the effective cwd actually changes (not when
  // projectRootFor identity changes due to session/worktree refreshes).
  const lastNotifiedCwdRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastNotifiedCwdRef.current === selectedCwd) return;
    lastNotifiedCwdRef.current = selectedCwd;
    onCwdChange?.(selectedCwd, projectRootFor(selectedCwd));
  }, [selectedCwd, onCwdChange, projectRootFor]);

  // Sync the worktree switcher to the selected session's cwd. Sessions of all
  // worktrees in a project share one list, so clicking a session from another
  // worktree should move the effective cwd there. Only fires when the prop
  // value changes, so a manual switcher change is not snapped back.
  const lastSyncedCwdPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedCwdProp && selectedCwdProp !== lastSyncedCwdPropRef.current) {
      lastSyncedCwdPropRef.current = selectedCwdProp;
      setSelectedCwd(selectedCwdProp);
    }
  }, [selectedCwdProp]);

  // Load worktrees for the current effective cwd
  const [wtRefreshKey, setWtRefreshKey] = useState(0);
  useLayoutEffect(() => {
    if (!selectedCwd) {
      setWorktreeState(null);
      setWorktreeLoadingCwd(null);
      return;
    }
    let cancelled = false;
    setWorktreeLoadingCwd(selectedCwd);
    fetch(`/api/worktrees?cwd=${encodeURIComponent(selectedCwd)}`)
      .then((r) => r.json())
      .then((d: { projectRoot?: string; isGit?: boolean; branch?: string | null; isTopLevel?: boolean; currentWorktreePath?: string | null; worktrees?: WorktreeEntry[]; error?: string }) => {
        if (cancelled) return;
        setWorktreeLoadingCwd(null);
        if (d.error || !d.projectRoot) {
          setWorktreeState(null);
          return;
        }
        setWorktreeState({
          forCwd: selectedCwd,
          projectRoot: d.projectRoot,
          isGit: d.isGit ?? false,
          branch: d.branch ?? null,
          isTopLevel: d.isTopLevel ?? false,
          currentWorktreePath: d.currentWorktreePath ?? null,
          worktrees: d.worktrees ?? [],
        });
      })
      .catch(() => {
        if (!cancelled) {
          setWorktreeLoadingCwd(null);
          setWorktreeState(null);
        }
      });
    return () => { cancelled = true; };
  }, [selectedCwd, wtRefreshKey, refreshKey, explorerKey]);

  const hasGitBranch = Boolean(worktreeState?.isGit && worktreeState.branch
    && worktreeState.forCwd === (selectedCwd ?? selectedCwdProp));
  const gitViewActive = explorerMode === "git" && hasGitBranch;
  const changesViewActive = !gitViewActive && !changesCollapsed && changesCount > 0;

  useEffect(() => {
    if (worktreeState?.forCwd === selectedCwd && !hasGitBranch) setExplorerMode("files");
  }, [worktreeState, selectedCwd, hasGitBranch]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if (allSessions.length === 0 || skipInitialProjectSelection) return;

    if (selectedCwd === null) {
      // If restoring a session, set cwd to match that session
      if (initialSessionId && !restoredRef.current) {
        restoredRef.current = true;
        const target = allSessions.find((s) => s.id === initialSessionId);
        if (target) {
          setSelectedCwd(target.cwd);
          onSelectSession(target, true);
          return;
        }
        // Session not found — fall through to the default workspace below.
      }
      const projects = getRecentProjects(allSessions);
      if (projects.length > 0) {
        const rememberedProject = getLastSelectedProject();
        setSelectedCwd(rememberedProject && projects.includes(rememberedProject) ? rememberedProject : projects[0]);
      }
    }
  }, [allSessions, selectedCwd, initialSessionId, skipInitialProjectSelection, onSelectSession]);

  const hasProjectOrRequestedSession = allSessions.some(session => !session.subagent || session.id === initialSessionId);
  const defaultCwdRequestedRef = useRef(false);
  useEffect(() => {
    if (loading || error || selectedCwd !== null || hasProjectOrRequestedSession || skipInitialProjectSelection || defaultCwdRequestedRef.current) return;
    defaultCwdRequestedRef.current = true;
    void fetch("/api/default-cwd", { method: "POST" })
      .then((response) => response.json() as Promise<{ cwd?: string }>)
      .then((data) => {
        if (data.cwd) setSelectedCwd(data.cwd);
      })
      .catch(() => {
        // Keep the selector usable if the default workspace cannot be created.
      });
  }, [error, hasProjectOrRequestedSession, loading, selectedCwd, skipInitialProjectSelection]);

  // Prefer an exact UI selection while a refetch is in flight. Once the
  // response catches up, the server-resolved path handles Windows case and
  // separator differences without teaching the browser OS path semantics.
  const currentWorktree = worktreeState
    ? worktreeState.worktrees.find((worktree) => worktree.path === selectedCwd)
      ?? (worktreeState.forCwd === selectedCwd && worktreeState.currentWorktreePath
        ? worktreeState.worktrees.find((worktree) => worktree.path === worktreeState.currentWorktreePath)
        : undefined)
      ?? worktreeState.worktrees.find((worktree) => worktree.isMain)
    : undefined;
  const currentWorktreePath = currentWorktree?.path ?? null;

  const commitCustomPath = useCallback(async (candidate?: string) => {
    const path = (candidate ?? customPathValue).trim();
    if (!path || customPathValidating) return;

    setCustomPathValidating(true);
    setCustomPathError(null);
    try {
      const res = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path }),
      });
      const data = await res.json().catch(() => ({})) as { cwd?: string; error?: string };
      if (!res.ok || data.error) {
        setCustomPathError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setSelectedCwd(data.cwd ?? path);
      setCustomPathOpen(false);
      setCustomPathValue("");
      setDropdownOpen(false);
    } catch (e) {
      setCustomPathError(e instanceof Error ? e.message : String(e));
    } finally {
      setCustomPathValidating(false);
    }
  }, [customPathValue, customPathValidating]);

  const handleCustomPathClick = useCallback(async () => {
    setCustomPathError(null);
    setDropdownOpen(false);
    if (!("__TAURI_INTERNALS__" in window)) {
      setCustomPathOpen(true);
      return;
    }
    try {
      const path = await invoke<string | null>("desktop_select_directory", { cwd: selectedCwd ?? selectedCwdProp ?? null });
      if (path) await commitCustomPath(path);
    } catch (cause) {
      setCustomPathError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [commitCustomPath, selectedCwd, selectedCwdProp]);
  const handleDefaultCwd = useCallback(async () => {
    try {
      const res = await fetch("/api/default-cwd", { method: "POST" });
      const data = await res.json() as { cwd?: string; error?: string };
      if (data.cwd) {
        setSelectedCwd(data.cwd);
        setCustomPathOpen(false);
        setCustomPathValue("");
        setCustomPathError(null);
        setDropdownOpen(false);
      }
    } catch {
      // ignore
    }
  }, []);

  const handleCreateWorktree = useCallback(async () => {
    const branch = wtNewBranch.trim();
    if (!branch || wtBusy || !worktreeState) return;
    setWtBusy(true);
    setWtError(null);
    try {
      const res = await fetch("/api/worktrees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: worktreeState.projectRoot, branch }),
      });
      const data = await res.json().catch(() => ({})) as { path?: string; error?: string };
      if (!res.ok || data.error || !data.path) {
        setWtError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setWtNewOpen(false);
      setWtNewBranch("");
      setWtDropdownOpen(false);
      // Optimistically register the new worktree so projectRootFor() resolves
      // it to the main repo before the refetch lands (keeps AppShell from
      // treating the new cwd as a different project).
      setWorktreeState((prev) => prev ? {
        ...prev,
        forCwd: data.path!,
        currentWorktreePath: data.path!,
        branch,
        worktrees: [...prev.worktrees, { path: data.path!, branch, isMain: false }],
      } : prev);
      setSelectedCwd(data.path);
      setWtRefreshKey((k) => k + 1);
    } catch (e) {
      setWtError(e instanceof Error ? e.message : String(e));
    } finally {
      setWtBusy(false);
    }
  }, [wtNewBranch, wtBusy, worktreeState]);

  const handleRemoveWorktree = useCallback(async (path: string, force: boolean) => {
    if (!worktreeState || wtBusy) return;
    setWtBusy(true);
    setWtError(null);
    try {
      const res = await fetch("/api/worktrees", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: worktreeState.projectRoot, path, force }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string; dirty?: boolean };
      if (!res.ok) {
        if (data.dirty && !force) {
          // Dirty worktree — ask the user to confirm a force removal
          setWtConfirmRemove(path);
          return;
        }
        setWtError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setWtConfirmRemove(null);
      if (currentWorktreePath === path) setSelectedCwd(worktreeState.projectRoot);
      setWtRefreshKey((k) => k + 1);
    } catch (e) {
      setWtError(e instanceof Error ? e.message : String(e));
    } finally {
      setWtBusy(false);
    }
  }, [worktreeState, wtBusy, currentWorktreePath]);

  const handleProjectMenuOpenChange = useCallback((open: boolean) => {
    setDropdownOpen(open);
    if (!open) {
      setProjectFilter("");
      setHoveredProject(null);
    }
  }, []);

  const handleWorktreeMenuOpenChange = useCallback((open: boolean) => {
    setWtDropdownOpen(open);
    if (!open) {
      setWtNewOpen(false);
      setWtNewBranch("");
      setWtError(null);
      setWtConfirmRemove(null);
      setWtFilter("");
    }
  }, []);

  // Clicking a session moves the effective cwd to that session's worktree.
  // Done on the click path (not via the selectedCwd prop sync) so it also
  // works when the prop value won't change — e.g. re-clicking the already
  // open session after manually switching worktrees.
  const handleSelectSessionFromList = useCallback((s: SessionInfo) => {
    if (s.cwd) setSelectedCwd(s.cwd);
    onSelectSession(s);
  }, [onSelectSession]);

  const handleNewSession = useCallback(() => {
    if (!selectedCwd) return;
    // Generate a temporary UUID client-side — no backend call needed.
    // Pi will be spawned lazily when the user sends the first message.
    const tempId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    onNewSession?.(tempId, selectedCwd);
  }, [selectedCwd, onNewSession]);

  const recentProjects = useMemo(() => getRecentProjects(allSessions), [allSessions]);
  const recentSessions = useMemo(() => getRecentTraySessions(allSessions), [allSessions]);
  useEffect(() => { onRecentSessionsChange?.(recentSessions); }, [onRecentSessionsChange, recentSessions]);
  useEffect(() => { onRecentProjectsChange?.(recentProjects); }, [onRecentProjectsChange, recentProjects]);
  useEffect(() => {
    const onCommand = (event: Event) => {
      const request = (event as CustomEvent<DesktopMenuRequest>).detail;
      if (request?.command === "select-project" && request.path && recentProjects.includes(request.path)) setSelectedCwd(request.path);
    };
    window.addEventListener(DESKTOP_MENU_COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(DESKTOP_MENU_COMMAND_EVENT, onCommand);
  }, [recentProjects]);
  const showProjectFilter = recentProjects.length > 6;
  const visibleProjects = projectFilter.trim()
    ? recentProjects.filter((p) => p.toLowerCase().includes(projectFilter.trim().toLowerCase()))
    : recentProjects;

  // Sessions of every worktree in the selected project are shown together
  const selectedProject = projectRootFor(selectedCwd);
  const projectDeleteSessionCount = projectDeleteConfirm
    ? allSessions.filter((session) => !session.subagent && (session.projectRoot ?? session.cwd) === projectDeleteConfirm && !session.transient).length
    : 0;

  useEffect(() => {
    if (selectedProject) setLastSelectedProject(selectedProject);
  }, [selectedProject]);

  // Per-project activity counts (running / unread) for the workspace selector.
  // Keyed the same way as getRecentProjects (projectRoot ?? cwd) so the counts
  // line up with each dropdown item. Small data set — cheap to recompute.
  const projectActivity = useMemo(() => {
    const counts = new Map<string, { running: number; unread: number }>();
    for (const s of allSessions) {
      if (s.subagent) continue;
      const key = s.projectRoot ?? s.cwd;
      if (!key) continue;
      let entry = counts.get(key);
      if (!entry) { entry = { running: 0, unread: 0 }; counts.set(key, entry); }
      if (runningSessionIds.has(s.id)) entry.running++;
      if (!s.archivedAt && unreadSessionIds.has(s.id)) entry.unread++;
    }
    return counts;
  }, [allSessions, runningSessionIds, unreadSessionIds]);

  // Any activity in a project other than the one currently selected — shown as
  // a dot on the (collapsed) selector button so it is visible without opening
  // the dropdown.
  const hasOtherWorkspaceActivity = useMemo(
    () => [...projectActivity.entries()].some(
      ([key, { running, unread }]) => key !== selectedProject && (running > 0 || unread > 0),
    ),
    [projectActivity, selectedProject],
  );

  const projectSessions = selectedProject
    ? allSessions.filter((s) => (s.projectRoot ?? s.cwd) === selectedProject)
    : allSessions;

  const handleDeleteProject = useCallback(async (project: string) => {
    if (projectDeleting) return;
    // A project is only a sidebar grouping. Deleting it removes its persisted
    // Eureka sessions, never the project's directory or source files.
    const sessionsToDelete = allSessions.filter(
      (session) => !session.subagent && (session.projectRoot ?? session.cwd) === project && !session.transient,
    );
    if (sessionsToDelete.length === 0) {
      setProjectDeleteConfirm(null);
      return;
    }

    setProjectDeleting(project);
    try {
      // Delete sequentially so the existing endpoint can safely re-parent
      // session chains before any child session is removed.
      for (const session of sessionsToDelete) {
        const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
          method: "DELETE",
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      }
      const deletedIds = new Set(sessionsToDelete.map((session) => session.id));
      setAllSessions((previous) => previous.filter((session) => !deletedIds.has(session.id)));
      setProjectDeleteConfirm(null);
      clearLastSelectedProject(project);
      if (selectedProject === project) setSelectedCwd(null);
      if (selectedSessionId && deletedIds.has(selectedSessionId)) {
        onSessionDeleted?.(selectedSessionId);
      }
    } catch (deleteError) {
      setError(t("sidebar.deleteProjectFailed", {
        error: deleteError instanceof Error ? deleteError.message : String(deleteError),
      }));
      void loadSessions(false, true);
    } finally {
      setProjectDeleting(null);
    }
  }, [allSessions, loadSessions, onSessionDeleted, projectDeleting, selectedProject, selectedSessionId, t]);
  const normalizedSessionSearch = sessionSearchQuery.trim().toLocaleLowerCase();
  const visibleSessions = projectSessions.filter((session) => !session.archivedAt);
  const filteredSessions = normalizedSessionSearch
    ? visibleSessions.filter((session) => {
        const title = getSessionDisplayTitle(session, session.id);
        return title.toLocaleLowerCase().includes(normalizedSessionSearch);
      })
    : visibleSessions;
  const rowActions: SessionRowActions = {
    generateTitle: onGenerateSessionTitle,
    setArchived: onSetSessionArchived,
    markRead: markSessionRead,
    togglePin: togglePinSession,
  };
  const showWorktreeSwitcher = Boolean(
    worktreeState?.isGit
    && worktreeState.isTopLevel
    && selectedCwd
    && selectedProject === worktreeState.projectRoot
  );
  // Build parent-child tree within the filtered set and group by pinned + time window.
  const sessionTree = buildSessionTree(filteredSessions, projectSessions);
  const sessionGroups = groupSessionTreeNodes(sessionTree, pinnedSessionIds);
  const olderGroup = sessionGroups.find((group) => group.key === "older");
  const selectedInOlder = Boolean(olderGroup && treeContainsSessionId(olderGroup.nodes, selectedSessionId));

  useEffect(() => {
    if (selectedInOlder) setOlderExpanded(true);
  }, [selectedInOlder]);

  const handleArchiveOlderGroup = useCallback(async (nodes: readonly SessionTreeNode[]) => {
    if (archivingOlder) return;
    const ids = collectArchivableSessionIds(nodes, runningSessionIds);
    if (ids.length === 0) {
      notify({ type: "info", message: t("archive.running") });
      return;
    }
    if (ids.length === 1) {
      await onSetSessionArchived(ids[0], true);
      return;
    }
    setArchivingOlder(true);
    try {
      const archivedIds: string[] = [];
      let hadError = false;
      for (const id of ids) {
        try {
          await changeSessionArchive(id, true);
          archivedIds.push(id);
        } catch {
          hadError = true;
        }
      }
      if (archivedIds.length > 0) {
        await loadSessions(false, true);
        const notificationId = notify({
          type: "success",
          message: t("sidebar.archivedGroup", { count: archivedIds.length }),
          action: {
            label: t("archive.undo"),
            onClick: () => {
              void (async () => {
                let restored = 0;
                for (const id of archivedIds) {
                  try {
                    await changeSessionArchive(id, false);
                    restored++;
                  } catch {
                    // ignore individual restore failure
                  }
                }
                dismiss(notificationId);
                await loadSessions(false, true);
                if (restored > 0) {
                  notify({ type: "success", message: t("sidebar.restoredGroup", { count: restored }) });
                }
              })();
            },
          },
        });
      } else if (hadError) {
        notify({ type: "error", message: t("archive.failed") });
      }
    } finally {
      setArchivingOlder(false);
    }
  }, [archivingOlder, loadSessions, onSetSessionArchived, runningSessionIds, t]);

  const groupLabel = (key: SessionTimeGroupKey): string => {
    switch (key) {
      case "pinned": return t("sidebar.groupPinned");
      case "today": return t("sidebar.groupToday");
      case "yesterday": return t("sidebar.groupYesterday");
      case "last7Days": return t("sidebar.groupLast7Days");
      case "last30Days": return t("sidebar.groupLast30Days");
      case "older": return t("sidebar.groupOlder");
    }
  };
  const showWtFilter = Boolean(worktreeState && worktreeState.worktrees.length >= 8);
  const visibleWorktrees = worktreeState
    ? (showWtFilter && wtFilter.trim()
        ? worktreeState.worktrees.filter((worktree) =>
            (worktree.branch ?? displayCwd(worktree.path, homeDir)).toLowerCase().includes(wtFilter.trim().toLowerCase()))
        : worktreeState.worktrees)
    : [];

  const worktreeMenuContent = worktreeState && (
    <>
      {showWtFilter && (
        <div style={{ padding: "6px 8px" }}>
          <input
            value={wtFilter}
            onChange={(event) => setWtFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setWtFilter("");
            }}
            placeholder={t("sidebar.filterWorktrees")}
            autoFocus
            style={{
              width: "100%", boxSizing: "border-box", padding: "6px 8px", border: "1px solid var(--border)",
              borderRadius: 5, outline: "none", background: "var(--bg)", color: "var(--text)", font: "12px var(--font-mono)",
            }}
          />
        </div>
      )}
      <div style={{ maxHeight: "min(38vh, 250px)", overflowY: "auto" }}>
        {visibleWorktrees.map((worktree) => {
          const isCurrent = worktree.path === currentWorktreePath;
          if (wtConfirmRemove === worktree.path) {
            return (
              <div key={worktree.path} style={{ display: "flex", alignItems: "center", gap: 6, margin: "2px 6px", padding: "6px", borderRadius: 5, background: "var(--danger-hover)" }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t("sidebar.forceRemoveCheckout")}</span>
                <button type="button" onClick={() => void handleRemoveWorktree(worktree.path, true)} disabled={wtBusy} style={{ border: "none", borderRadius: 4, padding: "4px 7px", background: "#ef4444", color: "#fff", fontSize: 11, cursor: "pointer" }}>{t("sidebar.force")}</button>
                <button type="button" onClick={() => setWtConfirmRemove(null)} style={{ border: "1px solid var(--border)", borderRadius: 4, padding: "4px 7px", background: "var(--bg-panel)", color: "var(--text-muted)", fontSize: 11, cursor: "pointer" }}>{t("sidebar.cancel")}</button>
              </div>
            );
          }
          return (
            <div key={worktree.path} style={{ display: "flex", alignItems: "center", margin: "1px 6px" }}>
              <button
                type="button"
                onClick={() => {
                  setSelectedCwd(worktree.path);
                  setWtError(null);
                  setWtFilter("");
                }}
                style={{
                  display: "flex", alignItems: "center", gap: 7, flex: 1, minWidth: 0, padding: "7px 6px", border: "none", borderRadius: 5,
                  background: isCurrent ? "var(--bg-hover)" : "transparent", color: "var(--text)",
                  font: "13px var(--font-mono)", textAlign: "left", cursor: "pointer",
                }}
                onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
                onMouseLeave={(event) => { if (!isCurrent) event.currentTarget.style.background = "transparent"; }}
              >
                {isCurrent ? <CheckIcon size={14} color="var(--accent)" strokeWidth={1.75} /> : <span style={{ width: 14, flexShrink: 0 }} />}
                <PathLabel text={worktree.branch ?? displayCwd(worktree.path, homeDir)} style={{ flex: 1 }} />
                {worktree.isMain && <span style={{ flexShrink: 0, color: "var(--text)", font: "12px var(--font-ui)" }}>{t("sidebar.main")}</span>}
              </button>
              {!worktree.isMain && (
                <button
                  type="button"
                  onClick={() => void handleRemoveWorktree(worktree.path, false)}
                  disabled={wtBusy}
                  aria-label={t("sidebar.removeWorktreeTitle", { path: worktree.path })}
                  style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 28, height: 28, padding: 0, border: "none", borderRadius: 5, background: "transparent", color: "var(--text-dim)", cursor: "pointer" }}
                  onMouseEnter={(event) => { event.currentTarget.style.color = "#ef4444"; event.currentTarget.style.background = "var(--danger-hover)"; }}
                  onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-dim)"; event.currentTarget.style.background = "transparent"; }}
                >
                  <Trash2Icon size={14} strokeWidth={1.65} />
                </button>
              )}
            </div>
          );
        })}
        {showWtFilter && visibleWorktrees.length === 0 && wtFilter.trim() && <div style={{ padding: "8px 12px", color: "var(--text-dim)", fontSize: 12 }}>{t("sidebar.noMatchingWorktrees")}</div>}
      </div>
      <DropdownMenuSeparator className="mx-1 my-1" />
      {!wtNewOpen ? (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setWtNewOpen(true);
            setWtError(null);
            setTimeout(() => wtNewInputRef.current?.focus(), 0);
          }}
          style={{ display: "flex", alignItems: "center", gap: 7, width: "calc(100% - 12px)", margin: "1px 6px", padding: "7px 6px", border: "none", borderRadius: 5, background: "transparent", color: "var(--text)", fontSize: 13, cursor: "pointer", textAlign: "left" }}
          onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.background = "transparent"; }}
        >
          <PlusIcon size={16} strokeWidth={1.65} />
          {t("sidebar.newWorktree")}
        </button>
      ) : (
        <div onClick={(event) => event.stopPropagation()} style={{ padding: "8px" }}>
          <Input
            ref={wtNewInputRef}
            value={wtNewBranch}
            onChange={(event) => { setWtNewBranch(event.target.value); setWtError(null); }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") { event.preventDefault(); void handleCreateWorktree(); }
              if (event.key === "Escape") { setWtNewOpen(false); setWtNewBranch(""); setWtError(null); }
            }}
            placeholder={t("sidebar.branchName")}
            className="h-9 border-[var(--border)] bg-[var(--bg)] px-2 font-mono text-xs text-[var(--text)] focus-visible:border-[var(--border)]"
          />
          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <Button type="button" size="sm" className="flex-1" onClick={() => void handleCreateWorktree()} disabled={wtBusy || !wtNewBranch.trim()}>{wtBusy ? t("sidebar.creating") : t("sidebar.create")}</Button>
            <Button type="button" size="sm" variant="outline" className="flex-1" onClick={() => { setWtNewOpen(false); setWtNewBranch(""); setWtError(null); }}>{t("sidebar.cancel")}</Button>
          </div>
        </div>
      )}
      {wtError && <NotificationNotice message={wtError} type="error" />}
    </>
  );

  return (
    <div className={styles.root} style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", background: "var(--sidebar-bg)" }}>
      {!customPathOpen && <NotificationNotice message={customPathError} type="error" />}
      {customPathOpen && (
        <DirectoryPicker
          initialDirectory={selectedCwd ?? selectedCwdProp ?? undefined}
          busy={customPathValidating}
          error={customPathError}
          onCancel={() => {
            setCustomPathOpen(false);
            setCustomPathError(null);
          }}
          onSelect={(path) => void commitCustomPath(path)}
        />
      )}
      <AlertDialog
        open={Boolean(projectDeleteConfirm)}
        onOpenChange={(open) => {
          if (!open && !projectDeleting) setProjectDeleteConfirm(null);
        }}
      >
        <AlertDialogContent>
          <div className="flex flex-col items-center px-6 pb-5 pt-6 text-center">
            <div className="mb-4 grid size-10 place-items-center rounded-lg bg-[var(--danger-hover)] text-[var(--danger)]">
              <Trash2Icon size={20} strokeWidth={1.65} aria-hidden="true" />
            </div>
            <AlertDialogTitle>{t("sidebar.deleteProject")}？</AlertDialogTitle>
            <AlertDialogDescription className="mt-2 max-w-64">
              {t("sidebar.deleteProjectConfirm", { count: projectDeleteSessionCount })}
            </AlertDialogDescription>
          </div>
          <div className="flex gap-2 border-t border-[var(--border)] bg-[var(--bg)] px-4 py-3">
            <AlertDialogCancel disabled={Boolean(projectDeleting)}>{t("sidebar.cancel")}</AlertDialogCancel>
            <Button
              type="button"
              size="sm"
              disabled={Boolean(projectDeleting) || !projectDeleteConfirm}
              onClick={() => { if (projectDeleteConfirm) void handleDeleteProject(projectDeleteConfirm); }}
              className="flex-1 bg-[var(--danger-hover)] text-[var(--danger)] hover:bg-[var(--danger-hover)]/80"
            >
              {projectDeleting ? t("sidebar.deleting") : t("sidebar.delete")}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {/* Header */}
      <div
        style={{
          padding: "14px 12px 8px",
          borderBottom: "1px solid color-mix(in srgb, var(--border) 65%, transparent)",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <EurekaTitle />
          <ToolbarIconButton
            onClick={() => onRequestHide?.()}
            disabled={!onRequestHide}
            title={t("sidebar.hide")}
            color="var(--text-muted)"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </ToolbarIconButton>
        </div>

        {/* Project selector. Worktree management is available from this menu. */}
        <div style={{ display: "flex", alignItems: "center" }}>
          {/* CWD picker */}
          <div style={{ flex: 1, minWidth: 0 }}>
          <DropdownMenu open={dropdownOpen} onOpenChange={handleProjectMenuOpenChange}>
          <DropdownMenuTrigger
            render={
          <button
            className={styles.projectTrigger}
            type="button"
            aria-label={selectedProject ?? selectedCwd ?? t("sidebar.selectProject")}
            style={{
              width: "100%",
              minHeight: 36,
              display: "flex",
              alignItems: "center",
              padding: "6px 10px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              cursor: "pointer",
              fontSize: 13,
              color: "var(--text)",
              textAlign: "left",
              transition: "border-color var(--transition-ui), background var(--transition-ui), color var(--transition-ui)",
            }}
          >
            {selectedCwd ? (
              <>
                <FolderGit2Icon size={16} strokeWidth={1.6} style={{ flexShrink: 0, marginRight: 7, color: "var(--text-muted)" }} />
                <ProjectLabel
                  path={selectedProject ?? selectedCwd}
                  displayPath={displayCwd(selectedProject ?? selectedCwd, homeDir)}
                />
              </>
            ) : (
              <span
                style={{
                  flex: 1,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontFamily: "var(--font-ui)",
                  fontSize: 13,
                  color: "var(--text-dim)",
                }}
              >
                 {initialSessionId && !restoredRef.current ? "" : t("sidebar.selectProject")}
              </span>
            )}
            {hasOtherWorkspaceActivity && (
              <span
                aria-label={t("sidebar.newActivity")}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  flexShrink: 0,
                  marginLeft: 6,
                  background: "var(--accent)",
                }}
              />
            )}
            <ChevronDownIcon size={14} strokeWidth={1.65} style={{ flexShrink: 0, marginLeft: 6, color: "var(--text-dim)" }} />
          </button>
            }
          />

          <DropdownMenuContent
            align="start"
            side="bottom"
            sideOffset={4}
            style={{
              width: "var(--anchor-width)",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              boxShadow: "var(--shadow-soft)",
              overflow: "hidden",
            }}
          >
              {showProjectFilter && (
                <div style={{ padding: "6px 8px" }}>
                  <input
                    value={projectFilter}
                    onChange={(e) => setProjectFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setProjectFilter("");
                        setDropdownOpen(false);
                      }
                    }}
                     placeholder={t("sidebar.filterProjects")}
                    autoFocus
                    style={{
                      width: "100%",
                      fontSize: 11,
                      fontFamily: "var(--font-ui)",
                      padding: "5px 8px",
                      border: "1px solid var(--border)",
                      borderRadius: 5,
                      outline: "none",
                      background: "var(--bg)",
                      color: "var(--text)",
                      boxSizing: "border-box",
                    }}
                  />
                </div>
              )}
              <div style={{ maxHeight: 204, overflowY: "auto", paddingTop: 2 }}>
                {visibleProjects.map((project) => {
                  return (
                    <div
                      key={project}
                      onMouseEnter={() => setHoveredProject(project)}
                      onMouseLeave={() => setHoveredProject((current) => current === project ? null : current)}
                      style={{ margin: "0 6px" }}
                    >
                      <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            paddingRight: 2,
                            borderRadius: 5,
                            background: project === selectedProject || hoveredProject === project ? "var(--bg-hover)" : "transparent",
                          }}
                        >
                          <button
                            onClick={() => {
                              setSelectedCwd(project);
                              setProjectFilter("");
                              setCustomPathOpen(false);
                              setCustomPathValue("");
                              setCustomPathError(null);
                              setDropdownOpen(false);
                            }}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 5,
                              minWidth: 0,
                              flex: 1,
                              padding: "5px 4px 5px 10px",
                              background: "transparent",
                              border: "none",
                              borderRadius: 5,
                              color: "var(--text)",
                              cursor: "pointer",
                              textAlign: "left",
                              fontSize: 13,
                              fontFamily: "var(--font-ui)",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {project === selectedProject && (
                              <CheckIcon size={14} color="var(--accent)" strokeWidth={1.8} style={{ flexShrink: 0 }} />
                            )}
                            {project !== selectedProject && <span style={{ width: 15, flexShrink: 0 }} />}
                            <ProjectLabel path={project} displayPath={displayCwd(project, homeDir)} />
                            {showProjectActivity(projectActivity.get(project), t)}
                          </button>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  aria-label={t("sidebar.deleteProject")}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setProjectDeleteConfirm(project);
                                    setDropdownOpen(false);
                                  }}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    width: 24,
                                    height: 24,
                                    padding: 0,
                                    border: "none",
                                    borderRadius: 5,
                                    background: "transparent",
                                    color: "var(--text-muted)",
                                    cursor: "pointer",
                                    opacity: hoveredProject === project || project === selectedProject ? 1 : 0,
                                    transition: "opacity 0.15s, color 0.15s, background 0.15s",
                                  }}
                                  onMouseEnter={(event) => {
                                    event.currentTarget.style.color = "var(--danger)";
                                    event.currentTarget.style.background = "var(--danger-hover)";
                                  }}
                                  onMouseLeave={(event) => {
                                    event.currentTarget.style.color = "var(--text-muted)";
                                    event.currentTarget.style.background = "transparent";
                                  }}
                                >
                                  <Trash2Icon size={14} strokeWidth={1.65} />
                                </button>
                              }
                            />
                            <TooltipContent side="right">{t("sidebar.deleteProject")}</TooltipContent>
                          </Tooltip>
                        </div>
                    </div>
                  );
                })}
                {visibleProjects.length === 0 && projectFilter.trim() && (
                   <div style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>{t("sidebar.noMatchingProjects")}</div>
                )}
              </div>

              {showWorktreeSwitcher && worktreeState && (
                <>
                  <div aria-hidden="true" style={{ height: 1, margin: "4px 8px", background: "var(--border)" }} />
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger className="gap-2 px-2 py-2 text-[13px] text-[var(--text)] focus:bg-[var(--bg-hover)] focus:text-[var(--text)] data-popup-open:bg-[var(--bg-hover)] data-popup-open:text-[var(--text)]">
                      <GitBranchIcon size={16} strokeWidth={1.6} />
                      <span>{t("sidebar.branch")}</span>
                      <span className="ml-auto max-w-20 truncate font-mono text-[12px] text-[var(--text)]">
                        {currentWorktree ? (currentWorktree.branch ?? displayCwd(currentWorktree.path, homeDir)) : "…"}
                      </span>
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent
                      align="start"
                      side="right"
                      sideOffset={6}
                      style={{ width: "min(250px, calc(100vw - 24px))", background: "var(--bg-panel)", border: "1px solid var(--border)", borderRadius: 8, boxShadow: "var(--shadow-soft)", overflow: "hidden" }}
                    >
                      {worktreeMenuContent}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </>
              )}

              <div aria-hidden="true" style={{ height: 1, margin: "4px 8px", background: "var(--border)" }} />

              {/* Default cwd shortcut */}
              {!customPathOpen && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleDefaultCwd(); }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                    width: "100%",
                    padding: "6px 10px",
                    background: "none",
                    border: "none",
                    borderTop: "none",
                    borderRadius: 5,
                    color: "var(--text)",
                    cursor: "pointer",
                    textAlign: "left",
                    fontSize: 13,
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
                >
                  <FolderIcon size={16} strokeWidth={1.6} style={{ flexShrink: 0 }} />
                   <span>{t("sidebar.useDefaultDirectory")}</span>
                </button>
              )}

              {/* Custom path directory picker */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleCustomPathClick();
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  width: "100%",
                  padding: "6px 10px",
                  background: "none",
                  border: "none",
                  borderRadius: 5,
                  color: "var(--text)",
                  cursor: "pointer",
                  textAlign: "left",
                  fontSize: 13,
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
              >
                <FolderPlusIcon size={16} strokeWidth={1.6} style={{ flexShrink: 0 }} />
                <span>{t("sidebar.customPath")}</span>
              </button>
          </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Worktree switcher — shown only for git projects at a checkout top
            level (repo subdirs keep their own project identity, so switching
            from them would jump projects). Rendered whenever the selected cwd
            belongs to the loaded project (not just when forCwd matches), so
            switching between worktrees of one project keeps the row mounted
            instead of flickering while data refetches: all worktrees of a
            project share the same list anyway. */}
        {showWorktreeSwitcher && (() => {
          if (!worktreeState) return null;
          const showWtFilter = worktreeState.worktrees.length >= 8;
          const visibleWorktrees = showWtFilter && wtFilter.trim()
            ? worktreeState.worktrees.filter((w) =>
                (w.branch ?? displayCwd(w.path, homeDir)).toLowerCase().includes(wtFilter.trim().toLowerCase()))
            : worktreeState.worktrees;
          return (
            <div aria-hidden="true" style={{ display: "none" }}>
              <DropdownMenu open={wtDropdownOpen} onOpenChange={handleWorktreeMenuOpenChange}>
              <DropdownMenuTrigger
                render={
              <button
                type="button"
                aria-hidden="true"
                tabIndex={-1}
                style={{
                  position: "absolute", left: 0, top: 0, width: 1, height: 1,
                  padding: 0, opacity: 0, pointerEvents: "none", border: "none",
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: currentWorktree && !currentWorktree.isMain ? "var(--accent)" : "var(--text-dim)" }}>
                  <line x1="6" y1="3" x2="6" y2="15" />
                  <circle cx="18" cy="6" r="3" />
                  <circle cx="6" cy="18" r="3" />
                  <path d="M18 9a9 9 0 0 1-9 9" />
                </svg>
                <PathLabel
                  text={currentWorktree ? (currentWorktree.branch ?? displayCwd(currentWorktree.path, homeDir)) : "…"}
                  style={{ flex: 1, fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--text)" }}
                />
                {currentWorktree?.isMain && (
                   <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 12 }}>{t("sidebar.main")}</span>
                )}
                {worktreeState.worktrees.length > 1 && (
                  <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 10 }}>
                    {worktreeState.worktrees.length}
                  </span>
                )}
                <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                  <polyline points="2 3.5 5 6.5 8 3.5" />
                </svg>
              </button>
                }
              />

              <DropdownMenuContent
                align="end"
                side="bottom"
                sideOffset={4}
                style={{
                  width: "min(180px, calc(100vw - 24px))",
                  background: "var(--bg-panel)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  boxShadow: "0 6px 20px rgba(0,0,0,0.10)",
                  overflow: "hidden",
                }}
              >
                  {showWtFilter && (
                    <div style={{ padding: "6px 8px" }}>
                      <input
                        value={wtFilter}
                        onChange={(e) => setWtFilter(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setWtFilter("");
                            setWtDropdownOpen(false);
                          }
                        }}
                        placeholder={t("sidebar.filterWorktrees")}
                        autoFocus
                        style={{
                          width: "100%",
                          fontSize: 11,
                          fontFamily: "var(--font-mono)",
                          padding: "5px 8px",
                          border: "1px solid var(--border)",
                          borderRadius: 5,
                          outline: "none",
                          background: "var(--bg)",
                          color: "var(--text)",
                          boxSizing: "border-box",
                        }}
                      />
                    </div>
                  )}
                  <div style={{ maxHeight: "min(40vh, 300px)", overflowY: "auto" }}>
                    {visibleWorktrees.map((wt) => {
                      const isCurrent = wt.path === currentWorktreePath;
                      if (wtConfirmRemove === wt.path) {
                        return (
                          <div key={wt.path} style={{ display: "flex", alignItems: "center", gap: 6, padding: "7px 10px", background: "rgba(239,68,68,0.06)" }}>
                            <span style={{ flex: 1, fontSize: 13, color: "var(--text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {t("sidebar.forceRemoveCheckout")}
                            </span>
                            <button
                              onClick={() => void handleRemoveWorktree(wt.path, true)}
                              disabled={wtBusy}
                              style={{ padding: "3px 9px", background: "#ef4444", border: "none", borderRadius: 5, color: "#fff", fontSize: 11, fontWeight: 600, cursor: "pointer", flexShrink: 0 }}
                            >
                              {t("sidebar.force")}
                            </button>
                            <button
                              onClick={() => setWtConfirmRemove(null)}
                              style={{ padding: "3px 9px", background: "var(--bg-hover)", borderRadius: 5, color: "var(--text-muted)", fontSize: 11, cursor: "pointer", flexShrink: 0 }}
                            >
                              {t("sidebar.cancel")}
                            </button>
                          </div>
                        );
                      }
                      return (
                        <div
                          key={wt.path}
                          className="wt-row"
                          style={{ display: "flex", alignItems: "center" }}
                        >
                          <LabelTooltip content={wt.path}><button
                            onClick={() => {
                              setSelectedCwd(wt.path);
                              setWtDropdownOpen(false);
                              setWtError(null);
                              setWtFilter("");
                            }}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              display: "flex",
                              alignItems: "center",
                              gap: 7,
                              padding: "8px 10px",
                              background: "transparent",
                              border: "none",
                              borderRadius: 5,
                              color: isCurrent ? "var(--text)" : "var(--text-muted)",
                              cursor: "pointer",
                              textAlign: "left",
                              fontSize: 13,
                              fontFamily: "var(--font-mono)",
                            }}
                            onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; }}
                            onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
                          >
                            {isCurrent ? (
                              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                                <polyline points="1.5 5 4 7.5 8.5 2.5" />
                              </svg>
                            ) : (
                              <span style={{ width: 10, flexShrink: 0 }} />
                            )}
                            <PathLabel text={wt.branch ?? displayCwd(wt.path, homeDir)} style={{ flex: 1 }} />
                            {wt.isMain && <span style={{ flexShrink: 0, color: "var(--text-dim)", fontSize: 12 }}>{t("sidebar.main")}</span>}
                          </button></LabelTooltip>
                          {!wt.isMain && (
                            <LabelTooltip content={t("sidebar.removeWorktreeTitle", { path: wt.path })}><button aria-label={t("sidebar.removeWorktreeTitle", { path: wt.path })}
                              onClick={() => void handleRemoveWorktree(wt.path, false)}
                              disabled={wtBusy}
                              style={{
                                display: "flex", alignItems: "center", justifyContent: "center",
                                width: 34, height: 28, padding: 0, marginRight: 4,
                                background: "none", border: "none",
                                color: "var(--text-dim)", cursor: "pointer",
                                borderRadius: 5, flexShrink: 0,
                                transition: "color 0.12s, background 0.12s",
                              }}
                              onMouseEnter={(e) => { e.currentTarget.style.color = "#ef4444"; e.currentTarget.style.background = "rgba(239,68,68,0.08)"; }}
                              onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; e.currentTarget.style.background = "none"; }}
                            >
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="3 6 5 6 21 6" />
                                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                <path d="M10 11v6M14 11v6" />
                                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                              </svg>
                            </button></LabelTooltip>
                          )}
                        </div>
                      );
                    })}
                    {showWtFilter && visibleWorktrees.length === 0 && wtFilter.trim() && (
                      <div style={{ padding: "8px 10px", fontSize: 11, color: "var(--text-dim)" }}>{t("sidebar.noMatchingWorktrees")}</div>
                    )}
                  </div>

                  <div aria-hidden="true" style={{ height: 1, margin: "4px 8px", background: "var(--border)" }} />

                  {!wtNewOpen ? (
                    <LabelTooltip content={t("sidebar.createWorktreeTitle")}><button
                      onClick={(e) => {
                        e.stopPropagation();
                        setWtNewOpen(true);
                        setWtError(null);
                        setTimeout(() => wtNewInputRef.current?.focus(), 0);
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 7,
                        width: "100%",
                        padding: "8px 10px",
                        background: "none",
                        border: "none",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 13,
                      }}
                    >
                      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" style={{ flexShrink: 0 }}>
                        <line x1="5" y1="1" x2="5" y2="9" />
                        <line x1="1" y1="5" x2="9" y2="5" />
                      </svg>
                       <span>{t("sidebar.newWorktree")}</span>
                    </button></LabelTooltip>
                  ) : (
                    <div style={{ padding: "6px 8px" }}>
                      <input
                        ref={wtNewInputRef}
                        value={wtNewBranch}
                        onChange={(e) => {
                          setWtNewBranch(e.target.value);
                          setWtError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleCreateWorktree();
                          }
                          if (e.key === "Escape") {
                            setWtNewOpen(false);
                            setWtNewBranch("");
                            setWtError(null);
                          }
                        }}
                         placeholder={t("sidebar.branchName")}
                        style={{
                          width: "100%",
                          fontSize: 11,
                          fontFamily: "var(--font-mono)",
                          padding: "5px 8px",
                          border: "1px solid var(--accent)",
                          borderRadius: 5,
                          outline: "none",
                          background: "var(--bg)",
                          color: "var(--text)",
                          boxSizing: "border-box",
                        }}
                      />
                      <div style={{ display: "flex", gap: 5, marginTop: 5 }}>
                        <button
                          onClick={() => void handleCreateWorktree()}
                          disabled={wtBusy || !wtNewBranch.trim()}
                          style={{
                            flex: 1,
                            padding: "4px 0",
                            background: "var(--accent)",
                            border: "none",
                            borderRadius: 5,
                            color: "#fff",
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: wtBusy || !wtNewBranch.trim() ? "not-allowed" : "pointer",
                            opacity: wtBusy || !wtNewBranch.trim() ? 0.65 : 1,
                          }}
                        >
                           {wtBusy ? t("sidebar.creating") : t("sidebar.create")}
                        </button>
                        <button
                          onClick={() => { setWtNewOpen(false); setWtNewBranch(""); setWtError(null); }}
                          style={{
                            flex: 1,
                            padding: "4px 0",
                            background: "var(--bg-hover)",
                            border: "1px solid var(--border)",
                            borderRadius: 5,
                            color: "var(--text-muted)",
                            fontSize: 11,
                            cursor: "pointer",
                          }}
                        >
                           {t("sidebar.cancel")}
                        </button>
                      </div>
                    </div>
                  )}
                  {wtError && (
                    <NotificationNotice message={wtError} type="error" />
                  )}
              </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        })()}
        </div>
        <TooltipProvider>
          <SidebarActionTooltip content={selectedCwd ? t("sidebar.newSessionTitle", { path: selectedCwd }) : t("sidebar.selectProject")}>
            <button
              type="button"
              onClick={handleNewSession}
              disabled={!selectedCwd}
              aria-label={t("sidebar.new")}
              style={{
                width: "100%", height: 34, marginTop: 8, marginBottom: 2,
                display: "flex", alignItems: "center", justifyContent: "flex-start", gap: 8, padding: "0 10px",
                background: "transparent", border: "none",
                color: "var(--text)",
                cursor: selectedCwd ? "pointer" : "not-allowed", borderRadius: "var(--radius-control)", textAlign: "left",
                fontSize: 13, fontWeight: 400, letterSpacing: 0,
                transition: "background var(--transition-ui), color var(--transition-ui)",
              }}
              onMouseEnter={(e) => {
                if (selectedCwd) e.currentTarget.style.background = "color-mix(in srgb, var(--text) 4%, var(--sidebar-bg))";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "transparent";
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--text-muted)" }}>
                <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4Z" />
              </svg>
              {t("sidebar.new")}
            </button>
          </SidebarActionTooltip>
          {showExtensionsEntry && <SidebarActionTooltip content={t("sidebar.extensionsCenter")}>
            <button
              type="button"
              onClick={onOpenExtensionsCenter}
              disabled={!selectedCwd}
              aria-label={t("sidebar.extensionsCenter")}
              style={{
                width: "100%", height: 34, marginBottom: 0,
                display: "flex", alignItems: "center", justifyContent: "flex-start", gap: 8, padding: "0 10px",
                background: "transparent", border: "none",
                color: "var(--text)", cursor: selectedCwd ? "pointer" : "not-allowed", borderRadius: "var(--radius-control)", textAlign: "left",
                fontSize: 13, fontWeight: 400, letterSpacing: 0,
                transition: "background var(--transition-ui), color var(--transition-ui)", opacity: selectedCwd ? 1 : 0.45,
              }}
              onMouseEnter={(e) => {
                if (selectedCwd) e.currentTarget.style.background = "color-mix(in srgb, var(--text) 4%, var(--sidebar-bg))";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "transparent";
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, color: "var(--text-muted)" }}>
                <path d="M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2" />
                <rect x="14" y="2" width="8" height="8" rx="1" />
              </svg>
              {t("sidebar.extensionsCenter")}
            </button>
          </SidebarActionTooltip>}
        </TooltipProvider>
      </div>

      <Tabs value={sidebarPanel} onValueChange={(value) => selectSidebarPanel(value as SidebarPanel)} className={styles.panelTabs}>
        <TabsList
          className={styles.panelTabList}
          data-active-panel={sidebarPanel}
          aria-label={t("sidebar.content")}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const panel = event.key === "Home" ? "tasks" : event.key === "End" ? "files" : sidebarPanel === "tasks" ? "files" : "tasks";
            selectSidebarPanel(panel);
            document.getElementById(`${sidebarId}-${panel}-tab`)?.focus();
          }}
        >
          <span className={styles.panelTabIndicator} aria-hidden="true" />
          <TabsTrigger value="tasks" id={`${sidebarId}-tasks-tab`} aria-controls={`${sidebarId}-tasks-panel`} tabIndex={sidebarPanel === "tasks" ? 0 : -1} className={styles.panelTab}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" /><path d="M8 12h.01" /><path d="M12 12h.01" /><path d="M16 12h.01" /></svg>
            {t("sidebar.tasks")}
          </TabsTrigger>
          <TabsTrigger value="files" id={`${sidebarId}-files-tab`} aria-controls={`${sidebarId}-files-panel`} tabIndex={sidebarPanel === "files" ? 0 : -1} className={styles.panelTab}>
            <FolderIcon size={14} strokeWidth={1.7} aria-hidden="true" />
            {t("sidebar.files")}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {/* Keep both panels mounted so browsing state survives tab switches. */}
      <div id={`${sidebarId}-tasks-panel`} role="tabpanel" aria-labelledby={`${sidebarId}-tasks-tab`} hidden={sidebarPanel !== "tasks"} className={styles.contentPanel}>
      <div className={`sidebar-task-list ${styles.taskList}`}>
        {sessionSearchOpen ? <div style={{ position: "sticky", top: 0, zIndex: 1, height: 36, display: "flex", alignItems: "center", overflow: "hidden", background: "var(--sidebar-bg)", padding: "0 12px" }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" style={{ marginLeft: 2, flexShrink: 0, color: "var(--text-muted)" }}><circle cx="11" cy="11" r="6" /><path d="m20 20-4-4" /></svg>
            <input
              ref={sessionSearchRef}
              value={sessionSearchQuery}
              onChange={(e) => setSessionSearchQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") { setSessionSearchOpen(false); setSessionSearchQuery(""); } }}
              placeholder={t("sidebar.searchTasks")}
              aria-label={t("sidebar.searchTasks")}
              style={{ flex: 1, minWidth: 0, padding: "0 6px", border: "none", outline: "none", background: "transparent", color: "var(--text)", font: "400 13px/20px var(--font-ui)" }}
            />
            <ToolbarIconButton onClick={() => { setSessionSearchOpen(false); setSessionSearchQuery(""); }} title={t("chat.close")} color="var(--text-muted)" hoverColor="var(--text)">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
            </ToolbarIconButton>
        </div> : <div style={{ position: "sticky", top: 0, zIndex: 1, boxSizing: "border-box", height: 36, padding: "0 12px", display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--sidebar-bg)" }}>
          <span className={styles.sectionLabel}>{t("sidebar.recentTasks")}</span>
          <ToolbarIconButton onClick={() => setSessionSearchOpen(true)} title={t("sidebar.searchTasks")} color="var(--text-muted)" hoverColor="var(--text)" ariaPressed={false}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"><circle cx="11" cy="11" r="6" /><path d="m20 20-4-4" /></svg>
          </ToolbarIconButton>
        </div>}
        {loading && (
          <div aria-busy="true" aria-label={t("sidebar.loading")} className="space-y-3 px-3 py-3">
            {["session-1", "session-2", "session-3", "session-4", "session-5"].map((id, index) => (
              <div key={id} className="flex items-center gap-3">
                <Skeleton className="size-3 shrink-0 rounded-full" />
                <Skeleton className={`h-3.5 ${index % 2 === 0 ? "w-32" : "w-44"}`} />
                <Skeleton className="ml-auto h-3 w-8" />
              </div>
            ))}
          </div>
        )}
        {error && (
          <NotificationNotice message={error} type="error" />
        )}
        {!loading && !error && visibleSessions.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            {t("sidebar.noSessions")}
          </div>
        )}
        {!loading && !error && visibleSessions.length > 0 && filteredSessions.length === 0 && (
          <div style={{ padding: "16px 14px", color: "var(--text-muted)", fontSize: 12 }}>
            {t("sidebar.noMatchingTasks")}
          </div>
        )}
        {!loading && sessionGroups.map((group, groupIndex) => {
          const isOlderCollapsed = group.collapsible && !olderExpanded && !normalizedSessionSearch;
          const archivableOlderCount = group.key === "older"
            ? collectArchivableSessionIds(group.nodes, runningSessionIds).length
            : 0;
          return (
            <div key={group.key}>
              <div className={`${styles.sessionGroupHeader} ${groupIndex === 0 ? styles.sessionGroupHeaderFirst : ""}`}>
                {group.collapsible ? (
                  <>
                    <button
                      type="button"
                      className={styles.sessionGroupToggle}
                      aria-expanded={!isOlderCollapsed}
                      onClick={() => setOlderExpanded((value) => !value)}
                    >
                      <ChevronRightIcon size={12} className={styles.sessionGroupChevron} data-open={!isOlderCollapsed} aria-hidden="true" />
                      <span>{groupLabel(group.key)} · {group.nodes.length}</span>
                    </button>
                    {archivableOlderCount > 0 && (
                      <button
                        type="button"
                        className={styles.sessionGroupAction}
                        disabled={archivingOlder}
                        onClick={() => void handleArchiveOlderGroup(group.nodes)}
                      >
                        {t(archivingOlder ? "sidebar.archivingGroup" : "sidebar.archiveGroup")}
                      </button>
                    )}
                  </>
                ) : (
                  <span className={styles.sessionGroupLabel}>
                    {group.key === "pinned" && <PinIcon size={10} aria-hidden="true" />}
                    <span>{groupLabel(group.key)}</span>
                  </span>
                )}
              </div>
              {!isOlderCollapsed && group.nodes.map((node) => (
                <SessionTreeItem
                  key={node.session.id}
                  node={node}
                  selectedSessionId={selectedSessionId}
                  pinnedSessionIds={pinnedSessionIds}
                  runningSessionIds={runningSessionIds}
                  unreadSessionIds={unreadSessionIds}
                  onSelectSession={handleSelectSessionFromList}
                  onRenamed={loadSessions}
                  actions={rowActions}
                  onSessionDeleted={(id) => {
                    onSessionDeleted?.(id);
                    loadSessions();
                  }}
                  depth={0}
                />
              ))}
            </div>
          );
        })}
      </div>
      </div>

      {/* File Explorer section */}
      <div id={`${sidebarId}-files-panel`} role="tabpanel" aria-labelledby={`${sidebarId}-files-tab`} hidden={sidebarPanel !== "files"} className={styles.contentPanel}>
      {(selectedCwdProp || selectedCwd) && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flex: "1 1 0",
            minHeight: 0,
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", flexShrink: 0, minHeight: 36, borderBottom: "1px solid var(--border)" }}>
            <span
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                flex: 1,
                minWidth: 0,
                padding: "8px 12px",
                background: "none",
                border: "none",
                color: "var(--text)",
                fontSize: 12,
                fontWeight: 500,
                lineHeight: "20px",
                letterSpacing: 0,
                textAlign: "left",
              }}
            >
              {t("files.explorer")}
            </span>
            {hasGitBranch && <ToolbarIconButton title="Git" ariaPressed={gitViewActive}
              onClick={() => {
                setExplorerMode((mode) => mode === "git" ? "files" : "git");
                setChangesCollapsed(true);
              }}
              color={gitViewActive ? "var(--accent)" : "var(--text)"}
              hoverColor={gitViewActive ? "var(--accent)" : "var(--text)"}
              background={gitViewActive ? "var(--bg-selected)" : "none"}>
              <GitBranchIcon size={13} aria-hidden="true" />
            </ToolbarIconButton>}
            {changesCount > 0 && (
              <ToolbarIconButton
                onClick={() => {
                  setExplorerMode("files");
                  setChangesCollapsed((collapsed) => gitViewActive ? false : !collapsed);
                }}
                title={t("sidebar.changedFiles", { count: changesCount })}
                ariaPressed={changesViewActive}
                color={changesViewActive ? "var(--accent)" : "var(--text-muted)"}
                hoverColor={changesViewActive ? "var(--accent)" : "var(--text)"}
                background={changesViewActive ? "var(--bg-selected)" : "none"}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m16 3 4 4-4 4" />
                  <path d="M20 7H4" />
                  <path d="m8 21-4-4 4-4" />
                  <path d="M4 17h16" />
                </svg>
              </ToolbarIconButton>
            )}
            <ToolbarIconButton
              onClick={() => {
                setExplorerMode("files");
                fileExplorerRef.current?.openUploadPicker();
              }}
              disabled={explorerUploadBusy}
              title={t("sidebar.uploadFilesTitle")}
              color="var(--text-muted)"
              hoverColor="var(--text)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <path d="m17 8-5-5-5 5" />
                <path d="M12 3v12" />
              </svg>
            </ToolbarIconButton>
            <ToolbarIconButton
              onClick={() => {
                if (onExplorerRefresh) onExplorerRefresh();
                else setExplorerKey((k) => k + 1);
                setExplorerRefreshDone(true);
                if (explorerRefreshTimerRef.current) clearTimeout(explorerRefreshTimerRef.current);
                explorerRefreshTimerRef.current = setTimeout(() => setExplorerRefreshDone(false), 2000);
              }}
              title={t("sidebar.refreshExplorer")}
              skipHover={explorerRefreshDone}
              color="var(--text-muted)"
              hoverColor="var(--text)"
              marginRight={6}
            >
              {explorerRefreshDone ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 12a9 9 0 0 0-15.65-6.65L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 15.65 6.65L21 16" />
                  <path d="M21 21v-5h-5" />
                </svg>
              )}
            </ToolbarIconButton>
          </div>
          {gitViewActive && (
            <GitPanel key={selectedCwd ?? selectedCwdProp!} cwd={selectedCwd ?? selectedCwdProp!}
              refreshKey={explorerKey} onOpenFile={onOpenFile}
              onChanged={() => {
                if (onExplorerRefresh) onExplorerRefresh();
                else setExplorerKey((key) => key + 1);
              }} />
          )}
            <div hidden={gitViewActive} className={styles.fileList}>
              <FileExplorer
                ref={fileExplorerRef}
                cwd={selectedCwd ?? selectedCwdProp!}
                onOpenFile={onOpenFile ?? (() => {})}
                refreshKey={explorerKey}
                onAtMention={onAtMention}
                onAtMentions={onAtMentions}
                revealDirectoryPath={revealDirectoryPath}
                onUploadBusyChange={setExplorerUploadBusy}
                changesCollapsed={changesCollapsed}
                onChangesCountChange={setChangesCount}
              />
            </div>
        </div>
      )}
      {!(selectedCwdProp || selectedCwd) && <div className={styles.emptyPanel}>{t("sidebar.selectProject")}</div>}
      </div>
    </div>
  );
}

type SessionRowActions = {
  generateTitle: (id: string) => Promise<void>;
  setArchived: (id: string, archived: boolean) => Promise<boolean>;
  markRead: (id: string) => void;
  togglePin: (id: string) => void;
};

function SessionTreeItem({
  node,
  selectedSessionId,
  pinnedSessionIds,
  runningSessionIds,
  unreadSessionIds,
  onSelectSession,
  onRenamed,
  actions,
  onSessionDeleted,
  depth,
}: {
  node: SessionTreeNode;
  selectedSessionId: string | null;
  pinnedSessionIds: ReadonlySet<string>;
  runningSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  onSelectSession: (s: SessionInfo) => void;
  onRenamed?: () => void;
  actions: SessionRowActions;
  onSessionDeleted?: (id: string) => void;
  depth: number;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const hasChildren = node.children.length > 0;

  return (
    <div>
      <div style={{ position: "relative" }}>
        {/* Indent line for child sessions */}
        {depth > 0 && (
          <div style={{
            position: "absolute",
            left: depth * 12 + 12,
            top: 0, bottom: 0,
            width: 1,
            background: "var(--border)",
            pointerEvents: "none",
          }} />
        )}
        <SessionItem
          session={node.session}
          isSelected={node.session.id === selectedSessionId}
          isPinned={depth === 0 && pinnedSessionIds.has(node.session.id)}
          isRunning={runningSessionIds.has(node.session.id)}
          isUnread={unreadSessionIds.has(node.session.id)}
          onClick={() => onSelectSession(node.session)}
          onRenamed={onRenamed}
          actions={actions}
          onDeleted={(id) => onSessionDeleted?.(id)}
          depth={depth}
          hasChildren={hasChildren}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((v) => !v)}
        />
      </div>
      {hasChildren && !collapsed && (
        <div>
          {node.children.map((child) => (
            <SessionTreeItem
              key={child.session.id}
              node={child}
              selectedSessionId={selectedSessionId}
              pinnedSessionIds={pinnedSessionIds}
              runningSessionIds={runningSessionIds}
              unreadSessionIds={unreadSessionIds}
              onSelectSession={onSelectSession}
              onRenamed={onRenamed}
              actions={actions}
              onSessionDeleted={onSessionDeleted}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function RunningSessionIndicator() {
  const { t } = useI18n();
  return (
    <LabelTooltip content={t("sidebar.agentRunning")}><span
      aria-label={t("sidebar.agentRunning")}
      style={{
        width: 14,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        color: "var(--accent)",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ display: "block" }}>
        <g>
          <path
            d="M21 12a9 9 0 1 1-3.8-7.4"
            stroke="currentColor"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <animateTransform
            attributeName="transform"
            type="rotate"
            from="0 12 12"
            to="360 12 12"
            dur="0.9s"
            repeatCount="indefinite"
          />
        </g>
      </svg>
    </span></LabelTooltip>
  );
}

function UnreadSessionIndicator() {
  const { t } = useI18n();
  return (
    <LabelTooltip content={t("sidebar.newActivity")}><span
      aria-label={t("sidebar.newSessionActivity")}
      style={{
        width: 14,
        height: 14,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        color: "#0891b2",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true" style={{ display: "block" }}>
        <circle cx="7" cy="7" r="2.5" fill="currentColor" />
        <circle cx="7" cy="7" r="3" stroke="currentColor" strokeWidth="1.4" opacity="0.32">
          <animate attributeName="r" values="3;6;3" dur="1.6s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.32;0;0.32" dur="1.6s" repeatCount="indefinite" />
        </circle>
      </svg>
    </span></LabelTooltip>
  );
}

/**
 * Compact per-project activity badges for the workspace selector dropdown items:
 * a spinning running icon + count and an unread dot + count. Renders nothing
 * when the project has no activity. Counts share the accent / unread colors of
 * the per-session indicators so the two stay visually consistent.
 */
function showProjectActivity(
  activity: { running: number; unread: number } | undefined,
  t: (key: string) => string,
): ReactNode {
  if (!activity || (activity.running === 0 && activity.unread === 0)) return null;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0, marginLeft: 6 }}>
      {activity.running > 0 && (
        <LabelTooltip content={t("sidebar.agentRunning")}><span
          aria-label={`${t("sidebar.agentRunning")} (${activity.running})`}
          style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "var(--accent)", fontSize: 10, fontFamily: "var(--font-mono)" }}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ display: "block" }}>
            <g>
              <path d="M21 12a9 9 0 1 1-3.8-7.4" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
              <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite" />
            </g>
          </svg>
          {activity.running}
        </span></LabelTooltip>
      )}
      {activity.unread > 0 && (
        <LabelTooltip content={t("sidebar.newSessionActivity")}><span
          aria-label={`${t("sidebar.newSessionActivity")} (${activity.unread})`}
          style={{ display: "inline-flex", alignItems: "center", gap: 3, color: "#0891b2", fontSize: 10, fontFamily: "var(--font-mono)" }}
        >
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "currentColor", display: "inline-block" }} />
          {activity.unread}
        </span></LabelTooltip>
      )}
    </span>
  );
}

function SessionItem({
  session,
  isSelected,
  isPinned = false,
  isRunning,
  isUnread,
  onClick,
  onRenamed,
  actions,
  onDeleted,
  depth = 0,
  hasChildren = false,
  collapsed = false,
  onToggleCollapse,
}: {
  session: SessionInfo;
  isSelected: boolean;
  isPinned?: boolean;
  isRunning?: boolean;
  isUnread?: boolean;
  onClick: () => void;
  onRenamed?: () => void;
  actions: SessionRowActions;
  onDeleted?: (id: string) => void;
  depth?: number;
  hasChildren?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<{ getBoundingClientRect: () => DOMRect }>();
  const [metaHovered, setMetaHovered] = useState(false);
  const [generatingTitle, setGeneratingTitle] = useState(false);
  const [changingArchive, setChangingArchive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Select the whole name once the rename input is mounted (startRename's
  // immediate setTimeout can fire before the input exists).
  useEffect(() => {
    if (renaming) {
      const id = requestAnimationFrame(() => inputRef.current?.select());
      return () => cancelAnimationFrame(id);
    }
  }, [renaming]);

  const title = getSessionDisplayTitle(session, session.id.slice(0, 12), 50);

  async function copySessionValue(value: string) {
    setActionMenuOpen(false);
    try {
      await copyText(value);
      notify({ type: "success", message: t("session.copied") });
    } catch {
      notify({ type: "error", message: t("session.copyFailed") });
    }
  }

  async function generateTitle() {
    setActionMenuOpen(false);
    setGeneratingTitle(true);
    try {
      await actions.generateTitle(session.id);
    } finally {
      setGeneratingTitle(false);
    }
  }

  async function archiveSession() {
    setActionMenuOpen(false);
    setChangingArchive(true);
    try {
      await actions.setArchived(session.id, true);
    } finally {
      setChangingArchive(false);
    }
  }

  const startRename = useCallback(() => {
    if (session.transient) return;
    setActionMenuOpen(false);
    setRenameValue(title);
    setRenaming(true);
  }, [session.transient, title]);

  function handleMenuShortcut(event: React.KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.key === "F2" && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      startRename();
    } else if (isArchiveShortcut(event.nativeEvent)) {
      event.preventDefault();
      if (!isRunning && !changingArchive) void archiveSession();
    }
  }

  const commitRename = useCallback(async () => {
    const name = renameValue.trim();
    setRenaming(false);
    // No-op when unchanged: the fallback title (first message / id) isn't a
    // real stored name, so don't persist it as one. (The rename input seeds
    // from the same display title, so an untouched rename stays a no-op
    // instead of persisting protocol metadata.)
    if (renameValue === title || name === (session.name ?? "")) return;
    try {
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      onRenamed?.();
    } catch {
      // ignore
    }
  }, [renameValue, session.id, session.name, onRenamed, title]);

  const performDelete = useCallback(async () => {
    if (session.transient) return;
    setDeleting(true);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setConfirmDelete(false);
      onDeleted?.(session.id);
    } catch {
      setDeleting(false);
    }
  }, [session.id, session.transient, onDeleted]);

  const handleDeleteClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) {
      void performDelete();
    } else {
      setConfirmDelete(true);
    }
  }, [performDelete]);

  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const handled = dispatchSessionRowContextMenu({
      id: session.id,
      path: session.path,
      cwd: session.cwd,
      name: session.name,
      clientX: e.clientX,
      clientY: e.clientY,
      refresh: () => { onRenamed?.(); },
    });
    if (!handled) return;
    e.preventDefault();
    e.stopPropagation();
  }, [onRenamed, session.cwd, session.id, session.name, session.path]);

  const relativeTime = formatRelativeTime(session.modified, {
    justNow: t("sidebar.justNow"),
    minutesAgo: (count) => t("sidebar.minutesAgo", { count }),
    hoursAgo: (count) => t("sidebar.hoursAgo", { count }),
    daysAgo: (count) => t("sidebar.daysAgo", { count }),
  });

  // Fixed-height outer wrapper — content swaps in place so the list never reflows
  const ITEM_HEIGHT = 30;

  return (
    <>
      <DeleteSessionDialog open={confirmDelete} title={title} deleting={deleting}
        onCancel={() => setConfirmDelete(false)} onConfirm={() => void performDelete()} />
    <LabelTooltip content={`${title} · ${relativeTime}`} disabled={renaming || confirmDelete || actionMenuOpen} side="right">
    <div
      className={styles.sessionRow}
      data-selected={isSelected}
      aria-current={isSelected ? "page" : undefined}
      onMouseEnter={() => setMetaHovered(true)}
      onMouseLeave={() => setMetaHovered(false)}
      onClick={confirmDelete || renaming ? undefined : (event) => {
        // Let Base UI receive the trigger click; prevent only the task-row selection.
        const target = event.target as HTMLElement;
        if (target.closest("[data-session-menu-trigger]") || target.closest("[data-session-pin-trigger]")) return;
        onClick();
      }}
      onContextMenu={confirmDelete || renaming ? undefined : handleContextMenu}
      style={{
        height: ITEM_HEIGHT,
        display: "flex",
        alignItems: "center",
        paddingLeft: depth * 12 + 10,
        paddingRight: 10,
        cursor: confirmDelete || renaming ? "default" : "pointer",
        transition: "background 0.1s",
        opacity: deleting ? 0.5 : 1,
        gap: 6,
        overflow: "visible",
        position: "relative",
        zIndex: actionMenuOpen ? 2 : 0,
      }}
    >
      {renaming ? (
        /* ── Rename: input fills the same row ── */
        <input
          ref={inputRef}
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setRenaming(false);
          }}
          autoFocus
          style={{
            flex: 1,
            fontSize: 13,
            padding: "5px 8px",
            border: "1px solid var(--border)",
            borderRadius: 5,
            outline: "none",
            background: "var(--bg)",
            color: "var(--text)",
            height: 26,
          }}
        />
      ) : (
        /* ── Normal view ── */
        <>
          {/* Fork indicator for child sessions */}
          {depth > 0 && (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          )}
          <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 8 }}>
            <SessionRowTitle title={title} />
            {(isRunning || isUnread) && <span aria-label={isRunning ? t("sidebar.agentRunning") : t("sidebar.newSessionActivity")} style={{ width: 6, height: 6, flexShrink: 0, borderRadius: "50%", background: isRunning ? "var(--accent)" : "#f59e0b" }} />}
          </div>

          {/* Collapse toggle — always visible when has children */}
          {hasChildren && (
            <SidebarActionTooltip content={collapsed ? "Expand forks" : "Collapse forks"}>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onToggleCollapse?.(); }}
                aria-label={collapsed ? "Expand forks" : "Collapse forks"}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: 20, height: 20, padding: 0, flexShrink: 0,
                  background: "none", border: "none",
                  color: "var(--text-dim)", cursor: "pointer",
                  transform: collapsed ? "rotate(-90deg)" : "none",
                  transition: "transform 0.15s",
                }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="2 3.5 5 6.5 8 3.5" />
                </svg>
              </button>
            </SidebarActionTooltip>
          )}

          {/* Quick pin & more actions — shown on hover */}
          {!session.transient && (
            <div className={styles.sessionRowActions} style={{ opacity: metaHovered || actionMenuOpen ? 1 : 0, pointerEvents: metaHovered || actionMenuOpen ? "auto" : "none" }}>
              {depth === 0 && (
                <SidebarActionTooltip content={t(isPinned ? "sidebar.unpin" : "sidebar.pin")}>
                  <button
                    data-session-pin-trigger
                    type="button"
                    aria-label={t(isPinned ? "sidebar.unpin" : "sidebar.pin")}
                    aria-pressed={isPinned}
                    onClick={(event) => {
                      event.stopPropagation();
                      actions.togglePin(session.id);
                    }}
                    onFocus={() => setMetaHovered(true)}
                    onBlur={() => setMetaHovered(false)}
                    className={`flex size-6 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent p-0 hover:bg-[var(--bg-hover)] hover:text-[var(--text)] ${isPinned ? "text-[var(--text)]" : "text-[var(--text-muted)]"}`}
                  >
                    {isPinned ? <PinOffIcon size={14} strokeWidth={1.65} aria-hidden="true" /> : <PinIcon size={14} strokeWidth={1.65} aria-hidden="true" />}
                  </button>
                </SidebarActionTooltip>
              )}
              <DropdownMenu open={actionMenuOpen} onOpenChange={(open, { event }) => {
                if (open) {
                  const point = event instanceof MouseEvent && (event.type !== "click" || event.detail > 0)
                    ? new DOMRect(event.clientX, event.clientY, 0, 0)
                    : undefined;
                  setMenuAnchor(point ? { getBoundingClientRect: () => point } : undefined);
                }
                setActionMenuOpen(open);
              }}>
                <Tooltip disabled={actionMenuOpen}>
                  <DropdownMenuTrigger render={<TooltipTrigger render={
                    <button
                      data-session-menu-trigger
                      type="button"
                      aria-label={t("sidebar.moreActions")}
                      aria-keyshortcuts="F2"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={handleMenuShortcut}
                      onFocus={() => setMetaHovered(true)}
                      onBlur={() => setMetaHovered(false)}
                      className="flex size-6 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent p-0 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)] data-popup-open:bg-[var(--bg-hover)] data-popup-open:text-[var(--text)]"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
                    </button>
                  } />} />
                  <TooltipContent side="right">{t("sidebar.moreActions")}</TooltipContent>
                </Tooltip>
                <DropdownMenuContent
                  anchor={menuAnchor}
                  align="start"
                  side="right"
                  className={`${styles.sessionMenu} w-max min-w-40`}
                  onClick={(event: React.MouseEvent<HTMLElement>) => event.stopPropagation()}
                  onKeyDown={handleMenuShortcut}
                >
                  <DropdownMenuGroup>
                    {depth === 0 && (
                      <DropdownMenuItem onClick={() => { actions.togglePin(session.id); setActionMenuOpen(false); }}>
                        {isPinned ? <PinOffIcon aria-hidden="true" /> : <PinIcon aria-hidden="true" />}
                        {t(isPinned ? "sidebar.unpin" : "sidebar.pin")}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem aria-keyshortcuts="F2" onClick={startRename}>
                      <PencilIcon aria-hidden="true" />
                      {t("sidebar.rename")}
                      <DropdownMenuShortcut className="whitespace-nowrap pl-5 tracking-normal">F2</DropdownMenuShortcut>
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={generatingTitle || session.messageCount === 0} onClick={() => void generateTitle()}>
                      <WandIcon aria-hidden="true" />{t(generatingTitle ? "title.generating" : "title.generate")}
                    </DropdownMenuItem>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger><CopyIcon aria-hidden="true" />{t("i18n.copy")}</DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className={styles.sessionMenu} onClick={(event: React.MouseEvent<HTMLElement>) => event.stopPropagation()}>
                        <DropdownMenuItem onClick={() => void copySessionValue(session.id)}><HashIcon aria-hidden="true" />{t("session.copyId")}</DropdownMenuItem>
                        <DropdownMenuItem disabled={!session.path} onClick={() => void copySessionValue(session.path)}><FileTextIcon aria-hidden="true" />{t("session.copyPath")}</DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    {isUnread && <DropdownMenuItem onClick={() => { actions.markRead(session.id); setActionMenuOpen(false); }}>
                      <CheckIcon aria-hidden="true" />{t("archive.markRead")}
                    </DropdownMenuItem>}
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <LabelTooltip content={isRunning ? t("archive.running") : undefined}>
                      <DropdownMenuItem disabled={changingArchive || isRunning}
                        className="data-disabled:pointer-events-auto"
                        aria-keyshortcuts={isRunning ? undefined : "Control+Alt+A"}
                        onClick={() => void archiveSession()}>
                        <ArchiveIcon aria-hidden="true" />
                        {t("archive.action")}
                        <DropdownMenuShortcut className="whitespace-nowrap pl-5 tracking-normal">Ctrl+Alt+A</DropdownMenuShortcut>
                      </DropdownMenuItem>
                    </LabelTooltip>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <LabelTooltip content={t("sidebar.deleteWithShiftClick")}>
                      <DropdownMenuItem variant="destructive" onClick={(event: React.MouseEvent<HTMLElement>) => { handleDeleteClick(event); setActionMenuOpen(false); }}>
                        <Trash2Icon aria-hidden="true" />
                        {t("sidebar.delete")}
                      </DropdownMenuItem>
                    </LabelTooltip>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </>
      )}
    </div>
    </LabelTooltip>
    </>
  );
}
