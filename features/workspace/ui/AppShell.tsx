"use client";

import { dismiss, notify } from "@/features/workspace/shared/notification-store";
import type { AutomationLaunchRequest } from "@/features/automation/shared/automation-mode";
import { NotificationNotice } from "@/features/workspace/ui/Notifications";


import { useState, useCallback, useRef, useEffect, useLayoutEffect } from "react";
import { CopyIcon, EllipsisIcon, FileTextIcon, GitBranchIcon, HashIcon, HistoryIcon, MenuIcon, MessageCircleMoreIcon, PanelRightIcon, WandSparklesIcon } from "lucide-react";
import { useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { useGlobalKeyboardShortcuts } from "@/features/workspace/client/useKeyboardShortcuts";
import { useSessionAutoName } from "@/features/sessions/client/useSessionAutoName";
import { SessionSidebar } from "../../sessions/ui/SessionSidebar";
import { AppNavigation, type AppView } from "./AppNavigation";
import { DesktopUpdateButton } from "./DesktopUpdateButton";
import { DesktopStartupReady } from "./DesktopStartupReady";
import type { AutomationAppDetailsRequest } from "../../automation/ui/AutomationAppDetails";
import { AutomationAuthoringBrowserHost } from "../../automation/ui/AutomationAuthoringBrowserHost";
import { LabelTooltip } from "./LabelTooltip";
import { isDesktopBrowserHost, sameNativeBrowser, type NativeBrowserSpec } from "@/features/workspace/platform/native-browser";
import type { AutomationBrowserControls, AutomationTaskState } from "@/features/automation/shared/automation-task-state";
import { WORKSPACE_BROWSER_SESSION_ID, type BrowserEvent } from "@/features/workspace/platform/browser-types";
import { ChatWindow, type ChatTaskArtifacts } from "../../chat/ui/ChatWindow";
import { COMMAND_DIRECTORY_CHANGED_EVENT } from "../../chat/client/use-command-directory";
import { McpStatusPopover } from "../../extensions/ui/McpStatusPopover";
import type { PlanReviewControls } from "../../chat/ui/ChatWindow";
import { TabBar, type Tab } from "../../files/ui/TabBar";
import { openFileTab, saveFileViewerState } from "../../files/ui/file-tab-state";
import type { OrganizationExtensionDetailItem } from "../../extensions/ui/OrganizationExtensionDetails";
import type { TurnChangesRequest } from "@/features/files/shared/turn-written-files";
import type { EurekaPlanState } from "@/features/chat/shared/plan-mode";
import type { SettingsSection } from "../../settings/ui/SettingsPage";
import { SessionToolPermissionsMenu, SessionToolPermissionsButton } from "../../chat/ui/ToolPermissions";
import type { SessionToolPermissions } from "@/features/chat/shared/tool-permissions";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { SidebarUserMenu, type SidebarUser } from "./SidebarUserMenu";
import { ProjectTrustDialog } from "./ProjectTrustDialog";
import { BranchNavigator } from "../../sessions/ui/BranchNavigator";
import { useTheme } from "@/features/workspace/client/useTheme";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/features/workspace/client/useIsMobile";
import { useViewportHeight } from "@/features/workspace/client/useViewportHeight";
import { useResizablePanel } from "@/features/workspace/client/useResizablePanel";
import { useAudio } from "@/features/workspace/client/useAudio";
import { useDesktopTray } from "@/features/workspace/client/useDesktopTray";
import { useDesktopTaskNotifications } from "@/features/workspace/client/useDesktopTaskNotifications";
import { copyText } from "@/lib/clipboard";
import { changeSessionArchive } from "@/features/sessions/client/session-archive-client";
import { getFileName } from "@/features/files/shared/file-paths";
import type { ChatDraftReference } from "@/features/chat/shared/draft-store";
import { buildFileLineMentionText } from "@/features/files/shared/file-fuzzy";
import {
  claimExtensionAttentionNotification,
  shouldShowBrowserNotification,
  showBrowserNotification,
} from "@/features/workspace/platform/browser-notifications";
import { getInitialNavigation } from "@/features/workspace/shared/initial-navigation";
import { replaceSessionUrl } from "@/features/sessions/shared/session-navigation";
import { NAVIGATE_HISTORY_EVENT, NAVIGATION_STATE_EVENT, NavigationHistory } from "@/features/workspace/shared/navigation-history";
import { DESKTOP_MENU_COMMAND_EVENT, EMPTY_DESKTOP_MENU_CONTEXT, publishDesktopMenuContext, type DesktopMenuRequest } from "@/features/workspace/platform/desktop-menu";
import { getSessionDisplayTitle } from "@/features/sessions/shared/session-display-title";
import { clearLastOpen, getLastOpenSession, setLastOpenSession } from "@/features/workspace/shared/workspace-memory";
import {
  getDefaultRightPanelWidth,
  getRightPanelMaxWidth,
  getSidebarMaxWidth,
  RIGHT_PANEL_FALLBACK_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "@/features/workspace/shared/panel-layout";
import type { BlockingExtensionUiRequest, SessionInfo, SessionTreeNode } from "@/lib/types";
import type { ProjectTrustStatus } from "@/lib/api-types";
import type { ChatInputHandle } from "../../chat/ui/ChatInput";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { FileViewerState } from "@/features/files/shared/file-viewer-state";
import type { GitDiffMode } from "@/features/files/shared/git-types";
import { recordingFileName, type RecordingFileRef } from "@/features/browser-recording/shared/recording-transcript";
import { useWorkspaceBrowser } from "../client/useWorkspaceBrowser";
import { useWorkspaceNativeBrowser } from "../client/useWorkspaceNativeBrowser";
import { recentBrowserPage, recentPage, recentsKey, rememberFile, rememberPage, type RecentPage } from "../shared/right-panel-recents";
import { RightPanelNewTab, type NewTabItem } from "./RightPanelNewTab";
import { GeneratedImageResult } from "../../chat/ui/GeneratedImageResult";

function DeferredPanelLoading() {
  const { t } = useI18n();
  return <div role="status" aria-label={t("sidebar.loading")} className="flex h-full min-h-0 flex-1 items-center justify-center bg-[var(--bg-panel)]"><Skeleton className="h-5 w-24" /></div>;
}

// Keep optional panels out of the chat entry chunk. Visited workspaces retain
// their existing mount lifetime so navigation preserves their state and runs.
const AutomationWorkspace = dynamic(() => import("../../automation/ui/AutomationWorkspace").then(m => m.AutomationWorkspace), { loading: DeferredPanelLoading });
const SubagentsWorkspace = dynamic(() => import("../../subagents/ui/SubagentsWorkspace").then(m => m.SubagentsWorkspace), { loading: DeferredPanelLoading });
const AutomationAppDetails = dynamic(() => import("../../automation/ui/AutomationAppDetails").then(m => m.AutomationAppDetails), { loading: DeferredPanelLoading });
const ExtensionsCenter = dynamic(() => import("../../extensions/ui/ExtensionsCenter").then(m => m.ExtensionsCenter), { loading: DeferredPanelLoading });
const OrganizationExtensionDetails = dynamic(() => import("../../extensions/ui/OrganizationExtensionDetails").then(m => m.OrganizationExtensionDetails), { loading: DeferredPanelLoading });
const SettingsPage = dynamic(() => import("../../settings/ui/SettingsPage").then(m => m.SettingsPage), { loading: DeferredPanelLoading });
const FileViewer = dynamic(() => import("../../files/ui/FileViewer").then(m => m.FileViewer), { loading: DeferredPanelLoading });
const BrowserPanel = dynamic(() => import("./BrowserPanel").then(m => m.BrowserPanel), { loading: DeferredPanelLoading });
const NativeBrowserPanel = dynamic(() => import("./NativeBrowserPanel").then(m => m.NativeBrowserPanel), { loading: DeferredPanelLoading });
const PlanReviewPanel = dynamic(() => import("../../chat/ui/PlanReviewPanel").then(m => m.PlanReviewPanel), { loading: DeferredPanelLoading });
const TurnChangesPanel = dynamic(() => import("../../files/ui/TurnChangesPanel").then(m => m.TurnChangesPanel), { loading: DeferredPanelLoading });

const TOP_BAR_ICON_BUTTON_SIZE = 36;
const LANGUAGE_MENU_WIDTH = 176;
const NAVIGATION_WIDTH = 52;
const NEW_RIGHT_PANEL_TAB_ID = "new-tab";

type AppHistoryLocation = {
  session: SessionInfo | null;
  cwd: string | null;
  draftId: string;
  view: AppView;
  settings: SettingsSection | null;
};

function appHistoryKey(location: AppHistoryLocation) {
  return JSON.stringify([location.session?.id ?? [location.cwd, location.draftId], location.view, location.settings]);
}

export function AppShell({ initialGuest = false }: { initialGuest?: boolean }) {
  const searchParams = useSearchParams();
  const [initialNavigation] = useState(() => getInitialNavigation(searchParams));
  const { preference, toggleTheme } = useTheme();
  const themeLabelKey =
    preference === "light" ? "theme.light" : preference === "dark" ? "theme.dark" : "theme.auto";
  const { locale, setLocale, t: translate, supportedLocales } = useI18n();
  const isMobile = useIsMobile();
  useViewportHeight();
  // Audio ownership lives here (not in ChatWindow) so the completion tone can
  // also fire for tasks finishing in a non-active workspace whose ChatWindow
  // is not mounted. ChatWindow receives the audio callbacks as props.
  const { playDoneSound, unlockAudio } = useAudio();
  const notifiedAttentionRequestIdsRef = useRef(new Set<string>());
  const handleBackgroundTaskDone = useCallback(() => {
    playDoneSound();
  }, [playDoneSound]);
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const handleRunningSessionIdsChange = useCallback((ids: Set<string>) => {
    setRunningSessionIds((previous) => {
      if (previous.size === ids.size && [...ids].every((id) => previous.has(id))) return previous;
      return ids;
    });
  }, []);
  // The temporary id distinguishes consecutive fresh composers in one cwd.
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  const [newSessionDraftId, setNewSessionDraftId] = useState("initial");
  const [pendingSessionTitle, setPendingSessionTitle] = useState<{ draftKey: string; firstMessage: string } | null>(null);
  const [automationLaunch, setAutomationLaunch] = useState<AutomationLaunchRequest | null>(null);
  const activeNewSessionDraftKeyRef = useRef<string | null>(null);
  const [initialCwdStatus, setInitialCwdStatus] = useState<"idle" | "validating" | "ready" | "error">(
    () => initialNavigation.requestedCwd ? "validating" : "idle",
  );
  const [initialCwdError, setInitialCwdError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sessionKey, setSessionKey] = useState(0);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  const [mainView, setMainView] = useState<AppView>(() => initialNavigation.subagentId ? "subagents" : "chat");
  const [automationVisited, setAutomationVisited] = useState(false);
  const [subagentsVisited, setSubagentsVisited] = useState(Boolean(initialNavigation.subagentId));
  const [subagentOpenRequest, setSubagentOpenRequest] = useState<{ id: string } | null>(() => initialNavigation.subagentId ? { id: initialNavigation.subagentId } : null);
  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(initialNavigation.subagentId ?? null);
  const [dedicatedChatId, setDedicatedChatId] = useState<string | null>(null);
  const [subagentSessionRevision, setSubagentSessionRevision] = useState(0);
  const [extensionsVisited, setExtensionsVisited] = useState(false);
  const [initialKnowledge] = useState(() => searchParams.get("panel") === "knowledge");
  const [restoreKnowledge, setRestoreKnowledge] = useState(initialKnowledge);
  const [organizationPluginsRequest, setOrganizationPluginsRequest] = useState(0);
  const [organizationKnowledgeRequest, setOrganizationKnowledgeRequest] = useState(0);
  const [createKnowledgeFor, setCreateKnowledgeFor] = useState<string>();
  const [extensionPanelOpen, setExtensionPanelOpen] = useState(false);
  const [installedCapabilitiesRevision, setInstalledCapabilitiesRevision] = useState(0);
  const refreshInstalledCapabilities = useCallback(() => setInstalledCapabilitiesRevision(value => value + 1), []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("system");
  const [desktopRecentProjects, setDesktopRecentProjects] = useState<string[]>([]);
  const [desktopRecentSessions, setDesktopRecentSessions] = useState<SessionInfo[]>([]);
  const navigationHistoryRef = useRef(new NavigationHistory<AppHistoryLocation>(appHistoryKey));
  const restoringHistoryKeyRef = useRef<string | null>(null);
  const replaceHistoryEntryRef = useRef(false);
  const [projectTrustResult, setProjectTrustResult] = useState<{ cwd: string; status: ProjectTrustStatus } | null>(null);
  const [projectTrustDialogCwd, setProjectTrustDialogCwd] = useState<string | null>(null);
  const [projectTrustBusy, setProjectTrustBusy] = useState(false);
  const [projectTrustError, setProjectTrustError] = useState<string | null>(null);
  const projectTrustControllerRef = useRef<AbortController | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [automationBrowserId, setAutomationBrowserId] = useState<string | null>(null);
  const [automationBrowserOpen, setAutomationBrowserOpen] = useState(false);
  const [automationNativeBrowser, setAutomationNativeBrowser] = useState<NativeBrowserSpec | null>(null);
  const automationNativeBrowserRef = useRef<NativeBrowserSpec | null>(null);
  automationNativeBrowserRef.current = automationNativeBrowser;
  const [authoringSessionId,setAuthoringSessionId]=useState<string|null>(null);
  const recordingBrowser = Boolean(automationNativeBrowser?.sessionId.startsWith("automation:recording:"));
  const chatBrowser = Boolean(automationNativeBrowser?.sessionId.startsWith("automation:browser:"));
  const chatNativeBrowser = recordingBrowser || chatBrowser;
  const activeChatSessionId = mainView === "subagents" ? dedicatedChatId : (selectedSession?.id ?? null);
  const homeNativeBrowser = automationBrowserOpen && (
    mainView === "chat"
      ? (chatNativeBrowser
        ? authoringSessionId === (selectedSession?.id ?? null)
        : Boolean(automationNativeBrowser?.applicationTaskId || automationNativeBrowser?.applicationRunId) && authoringSessionId === selectedSession?.id)
      : mainView === "subagents" && chatBrowser && Boolean(authoringSessionId) && (!dedicatedChatId || authoringSessionId === dedicatedChatId)
  );
  const [automationTaskState, setAutomationTaskState] = useState<AutomationTaskState>({ phase: "idle" });
  const automationBrowserControls = useRef<AutomationBrowserControls>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightPanelMode, setRightPanelMode] = useState<"files" | "plan" | "changes" | "browser">("files");
  const rightPanelSupported = mainView === "chat" || mainView === "subagents";
  const layoutRightPanelOpen = mainView === "automation" || homeNativeBrowser ? automationBrowserOpen : rightPanelSupported ? rightPanelOpen : false;
  const [mobileToolbarMoreOpen, setMobileToolbarMoreOpen] = useState(false);
  const [mobileSidebarReady, setMobileSidebarReady] = useState(false);
  const [authenticatedUser, setAuthenticatedUser] = useState<SidebarUser | null>(null);
  const [authenticatedUserLoading, setAuthenticatedUserLoading] = useState(true);
  const [guest, setGuest] = useState(initialGuest);
  const [sessionContentLoading, setSessionContentLoading] = useState(false);
  const authProfileRequestedRef = useRef(false);
  useEffect(() => {
    const refresh = () => {
      refreshInstalledCapabilities();
      void fetch("/api/marketplace-auth/session", { cache: "no-store" })
        .then(async response => response.ok ? response.json() : null)
        .then(body => {
          if (body?.user?.name) { setAuthenticatedUser(body.user); setGuest(body.guest === true); setAuthenticatedUserLoading(false); }
        }).catch(() => {});
    };
    window.addEventListener("eureka:cloud-session-changed", refresh);
    window.addEventListener("eureka:authoring-saved", refreshInstalledCapabilities);
    window.addEventListener(COMMAND_DIRECTORY_CHANGED_EVENT, refreshInstalledCapabilities);
    return () => {
      window.removeEventListener("eureka:cloud-session-changed", refresh);
      window.removeEventListener("eureka:authoring-saved", refreshInstalledCapabilities);
      window.removeEventListener(COMMAND_DIRECTORY_CHANGED_EVENT, refreshInstalledCapabilities);
    };
  }, [refreshInstalledCapabilities]);
  useEffect(() => {
    // React Strict Mode replays effects during development. Keep this to one
    // profile refresh so Haze refresh-token rotation is never raced locally.
    if (authProfileRequestedRef.current) return;
    authProfileRequestedRef.current = true;
    void fetch("/api/marketplace-auth/session", { cache: "no-store" })
      .then(async (response) => ({ response, body: await response.json().catch(() => null) as { guest?: boolean; user?: SidebarUser } | null }))
      .then(({ response, body }) => {
        if (response.status === 401) {
          window.location.replace("/login?returnTo=/");
          return;
        }
        if (response.ok && body?.user?.name) {
          setAuthenticatedUser(body.user);
          setGuest(body.guest === true);
        }
        setAuthenticatedUserLoading(false);
      })
      .catch(() => {
        setAuthenticatedUserLoading(false);
      });
  }, []);
  const sidebarWidthRef = useRef(SIDEBAR_DEFAULT_WIDTH);
  const rightPanelWidthRef = useRef(RIGHT_PANEL_FALLBACK_WIDTH);
  const extensionPanelWidthRef = useRef(360);
  const extensionPanelHandleRef = useRef<HTMLDivElement>(null);
  const getResponsiveRightPanelWidth = useCallback(
    () => typeof window === "undefined"
      ? RIGHT_PANEL_FALLBACK_WIDTH
      : getDefaultRightPanelWidth(window.innerWidth),
    [],
  );
  const getResponsiveSidebarMaxWidth = useCallback(
    () => typeof window === "undefined"
      ? SIDEBAR_MAX_WIDTH
      : getSidebarMaxWidth({
        viewportWidth: window.innerWidth,
        rightPanelOpen: layoutRightPanelOpen,
        rightPanelWidth: rightPanelWidthRef.current,
        navigationWidth: isMobile ? 0 : NAVIGATION_WIDTH,
      }),
    [isMobile, layoutRightPanelOpen],
  );
  const getResponsiveRightPanelMaxWidth = useCallback(
    () => typeof window === "undefined"
      ? RIGHT_PANEL_MAX_WIDTH
      : getRightPanelMaxWidth({
        viewportWidth: window.innerWidth,
        sidebarOpen,
        sidebarWidth: sidebarWidthRef.current,
        navigationWidth: isMobile ? 0 : NAVIGATION_WIDTH,
      }),
    [isMobile, sidebarOpen],
  );
  const sidebarResizer = useResizablePanel({
    ariaLabel: translate("layout.resizeSidebar"),
    cssVariable: "--sidebar-width",
    defaultWidth: SIDEBAR_DEFAULT_WIDTH,
    getMaxWidth: getResponsiveSidebarMaxWidth,
    growthDirection: "right",
    maxWidth: SIDEBAR_MAX_WIDTH,
    minWidth: SIDEBAR_MIN_WIDTH,
    storageKey: "pi-sidebar-width",
    widthRef: sidebarWidthRef,
  });
  const rightPanelResizer = useResizablePanel({
    ariaLabel: translate("layout.resizeFilePanel"),
    cssVariable: "--right-panel-width",
    defaultWidth: RIGHT_PANEL_FALLBACK_WIDTH,
    getDefaultWidth: getResponsiveRightPanelWidth,
    getMaxWidth: getResponsiveRightPanelMaxWidth,
    growthDirection: "left",
    maxWidth: RIGHT_PANEL_MAX_WIDTH,
    minWidth: RIGHT_PANEL_MIN_WIDTH,
    storageKey: "pi-right-panel-width",
    widthRef: rightPanelWidthRef,
  });
  const extensionPanelResizer = useResizablePanel({
    ariaLabel: "调整详情侧边栏宽度",
    cssVariable: "--right-panel-width",
    defaultWidth: 360,
    getMaxWidth: () => typeof window === "undefined" ? 960 : Math.max(300, Math.min(960, window.innerWidth - (isMobile ? 0 : NAVIGATION_WIDTH) - 32)),
    growthDirection: "left",
    maxWidth: 960,
    minWidth: 300,
    syncRefs: [extensionPanelHandleRef],
    storageKey: "pi-organization-extension-width",
    widthRef: extensionPanelWidthRef,
  });
  const reclampSidebarWidth = sidebarResizer.reclampWidth;
  const reclampRightPanelWidth = rightPanelResizer.reclampWidth;
  // On mobile the sidebar is an overlay drawer; hide it by default so the chat
  // is visible on load. Runs once the breakpoint resolves after hydration.
  useEffect(() => {
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);
  useEffect(() => {
    setMobileSidebarReady(true);
  }, []);
  useEffect(() => {
    if (!layoutRightPanelOpen) return;
    reclampSidebarWidth();
    reclampRightPanelWidth();
  }, [reclampRightPanelWidth, reclampSidebarWidth, layoutRightPanelOpen]);
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const mobileToolbarRef = useRef<HTMLDivElement>(null);
  const languageBtnRef = useRef<HTMLButtonElement>(null);

  // Branch navigator state — populated by ChatWindow via onBranchDataChange
  const [branchTree, setBranchTree] = useState<SessionTreeNode[]>([]);
  const [branchActiveLeafId, setBranchActiveLeafId] = useState<string | null>(null);
  const branchLeafChangeFnRef = useRef<((leafId: string | null) => void) | null>(null);

  const handleBranchDataChange = useCallback((tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => {
    setBranchTree(tree);
    setBranchActiveLeafId(activeLeafId);
    branchLeafChangeFnRef.current = onLeafChange;
  }, []);

  const handleBranchLeafChange = useCallback((leafId: string | null) => {
    branchLeafChangeFnRef.current?.(leafId);
  }, []);

  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [systemPromptLoading, setSystemPromptLoading] = useState(false);
  const systemPromptLoaderRef = useRef<(() => Promise<void>) | null>(null);
  const systemPromptLoadIdRef = useRef(0);
  const systemBtnRef = useRef<HTMLButtonElement>(null);

  const handleSystemPromptChange = useCallback((prompt: string | null) => {
    setSystemPrompt(prompt);
    setSystemPromptLoading(false);
  }, []);

  const handleSystemPromptLoaderChange = useCallback((loader: (() => Promise<void>) | null) => {
    systemPromptLoadIdRef.current += 1;
    systemPromptLoaderRef.current = loader;
    setSystemPromptLoading(false);
  }, []);

  // Session stats (tokens + cost) — populated by ChatWindow, displayed in top bar
  const [sessionStats, setSessionStats] = useState<SessionStatsInfo | null>(null);
  const activeSessionIdRef = useRef<string | null>(selectedSession?.id ?? null);
  activeSessionIdRef.current = selectedSession?.id ?? null;
  const [loadedSubagentSessionId, setLoadedSubagentSessionId] = useState<string | null>(null);
  const isSubagentChat = Boolean(selectedSession && (selectedSession.subagent || selectedSession.id === loadedSubagentSessionId));
  const [toolPermissionControls, setToolPermissionControls] = useState<SessionToolPermissions | null>(null);
  const handleToolPermissionsChange = useCallback((sessionId: string, controls: SessionToolPermissions | null) => {
    if (activeSessionIdRef.current === sessionId) setToolPermissionControls(controls);
  }, []);
  const currentToolPermissions = toolPermissionControls?.sessionId === selectedSession?.id ? toolPermissionControls : null;
  const handleSessionStatsChange = useCallback((stats: SessionStatsInfo | null) => {
    setSessionStats(stats);
  }, []);
  const handleCopySessionField = useCallback((value: string) => {
    void copyText(value).then(() => {
      notify({ type: "success", message: translate("session.copied") });
    }).catch(() => notify({ type: "error", message: translate("session.copyFailed") }));
  }, [translate]);

  // Single active panel — only one dropdown open at a time
  const [activeTopPanel, setActiveTopPanel] = useState<"branches" | "system" | "language" | null>(null);
  const [topPanelPos, setTopPanelPos] = useState<{ top: number; left: number; width: number } | null>(null);

  const toggleTopPanel = useCallback((
    panel: "branches" | "system" | "language",
    keepMobileToolbarOpen = false,
  ) => {
    if (isMobile) setSidebarOpen(false);
    setActiveTopPanel((cur) => cur === panel ? null : panel);
    if (isMobile && keepMobileToolbarOpen) setMobileToolbarMoreOpen(true);
  }, [isMobile]);

  const handleSystemPromptToggle = useCallback((keepMobileToolbarOpen = false) => {
    const opening = activeTopPanel !== "system";
    toggleTopPanel("system", keepMobileToolbarOpen);
    if (!opening || systemPromptLoading) return;

    const load = systemPromptLoaderRef.current;
    if (!load) return;
    const loadId = ++systemPromptLoadIdRef.current;
    setSystemPromptLoading(true);
    void load().catch((error) => {
      console.error("Failed to load system prompt:", error);
    }).finally(() => {
      if (systemPromptLoadIdRef.current === loadId) {
        setSystemPromptLoading(false);
      }
    });
  }, [activeTopPanel, systemPromptLoading, toggleTopPanel]);

  const handleSidebarToggle = useCallback(() => {
    if (isMobile) {
      setActiveTopPanel(null);
      setMobileToolbarMoreOpen(false);
    }
    setSidebarOpen((open) => !open);
  }, [isMobile]);

  const handleMobileToolbarMoreToggle = useCallback(() => {
    setSidebarOpen(false);
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen((open) => !open);
  }, []);

  const [turnChanges, setTurnChanges] = useState<(TurnChangesRequest & { revision: number }) | null>(null);
  const [extensionDetails, setExtensionDetails] = useState<{ cwd: string; item: OrganizationExtensionDetailItem; onFavoriteChange: (id: string, isFavorite: boolean) => void } | null>(null);
  const [automationDetails, setAutomationDetails] = useState<AutomationAppDetailsRequest | null>(null);
  const [planReview, setPlanReview] = useState<{ plan: EurekaPlanState; controls: PlanReviewControls; readOnly: boolean } | null>(null);

  const handleRightPanelToggle = useCallback(() => {
    if (isMobile) {
      setSidebarOpen(false);
      setActiveTopPanel(null);
      setMobileToolbarMoreOpen(false);
    }
    if (homeNativeBrowser) {
      setAutomationBrowserOpen(false);
      return;
    }
    if (rightPanelMode === "plan" || rightPanelMode === "changes") {
      setRightPanelMode("files");
      if (!rightPanelOpen) setRightPanelOpen(true);
      return;
    }
    setRightPanelOpen((open) => !open);
  }, [homeNativeBrowser, isMobile, rightPanelMode, rightPanelOpen]);

  useEffect(() => {
    const expectedCwd = mainView === "chat" ? (selectedSession?.cwd ?? newSessionCwd ?? undefined) : turnChanges?.cwd;
    if (!turnChanges || (turnChanges.sessionId === activeChatSessionId
      && turnChanges.cwd === expectedCwd)) return;
    setTurnChanges(null);
    if (rightPanelMode === "changes") {
      setRightPanelOpen(false);
      setRightPanelMode("files");
    }
  }, [activeChatSessionId, mainView, selectedSession?.cwd, newSessionCwd, turnChanges, rightPanelMode]);

  useEffect(() => {
    if (!mobileToolbarMoreOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const toolbar = mobileToolbarRef.current;
      if (toolbar && event.composedPath().includes(toolbar)) return;
      setMobileToolbarMoreOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMobileToolbarMoreOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [mobileToolbarMoreOpen]);

  useEffect(() => {
    setMobileToolbarMoreOpen(false);
  }, [isMobile, selectedSession?.id, newSessionDraftId]);

  useEffect(() => {
    if (!activeTopPanel || !topBarRef.current) return;
    const update = () => {
      const topBarRect = topBarRef.current!.getBoundingClientRect();
      if (activeTopPanel === "language" && !isMobile && languageBtnRef.current) {
        const buttonRect = languageBtnRef.current.getBoundingClientRect();
        const width = Math.min(LANGUAGE_MENU_WIDTH, topBarRect.width);
        const left = Math.min(
          buttonRect.left - 1,
          Math.max(topBarRect.left, topBarRect.right - width),
        );
        setTopPanelPos({ top: topBarRect.bottom, left, width });
        return;
      }
      setTopPanelPos({ top: topBarRect.bottom, left: topBarRect.left, width: topBarRect.width });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(topBarRef.current);
    if (languageBtnRef.current) ro.observe(languageBtnRef.current);
    return () => ro.disconnect();
  }, [activeTopPanel, isMobile]);

  useEffect(() => {
    if (activeTopPanel !== "branches" && activeTopPanel !== "system") return;
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (topBarRef.current?.contains(target) || target.closest("[data-top-panel]")) return;
      setActiveTopPanel(null);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointerDown);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointerDown);
  }, [activeTopPanel]);

  // Right panel tabs keep their viewer state when another item is active.
  const [fileTabs, setFileTabs] = useState<Tab[]>([]);
  const [activeFileTabId, setActiveFileTabId] = useState<string | null>(null);
  const [newTabOpen, setNewTabOpen] = useState(false);
  const [newTabFocusRequest, setNewTabFocusRequest] = useState(0);
  const [imageTabs, setImageTabs] = useState<string[]>([]);
  const webOpenRevision = useRef(0);
  const [taskArtifacts, setTaskArtifacts] = useState<{ sessionKey: number; items: ChatTaskArtifacts } | null>(null);
  const [revealDirectoryPath, setRevealDirectoryPath] = useState<string | null>(null);

  const handleTaskArtifactsChange = useCallback((items: ChatTaskArtifacts) => {
    setTaskArtifacts({ sessionKey, items });
  }, [sessionKey]);

  const handleFileViewerStateChange = useCallback((
    tabId: string,
    viewerRevision: number,
    viewerState: FileViewerState,
  ) => {
    setFileTabs((prev) => saveFileViewerState(prev, tabId, viewerRevision, viewerState));
  }, []);

  // Same @mention format as the chat input's @ autocomplete, so the agent's
  // read tool resolves it the same way (it strips the @ prefix).
  const handleAtMention = useCallback((relativePath: string, isDir: boolean) => {
    chatInputRef.current?.addReferences([{ path: relativePath, isDir }]);
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [isMobile]);

  const handleAtMentions = useCallback((relativePaths: string[]) => {
    if (relativePaths.length) chatInputRef.current?.addReferences(relativePaths.map((path) => ({ path, isDir: false })));
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [isMobile]);

  const handleFileLineMention = useCallback((relativePath: string, startLine: number, endLine: number) => {
    chatInputRef.current?.insertText(buildFileLineMentionText(relativePath, startLine, endLine));
    if (isMobile) { setRightPanelOpen(false); setSidebarOpen(false); }
  }, [isMobile]);

  const initialSessionId = initialNavigation.sessionId;
  const [activeCwd, setActiveCwd] = useState<string | null>(null);
  const launcherCwd = selectedSession?.cwd ?? newSessionCwd ?? activeCwd;
  const workspaceIdentity = guest ? null : authenticatedUser?.workspaceKey ?? null;
  const rightPanelHistoryKey = recentsKey(launcherCwd, guest ? "guest" : workspaceIdentity);
  const rememberConversationPage = useCallback((page: RecentPage) => {
    rememberPage(rightPanelHistoryKey, page);
  }, [rightPanelHistoryKey]);
  const desktopBrowser = isDesktopBrowserHost();
  const streamedBrowser = useWorkspaceBrowser(desktopBrowser ? null : workspaceIdentity, rightPanelSupported && rightPanelOpen, rightPanelHistoryKey);
  const nativeWorkspaceBrowser = useWorkspaceNativeBrowser();
  const { tabs: webTabs, open: openWebTab, close: closeWebTab } = desktopBrowser ? nativeWorkspaceBrowser : streamedBrowser;
  const { pageVisited: updateNativeTab } = nativeWorkspaceBrowser;
  const rememberNativeWorkspacePage = useCallback((page: RecentPage, spec: NativeBrowserSpec) => {
    updateNativeTab(page, spec);
    rememberConversationPage(page);
  }, [updateNativeTab, rememberConversationPage]);
  const activeProjectRootRef = useRef<string | null>(null);
  // Suppresses sessionKey bump in handleCwdChange during the initial URL restore
  const suppressCwdBumpRef = useRef(false);
  // Guards the async workspace restore so a slow response from an earlier
  // switch cannot resurrect a session into a project the user already left.
  const workspaceRestoreTokenRef = useRef(0);

  const invalidateWorkspaceRestore = useCallback(() => {
    workspaceRestoreTokenRef.current += 1;
  }, []);

  // Persist every active-session transition, including new and forked sessions
  // that bypass the sidebar selection handler. Transient sessions do not yet
  // carry projectRoot, so use the active project identity until hydration.
  useEffect(() => {
    if (!selectedSession) return;
    const projectKey = selectedSession.projectRoot
      ?? activeProjectRootRef.current
      ?? selectedSession.cwd;
    if (selectedSession.archivedAt) {
      if (getLastOpenSession(projectKey) === selectedSession.id) clearLastOpen(projectKey);
      return;
    }
    setLastOpenSession(projectKey, selectedSession.id);
  }, [selectedSession]);

  useEffect(() => {
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd) return;

    const controller = new AbortController();
    setInitialCwdStatus("validating");
    setInitialCwdError(null);

    void fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: requestedCwd }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }

        // The sidebar will notify us when it adopts this cwd. Avoid remounting
        // the just-created empty chat during that initial synchronization.
        suppressCwdBumpRef.current = true;
        const draftId = `initial:${requestedCwd}`;
        setNewSessionDraftId(draftId);
        activeNewSessionDraftKeyRef.current = `new:${draftId}:${data.cwd}`;
        setNewSessionCwd(data.cwd);
        setInitialCwdStatus("ready");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setInitialCwdError(error instanceof Error ? error.message : String(error));
        setInitialCwdStatus("error");
      });

    return () => controller.abort();
  }, [initialNavigation]);

  // Restore the workspace's last open session after switching to it. Called
  // from handleCwdChange once the outgoing context has been reset. The session
  // is looked up against the live list so a deleted or drifted session falls
  // back to the default welcome page instead of erroring.
  const restoreWorkspaceContext = useCallback((projectKey: string) => {
    const token = ++workspaceRestoreTokenRef.current;
    const lastOpenSessionId = getLastOpenSession(projectKey);
    if (!lastOpenSessionId) return;
    void fetch("/api/sessions")
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: SessionInfo[] }>) : null))
      .then((d) => {
        if (token !== workspaceRestoreTokenRef.current) return; // stale switch
        const s = d?.sessions.find((x) => x.id === lastOpenSessionId);
        if (!s || s.archivedAt) {
          // The list loaded but the remembered session is gone — forget it.
          // When the list itself failed (d === null) keep the memory so a
          // later switch retries the restore.
          if (d) clearLastOpen(projectKey);
          return;
        }
        if ((s.projectRoot ?? s.cwd) !== projectKey) {
          // Defensive: the remembered session drifted out of this workspace.
          clearLastOpen(projectKey);
          return;
        }
        // Selecting the session must remount the chat with the session
        // present: useAgentSession loads content in a mount-only effect, so
        // the null-session welcome mount from the switch would never load
        // the restored session's messages.
        setSessionContentLoading(true);
        setSelectedSession(s);
        setSessionKey((k) => k + 1);
        if (new URLSearchParams(window.location.search).get("session") !== s.id) {
          replaceSessionUrl(s.id);
        }
      })
      .catch(() => {
        // Network hiccup: keep the remembered session for a later retry.
      });
  }, []);

  const handleCwdChange = useCallback((cwd: string | null, projectRoot?: string | null) => {
    invalidateWorkspaceRestore();
    const currentFreshCwd = newSessionCwd ?? activeCwd;
    setActiveCwd(cwd);
    // Skip if cwd is null (initial mount).
    if (!cwd) return;
    const newProject = projectRoot ?? cwd;
    const currentProject = activeProjectRootRef.current
      ?? (selectedSession ? (selectedSession.projectRoot ?? selectedSession.cwd) : null);
    activeProjectRootRef.current = newProject;

    // Keep the project identity in sync during the initial URL restore without
    // remounting the just-created or restored chat.
    if (suppressCwdBumpRef.current) {
      suppressCwdBumpRef.current = false;
      return;
    }
    // Sidebar project-root hydration must not replace a fresh composer whose
    // actual cwd is unchanged, losing its automation modification intent.
    if (selectedSession === null && currentFreshCwd === cwd) return;
    // Existing sessions stay open when the worktree selector moves within the
    // same project. A fresh composer must remount when its effective cwd moves,
    // otherwise its already-created runtime would keep sending to the old cwd.
    if (
      currentProject === newProject
      && (selectedSession !== null || currentFreshCwd === cwd)
    ) {
      return;
    }
    // Close any session that belongs to a different project — it no longer
    // matches the selected project directory.
    const draftId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const previousDraftKey = activeNewSessionDraftKeyRef.current;
    setAutomationLaunch(current => current?.draftKey === previousDraftKey ? { ...current, draftKey: `new:${draftId}:${cwd}` } : current);
    setNewSessionDraftId(draftId);
    activeNewSessionDraftKeyRef.current = `new:${draftId}:${cwd}`;
    setSelectedSession(null);
    setNewSessionCwd(cwd);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setSystemPrompt(null);
    setSystemPromptLoading(false);
    setActiveTopPanel(null);
    if (currentProject !== newProject) {
      // File tabs are keyed by absolute path, so tabs opened in the previous
      // project must not linger. Same-project worktree switches keep them.
      setFileTabs([]);
      setActiveFileTabId(null);
      setRightPanelOpen(false);
      // Restore the workspace we switched to: its last open session, or keep
      // the default welcome page when none is remembered.
      restoreWorkspaceContext(newProject);
    }
    replaceSessionUrl(null);
  }, [activeCwd, invalidateWorkspaceRestore, newSessionCwd, selectedSession, restoreWorkspaceContext]);

  const handleSelectSession = useCallback((session: SessionInfo, isRestore = false) => {
    invalidateWorkspaceRestore();
    if (!isRestore) setMainView("chat");
    activeNewSessionDraftKeyRef.current = null;
    // Re-clicking the already-open session must not remount the chat and
    // re-run the full load/positioning cycle. Only skip when the effective
    // cwd context already matches — otherwise a pending cwd move still needs
    // the full re-select flow.
    if (!isRestore && selectedSession) {
      const sameProject =
        (selectedSession.projectRoot ?? selectedSession.cwd) ===
        (session.projectRoot ?? session.cwd);
      if (selectedSession.id === session.id && sameProject) {
        if (isMobile) setSidebarOpen(false);
        return;
      }
    }
    setNewSessionCwd(null);
    setSessionContentLoading(true);
    setSelectedSession(session);
    setSessionKey((k) => k + 1);
    setSystemPrompt(null);
    setSystemPromptLoading(false);
    // On mobile, collapse the overlay drawer so the chat is revealed after pick.
    if (isMobile && !isRestore) setSidebarOpen(false);
    if (isRestore) {
      // Suppress the redundant sessionKey bump that would come from the
      // onCwdChange effect firing after setSelectedCwd in the sidebar
      suppressCwdBumpRef.current = true;
    }
    // Initial URL restoration already has the right address. Other selections
    // only synchronize client state; they must not navigate the server page.
    if (!isRestore) {
      replaceSessionUrl(session.id);
    }
  }, [invalidateWorkspaceRestore, isMobile, selectedSession]);

  const handleOpenSubagentChat = useCallback((id: string) => {
    setSubagentsVisited(true);
    setSubagentOpenRequest({ id });
    setMainView("subagents");
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen(false);
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const id = mainView === "subagents" ? selectedSubagentId : null;
    if (url.searchParams.get("subagent") === id) return;
    if (id) url.searchParams.set("subagent", id);
    else url.searchParams.delete("subagent");
    window.history.replaceState(null, "", url);
  }, [mainView, selectedSubagentId]);

  const handleSubagentSessionsChanged = useCallback(() => setRefreshKey(key => key + 1), []);

  const handleNewSession = useCallback((sessionId: string, cwd: string, automationRequest?: Omit<AutomationLaunchRequest, "draftKey">) => {
    invalidateWorkspaceRestore();
    setMainView("chat");
    const draftKey = `new:${sessionId}:${cwd}`;
    setAutomationLaunch(automationRequest ? { ...automationRequest, draftKey } : null);
    setActiveCwd(cwd);
    activeNewSessionDraftKeyRef.current = draftKey;
    setNewSessionDraftId(sessionId);
    setSessionContentLoading(false);
    setSelectedSession(null);
    setNewSessionCwd(cwd);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setSystemPrompt(null);
    setSystemPromptLoading(false);
    setActiveTopPanel(null);
    if (isMobile) setSidebarOpen(false);
    replaceSessionUrl(null);
  }, [invalidateWorkspaceRestore, isMobile]);

  // Client-built transient SessionInfo (new session / fork) lacks the
  // server-computed projectRoot, which the same-project check in
  // handleCwdChange relies on. Hydrate it from the session list so switching
  // worktrees right after creating a session doesn't close the chat.
  const hydrateSelectedSession = useCallback((sessionId: string) => {
    void fetch("/api/sessions", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: SessionInfo[] }>) : null))
      .then((d) => {
        const full = d?.sessions.find((s) => s.id === sessionId);
        if (!full) return;
        setSelectedSession((prev) => (
          prev?.id === sessionId
            ? {
              ...prev,
              ...full,
              transient: full.transient ?? false,
              name: full.name ?? prev.name,
              firstMessage: full.firstMessage === "(no messages)" && prev.messageCount > 0
                ? prev.firstMessage : full.firstMessage,
            }
            : prev
        ));
      })
      .catch(() => {});
  }, []);

  const handleNewSessionFirstMessage = useCallback((sourceDraftKey: string, message: string | null) => {
    if (activeNewSessionDraftKeyRef.current !== sourceDraftKey) return;
    setPendingSessionTitle(message === null ? null : { draftKey: sourceDraftKey, firstMessage: message });
  }, []);

  const closeTopPanel = useCallback(() => setActiveTopPanel(null), []);
  const handleSessionTitle = useCallback((sessionId: string, title: string) => {
    setRefreshKey((key) => key + 1);
    if (activeSessionIdRef.current !== sessionId) return;
    setSelectedSession((current) => current?.id === sessionId ? { ...current, name: title } : current);
    setSessionStats((current) => current?.sessionId === sessionId ? { ...current, sessionName: title } : current);
  }, []);
  const { autoNameStatus, handleAutoName } = useSessionAutoName(selectedSession?.id, closeTopPanel, handleSessionTitle);

  const handleSessionCreated = useCallback((session: SessionInfo, sourceDraftKey: string, generateTitle?: boolean) => {
    setRefreshKey((k) => k + 1);
    if (generateTitle) void handleAutoName(session.id, { initial: true });
    if (activeNewSessionDraftKeyRef.current !== sourceDraftKey) return;
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setPendingSessionTitle(null);
    setNewSessionCwd(null);
    setSessionContentLoading(false);
    setSelectedSession(session);
    hydrateSelectedSession(session.id);
    replaceHistoryEntryRef.current = true;
    replaceSessionUrl(session.id);
  }, [invalidateWorkspaceRestore, hydrateSelectedSession, handleAutoName]);

  const deliverSessionNotification = useCallback(({
    targetSession,
    title,
    body,
    tag,
    dedicated,
  }: {
    targetSession: SessionInfo | null;
    title: string;
    body: string;
    tag?: string;
    dedicated?: boolean;
  }) => {
    if (!("Notification" in window)) return;

    const fire = () => {
      const botId = dedicated ? targetSession?.subagent?.id : undefined;
      const sessionUrl = botId ? `/?subagent=${encodeURIComponent(botId)}` : targetSession ? `/?session=${encodeURIComponent(targetSession.id)}` : "/";
      void showBrowserNotification({
        title,
        body,
        sessionUrl,
        tag,
        onClick: () => {
          window.focus();
          if (botId) handleOpenSubagentChat(botId);
          else if (targetSession) handleSelectSession(targetSession);
        },
      });
    };

    if (Notification.permission === "granted") {
      fire();
    } else if (Notification.permission === "default") {
      void Notification.requestPermission().then((p) => { if (p === "granted") fire(); });
    }
  }, [handleOpenSubagentChat, handleSelectSession]);

  const handleAgentEnd = useCallback(() => {
    setRefreshKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);
    if (selectedSession) hydrateSelectedSession(selectedSession.id);

    if (!shouldShowBrowserNotification()) return;
    if ("__TAURI_INTERNALS__" in window) return;
    const targetSession = selectedSession;
    deliverSessionNotification({
      targetSession,
      title: targetSession?.name ?? translate("i18n.sessionComplete"),
      body: translate("i18n.taskFinished"),
    });
  }, [deliverSessionNotification, hydrateSelectedSession, selectedSession, translate]);

  const handleAttentionNeeded = useCallback((request: BlockingExtensionUiRequest, subagentSession?: SessionInfo | null) => {
    if (!shouldShowBrowserNotification()) return;
    if (!claimExtensionAttentionNotification(request, notifiedAttentionRequestIdsRef.current)) return;

    deliverSessionNotification({
      targetSession: subagentSession === undefined ? selectedSession : subagentSession,
      dedicated: subagentSession !== undefined,
      title: translate("i18n.attentionNeeded"),
      body: request.method === "custom"
        ? translate("i18n.extensionInputNeeded")
        : request.title,
      tag: `pi-extension-ui:${request.id}`,
    });
  }, [deliverSessionNotification, selectedSession, translate]);

  const archiveChanges = useRef(new Set<string>());
  const handleSetSessionArchived = useCallback(async function setSessionArchived(id: string, archived: boolean): Promise<boolean> {
    if (archiveChanges.current.has(id)) return false;
    archiveChanges.current.add(id);
    try {
      const archive = await changeSessionArchive(id, archived);
      setSubagentSessionRevision(current => current + 1);
      setSelectedSession((current) => current?.id === id ? { ...current, archivedAt: archive?.archivedAt } : current);
      if (!archived && activeSessionIdRef.current === id) setSessionKey((key) => key + 1);
      setRefreshKey((key) => key + 1);
      const notificationId = notify({
        type: "success",
        message: translate(archived ? "archive.done" : "archive.restored"),
        action: archived ? { label: translate("archive.undo"), onClick: () => {
          void setSessionArchived(id, false).then((ok) => { if (ok) dismiss(notificationId); });
        } } : undefined,
      });
      return true;
    } catch (error) {
      notify({ type: "error", message: translate(error instanceof Error && error.message === "session_running" ? "archive.running" : "archive.failed") });
      return false;
    } finally {
      archiveChanges.current.delete(id);
    }
  }, [translate]);

  useGlobalKeyboardShortcuts({
    abortEnabled: !settingsOpen && (mainView === "chat" || mainView === "subagents"),
    onNewSession: (cwd: string) => { setSettingsOpen(false); handleNewSession(`kb-${Date.now()}`, cwd); },
    activeCwd,
    onArchiveSession: !settingsOpen && mainView === "chat" && selectedSession && !selectedSession.transient
      && !selectedSession.archivedAt && !runningSessionIds.has(selectedSession.id)
      ? () => { void handleSetSessionArchived(selectedSession.id, true); }
      : undefined,
  });

  const handleExplorerRefresh = useCallback(() => {
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  const handleSessionForked = useCallback((newSessionId: string) => {
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setRefreshKey((k) => k + 1);
    setSessionKey((k) => k + 1);
    setNewSessionCwd(null);
    setSessionContentLoading(true);
    setSelectedSession((prev) => ({
      ...(prev ?? { path: "", cwd: "", created: "", modified: "", messageCount: 0, firstMessage: "" }),
      id: newSessionId,
      transient: false,
    }));
    hydrateSelectedSession(newSessionId);
    replaceSessionUrl(newSessionId);
  }, [invalidateWorkspaceRestore, hydrateSelectedSession]);

  const handleSessionDeleted = useCallback((sessionId: string, options?: { preserveView?: boolean }) => {
    navigationHistoryRef.current.remove((location) => location.session?.id === sessionId);
    invalidateWorkspaceRestore();
    if (!options?.preserveView) setMainView("chat");
    setRefreshKey((k) => k + 1);
    setSubagentSessionRevision(current => current + 1);
    if (selectedSession?.id === sessionId) {
      const cwd = selectedSession.cwd;
      const draftId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      setNewSessionDraftId(draftId);
      setSessionContentLoading(false);
      activeNewSessionDraftKeyRef.current = cwd ? `new:${draftId}:${cwd}` : null;
      setSelectedSession(null);
      setNewSessionCwd(cwd ?? null);
      setSessionKey((k) => k + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setSystemPrompt(null);
      setSystemPromptLoading(false);
      setActiveTopPanel(null);
      replaceSessionUrl(null);
    }
  }, [invalidateWorkspaceRestore, selectedSession]);

  const showFileTab = useCallback((tabId: string) => {
    setActiveFileTabId(tabId);
    setRightPanelMode("files");
    setRightPanelOpen(true);
    if (homeNativeBrowser) setAutomationBrowserOpen(false);
    // On mobile the file panel is full-screen; close the drawer so it shows.
    if (isMobile) setSidebarOpen(false);
  }, [homeNativeBrowser, isMobile]);

  const handleOpenFile = useCallback((
    filePath: string,
    fileName: string,
    options?: { sourceSessionId?: string | null; modeHint?: "diff"; gitDiffMode?: GitDiffMode },
  ) => {
    const sourceSessionId = options?.sourceSessionId;
    const modeHint = options?.modeHint;
    const tabId = `file:${filePath}`;
    setFileTabs((prev) => openFileTab(prev, {
      fileName,
      filePath,
      modeHint,
      gitDiffMode: options?.gitDiffMode,
      sourceSessionId,
      tabId,
    }));
    rememberFile(rightPanelHistoryKey, { path: filePath, label: fileName });
    showFileTab(tabId);
  }, [rightPanelHistoryKey, showFileTab]);

  const handleOpenWorkspaceFile = useCallback((path: string, label: string) => {
    setNewTabOpen(false);
    handleOpenFile(path, label, { sourceSessionId: activeChatSessionId });
  }, [activeChatSessionId, handleOpenFile]);

  const handleOpenWorkspacePage = useCallback(async (url: string) => {
    if (guest && !desktopBrowser) {
      window.open(url, "_blank", "noopener,noreferrer");
      const page = recentPage(url);
      if (page) rememberPage(rightPanelHistoryKey, page);
      return;
    }
    const revision = ++webOpenRevision.current;
    const id = await openWebTab(url);
    if (!id) throw new Error(translate("rightPanel.webError"));
    if (webOpenRevision.current !== revision) return;
    setActiveFileTabId((active) => active === null || active === NEW_RIGHT_PANEL_TAB_ID ? `web:${id}` : active);
    setNewTabOpen(false);
  }, [desktopBrowser, guest, openWebTab, rightPanelHistoryKey, translate]);

  const handlePreviewRecording = useCallback((recording: RecordingFileRef) => {
    const id = `recording:${recording.sessionId}:${recording.recordingId}`;
    const label = recordingFileName(recording.recordingId);
    setFileTabs((tabs) => tabs.some(tab => tab.id === id) ? tabs : [...tabs, { id, label, recording }]);
    showFileTab(id);
  }, [showFileTab]);

  useEffect(() => {
    if (!extensionPanelOpen || (mainView !== "extensions" && mainView !== "automation")) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || document.getElementById("extension-panel")?.contains(target) || target.closest('[data-resize-handle="extension-panel"], [data-app-navigation], #session-sidebar, [data-extension-details-portal], [role="dialog"], [role="alertdialog"]')) return;
      setExtensionPanelOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [extensionPanelOpen, mainView]);

  const handleOpenExtensionDetails = useCallback((item: OrganizationExtensionDetailItem, onFavoriteChange: (id: string, isFavorite: boolean) => void) => {
    const cwd = selectedSession?.cwd ?? newSessionCwd ?? activeCwd;
    if (!cwd) return;
    setExtensionDetails({ cwd, item, onFavoriteChange });
    setExtensionPanelOpen(true);
    if (isMobile) setSidebarOpen(false);
  }, [activeCwd, isMobile, newSessionCwd, selectedSession?.cwd]);

  const handlePlanStateChange = useCallback((plan: EurekaPlanState, controls: PlanReviewControls) => {
    // Keep a manually opened historical plan visible while the latest plan
    // continues to receive progress updates in the background.
    if (plan.phase === "idle") {
      setPlanReview(null);
      setRightPanelMode((mode) => mode === "plan" ? "files" : mode);
      return;
    }
    setPlanReview((current) => {
      if (current && (current.plan.activePlanId !== plan.activePlanId || current.plan.sourceEntryId !== plan.sourceEntryId)) {
        return current;
      }
      if (current?.plan === plan && current.controls === controls && !current.readOnly) return current;
      return { plan, controls, readOnly: false };
    });
  }, []);

  const handleOpenPlanReview = useCallback((plan: EurekaPlanState, controls: PlanReviewControls, readOnly = false) => {
    setPlanReview({ plan, controls, readOnly });
    setRightPanelMode("plan");
    setRightPanelOpen(true);
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);

  const handleExtensionFavoriteChange = useCallback((id: string, isFavorite: boolean) => {
    if (!extensionDetails) return;
    extensionDetails.onFavoriteChange(id, isFavorite);
    if (extensionDetails.item.id === id) setExtensionDetails({ ...extensionDetails, item: { ...extensionDetails.item, isFavorite } });
  }, [extensionDetails]);

  const handleOpenLinkedFile = useCallback((filePath: string) => {
    handleOpenFile(filePath, getFileName(filePath), { sourceSessionId: activeChatSessionId });
  }, [activeChatSessionId, handleOpenFile]);

  const handleOpenTurnChanges = useCallback((request: TurnChangesRequest) => {
    setTurnChanges((previous) => ({
      ...request,
      sessionId: request.sessionId ?? activeChatSessionId ?? undefined,
      cwd: request.cwd ?? selectedSession?.cwd ?? newSessionCwd ?? undefined,
      revision: (previous?.revision ?? 0) + 1,
    }));
    setRightPanelMode("changes");
    setRightPanelOpen(true);
    if (homeNativeBrowser) setAutomationBrowserOpen(false);
    if (isMobile) {
      setSidebarOpen(false);
      setActiveTopPanel(null);
      setMobileToolbarMoreOpen(false);
    }
  }, [activeChatSessionId, homeNativeBrowser, selectedSession?.cwd, newSessionCwd, isMobile]);

  const handleOpenComposerReference = useCallback((reference: ChatDraftReference) => {
    if (reference.isDir) {
      setRevealDirectoryPath(reference.path);
      if (isMobile) setSidebarOpen(true);
      return;
    }
    const cwd = selectedSession?.cwd ?? newSessionCwd;
    if (!cwd) return;
    const absolute = /^(?:[a-zA-Z]:[\\/]|\/|\\\\)/.test(reference.path);
    handleOpenLinkedFile(absolute ? reference.path : `${cwd.replace(/[\\/]$/, "")}/${reference.path}`);
  }, [handleOpenLinkedFile, isMobile, newSessionCwd, selectedSession?.cwd]);

  const handleCloseFileTab = useCallback((tabId: string) => {
    setFileTabs((prev) => prev.filter((tab) => tab.id !== tabId));
    setActiveFileTabId((cur) => {
      if (cur !== tabId) return cur;
      const remaining = fileTabs.filter((t) => t.id !== tabId);
      return remaining.length > 0 ? remaining[remaining.length - 1].id : null;
    });
  }, [fileTabs]);

  const handleViewFullHistory = useCallback(() => {
    if (!selectedSession) return;
    window.open(
      `/api/sessions/${encodeURIComponent(selectedSession.id)}/export?inline=1`,
      "_blank",
      "noopener,noreferrer",
    );
  }, [selectedSession]);

  // Show chat area if a session is selected, or if we have a cwd to start a new session in
  const effectiveNewSessionCwd = newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
  const newSessionDraftKey = selectedSession === null && effectiveNewSessionCwd
    ? `new:${newSessionDraftId}:${effectiveNewSessionCwd}`
    : null;
  const browserSessionId = activeChatSessionId ?? "";
  useEffect(() => {
    setRightPanelMode((mode) => mode === "browser" ? "files" : mode);
  }, [browserSessionId]);
  useEffect(() => {
    if (guest || !browserSessionId) return;
    let lastOpened = 0;
    let lastVisit: (RecentPage & { tabId: string }) | undefined;
    const source = new EventSource(`/api/browser/events?sessionId=${encodeURIComponent(browserSessionId)}&frames=0`);
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as BrowserEvent;
      if (event.type !== "state") return;
      const revision = event.state.openRevision ?? 0;
      if (!event.state.tabs.length && lastOpened) {
        setRightPanelMode((mode) => mode === "browser" ? "files" : mode);
      }
      if (event.state.tabs.length && revision > lastOpened) {
        lastOpened = revision;
        setRightPanelMode("browser"); setRightPanelOpen(true);
      }
      const tab = event.state.tabs.find((item) => item.id === event.state.activeTabId);
      const page = recentBrowserPage(tab);
      if (!tab || !page || (lastVisit?.tabId === tab.id && lastVisit.url === page.url && lastVisit.title === page.title)) return;
      lastVisit = { ...page, tabId: tab.id };
      rememberConversationPage(page);
    };
    return () => source.close();
  }, [browserSessionId, guest, rememberConversationPage]);
  useLayoutEffect(() => {
    activeNewSessionDraftKeyRef.current = newSessionDraftKey;
    setPendingSessionTitle((pending) => pending?.draftKey === newSessionDraftKey ? pending : null);
  }, [newSessionDraftKey]);
  useEffect(() => {
    if (!automationLaunch) return;
    const { draftKey, ...request } = automationLaunch;
    try { sessionStorage.setItem(`eureka:automation-request:${draftKey}`, JSON.stringify(request)); } catch {}
  }, [automationLaunch]);
  const showChat = selectedSession !== null || effectiveNewSessionCwd !== null;
  const titleSource = selectedSession ?? (pendingSessionTitle?.draftKey === newSessionDraftKey ? pendingSessionTitle : null);
  const sessionTitle = titleSource ? getSessionDisplayTitle(titleSource, translate("sidebar.new")) : null;
  const projectTrustCwd = selectedSession?.cwd ?? effectiveNewSessionCwd;
  useEffect(() => {
    if (!restoreKnowledge || !projectTrustCwd) return;
    setExtensionsVisited(true);
    setMainView("extensions");
    setRestoreKnowledge(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("panel");
    window.history.replaceState(window.history.state, "", url);
  }, [restoreKnowledge, projectTrustCwd]);
  const projectTrust = projectTrustResult?.cwd === projectTrustCwd ? projectTrustResult.status : null;
  const projectRestricted = projectTrust?.requiresTrust === true && !projectTrust.trusted;
  const projectTrustDialogOpen = projectTrustCwd !== null && projectTrustDialogCwd === projectTrustCwd;
  const openProjectTrustDialog = useCallback(() => {
    setProjectTrustError(null);
    setProjectTrustDialogCwd(projectTrustCwd);
  }, [projectTrustCwd]);

  const showProjectTrustWarning = mainView === "chat" && showChat && projectRestricted;
  const restrictedModeLabel = translate("trust.resourcesNotLoaded");
  useLayoutEffect(() => {
    if (!showProjectTrustWarning) return;
    const id = notify({
      type: "warning",
      message: restrictedModeLabel,
      action: { label: restrictedModeLabel, onClick: openProjectTrustDialog },
    });
    return () => dismiss(id);
  }, [showProjectTrustWarning, restrictedModeLabel, openProjectTrustDialog]);

  useEffect(() => {
    let alive = true;
    const create = async (event: Event) => {
      if (authenticatedUserLoading) return;
      try {
        // Do not place a fresh homepage task in an archived creation workspace.
        // The path only selects a suitable cwd; read-only status uses session metadata.
        let cwd = [projectTrustCwd, activeCwd].find(candidate => candidate && !/[\\/]eureka-automation-drafts[\\/]creation-workspace(?:[\\/]|$)/i.test(candidate));
        if (!cwd) { const response = await fetch("/api/default-cwd", { method: "POST" }), data = await response.json(); if (!response.ok || typeof data.cwd !== "string") throw new Error(); cwd = data.cwd; }
        if (typeof cwd !== "string" || !cwd.trim()) throw new Error("项目路径无效");
        if (!alive) return;
        const id = crypto.randomUUID(), detail = (event as CustomEvent<Omit<AutomationLaunchRequest, "draftKey">>).detail;
        const request = detail?.baseApp ? { baseApp: detail.baseApp, displayName: detail.displayName, ownerKey: detail.ownerKey, runtimeId: detail.runtimeId } : {};
        // React carries the intent across navigation; storage is only a refresh
        // fallback and cannot prevent an explicitly requested modification.
        try { sessionStorage.setItem(`eureka:automation-request:new:${id}:${cwd}`, JSON.stringify(request)); } catch {}
        handleNewSession(id, cwd, request);
      } catch { notify({ type: "error", message: translate("automationUi.createEntryFailed") }); }
    };
    const listener = (event: Event) => { void create(event); };
    window.addEventListener("eureka:create-automation", listener);
    return () => { alive = false; window.removeEventListener("eureka:create-automation", listener); };
  }, [guest, authenticatedUserLoading, projectTrustCwd, activeCwd, handleNewSession, translate]);

  // Navigation only changes visibility. In particular, keep ChatWindow's key,
  // draft owner and SSE subscription unchanged while browsing extensions.
  const handleNavigate = useCallback((view: AppView) => {
    if (view === "extensions" && !projectTrustCwd) return;
    if (view === "extensions") setExtensionsVisited(true);
    if (view === "automation") setAutomationVisited(true);
    if (view === "subagents" && !subagentsVisited) {
      // The welcome page has no session or project to seed the history effect.
      if (!selectedSession && !effectiveNewSessionCwd) {
        navigationHistoryRef.current.record({
          session: null, cwd: null, draftId: newSessionDraftId, view: mainView,
          settings: settingsOpen ? settingsSection : null,
        });
      }
      setSubagentsVisited(true);
    }
    setActiveTopPanel(null);
    setMobileToolbarMoreOpen(false);
    setMainView(view);
    if (isMobile) setSidebarOpen(false);
  }, [effectiveNewSessionCwd, isMobile, mainView, newSessionDraftId, projectTrustCwd, selectedSession, settingsOpen, settingsSection, subagentsVisited]);
  const openingExtensions = useRef(false);
  const openExtensionEntry = async (entry?: { kind: "createKnowledge"; account: string } | { kind: "subscribeKnowledge" }) => {
    if (openingExtensions.current || guest) return;
    openingExtensions.current = true;
    try {
      if (!projectTrustCwd) {
        const response = await fetch("/api/default-cwd", { method: "POST" }), data = await response.json();
        if (!response.ok || typeof data.cwd !== "string" || !data.cwd.trim()) throw new Error(translate("automationUi.marketEntryProjectFailed"));
        handleCwdChange(data.cwd);
      }
      if (entry?.kind === "createKnowledge") {
        setCreateKnowledgeFor(entry.account);
      } else if (entry?.kind === "subscribeKnowledge") {
        setCreateKnowledgeFor(undefined);
        setOrganizationKnowledgeRequest(value => value + 1);
      } else {
        setCreateKnowledgeFor(undefined);
        setOrganizationPluginsRequest(value => value + 1);
      }
      setExtensionsVisited(true);
      setActiveTopPanel(null); setMobileToolbarMoreOpen(false); setMainView("extensions");
      if (isMobile) setSidebarOpen(false);
    } catch (error) {
      notify({ type: "error", message: entry ? translate("subagents.openKnowledgeFailed")
        : error instanceof Error ? error.message : translate("automationUi.marketEntryFailed") });
    } finally { openingExtensions.current = false; }
  };
  useEffect(()=>{const open=(event:Event)=>{const id=(event as CustomEvent<{id:string}>).detail?.id;if(!/^[a-f0-9-]{36}$/.test(id??""))return;sessionStorage.setItem("eureka:open-automation-app",id);handleNavigate("automation");};const saved=()=>{if(automationNativeBrowser?.applicationTaskId){setAutomationNativeBrowser(null);setAutomationBrowserOpen(false);}};window.addEventListener("eureka:open-automation-app",open);window.addEventListener("eureka:authoring-saved",saved);return()=>{window.removeEventListener("eureka:open-automation-app",open);window.removeEventListener("eureka:authoring-saved",saved);};},[handleNavigate,automationNativeBrowser]);

  useEffect(() => {
    setExtensionDetails(null);
    setAutomationDetails(null);
    setExtensionPanelOpen(false);
    if (!projectTrustCwd) setMainView((view) => view === "extensions" ? "chat" : view);
  }, [projectTrustCwd]);

  const visibleExtensionDetails = extensionDetails?.cwd === projectTrustCwd ? extensionDetails : null;
  const homeRightPanelVisible = mainView === "automation" || homeNativeBrowser ? automationBrowserOpen && Boolean(automationBrowserId) : rightPanelSupported ? rightPanelOpen : false;
  const hideVisibleRightPanel = () => mainView === "automation" || homeNativeBrowser ? setAutomationBrowserOpen(false) : setRightPanelOpen(false);
  const desktopBridgeOptions = isDesktopBrowserHost() ? {
    visible: chatNativeBrowser && homeNativeBrowser && automationBrowserOpen && !settingsOpen && !projectTrustDialogOpen,
    ready: chatNativeBrowser && automationTaskState.phase === "manual",
    opened: chatNativeBrowser && (automationTaskState.phase === "loading" || automationTaskState.phase === "manual"),
    error: chatNativeBrowser && automationTaskState.phase === "error" ? automationTaskState.message : undefined,
    readyBrowserId: chatNativeBrowser ? automationNativeBrowser?.sessionId : undefined,
    openBrowser: (spec: NativeBrowserSpec, sessionId: string) => {
      const reuse = sameNativeBrowser(automationNativeBrowserRef.current, spec);
      if (reuse && ["stopped", "error"].includes(automationTaskState.phase)) automationBrowserControls.current?.restart();
      if (!reuse) setAutomationTaskState({ phase: "opening" });
      setAuthoringSessionId(sessionId);
      setAutomationBrowserId(spec.sessionId);
      setAutomationNativeBrowser(spec);
      setAutomationBrowserOpen(true);
    },
    closeBrowser: (spec: NativeBrowserSpec) => {
      if (!sameNativeBrowser(automationNativeBrowserRef.current, spec)) return;
      setAutomationNativeBrowser(null);
      setAutomationBrowserId(null);
      setAutomationBrowserOpen(false);
    },
  } : undefined;
  const extensionPanelVisible = extensionPanelOpen && !authenticatedUserLoading && (mainView === "extensions" && !guest && visibleExtensionDetails !== null || mainView === "automation" && automationDetails !== null);
  useEffect(() => { if (mainView !== "automation" && automationDetails) { setAutomationDetails(null); setExtensionPanelOpen(false); } }, [mainView, automationDetails]);

  useEffect(() => {
    publishDesktopMenuContext({ ready: true, cwd: projectTrustCwd ?? activeCwd, authenticated: !guest && !authenticatedUserLoading && authenticatedUser !== null, projects: desktopRecentProjects });
  }, [projectTrustCwd, activeCwd, guest, authenticatedUserLoading, authenticatedUser, desktopRecentProjects]);

  useEffect(() => () => publishDesktopMenuContext(EMPTY_DESKTOP_MENU_CONTEXT), []);

  useDesktopTaskNotifications();
  useDesktopTray({
    sessions: desktopRecentSessions,
    canCreate: Boolean(projectTrustCwd ?? activeCwd),
    onSelectSession: (session) => {
      setSettingsOpen(false);
      handleSelectSession(session);
    },
  });

  useEffect(() => {
    const onCommand = (event: Event) => {
      const request = (event as CustomEvent<DesktopMenuRequest>).detail;
      switch (request?.command) {
        case "new-task": {
          const cwd = projectTrustCwd ?? activeCwd;
          if (!cwd) return;
          setSettingsOpen(false);
          handleNewSession(crypto.randomUUID(), cwd);
          break;
        }
        case "settings": setSettingsSection("system"); setSettingsOpen(true); break;
        case "toggle-sidebar": setSettingsOpen(false); setSidebarOpen((open) => !open); break;
        case "toggle-files":
          setSettingsOpen(false);
          setMainView("chat");
          setRightPanelMode("files");
          setRightPanelOpen((open) => rightPanelMode !== "files" || !open);
          break;
        case "select-project":
          if (request.path && desktopRecentProjects.includes(request.path)) {
            setSettingsOpen(false);
            setMainView("chat");
          }
          break;
      }
    };
    window.addEventListener(DESKTOP_MENU_COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(DESKTOP_MENU_COMMAND_EVENT, onCommand);
  }, [activeCwd, desktopRecentProjects, handleNewSession, projectTrustCwd, rightPanelMode]);

  useEffect(() => {
    // Wait for the sidebar's initial URL restore instead of recording a loading page.
    if (!showChat && !settingsOpen && !subagentsVisited) return;
    if (initialSessionId && !selectedSession && newSessionDraftId === "initial") return;
    const location: AppHistoryLocation = {
      session: selectedSession,
      cwd: effectiveNewSessionCwd,
      draftId: newSessionDraftId,
      view: mainView,
      settings: settingsOpen ? settingsSection : null,
    };
    if (restoringHistoryKeyRef.current && restoringHistoryKeyRef.current !== appHistoryKey(location)) return;
    const history = navigationHistoryRef.current;
    if (restoringHistoryKeyRef.current || replaceHistoryEntryRef.current) history.replace(location);
    else history.record(location);
    restoringHistoryKeyRef.current = null;
    replaceHistoryEntryRef.current = false;
    window.dispatchEvent(new CustomEvent(NAVIGATION_STATE_EVENT, { detail: history.availability }));
  }, [selectedSession, effectiveNewSessionCwd, newSessionDraftId, mainView, settingsOpen, settingsSection, showChat, initialSessionId, subagentsVisited]);

  useEffect(() => {
    const navigate = (direction: -1 | 1) => {
      const history = navigationHistoryRef.current;
      const location = history.move(direction);
      if (!location) return false;
      restoringHistoryKeyRef.current = appHistoryKey(location);
      if (location.session && location.session.id !== selectedSession?.id) {
        handleSelectSession(location.session, true);
        replaceSessionUrl(location.session.id);
      } else if (!location.session && (selectedSession || location.draftId !== newSessionDraftId || location.cwd !== effectiveNewSessionCwd)) {
        handleNewSession(location.draftId, location.cwd ?? "");
      }
      setMainView(location.view);
      if (location.view === "extensions") setExtensionsVisited(true);
      if (location.view === "automation") setAutomationVisited(true);
      if (location.view === "subagents") setSubagentsVisited(true);
      setSettingsOpen(location.settings !== null);
      if (location.settings) setSettingsSection(location.settings);
      setActiveTopPanel(null);
      setMobileToolbarMoreOpen(false);
      window.dispatchEvent(new CustomEvent(NAVIGATION_STATE_EVENT, { detail: history.availability }));
      return true;
    };
    const onNavigate = (event: Event) => {
      const direction = (event as CustomEvent).detail;
      if (direction === -1 || direction === 1) navigate(direction);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (navigate(event.key === "ArrowLeft" ? -1 : 1)) event.preventDefault();
    };
    window.addEventListener(NAVIGATE_HISTORY_EVENT, onNavigate);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(NAVIGATE_HISTORY_EVENT, onNavigate);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [effectiveNewSessionCwd, handleNewSession, handleSelectSession, newSessionDraftId, selectedSession]);

  useEffect(() => () => {
    window.dispatchEvent(new CustomEvent(NAVIGATION_STATE_EVENT, { detail: { canGoBack: false, canGoForward: false } }));
  }, []);

  useEffect(() => {
    setProjectTrustResult(null);
    setProjectTrustDialogCwd(null);
    setProjectTrustBusy(false);
    setProjectTrustError(null);
    if (!projectTrustCwd) return;

    const controller = new AbortController();
    projectTrustControllerRef.current = controller;
    fetch(`/api/project-trust?cwd=${encodeURIComponent(projectTrustCwd)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json() as ProjectTrustStatus & { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        if (!controller.signal.aborted) setProjectTrustResult({ cwd: projectTrustCwd, status: data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) console.error("Failed to load project trust:", error);
      });
    return () => {
      controller.abort();
      projectTrustControllerRef.current = null;
    };
  }, [projectTrustCwd]);

  const handleTrustProject = useCallback(async () => {
    const signal = projectTrustControllerRef.current?.signal;
    if (!projectTrustCwd || !projectTrustDialogOpen || projectTrustBusy || !signal) return;
    setProjectTrustBusy(true);
    setProjectTrustError(null);
    try {
      const response = await fetch("/api/project-trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: projectTrustCwd }),
        signal,
      });
      const data = await response.json() as ProjectTrustStatus & { error?: string };
      if (signal.aborted) return;
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      setProjectTrustResult({ cwd: projectTrustCwd, status: data });
      setProjectTrustDialogCwd(null);
      setInstalledCapabilitiesRevision((revision) => revision + 1);
      setModelsRefreshKey((key) => key + 1);
      setSessionKey((key) => key + 1);
    } catch (error) {
      if (!signal.aborted) setProjectTrustError(error instanceof Error ? error.message : String(error));
    } finally {
      if (!signal.aborted) setProjectTrustBusy(false);
    }
  }, [projectTrustBusy, projectTrustCwd, projectTrustDialogOpen]);

  const contentTabs = [
    ...fileTabs,
    ...imageTabs.map((id) => ({ id: `image:${id}`, label: translate("imageGeneration.title") })),
    ...webTabs.filter((tab) => /^https?:\/\//i.test(tab.url)).map((tab) => ({
      id: `web:${tab.id}`, label: tab.title, filePath: tab.url, kind: "web" as const,
    })),
  ];
  const rightPanelTabs = newTabOpen || !contentTabs.length
    ? [...contentTabs, { id: NEW_RIGHT_PANEL_TAB_ID, label: translate("rightPanel.newTab"), kind: "new" as const }]
    : contentTabs;
  const activeRightPanelTabId = rightPanelTabs.some((tab) => tab.id === activeFileTabId)
    ? activeFileTabId : rightPanelTabs.at(-1)?.id;
  const activeFileTab = fileTabs.find((tab) => tab.id === activeRightPanelTabId) ?? null;
  const activeNativeTab = desktopBrowser ? nativeWorkspaceBrowser.tabs.find((tab) => `web:${tab.id}` === activeRightPanelTabId) : undefined;
  const readTarget = homeNativeBrowser
    ? (chatNativeBrowser ? automationNativeBrowser : null)
    : rightPanelSupported && rightPanelOpen && rightPanelMode === "files" ? activeNativeTab?.spec : null;
  const desktopBrowserBridge = desktopBridgeOptions && {
    ...desktopBridgeOptions,
    readTarget: !settingsOpen && !projectTrustDialogOpen ? readTarget ?? undefined : undefined,
    readSessionId: homeNativeBrowser ? authoringSessionId : activeChatSessionId,
  };
  const activeWebTab = desktopBrowser ? undefined : streamedBrowser.tabs.find((tab) => `web:${tab.id}` === activeRightPanelTabId);
  const activeImage = imageTabs.find((id) => `image:${id}` === activeRightPanelTabId);
  const currentArtifacts = taskArtifacts?.sessionKey === sessionKey ? taskArtifacts.items : null;
  const newTabItems: NewTabItem[] = currentArtifacts ? [
    ...currentArtifacts.files.map(({ filePath }) => ({
      id: filePath, label: getFileName(filePath), open: () => handleOpenWorkspaceFile(filePath, getFileName(filePath)),
    })),
    ...currentArtifacts.recordings.map((recording) => ({
      id: `recording:${recording.recordingId}`, label: recordingFileName(recording.recordingId), detail: translate("chat.recordingFile"),
      open: () => { setNewTabOpen(false); handlePreviewRecording(recording); },
    })),
    ...currentArtifacts.images.map((id) => ({
      id: `image:${id}`, label: translate("imageGeneration.title"),
      open: () => {
        setNewTabOpen(false);
        setImageTabs((tabs) => tabs.includes(id) ? tabs : [...tabs, id]);
        showFileTab(`image:${id}`);
      },
    })),
  ] : [];

  const handleCloseRightPanelTab = (id: string) => {
    if (id === NEW_RIGHT_PANEL_TAB_ID) {
      if (!contentTabs.length) return;
      setNewTabOpen(false);
      setActiveFileTabId((current) => current === id ? contentTabs.at(-1)?.id ?? null : current);
    } else if (id.startsWith("web:")) {
      void closeWebTab(id.slice(4)).catch(() => notify({ type: "error", message: translate("rightPanel.closePageError") }));
    } else if (id.startsWith("image:")) {
      setImageTabs((tabs) => tabs.filter((tab) => `image:${tab}` !== id));
    } else {
      handleCloseFileTab(id);
    }
  };
  const activeCwdName = activeCwd ? getFileName(activeCwd) || activeCwd : null;
  const appTitle = "Eureka";
  const windowTitle = activeCwdName && activeCwdName !== appTitle
    ? `${activeCwdName} - ${appTitle}`
    : appTitle;

  useEffect(() => {
    const syncWindowTitle = () => {
      if (document.title !== windowTitle) document.title = windowTitle;
    };

    syncWindowTitle();
    const observer = new MutationObserver(syncWindowTitle);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [windowTitle]);

  const accountMenu = (
    <div className="flex w-[52px] shrink-0 flex-col items-center">
      <DesktopUpdateButton />
      <SidebarUserMenu
        user={authenticatedUser}
        guest={guest}
        loading={authenticatedUserLoading}
        avatarOnly
        onOpenSettings={() => { setSettingsSection("system"); setSettingsOpen(true); }}
        onOpenModels={() => { setSettingsSection("models"); setSettingsOpen(true); }}
        onOpenSubscription={() => { setSettingsSection("subscription"); setSettingsOpen(true); }}
      />
    </div>
  );

  const sidebarContent = (
    <>
      {isMobile && <AppNavigation view={mainView} onNavigate={handleNavigate} extensionsEnabled={Boolean(projectTrustCwd)} mobile />}
      <SessionSidebar
        selectedSessionId={selectedSession?.id ?? null}
        onSelectSession={handleSelectSession}
        onNewSession={handleNewSession}
        initialSessionId={initialSessionId}
        skipInitialProjectSelection={initialNavigation.requestedCwd !== null}
        refreshKey={refreshKey}
        onSessionDeleted={handleSessionDeleted}
        onGenerateSessionTitle={handleAutoName}
        onSetSessionArchived={handleSetSessionArchived}
        selectedCwd={selectedSession?.cwd ?? newSessionCwd ?? null}
        onCwdChange={handleCwdChange}
        onRecentProjectsChange={setDesktopRecentProjects}
        onRecentSessionsChange={setDesktopRecentSessions}
        onOpenFile={handleOpenFile}
        explorerRefreshKey={explorerRefreshKey}
        onExplorerRefresh={handleExplorerRefresh}
        onAtMention={handleAtMention}
        onAtMentions={handleAtMentions}
        revealDirectoryPath={revealDirectoryPath}
        onBackgroundTaskDone={handleBackgroundTaskDone}
        onRunningSessionIdsChange={handleRunningSessionIdsChange}
        onRequestHide={() => setSidebarOpen(false)}
        showExtensionsEntry={false}
      />
      {isMobile && accountMenu}
    </>
  );

  const renderThemeButton = (mobile: boolean) => (
    <LabelTooltip content={translate(themeLabelKey)}><button
      type="button"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        toggleTheme({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
        if (mobile) setMobileToolbarMoreOpen(true);
      }}
      aria-label={translate(themeLabelKey)}
      style={{
        display: "flex", alignItems: "center", justifyContent: "center",
        width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
        background: "none", border: "none", borderRight: "1px solid var(--border)",
        color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s",
      }}
      onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
      data-mobile-toolbar-action={mobile ? "theme" : undefined}
    >
      {preference === "light" ? (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="5" />
          <line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" />
          <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
          <line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" />
          <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
        </svg>
      ) : preference === "dark" ? (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="3" width="20" height="14" rx="2" />
          <line x1="8" y1="21" x2="16" y2="21" />
          <line x1="12" y1="17" x2="12" y2="21" />
        </svg>
      )}
    </button></LabelTooltip>
  );

  const renderLanguageButton = (mobile: boolean) => (
    <LabelTooltip content={translate("common.language")}><button
      ref={languageBtnRef}
      type="button"
      onClick={() => toggleTopPanel("language", mobile)}
      aria-label={translate("common.language")}
      aria-haspopup="menu"
      aria-expanded={activeTopPanel === "language"}
      aria-pressed={activeTopPanel === "language"}
      style={{
        display: "flex", alignItems: "center", justifyContent: "center",
        width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
        background: activeTopPanel === "language" ? "var(--bg-selected)" : "none",
        border: "none", borderRight: "1px solid var(--border)",
        color: activeTopPanel === "language" ? "var(--text)" : "var(--text-muted)",
        cursor: "pointer", flexShrink: 0, transition: "color 0.12s",
      }}
      onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
      onMouseLeave={(event) => {
        event.currentTarget.style.color = activeTopPanel === "language" ? "var(--text)" : "var(--text-muted)";
      }}
      data-mobile-toolbar-action={mobile ? "language" : undefined}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="m5 8 6 6" />
        <path d="m4 14 6-6 2-3" />
        <path d="M2 5h12" />
        <path d="M7 2h1" />
        <path d="m22 22-5-10-5 10" />
        <path d="M14 18h6" />
      </svg>
    </button></LabelTooltip>
  );

  const renderChatToolbarActions = (mobile: boolean) => {
    if (!mobile && (!showChat || sessionTitle === null)) return null;
    if (mobile && sessionContentLoading && selectedSession) {
      return <div aria-busy="true" aria-label={translate("chat.loadingSession")} style={{ display: "flex", alignItems: "center", gap: 8, height: "100%", padding: "0 10px" }}><Skeleton className="size-7 rounded-[var(--radius-control)]" /><Skeleton className="size-7 rounded-[var(--radius-control)]" /></div>;
    }
    if (!mobile) {
      const hasMessages = Boolean(
        selectedSession
        && ((sessionStats?.userMessages ?? 0) > 0 || selectedSession.messageCount > 0),
      );
      const canAutoName = Boolean(selectedSession && !selectedSession.transient && !selectedSession.archivedAt && hasMessages && autoNameStatus.kind !== "naming");
      const titleLoading = Boolean(sessionContentLoading && selectedSession);
      const sessionCopyPath = selectedSession && !selectedSession.transient
        ? (sessionStats?.sessionId === selectedSession.id ? sessionStats.sessionFile : undefined) || selectedSession.path || null
        : null;

      return (
        <div style={{ display: "flex", alignItems: "center", minWidth: 0, height: "100%" }}>
          {titleLoading ? (
            <div aria-busy="true" aria-label={translate("chat.loadingSession")} style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, height: "100%", padding: "0 14px" }}>
              <Skeleton className="size-4 shrink-0 rounded-full" />
              <Skeleton className="h-3.5 w-36" />
            </div>
          ) : <LabelTooltip content={sessionTitle}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, height: "100%", padding: "0 14px", color: "var(--text)" }}>
              <MessageCircleMoreIcon size={16} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 14, fontWeight: 600, letterSpacing: "-0.01em" }}>{sessionTitle}</span>
            </div>
          </LabelTooltip>}
          {titleLoading ? <Skeleton className="ml-1 size-7 rounded-[var(--radius-control)]" /> : selectedSession && <DropdownMenu>
            <Tooltip>
              <DropdownMenuTrigger render={<TooltipTrigger render={<button type="button" aria-label={translate("chat.moreControls")} className="ml-[-4px] grid size-7 cursor-pointer place-items-center rounded-[var(--radius-control)] border-0 bg-transparent p-0 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"><EllipsisIcon size={16} strokeWidth={1.75} aria-hidden="true" /></button>} />} />
              <TooltipContent>{translate("chat.moreControls")}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="start" sideOffset={6} className="w-48 bg-[var(--bg-panel)] text-[var(--text)]">
              <DropdownMenuGroup>
                <DropdownMenuItem disabled={!selectedSession} onClick={handleViewFullHistory}><HistoryIcon size={15} strokeWidth={1.75} aria-hidden="true" />{translate("history.label")}</DropdownMenuItem>
                <DropdownMenuItem disabled={!canAutoName} onClick={() => void handleAutoName()}><WandSparklesIcon size={15} strokeWidth={1.75} aria-hidden="true" />{autoNameStatus.kind === "naming" ? translate("title.generating") : translate("title.generate")}</DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={() => toggleTopPanel("branches")}><GitBranchIcon size={15} strokeWidth={1.75} aria-hidden="true" />{translate("i18n.branches")}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleSystemPromptToggle()}><FileTextIcon size={15} strokeWidth={1.75} aria-hidden="true" />{translate("system.label")}</DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger disabled={!selectedSession}>
                    <CopyIcon size={15} strokeWidth={1.75} aria-hidden="true" />{translate("i18n.copy")}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuGroup>
                    <DropdownMenuItem disabled={!sessionCopyPath} onClick={() => { if (sessionCopyPath) handleCopySessionField(sessionCopyPath); }}>
                      <FileTextIcon size={15} strokeWidth={1.75} aria-hidden="true" />{translate("session.copyPath")}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!selectedSession?.id} onClick={() => { if (selectedSession?.id) handleCopySessionField(selectedSession.id); }}>
                      <HashIcon size={15} strokeWidth={1.75} aria-hidden="true" />{translate("session.copyId")}
                    </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                {!selectedSession?.archivedAt && <SessionToolPermissionsMenu key={selectedSession?.id} controls={currentToolPermissions} />}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>}
          {!titleLoading && selectedSession && <BranchNavigator tree={branchTree} activeLeafId={branchActiveLeafId} onLeafChange={handleBranchLeafChange} inline compact containerRef={topBarRef} open={activeTopPanel === "branches"} onToggle={() => toggleTopPanel("branches")} hasSession={showChat} hideInlineButton />}
        </div>
      );
    }
    return (
      <div style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
        <LabelTooltip content={selectedSession ? translate("history.full") : translate("history.unsaved")}><button
          type="button"
          onClick={() => {
            handleViewFullHistory();
            if (mobile) setMobileToolbarMoreOpen(true);
          }}
          disabled={!selectedSession}
          aria-label={translate("history.full")}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
            height: "100%",
            padding: mobile ? 0 : "0 12px",
            background: "none",
            border: "none",
            borderTop: "2px solid transparent",
            borderRight: "1px solid var(--border)",
            color: selectedSession ? "var(--text-muted)" : "var(--text-dim)",
            cursor: selectedSession ? "pointer" : "not-allowed",
            opacity: selectedSession ? 1 : 0.45,
            flexShrink: 0,
            fontSize: 11,
            whiteSpace: "nowrap",
            transition: "color 0.1s, background 0.1s, opacity 0.1s",
          }}
          onMouseEnter={(event) => {
            if (!selectedSession) return;
            event.currentTarget.style.color = "var(--text)";
            event.currentTarget.style.background = "var(--bg-hover)";
          }}
          onMouseLeave={(event) => {
            event.currentTarget.style.color = selectedSession ? "var(--text-muted)" : "var(--text-dim)";
            event.currentTarget.style.background = "none";
          }}
          data-mobile-toolbar-action={mobile ? "history" : undefined}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              color: selectedSession ? "var(--text-muted)" : "var(--text-dim)",
              flexShrink: 0,
            }}
            aria-hidden="true"
          >
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <path d="M3 3v5h5" />
            <path d="M12 7v5l3 2" />
          </svg>
          {!mobile && <span>{translate("history.label")}</span>}
        </button></LabelTooltip>
        {(() => {
          // 上下文压缩后当前消息可能不再包含 user 消息，需同时参考会话文件的消息总数。
          const hasMessages = Boolean(
            selectedSession
            && ((sessionStats?.userMessages ?? 0) > 0 || selectedSession.messageCount > 0),
          );
          const disabled = !selectedSession || selectedSession.transient || !hasMessages || Boolean(selectedSession.archivedAt) || autoNameStatus.kind === "naming";
          const isSuccess = autoNameStatus.kind === "success";
          const isError = autoNameStatus.kind === "error";
          const label = autoNameStatus.kind === "naming"
            ? translate("title.generating")
            : isSuccess
              ? translate("title.updated")
              : isError
                ? translate("title.failed")
                : translate("title.generate");
          const title = !selectedSession || selectedSession.transient
            ? translate("title.unsaved")
            : !hasMessages
              ? translate("title.noMessages")
              : isError
                ? autoNameStatus.message
                : translate("title.generateSession");

          return (
            <LabelTooltip content={title}><button
              type="button"
              onClick={() => {
                void handleAutoName();
                if (mobile) setMobileToolbarMoreOpen(true);
              }}
              disabled={disabled}
              aria-label={label}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
                height: "100%", padding: mobile ? 0 : "0 12px",
                background: "none", border: "none",
                borderTop: "2px solid transparent",
                borderRight: "1px solid var(--border)",
                color: isError ? "#dc2626" : isSuccess ? "var(--accent)" : disabled ? "var(--text-dim)" : "var(--text-muted)",
                cursor: disabled ? "not-allowed" : "pointer",
                opacity: disabled && autoNameStatus.kind !== "naming" ? 0.45 : 1,
                flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
                transition: "color 0.1s, background 0.1s, opacity 0.1s",
              }}
              onMouseEnter={(event) => {
                if (disabled) return;
                event.currentTarget.style.color = isError ? "#dc2626" : "var(--text)";
                event.currentTarget.style.background = "var(--bg-hover)";
              }}
              onMouseLeave={(event) => {
                event.currentTarget.style.color = isError ? "#dc2626" : isSuccess ? "var(--accent)" : disabled ? "var(--text-dim)" : "var(--text-muted)";
                event.currentTarget.style.background = "none";
              }}
              data-mobile-toolbar-action={mobile ? "name" : undefined}
            >
              {autoNameStatus.kind === "naming" ? (
                <svg className="animate-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                  <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              ) : isSuccess ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m15 4 5 5L7 22l-5-5Z" />
                  <path d="m14 5 5 5" />
                  <path d="M6 4V2M5 3H3M19 19v3M17.5 20.5h3" />
                </svg>
              )}
              {!mobile && <span>{label}</span>}
            </button></LabelTooltip>
          );
        })()}
        {mobile ? (
          <LabelTooltip content={translate("i18n.branches")}><button
            type="button"
            onClick={() => toggleTopPanel("branches", true)}
            aria-label={translate("i18n.branches")}
            aria-pressed={activeTopPanel === "branches"}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
              background: activeTopPanel === "branches" ? "var(--bg-selected)" : "none",
              border: "none",
              borderTop: activeTopPanel === "branches" ? "2px solid var(--accent)" : "2px solid transparent",
              borderRight: "1px solid var(--border)",
              color: activeTopPanel === "branches" ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer", flexShrink: 0,
            }}
            data-mobile-toolbar-action="branches"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: branchTree.length > 0 ? "var(--accent)" : "var(--text-dim)" }} aria-hidden="true">
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          </button></LabelTooltip>
        ) : (
          <BranchNavigator
            tree={branchTree}
            activeLeafId={branchActiveLeafId}
            onLeafChange={handleBranchLeafChange}
            inline
            containerRef={topBarRef}
            open={activeTopPanel === "branches"}
            onToggle={() => toggleTopPanel("branches")}
            hasSession
          />
        )}
        <LabelTooltip content={translate("system.prompt")}><button
          ref={systemBtnRef}
          type="button"
          onClick={() => handleSystemPromptToggle(mobile)}
          disabled={mobile && !showChat}
          aria-label={translate("system.prompt")}
          aria-pressed={activeTopPanel === "system"}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
            height: "100%", padding: mobile ? 0 : "0 12px",
            background: activeTopPanel === "system" ? "var(--bg-selected)" : "none",
            border: "none",
            borderTop: activeTopPanel === "system" ? "2px solid var(--accent)" : "2px solid transparent",
            borderRight: "1px solid var(--border)",
            cursor: mobile && !showChat ? "not-allowed" : "pointer",
            color: activeTopPanel === "system" ? "var(--text)" : "var(--text-muted)",
            opacity: mobile && !showChat ? 0.45 : 1,
            fontSize: 11, whiteSpace: "nowrap", transition: "color 0.1s, background 0.1s",
          }}
          onMouseEnter={(event) => {
            if (mobile && !showChat) return;
            event.currentTarget.style.color = "var(--text)";
          }}
          onMouseLeave={(event) => {
            event.currentTarget.style.color = activeTopPanel === "system" ? "var(--text)" : "var(--text-muted)";
          }}
          data-mobile-toolbar-action={mobile ? "system" : undefined}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: systemPrompt ? "var(--accent)" : "var(--text-dim)", flexShrink: 0 }} aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="8" y1="13" x2="16" y2="13" />
            <line x1="8" y1="17" x2="13" y2="17" />
          </svg>
          {!mobile && <span>{translate("system.label")}</span>}
        </button></LabelTooltip>
        {mobile && selectedSession && !selectedSession.archivedAt && <SessionToolPermissionsButton key={selectedSession.id} controls={currentToolPermissions} />}
      </div>
    );
  };

  const renderMcpStatus = () => showChat && !sessionContentLoading && !isSubagentChat && (
    <McpStatusPopover
      key={selectedSession?.id ?? effectiveNewSessionCwd}
      sessionId={selectedSession?.id}
      cwd={projectTrustCwd}
      busy={Boolean(selectedSession?.archivedAt || currentToolPermissions?.busy || (selectedSession && runningSessionIds.has(selectedSession.id)))}
    />
  );

  const renderMainFileToggle = (mobile: boolean) => {
    const covered = mobile && mobileToolbarMoreOpen;
    return (
      <LabelTooltip content={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}><button
        type="button"
        onClick={handleRightPanelToggle}
        disabled={covered}
        tabIndex={covered ? -1 : undefined}
        aria-controls="file-panel"
        aria-expanded={rightPanelOpen}
        aria-hidden={covered ? true : undefined}
        aria-label={rightPanelOpen ? translate("files.hidePanel") : translate("files.showPanel")}
        data-mobile-toolbar-file={mobile ? "true" : undefined}
        className="flex shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border-0 bg-transparent p-0 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
        style={{
          width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : 28, height: mobile ? TOP_BAR_ICON_BUTTON_SIZE : 28,
          visibility: covered ? "hidden" : "visible",
          pointerEvents: covered ? "none" : "auto",
          color: rightPanelOpen ? "var(--text)" : "var(--text-muted)",
        }}
      >
        <PanelRightIcon size={16} strokeWidth={1.75} aria-hidden="true" />
      </button></LabelTooltip>
    );
  };

  const sidebarOpenButton = !sidebarOpen && (
    <LabelTooltip content={translate("sidebar.show")}>
      <button type="button" onClick={handleSidebarToggle} aria-label={translate("sidebar.show")} aria-controls="session-sidebar"
        className="ml-1.5 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border-0 bg-transparent p-0 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
        <MenuIcon size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </LabelTooltip>
  );

  return (
    <>
    <DesktopStartupReady page="workspace" />
    <AutomationAuthoringBrowserHost active={!authenticatedUserLoading&&mainView==="chat"} sessionId={selectedSession?.id??null} controls={automationBrowserControls} nativeSpec={automationNativeBrowser} visible={homeNativeBrowser&&automationBrowserOpen&&!settingsOpen&&!projectTrustDialogOpen} taskState={automationTaskState} onOpenBrowser={(id,native)=>{const reuse=sameNativeBrowser(native,automationNativeBrowser);if(reuse&&["stopped","error"].includes(automationTaskState.phase))automationBrowserControls.current?.restart();if(!reuse)setAutomationTaskState({phase:"opening"});setAuthoringSessionId(selectedSession?.id??null);setAutomationBrowserId(id);setAutomationNativeBrowser(current=>sameNativeBrowser(current,native)?current:native??null);setAutomationBrowserOpen(true);}}/>
    <style>{`
      @media (max-width: 640px) {
        .sidebar-overlay-backdrop.sidebar-mobile-pending {
          opacity: 0 !important;
          pointer-events: none !important;
        }
        .sidebar-container.sidebar-mobile-pending.sidebar-open {
          transform: translateX(calc(-100% - env(safe-area-inset-left)));
          box-shadow: none;
        }
      }
    `}</style>
    <div className="eureka-app-shell" style={{
      display: "flex",
      width: "100%",
      height: "var(--app-viewport-height, 100dvh)",
      paddingLeft: "env(safe-area-inset-left)",
      paddingRight: "env(safe-area-inset-right)",
      overflow: "hidden",
      background: "var(--sidebar-bg)",
    }}>
      {!isMobile && (
        <AppNavigation view={mainView} onNavigate={handleNavigate} extensionsEnabled={Boolean(projectTrustCwd)}>
          {accountMenu}
        </AppNavigation>
      )}
      {/* Mobile overlay backdrop */}
      <div
        className={`sidebar-overlay-backdrop${mobileSidebarReady ? "" : " sidebar-mobile-pending"}`}
        onClick={() => setSidebarOpen(false)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 199,
          background: "rgba(0,0,0,0.4)",
          opacity: sidebarOpen ? 1 : 0,
          pointerEvents: sidebarOpen ? "auto" : "none",
          transition: "opacity 0.25s ease",
        }}
      />

      {/* Left sidebar */}
      <div
        ref={sidebarResizer.panelRef}
        id="session-sidebar"
        inert={!sidebarOpen || (!isMobile && mainView !== "chat")}
        className={`sidebar-container${sidebarOpen ? " sidebar-open" : " sidebar-closed"}${mobileSidebarReady ? "" : " sidebar-mobile-pending"}${sidebarResizer.isResizing ? " sidebar-resizing" : ""}`}
        style={{
          "--sidebar-width": `${sidebarResizer.width}px`,
          background: "var(--sidebar-bg)",
          display: !isMobile && mainView !== "chat" ? "none" : "flex",
          flexDirection: "column",
          flexShrink: 0,
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
          zIndex: 200,
        } as React.CSSProperties}
      >
        {sidebarContent}
      </div>
      {mainView === "chat" && sidebarOpen && (
        <Tooltip>
          <TooltipTrigger
            render={
              <div
                {...sidebarResizer.separatorProps}
                aria-controls="session-sidebar"
                className={`panel-resize-handle sidebar-resize-handle${sidebarResizer.isResizing ? " is-resizing" : ""}`}
                data-resize-handle="sidebar"
              />
            }
          />
          <TooltipContent side="right">{`${translate("layout.resizeSidebar")}: ${translate("layout.resizeHint")}`}</TooltipContent>
        </Tooltip>
      )}

      {/* Center: chat */}
      <div data-notification-boundary="10" className="eureka-main-column" style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0, background: "var(--chat-bg)" }}>
        {mainView === "chat" && sessionTitle !== null && (
        <div ref={topBarRef} style={{ flexShrink: 0, background: "var(--chat-bg)" }}>
        <div style={{ display: "flex", alignItems: "center", position: "relative", background: "var(--chat-bg)", borderBottom: "1px solid var(--border)", height: `calc(${isMobile ? 48 : 38}px + env(safe-area-inset-top))`, paddingTop: "env(safe-area-inset-top)" }}>
          {sidebarOpenButton}
          {isMobile && mainView === "chat" && (
            <div
              ref={mobileToolbarRef}
              data-mobile-toolbar="true"
              style={{
                position: "relative",
                display: "flex",
                alignItems: "stretch",
                flex: 1,
                minWidth: 0,
                height: "100%",
              }}
            >
              <LabelTooltip content={mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls")}><button
                type="button"
                onClick={handleMobileToolbarMoreToggle}
                aria-label={mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls")}
                aria-controls="mobile-toolbar-actions"
                aria-expanded={mobileToolbarMoreOpen}
                data-mobile-toolbar-more="true"
                style={{
                  position: "relative",
                  zIndex: mobileToolbarMoreOpen ? 21 : undefined,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
                  background: mobileToolbarMoreOpen ? "var(--bg-selected)" : "none",
                  border: "none", borderRight: "1px solid var(--border)",
                  color: mobileToolbarMoreOpen ? "var(--text)" : "var(--text-muted)",
                  cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
                }}
              >
                {mobileToolbarMoreOpen ? (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <line x1="5" y1="5" x2="19" y2="19" /><line x1="19" y1="5" x2="5" y2="19" />
                  </svg>
                ) : (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" />
                  </svg>
                )}
              </button></LabelTooltip>
              <div style={{ display: "flex", alignItems: "center", minWidth: 0, flex: 1, padding: "0 10px" }}>
                {sessionTitle !== null && <span className="truncate text-sm font-semibold">{sessionTitle}</span>}
              </div>
              {!mobileToolbarMoreOpen && renderMcpStatus()}
              {renderMainFileToggle(true)}
              {mobileToolbarMoreOpen && (
                <div
                  id="mobile-toolbar-actions"
                  role="toolbar"
                  aria-label={translate("chat.moreControls")}
                  data-mobile-toolbar-actions="true"
                  style={{
                    position: "absolute",
                    top: 0,
                    right: 0,
                    bottom: 0,
                    left: TOP_BAR_ICON_BUTTON_SIZE,
                    zIndex: 20,
                    display: "flex",
                    alignItems: "stretch",
                    background: "color-mix(in srgb, var(--bg-panel) 94%, var(--bg))",
                    boxShadow: "4px 0 18px rgba(0,0,0,0.12)",
                    backdropFilter: "blur(10px)",
                  }}
                >
                  {renderChatToolbarActions(true)}
                </div>
              )}
            </div>
          )}
          {!isMobile && mainView === "chat" && renderChatToolbarActions(false)}
          {!isMobile && mainView === "chat" && (
            <div className="ml-auto flex shrink-0 items-center gap-1 pr-2">
              {renderMcpStatus()}
              {renderMainFileToggle(false)}
            </div>
          )}
          {isMobile && mainView === "chat" && (
            <BranchNavigator
              tree={branchTree}
              activeLeafId={branchActiveLeafId}
              onLeafChange={handleBranchLeafChange}
              inline
              compact
              containerRef={topBarRef}
              open={activeTopPanel === "branches"}
              onToggle={() => toggleTopPanel("branches")}
              hasSession={showChat}
              hideInlineButton
            />
          )}
          {/* Top panel dropdown — shared, only one active at a time */}
          {activeTopPanel && topPanelPos && (
            <div data-top-panel style={{
              position: "fixed",
              top: topPanelPos.top + 6,
              left: topPanelPos.left,
              width: topPanelPos.width,
              maxHeight: `calc(100dvh - ${topPanelPos.top + 14}px)`,
              padding: "0 8px",
              zIndex: 500,
            }}>
              {activeTopPanel === "language" && (
                <div
                  role="menu"
                  aria-label={translate("common.language")}
                  className="eureka-top-panel-card p-1"
                >
                  {supportedLocales.map((plugin) => (
                    <button
                      key={plugin.id}
                      type="button"
                      onClick={() => {
                        setLocale(plugin.id as typeof locale);
                        setActiveTopPanel(null);
                      }}
                      role="menuitemradio"
                      aria-checked={locale === plugin.id}
                      className={`flex h-8 w-full cursor-pointer items-center rounded-[var(--radius-sm)] border-0 px-2.5 text-left text-xs text-[var(--text)] transition-colors ${locale === plugin.id ? "bg-[var(--bg-selected)] font-medium" : "bg-transparent hover:bg-[var(--bg-hover)]"}`}
                    >
                      <span>{plugin.label}</span>
                    </button>
                  ))}
                </div>
              )}
              {activeTopPanel === "system" && (
                <div className="eureka-top-panel-card">
                  {projectRestricted && (
                    <button type="button" onClick={openProjectTrustDialog} className="m-3 rounded-[var(--radius-control)] border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text)] transition-colors hover:bg-[var(--bg-hover)]">
                      {translate("trust.dialogTitle")}
                    </button>
                  )}
                  {systemPrompt ? (
                    <div style={{
                      maxHeight: "min(600px, 75vh)",
                      overflowY: "auto",
                      padding: "12px 16px",
                      color: "var(--text-muted)",
                      fontSize: 12,
                      lineHeight: 1.6,
                      whiteSpace: "pre-wrap",
                      fontFamily: "var(--font-mono)",
                    }}>
                      {systemPrompt}
                    </div>
                  ) : systemPrompt === "" ? (
                    <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
                       {translate("system.empty")}
                    </div>
                  ) : (
                    <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
                       {systemPromptLoading ? translate("system.loading") : translate("system.load")}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

        </div>
        </div>
        )}

        {/* Keep the home workspace mounted while another page is visible. */}
        <div data-app-page="chat" inert={mainView !== "chat"} style={{ display: mainView === "chat" ? "block" : "none", flex: 1, minHeight: 0, overflow: "hidden", position: "relative" }}>
          {mainView === "chat" && sessionTitle === null && sidebarOpenButton && (
            <div style={{ position: "absolute", insetInlineStart: 4, insetBlockStart: "env(safe-area-inset-top)", zIndex: 10 }}>
              {sidebarOpenButton}
            </div>
          )}
          {showChat && !(mainView === "subagents" && selectedSession?.id === dedicatedChatId) ? (
            <ChatWindow
              key={sessionKey}
              keyboardActive={mainView === "chat"}
              userName={guest ? null : authenticatedUser?.name}
              session={selectedSession}
              sessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
              newSessionCwd={effectiveNewSessionCwd}
              newSessionDraftKey={newSessionDraftKey}
              automationLaunch={automationLaunch?.draftKey === newSessionDraftKey ? automationLaunch : null}
              onAutomationLaunchHandled={() => setAutomationLaunch(current => current?.draftKey === newSessionDraftKey ? null : current)}
              browserRecording={desktopBrowserBridge}
              onAgentEnd={handleAgentEnd}
              onAttentionNeeded={handleAttentionNeeded}
              onSessionCreated={handleSessionCreated}
              onNewSessionFirstMessage={handleNewSessionFirstMessage}
              onSessionForked={handleSessionForked}
              enableSubagentDelegation
              onSubagentChatLoaded={setLoadedSubagentSessionId}
              modelsRefreshKey={modelsRefreshKey}
              commandDirectoryKey={JSON.stringify([workspaceIdentity, guest, installedCapabilitiesRevision])}
              chatInputRef={chatInputRef}
              onBranchDataChange={handleBranchDataChange}
              onSystemPromptChange={handleSystemPromptChange}
              onSystemPromptLoaderChange={handleSystemPromptLoaderChange}
              onSessionStatsChange={handleSessionStatsChange}
              onOpenFile={handleOpenLinkedFile}
              onPreviewRecording={handlePreviewRecording}
              onTaskArtifactsChange={handleTaskArtifactsChange}
              onOpenChanges={handleOpenTurnChanges}
              onOpenComposerReference={handleOpenComposerReference}
              playDoneSound={playDoneSound}
              unlockAudio={unlockAudio}
              onPlanStateChange={handlePlanStateChange}
              onOpenPlanReview={handleOpenPlanReview}
              onContentLoadingChange={setSessionContentLoading}
              onToolPermissionsChange={handleToolPermissionsChange}
              onRestoreArchive={(id) => handleSetSessionArchived(id, false)}
            />
          ) : initialCwdStatus === "validating" ? (
            <div
              role="status"
              style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
            >
               <div style={{ fontSize: 14, color: "var(--text)" }}>{translate("workspace.opening")}</div>
              <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {initialNavigation.requestedCwd}
              </div>
            </div>
          ) : initialCwdStatus === "error" ? (
            <NotificationNotice title={translate("workspace.unable")} message={initialCwdError ?? initialNavigation.requestedCwd} />
          ) : null}
        </div>
        {automationVisited && (
          <div data-app-page="automation" inert={mainView !== "automation"} style={{ display: mainView === "automation" ? "flex" : "none", flex: 1, minHeight: 0, overflow: "hidden" }}>
            <AutomationWorkspace active={mainView === "automation" && !authenticatedUserLoading} guest={guest} cwd={projectTrustCwd??undefined} onOpenMarket={() => void openExtensionEntry()} onOpenDetails={request => { setAutomationDetails(request); setExtensionPanelOpen(true); if (isMobile) setSidebarOpen(false); }} onCloseDetails={() => setAutomationDetails(null)} taskState={automationTaskState} browserControls={automationBrowserControls} nativeSpec={automationNativeBrowser} nativeVisible={Boolean(automationNativeBrowser) && automationBrowserOpen && !settingsOpen && !projectTrustDialogOpen} onOpenBrowser={(id, native) => {
              const reuseNative = sameNativeBrowser(native, automationNativeBrowser);
              const needsRestart = ["stopped", "error"].includes(automationTaskState.phase);
              if (reuseNative && needsRestart) automationBrowserControls.current?.restart();
              if (!reuseNative || needsRestart) setAutomationTaskState({ phase: "opening" });
              setAutomationBrowserId(id); setAutomationNativeBrowser(current => sameNativeBrowser(current, native) ? current : native ?? null); setAutomationBrowserOpen(true);
            }} />
          </div>
        )}
        {subagentsVisited && (
          <div data-app-page="subagents" inert={mainView !== "subagents"} className="min-h-0 flex-1 flex-col overflow-hidden" style={{ display: mainView === "subagents" ? "flex" : "none" }}>
            {isMobile && <div className="flex h-[calc(48px+env(safe-area-inset-top))] shrink-0 items-center border-b border-[var(--border)] pt-[env(safe-area-inset-top)]">{sidebarOpenButton}</div>}
            <div className="min-h-0 flex-1 overflow-hidden"><SubagentsWorkspace
              active={mainView === "subagents"}
              onCreateKnowledge={workspaceIdentity ? account => void openExtensionEntry({ kind: "createKnowledge", account }) : undefined}
              onSubscribeKnowledge={workspaceIdentity ? () => void openExtensionEntry({ kind: "subscribeKnowledge" }) : undefined}
              openRequest={subagentOpenRequest}
              homeSessionId={selectedSession?.id}
              runningSessionIds={runningSessionIds}
              sessionRevision={subagentSessionRevision}
              onBotSelected={setSelectedSubagentId}
              onSessionOwnershipChange={setDedicatedChatId}
              onSessionsChanged={handleSubagentSessionsChanged}
              onRestoreArchive={id => handleSetSessionArchived(id, false)}
              onAttentionNeeded={handleAttentionNeeded}
              browserRecording={desktopBrowserBridge}
              rightPanelOpen={homeRightPanelVisible}
              onToggleRightPanel={handleRightPanelToggle}
              onOpenFile={handleOpenLinkedFile}
              onOpenChanges={handleOpenTurnChanges}
              playDoneSound={playDoneSound}
              unlockAudio={unlockAudio}
            /></div>
          </div>
        )}
        {extensionsVisited && projectTrustCwd && (
          <div data-app-page="extensions" inert={mainView !== "extensions"} style={{ display: mainView === "extensions" ? "flex" : "none", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}>
            <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
              <ExtensionsCenter initialKnowledge={initialKnowledge}
                createKnowledgeFor={createKnowledgeFor} onKnowledgeEntryHandled={() => setCreateKnowledgeFor(undefined)}
                key={projectTrustCwd}
                cwd={projectTrustCwd}
                guest={guest}
                workspaceIdentity={workspaceIdentity}
                active={mainView === "extensions"}
                sidebarOpen={sidebarOpen}
                installedRevision={installedCapabilitiesRevision} organizationPluginsRequest={organizationPluginsRequest} organizationKnowledgeRequest={organizationKnowledgeRequest}
                sessionId={selectedSession?.id ?? null}
                onInstalledChange={refreshInstalledCapabilities}
                onReloaded={() => { refreshInstalledCapabilities(); setSessionKey((key) => key + 1); }}
                onTrustProject={openProjectTrustDialog}
                onShowSidebar={!sidebarOpen ? handleSidebarToggle : undefined}
                onOpenExtensionDetails={handleOpenExtensionDetails}
                onCloseExtensionDetails={() => setExtensionPanelOpen(false)}
              />
            </div>
          </div>
        )}
      </div>

      <div
        aria-hidden="true"
        className={`right-panel-overlay-backdrop${homeRightPanelVisible ? " is-open" : ""}`}
        onClick={hideVisibleRightPanel}
      />
      {homeRightPanelVisible && (
        <Tooltip>
          <TooltipTrigger
            render={
              <div
                {...rightPanelResizer.separatorProps}
                aria-controls="file-panel"
                className={`panel-resize-handle right-panel-resize-handle${rightPanelResizer.isResizing ? " is-resizing" : ""}`}
                data-resize-handle="right-panel"
              />
            }
          />
          <TooltipContent side="left">{`${translate("layout.resizeFilePanel")}: ${translate("layout.resizeHint")}`}</TooltipContent>
        </Tooltip>
      )}

      {/* Right panel: file viewer — always mounted, width animated via CSS */}
      <div
        ref={rightPanelResizer.panelRef}
        id="file-panel"
        inert={!homeRightPanelVisible}
        className={`right-panel-container${homeRightPanelVisible ? " right-panel-open" : " right-panel-closed"}${rightPanelResizer.isResizing ? " right-panel-resizing" : ""}`}
        style={{
          "--right-panel-width": `${rightPanelResizer.width}px`,
          display: mainView === "chat" || mainView === "subagents" || mainView === "automation" ? "flex" : "none",
          flexDirection: "column",
          background: "var(--chat-bg)",
        } as React.CSSProperties}
      >
        {automationNativeBrowser && <div style={{ display: (mainView === "automation"||homeNativeBrowser) && automationBrowserOpen ? "flex" : "none", flex: 1, minHeight: 0 }}>
          <NativeBrowserPanel key={`${automationNativeBrowser.ownerKey}:${automationNativeBrowser.sessionId}:${automationNativeBrowser.websiteUrl}:${automationNativeBrowser.accountId ?? automationNativeBrowser.browserMode ?? "default"}:${automationNativeBrowser.applicationRunId??"manual"}:${automationNativeBrowser.applicationTaskId??""}`} spec={automationNativeBrowser} controlRef={automationBrowserControls} onTaskState={setAutomationTaskState} onPageVisit={homeNativeBrowser ? rememberConversationPage : undefined} visible={(mainView === "automation"||homeNativeBrowser) && automationBrowserOpen && !settingsOpen && !projectTrustDialogOpen} onHide={() => { if (sameNativeBrowser(automationNativeBrowserRef.current, automationNativeBrowser)) setAutomationBrowserOpen(false); }} onClose={() => { if (!sameNativeBrowser(automationNativeBrowserRef.current, automationNativeBrowser)) return; setAutomationNativeBrowser(null); setAutomationBrowserId(null); setAutomationBrowserOpen(false); setAutomationTaskState({ phase: "stopped" }); }} />
        </div>}
        {homeNativeBrowser?null:mainView === "automation" ? null : rightPanelMode === "browser" && browserSessionId && rightPanelOpen ? (
          <BrowserPanel key={browserSessionId} sessionId={browserSessionId} onHide={() => setRightPanelOpen(false)} />
        ) : rightPanelMode === "browser" ? null : rightPanelMode === "changes" && turnChanges ? (
          <TurnChangesPanel
            key={turnChanges.revision}
            request={turnChanges}
            onClose={() => setRightPanelOpen(false)}
            onOpenFile={(filePath) => handleOpenFile(filePath, getFileName(filePath), { sourceSessionId: turnChanges.sessionId ?? null })}
          />
        ) : rightPanelMode === "plan" && planReview ? (
          <PlanReviewPanel
            plan={planReview.plan}
            onClose={() => { setRightPanelOpen(false); }}
            onUpdate={planReview.controls.update}
            onReturnForRevision={planReview.controls.returnForRevision}
            onApprove={planReview.controls.approve}
            onAbandon={planReview.controls.abandon}
            readOnly={planReview.readOnly}
          />
        ) : <>
        {/* Right panel tab bar */}
        <div style={{
          display: "flex",
          alignItems: "center",
          flexShrink: 0,
          height: `calc(${isMobile ? 48 : 38}px + env(safe-area-inset-top))`,
          paddingTop: "env(safe-area-inset-top)",
          background: "var(--chat-bg)",
          borderBottom: "1px solid var(--border)",
        }}>
          <div style={{ flex: 1, overflow: "hidden" }}>
            <TabBar
              tabs={rightPanelTabs}
              activeTabId={activeRightPanelTabId ?? ""}
              onSelectTab={setActiveFileTabId}
              onCloseTab={handleCloseRightPanelTab}
              onNewTab={() => {
                setNewTabOpen(true);
                setActiveFileTabId(NEW_RIGHT_PANEL_TAB_ID);
                setNewTabFocusRequest((request) => request + 1);
              }}
            />
          </div>
          <LabelTooltip content={translate("files.hidePanel")}><button
            type="button"
            onClick={() => setRightPanelOpen(false)}
            aria-controls="file-panel"
            aria-expanded={rightPanelOpen}
            aria-label={translate("files.hidePanel")}
            className="mr-1.5 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border-0 bg-transparent p-0 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
          >
            <PanelRightIcon size={16} strokeWidth={1.75} aria-hidden="true" />
          </button></LabelTooltip>
        </div>

        {/* Only the active viewer is mounted. Lightweight per-tab state is restored on activation. */}
        <div style={{ flex: 1, overflow: "hidden", paddingBottom: "env(safe-area-inset-bottom)" }}>
          {activeFileTab ? (
            <FileViewer
              key={`${activeFileTab.id}:${activeFileTab.viewerRevision ?? 0}`}
              filePath={activeFileTab.filePath ?? activeFileTab.label}
              recording={activeFileTab.recording}
              cwd={activeCwd ?? undefined}
              sourceSessionId={activeFileTab.sourceSessionId}
              gitRefreshKey={explorerRefreshKey}
              initialDisplayMode={activeFileTab.initialDisplayMode}
              gitDiffMode={activeFileTab.gitDiffMode}
              initialState={activeFileTab.viewerState}
              watchEnabled={rightPanelOpen}
              onStateChange={(viewerState) => handleFileViewerStateChange(
                activeFileTab.id,
                activeFileTab.viewerRevision ?? 0,
                viewerState,
              )}
              onMentionLines={rightPanelOpen ? handleFileLineMention : undefined}
              onAtMention={handleAtMention}
              onOpenFile={(filePath) => handleOpenFile(
                filePath,
                getFileName(filePath),
                { sourceSessionId: activeFileTab.sourceSessionId },
              )}
            />
          ) : activeNativeTab ? (
            <NativeBrowserPanel key={activeNativeTab.id} spec={activeNativeTab.spec}
              visible={rightPanelOpen && !settingsOpen && !projectTrustDialogOpen} onPageVisit={rememberNativeWorkspacePage} />
          ) : activeWebTab ? (
            rightPanelOpen && <BrowserPanel key={WORKSPACE_BROWSER_SESSION_ID} sessionId={WORKSPACE_BROWSER_SESSION_ID}
              workspaceTabId={activeWebTab.id} onHide={() => setRightPanelOpen(false)} />
          ) : activeImage ? (
            <div className="h-full overflow-auto px-4">
              <GeneratedImageResult key={activeImage} id={activeImage} />
            </div>
          ) : (
            <RightPanelNewTab cwd={launcherCwd} historyKey={rightPanelHistoryKey} focusRequest={newTabFocusRequest}
              artifacts={newTabItems}
              onViewChanges={currentArtifacts?.files.length ? () => handleOpenTurnChanges({ files: currentArtifacts.files }) : undefined}
              onOpenFile={handleOpenWorkspaceFile} onOpenPage={handleOpenWorkspacePage} />
          )}
        </div>
        </>}
      </div>
      {extensionPanelVisible && (
        <Tooltip>
          <TooltipTrigger render={
            <div
              ref={extensionPanelHandleRef}
              {...extensionPanelResizer.separatorProps}
              aria-controls="extension-panel"
              className={`panel-resize-handle right-panel-resize-handle organization-extension-resize-handle${extensionPanelResizer.isResizing ? " is-resizing" : ""}`}
              data-resize-handle="extension-panel"
              data-native-browser-overlay
              style={{ "--right-panel-width": `${extensionPanelResizer.width}px` } as React.CSSProperties}
            />
          } />
          <TooltipContent side="left">{translate("layout.resizeHint")}</TooltipContent>
        </Tooltip>
      )}
      <div
        ref={extensionPanelResizer.panelRef}
        id="extension-panel"
        data-native-browser-overlay
        inert={!extensionPanelVisible}
        className={`right-panel-container organization-extension-overlay${extensionPanelVisible ? " right-panel-open" : " right-panel-closed"}${extensionPanelResizer.isResizing ? " right-panel-resizing" : ""}`}
        style={{
          "--right-panel-width": `${extensionPanelResizer.width}px`,
          display: extensionPanelVisible ? "flex" : "none",
          flexDirection: "column",
          background: "var(--chat-bg)",
          borderLeft: "1px solid var(--border)",
        } as React.CSSProperties}
      >
        {mainView === "automation" && automationDetails ? <AutomationAppDetails
          key={`${automationDetails.index.ownerKey}:${automationDetails.index.runtimeId}:${automationDetails.detail.install.id}:${automationDetails.detail.install.revision}`}
          request={automationDetails}
          onClose={() => setAutomationDetails(null)}
          onInstalledChange={() => { automationDetails.onChanged(); setInstalledCapabilitiesRevision(value => value + 1); }}
        /> : mainView === "extensions" && visibleExtensionDetails && (
          <OrganizationExtensionDetails
            key={visibleExtensionDetails.cwd}
            sessionId={selectedSession?.id ?? null}
            item={visibleExtensionDetails.item}
            cwd={visibleExtensionDetails.cwd}
            onClose={() => setExtensionPanelOpen(false)}
            onFavoriteChange={handleExtensionFavoriteChange}
            onInstalledChange={() => setInstalledCapabilitiesRevision(value => value + 1)}
          />
        )}
      </div>
    </div>
    {projectTrustDialogOpen && projectTrustCwd && (
      <ProjectTrustDialog
        cwd={projectTrustCwd}
        busy={projectTrustBusy}
        error={projectTrustError}
        onCancel={() => {
          if (!projectTrustBusy) setProjectTrustDialogCwd(null);
        }}
        onConfirm={() => void handleTrustProject()}
      />
    )}
    {settingsOpen && (
      <div className="eureka-settings-overlay" style={{ position: "fixed", inset: 0, zIndex: 300, background: "var(--chat-bg)" }}>
        <SettingsPage key={settingsSection} initialSection={settingsSection} onBack={() => setSettingsOpen(false)}
          onRestoreArchive={(id) => handleSetSessionArchived(id, false)}
          onSessionDeleted={(id) => handleSessionDeleted(id, { preserveView: true })} />
      </div>
    )}
    </>
  );
}
