"use client";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { HomeGreeting } from "./HomeGreeting";
import { ClarificationGroupCard } from "./ClarificationGroupCard";
import { UserInputCardFrame } from "./UserInputCard";
import { AutomationAuthoringCard } from "../../automation/ui/AutomationAuthoringCard";
import { AutomationChatFilePicker } from "../../automation/ui/AutomationChatFilePicker";
import { useChatAutomations } from "@/features/automation/client/useChatAutomations";
import type { AutomationLaunchRequest } from "@/features/automation/shared/automation-mode";
import { blockingClarification } from "@/features/chat/shared/clarification";
import { clarificationContinuationIndices, clarificationToolResult } from "@/features/chat/shared/clarification-display";
import { splitPluginSelection } from "@/features/extensions/shared/plugin-selection";

import { NotificationNotice } from "@/features/workspace/ui/Notifications";
import { ArchiveIcon, ArchiveRestoreIcon, BotIcon } from "lucide-react";

import { registerAbortHandler } from "@/features/workspace/client/useKeyboardShortcuts";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, BashExecutionMessage, BlockingExtensionUiRequest, CustomMessage, ExtensionUiRequest, SessionInfo, SessionTreeNode, ToolResultMessage, UserMessage } from "@/lib/types";
import type { SubagentChat } from "@/features/subagents/shared/subagent";
import type { SubagentAvatar } from "@/features/subagents/shared/subagent-avatar";
import { buildFallbackSubagentGreeting, type SubagentGreeting } from "@/features/subagents/shared/subagent-greeting";
import { normalizeCustomPanelLines, parseAnsiLine } from "@/components/content/ansi";
import { asBracketedPaste, toTerminalKeyData } from "@/features/chat/shared/terminal-input";
import { buildTaskPhases, isTaskTurnAnchor, type TaskPhaseSource } from "@/features/chat/shared/task-phases";
import { extractTurnWrittenFiles, type OpenTurnChanges, type WrittenFile } from "@/features/files/shared/turn-written-files";
import { MessageView, ProcessMessageMetadata } from "./MessageView";
import { TaskTurnView } from "./TaskTurnView";
import { SubagentGreetingBubble, SubagentReply, SubagentReplyPending } from "./SubagentReply";
import { KnowledgeCitations } from "./KnowledgeCitations";
import { AgentActivityStatus } from "./AgentActivity";
import { PlanCard } from "./PlanCard";
import { PlanQuestionCard } from "./PlanQuestionCard";
import { TurnWrittenFiles } from "../../files/ui/TurnWrittenFiles";
import { ChatInput, type ChatInputHandle } from "./ChatInput";
import { SubagentDelegationCard } from "@/features/subagents/ui/SubagentDelegationCard";
import { subagentDelegationFromMessage } from "@/features/subagents/shared/subagent-delegation";
import { useSubagentSchedules } from "@/features/subagents/client/subagent-schedules";
import { readScheduleDraft } from "@/features/subagents/shared/subagent-schedule";
import { scheduleRunAnchor, SubagentScheduledResultCard, SubagentScheduleDraftCard } from "@/features/subagents/ui/SubagentScheduleCards";
import { ContextPopover } from "./ContextPopover";
import { JumpToLatestButton } from "./JumpToLatestButton";
import { ChatMinimap, useMessageRefs } from "./ChatMinimap";
import { ExtensionStatusBar } from "./ExtensionStatusBar";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/features/workspace/client/useTheme";
import { useAgentSession } from "@/features/chat/client/useAgentSession";
import { ChatTextRevealContext, ChatTextRevealVisibilityContext, useChatTextRevealVisibility } from "@/features/chat/client/useTextReveal";
import { useSessionToolPermissions } from "@/features/chat/client/useSessionToolPermissions";
import type { SessionToolPermissions } from "@/features/chat/shared/tool-permissions";
import type { ContextControls } from "@/features/chat/shared/context-details";
import { useDragDrop } from "@/features/workspace/client/useDragDrop";
import { useIsMobile } from "@/features/workspace/client/useIsMobile";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { ChatDraftReference } from "@/features/chat/shared/draft-store";
import { getPendingPlanQuestionGroup, getSessionPlans, isDraftPlanEntry, isReviewablePlan, type EurekaPlanAnnotation, type EurekaPlanQuestion, type EurekaPlanState } from "@/features/chat/shared/plan-mode";
import {
  captureScrollDistance,
  getNextVisibleCount,
  getVisibleRenderWindow,
  restoreScrollTop,
  VISIBLE_PAGE_SIZE,
} from "@/features/chat/shared/chat-lazy-load";

import { useBrowserRecording } from "@/features/browser-recording/ui/BrowserRecording";
import { BROWSER_RECORDING_MESSAGE, isRecordingApiReplayResult, RECORDING_ID_PATTERN, type RecordingFileRef } from "@/features/browser-recording/shared/recording-transcript";
import { generatedImageId } from "./GeneratedImageResult";
import type { NativeBrowserSpec } from "@/features/workspace/platform/native-browser";

interface Props {
  userName?: string | null;
  subagentTarget?: SubagentChat & { avatar?: SubagentAvatar; updatedAt?: string; description?: string };
  onOpenSubagentSchedules?: () => void;
  subagentScheduleRunTarget?: { id: string };
  onSubagentSessionInvalidated?: () => void;
  keyboardActive?: boolean;
  automationLaunch?: AutomationLaunchRequest | null;
  onAutomationLaunchHandled?: () => void;
  browserRecording?: { readTarget?: NativeBrowserSpec; readSessionId?: string | null; openBrowser: (spec: NativeBrowserSpec, sessionId: string) => void; closeBrowser: (spec: NativeBrowserSpec) => void; visible: boolean; ready: boolean; opened?: boolean; error?: string; readyBrowserId?: string };
  automationCreation?:boolean;
  session: SessionInfo | null;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  onAgentEnd?: () => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string, generateTitle?: boolean) => void;
  onNewSessionFirstMessage?: (sourceDraftKey: string, message: string | null) => void;
  onSessionForked?: (newSessionId: string) => void;
  enableSubagentDelegation?: boolean;
  onSubagentChatLoaded?: (sessionId: string) => void;
  modelsRefreshKey?: number;
  commandDirectoryKey?: string;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSystemPromptLoaderChange?: (loader: (() => Promise<void>) | null) => void;
  onSessionStatsChange?: (stats: SessionStatsInfo | null) => void;
  onOpenFile?: (filePath: string) => void;
  onPreviewRecording?: (recording: RecordingFileRef) => void;
  onTaskArtifactsChange?: (artifacts: ChatTaskArtifacts) => void;
  onOpenChanges?: OpenTurnChanges;
  onOpenComposerReference?: (reference: ChatDraftReference) => void;
  /** Playback uses the global preference owned by AppShell, including background tasks. */
  playDoneSound?: () => void;
  unlockAudio?: () => void;
  onPlanStateChange?: (plan: EurekaPlanState, controls: PlanReviewControls) => void;
  onOpenPlanReview?: (plan: EurekaPlanState, controls: PlanReviewControls, readOnly?: boolean) => void;
  onContentLoadingChange?: (loading: boolean) => void;
  onToolPermissionsChange?: (sessionId: string, controls: SessionToolPermissions | null) => void;
  onRestoreArchive?: (id: string) => Promise<boolean>;
}

export type ChatTaskArtifacts = { files: WrittenFile[]; recordings: RecordingFileRef[]; images: string[] };

export interface PlanReviewControls {
  update: (annotations: EurekaPlanAnnotation[], generalNote: string) => Promise<unknown>;
  returnForRevision: () => Promise<unknown>;
  approve: () => Promise<unknown>;
  abandon: () => Promise<unknown>;
}

const CHAT_MINIMAP_WIDTH = 36;
const CHAT_COLUMN_PADDING = 16;
const CHAT_INPUT_RIGHT_PADDING = CHAT_COLUMN_PADDING + CHAT_MINIMAP_WIDTH;

function getAssistantText(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

function getUserInputText(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  if (typeof message.content === "string") {
    const text = splitPluginSelection(message.content).text.trim();
    const visible = splitPluginSelection(text).text;
  return visible.length > 0 ? visible : null;
  }
  const text = message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
  const visible = splitPluginSelection(text).text;
  return visible.length > 0 ? visible : null;
}

function getPlanQuestionsForMessage(message: AgentMessage, questions: EurekaPlanQuestion[]): EurekaPlanQuestion[] {
  if (message.role !== "assistant") return [];
  const toolCallIds: string[] = [];
  for (const block of (message as AssistantMessage).content) {
    if (block.type === "toolCall" && block.toolName === "request_user_input") {
      toolCallIds.push(block.toolCallId);
    }
  }
  return toolCallIds.flatMap((toolCallId) => questions.filter((question) => question.toolCallId === toolCallId));
}

function groupPlanQuestions(questions: EurekaPlanQuestion[]): EurekaPlanQuestion[][] {
  const groups = new Map<string, EurekaPlanQuestion[]>();
  for (const question of questions) {
    const group = groups.get(question.toolCallId) ?? [];
    group.push(question);
    groups.set(question.toolCallId, group);
  }
  return [...groups.values()];
}

function withAssistantBlocks(
  message: AssistantMessage,
  content: AssistantContentBlock[],
  options: { omitUsage?: boolean } = {},
): AssistantMessage {
  const next = { ...message, content };
  if (options.omitUsage) next.usage = undefined;
  return next;
}

export function ChatWindow({ userName, subagentTarget, onOpenSubagentSchedules, subagentScheduleRunTarget, onSubagentSessionInvalidated, keyboardActive = true, session, sessionRunning, newSessionCwd, newSessionDraftKey, automationLaunch, onAutomationLaunchHandled, browserRecording, onAgentEnd, onAttentionNeeded, onSessionCreated, onSessionForked, enableSubagentDelegation, onSubagentChatLoaded, onNewSessionFirstMessage, modelsRefreshKey, commandDirectoryKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSystemPromptLoaderChange, onSessionStatsChange, onOpenFile, onPreviewRecording, onTaskArtifactsChange, onOpenChanges, onOpenComposerReference, playDoneSound = () => {}, unlockAudio, onPlanStateChange, onOpenPlanReview, onContentLoadingChange, onToolPermissionsChange, onRestoreArchive, automationCreation=false }: Props) {
  const { t, locale } = useI18n();
  const { isDark } = useTheme();
  const isMobile = useIsMobile();
  const revealVisible = useChatTextRevealVisibility(keyboardActive);
  const [contextOpen, setContextOpen] = useState(false);
  const openContextPanel = useCallback(() => setContextOpen(true), []);

  // Wrap onAgentEnd to play the completion sound. This is more reliable than
  // wrapping handleAgentEventRef because useAgentSession overwrites that ref
  // on every render (it syncs the latest callback), which would blow away an
  // externally-installed wrapper after the first re-render.
  const playDoneSoundRef = useRef(playDoneSound);
  playDoneSoundRef.current = playDoneSound;
  const soundedExtensionDialogIdRef = useRef<string | null>(null);
  const wrappedOnAgentEnd = useCallback(() => {
    playDoneSoundRef.current();
    onAgentEnd?.();
  }, [onAgentEnd]);

  // 稳定化 onEditContent 引用，配合 React.memo 防止历史消息重渲染
  const handleEditContent = useCallback((message: UserMessage) => {
    chatInputRef?.current?.replaceMessage(message);
  }, [chatInputRef]);
  const recordingReplayHandler = useRef<ReturnType<typeof useBrowserRecording>["dispatch"] | null>(null);

  const {
    data, loading, error, historyDisplay, historyHasMore, historyLoading, historyError, loadEarlierHistory, streamState, activeLeafId, textReveals,
    agentRunning, bashRunning, pendingBash, modelNames, modelList, modelsLoading, modelError, modelScopeWarnings, modelThinkingLevels, modelThinkingLevelMaps, toolPreset, thinkingLevel,
    retryInfo, contextUsage, forkingEntryId,
    isCompacting, compactError, compactResult, displayModel: displayModelValue, modelSwitching, sessionStats,
    slashCommands, slashCommandsLoading, queuedMessages, planMode, clarification, handleClarificationAction, automation,
    extensionDialog, extensionCustomUi, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput,
    isAutoModelSelection,
    agentPhase,
    subagentAck,
    subagentDelegations,
    isNew,
    sessionIdRef, messagesEndRef, scrollContainerRef, messageContentRef, followTail, addNotice,
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    reloadSession,
    handleCompact, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    handleRecallQueue,
    handleBuiltinSlashCommand,
    handleToolPresetChange, loadToolPermissions, handleThinkingLevelChange, loadSlashCommands,
    handlePlanModeChange, handleSubmitPlan, handlePlanQuestionAnswer, handlePlanReviewUpdate, handleReturnPlanForRevision, handleApprovePlan, handleAbandonPlan,
  } = useAgentSession({
    subagentTarget, onSubagentSessionInvalidated,
    session, sessionRunning, newSessionCwd, newSessionDraftKey, automationLaunch, onAutomationLaunchHandled, onAgentEnd: wrappedOnAgentEnd, onAttentionNeeded, onSessionCreated, onSessionForked, onNewSessionFirstMessage,
    modelsRefreshKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSystemPromptLoaderChange, onSessionStatsPanelOpen: openContextPanel, recordingReplayHandler,
  });
  // A normal homepage conversation can inherit an old working directory. Only
  // the persisted legacy binding makes it an archived creation conversation.
  const legacyCreationHistory = data?.sessionId === session?.id && data?.legacyAutomationCreation === true;
  const subagent = subagentTarget ?? session?.subagent ?? (data?.sessionId === session?.id ? data?.info?.subagent : undefined);
  const subagentSessionId = subagent ? session?.id : undefined;
  const { view: scheduledTasks } = useSubagentSchedules(subagentSessionId ? subagent?.id : undefined, keyboardActive, subagentSessionId);
  const scheduleRuns = useMemo(() => scheduledTasks.tasks
    .filter(task => task.sessionId === subagentSessionId)
    .flatMap(task => task.runs.filter(run => run.status !== "missed"))
    .sort((a, b) => (a.finishedAt ?? a.at).localeCompare(b.finishedAt ?? b.at)), [scheduledTasks, subagentSessionId]);
  useEffect(() => {
    if (subagentSessionId) onSubagentChatLoaded?.(subagentSessionId);
  }, [onSubagentChatLoaded, subagentSessionId]);

  const greetingKey = subagentTarget ? `${subagentTarget.id}:${subagentTarget.updatedAt ?? ""}:${locale}` : "";
  const [subagentGreeting, setSubagentGreeting] = useState<{ key: string; loading: boolean; data: SubagentGreeting | null }>({
    key: "",
    loading: false,
    data: null,
  });
  const hasPersistedOrLiveMessages = historyDisplay.messages.length > 0 || Boolean(session && session.messageCount > 0);
  const loadedGreetingForKey = subagentGreeting.key === greetingKey ? subagentGreeting : null;
  const subagentTargetId = subagentTarget?.id;
  const subagentTargetName = subagentTarget?.name ?? "";
  const subagentTargetDescription = subagentTarget?.description ?? "";
  useEffect(() => {
    if (!subagentTargetId || !greetingKey || loading) return;
    let active = true;
    const controller = new AbortController();
    const request = hasPersistedOrLiveMessages
      ? fetch(`/api/subagents/${encodeURIComponent(subagentTargetId)}/greeting`, { signal: controller.signal })
      : (() => {
          setSubagentGreeting(current => current.key === greetingKey && current.data
            ? current
            : { key: greetingKey, loading: true, data: null });
          return fetch(`/api/subagents/${encodeURIComponent(subagentTargetId)}/greeting`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ locale }),
            signal: controller.signal,
          });
        })();
    void request.then(async response => {
      if (!response.ok) throw new Error();
      const body = await response.json() as { greeting?: SubagentGreeting | null };
      if (active) setSubagentGreeting({ key: greetingKey, loading: false, data: body.greeting ?? null });
    }).catch(() => {
      if (!active || controller.signal.aborted) return;
      setSubagentGreeting({
        key: greetingKey,
        loading: false,
        data: hasPersistedOrLiveMessages
          ? null
          : buildFallbackSubagentGreeting({ name: subagentTargetName, description: subagentTargetDescription }, locale),
      });
    });
    return () => { active = false; controller.abort(); };
  }, [subagentTargetId, subagentTargetName, subagentTargetDescription, greetingKey, locale, loading, hasPersistedOrLiveMessages]);
  const chatCwd = session?.cwd ?? newSessionCwd;
  const archived = Boolean(session?.archivedAt);
  const recordingSessionId = session?.id ?? sessionIdRef.current;
  const recording = useBrowserRecording({
    ...browserRecording,
    sessionId: recordingSessionId,
    onError: message => addNotice({ type: "error", message }),
  });
  recordingReplayHandler.current = browserRecording && !archived && !legacyCreationHistory ? recording.dispatch : null;
  const [restoringArchive, setRestoringArchive] = useState(false);

  async function restoreArchive() {
    if (!session || !onRestoreArchive) return;
    setRestoringArchive(true);
    try {
      await onRestoreArchive(session.id);
    } finally {
      setRestoringArchive(false);
    }
  }
  const [authoringSeenSession,setAuthoringSeenSession]=useState<string|null>(null);
  useEffect(()=>{if(session?.id&&(automation.enabled||data?.hasAutomationTask))setAuthoringSeenSession(session.id);},[session?.id,automation.enabled,data?.hasAutomationTask]);

  useEffect(() => {
    onContentLoadingChange?.(loading);
  }, [loading, onContentLoadingChange]);

  const planReviewControls = useMemo<PlanReviewControls>(() => ({
    update: handlePlanReviewUpdate,
    returnForRevision: handleReturnPlanForRevision,
    approve: handleApprovePlan,
    abandon: handleAbandonPlan,
  }), [handlePlanReviewUpdate, handleReturnPlanForRevision, handleApprovePlan, handleAbandonPlan]);

  useEffect(() => {
    onPlanStateChange?.(planMode, planReviewControls);
  }, [onPlanStateChange, planMode, planReviewControls]);
  const { messages, entryIds, keys: messageKeys, readOnly: messageReadOnly, editAnchorEntryIds } = historyDisplay;
  const sessionBusy = agentRunning || bashRunning;
  const contextSessionId = session?.id ?? sessionIdRef.current;
  const contextControls = useMemo<ContextControls | null>(() => contextSessionId ? {
    sessionId: contextSessionId, busy: sessionBusy, isCompacting,
    error: compactError, result: compactResult, compact: handleCompact, abort: handleAbortCompaction,
  } : null, [contextSessionId, sessionBusy, isCompacting, compactError, compactResult, handleCompact, handleAbortCompaction]);
  const contextControl = useMemo(() => contextSessionId ? <ContextPopover
    key={contextSessionId}
    sessionId={contextSessionId}
    leafId={activeLeafId}
    stats={sessionStats}
    usage={contextUsage}
    controls={contextControls}
    open={contextOpen}
    onOpenChange={setContextOpen}
  /> : null, [contextSessionId, activeLeafId, sessionStats, contextUsage, contextControls, contextOpen]);
  const toolPermissions = useSessionToolPermissions({
    sessionId: subagent ? null : session?.id ?? sessionIdRef.current,
    preset: toolPreset,
    busy: sessionBusy || isCompacting,
    locked: planMode.planModeActive || planMode.phase === "executing",
    load: loadToolPermissions,
    apply: handleToolPresetChange,
  });
  useEffect(() => {
    if (toolPermissions) onToolPermissionsChange?.(toolPermissions.sessionId, toolPermissions);
    else if (subagentSessionId) onToolPermissionsChange?.(subagentSessionId, null);
  }, [onToolPermissionsChange, subagentSessionId, toolPermissions]);
  useEffect(() => {
    const id = session?.id ?? sessionIdRef.current;
    return () => { if (id) onToolPermissionsChange?.(id, null); };
  }, [session?.id, sessionIdRef, onToolPermissionsChange]);

  const runningToolIds = useMemo<ReadonlySet<string>>(() => new Set(
    agentPhase?.kind === "running_tools" ? agentPhase.tools.map((tool) => tool.id) : [],
  ), [agentPhase]);

  useEffect(() => {
    if (!extensionDialog || soundedExtensionDialogIdRef.current === extensionDialog.id) return;
    soundedExtensionDialogIdRef.current = extensionDialog.id;
    playDoneSoundRef.current();
  }, [extensionDialog]);

  // Register the abort handler for the global Esc shortcut
  useEffect(() => {
    if (!keyboardActive) return;
    registerAbortHandler(sessionBusy ? handleAbort : null);
    return () => registerAbortHandler(null);
  }, [keyboardActive, sessionBusy, handleAbort]);

  // --- Lazy-load historical messages ---
  // Only render the last N messages initially. When the user scrolls to the
  // top, load another page while keeping the scroll position stable.
  const [visibleCount, setVisibleCount] = useState(VISIBLE_PAGE_SIZE);
  const focusedScheduleRun = useRef<{ id: string } | undefined>(undefined);
  useEffect(() => {
    if (!keyboardActive || !subagentScheduleRunTarget || focusedScheduleRun.current === subagentScheduleRunTarget
      || !scheduleRuns.some(run => run.id === subagentScheduleRunTarget.id)) return;
    const node = document.getElementById(scheduleRunAnchor(subagentScheduleRunTarget.id));
    if (!node) {
      setVisibleCount(count => Math.max(count, messages.length * 2 + scheduleRuns.length));
      return;
    }
    const frame = requestAnimationFrame(() => {
      focusedScheduleRun.current = subagentScheduleRunTarget;
      node.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [keyboardActive, subagentScheduleRunTarget, scheduleRuns, visibleCount, messages.length]);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const prevScrollDistanceRef = useRef<number | null>(null);
  const revealEarlierHistory = useCallback(async () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
    if (sentinelRef.current?.dataset.localMore === "true") {
      setVisibleCount(prev => getNextVisibleCount(prev));
    } else if (await loadEarlierHistory()) {
      setVisibleCount(prev => getNextVisibleCount(prev));
    } else {
      prevScrollDistanceRef.current = null;
    }
  }, [loadEarlierHistory, scrollContainerRef]);

  // IntersectionObserver on the sentinel div at the top of the message list.
  // When it becomes visible, load the next page of older messages.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const container = scrollContainerRef.current;
    if (!sentinel || !container) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !historyLoading && !historyError) {
          void revealEarlierHistory();
        }
      },
      { root: container, threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCount, messages.length, scrollContainerRef, historyHasMore, historyLoading, historyError, revealEarlierHistory]);

  // After visibleCount increases (more messages prepended), restore the
  // scroll position so the viewport doesn't jump.
  useLayoutEffect(() => {
    if (prevScrollDistanceRef.current == null) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTop = restoreScrollTop(container.scrollHeight, prevScrollDistanceRef.current);
    prevScrollDistanceRef.current = null;
  }, [visibleCount, messages.length, scrollContainerRef]);
  // Push session stats up to AppShell for the top bar.
  // Compare scalar fields to avoid loops from new object identity each render.
  const statsKey = sessionStats
    ? [
      sessionStats.sessionId,
      sessionStats.sessionFile ?? "",
      sessionStats.sessionName ?? "",
      sessionStats.userMessages,
      sessionStats.assistantMessages,
      sessionStats.toolCalls,
      sessionStats.toolResults,
      sessionStats.totalMessages,
      sessionStats.tokens.input,
      sessionStats.tokens.output,
      sessionStats.tokens.cacheRead,
      sessionStats.tokens.cacheWrite,
      sessionStats.tokens.total,
      sessionStats.cost ?? 0,
      sessionStats.totalActiveMs ?? 0,
    ].join("|")
    : null;
  const sessionStatsRef = useRef(sessionStats);
  sessionStatsRef.current = sessionStats;
  useEffect(() => {
    onSessionStatsChange?.(sessionStatsRef.current);
  }, [statsKey, onSessionStatsChange]);
  useEffect(() => () => { onSessionStatsChange?.(null); }, [onSessionStatsChange]);


  const onDrop = useCallback((files: File[]) => {
    chatInputRef?.current?.addFiles(files);
  }, [chatInputRef]);

  const { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop } = useDragDrop(onDrop);

  const continuationIndices = useMemo(() => clarificationContinuationIndices(messages, clarification.groups), [messages, clarification.groups]);
  const presentationMessages = useMemo(() => messages.filter((_, index) => !continuationIndices.has(index)), [messages, continuationIndices]);
  const chatAutomations = useChatAutomations(session?.id, messages);
  const clarificationGroups = useMemo(() => new Map(clarification.groups.map((group) => [group.id, group])), [clarification.groups]);
  const visibleMessages = presentationMessages.filter((m) => m.role === "user" || m.role === "assistant");
  // Only the newest assistant response can belong to the currently active
  // planning turn. Older replies are session history, never resubmittable plans.
  const latestAssistantMessageIndex = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === "assistant") return index;
    }
    return -1;
  }, [messages]);
  // Stable Map identity: `messages` doesn't change during streaming updates
  // (the streaming message lives in streamState), so memoized MessageViews
  // skip re-rendering on every message_update event. An inline `new Map()`
  // here used to defeat MessageView's memo() on each streamed chunk.
  const toolResultsMap = useMemo(() => {
    const map = new Map<string, ToolResultMessage>();
    for (const msg of messages) {
      if (msg.role === "toolResult") {
        map.set((msg as ToolResultMessage).toolCallId, msg as ToolResultMessage);
      }
    }
    for (const group of clarification.groups) {
      const original = map.get(group.id);
      if (original) map.set(group.id, clarificationToolResult(group, original, {
        waiting: t("taskPhase.waiting_input"), skipped: t("clarification.questionSkipped"), cancelled: t("clarification.cancelled"),
      }));
    }
    return map;
  }, [messages, clarification.groups, t]);
  const inputHistory = useMemo(() => {
    const seen = new Set<string>();
    const history: string[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (continuationIndices.has(i)) continue;
      const text = getUserInputText(messages[i]);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      history.push(text);
      if (history.length >= 50) break;
    }
    return history.reverse();
  }, [messages, continuationIndices]);
  const messageRefs = useMessageRefs(visibleMessages.length);
  const revealHistoryForMinimap = useCallback(() => {
    setVisibleCount((current) => Math.max(current, messages.length * 2));
  }, [messages.length]);

  const isEmptyNew = isNew && messages.length === 0 && !streamState.isStreaming && !sessionBusy;
  const hasStreamingContent = Boolean(streamState.streamingMessage?.content.length);
  const messageCwd = session?.cwd ?? newSessionCwd ?? undefined;
  useEffect(() => {
    if (!onTaskArtifactsChange) return;
    const latestUser = presentationMessages.findLastIndex((message) => message.role === "user");
    const turn = presentationMessages.slice(latestUser + 1);
    const content = turn.flatMap((message) => message.role === "assistant" ? message.content : []);
    const images = new Set<string>();
    for (const block of content) {
      if (block.type !== "toolCall") continue;
      const result = toolResultsMap.get(block.toolCallId);
      if (!result || result.isError) continue;
      const id = generatedImageId(block.toolName, result.details);
      if (id) images.add(id);
    }
    const sessionId = session?.id ?? sessionIdRef.current;
    const recordings = new Set<string>();
    if (sessionId) for (const message of turn) {
      if (message.role !== "custom" || message.customType !== BROWSER_RECORDING_MESSAGE) continue;
      const id = (message.details as { recordingId?: unknown } | undefined)?.recordingId;
      if (typeof id === "string" && RECORDING_ID_PATTERN.test(id)) recordings.add(id);
    }
    onTaskArtifactsChange({
      files: extractTurnWrittenFiles(content, toolResultsMap, messageCwd),
      images: [...images],
      recordings: sessionId ? [...recordings].map((recordingId) => ({ sessionId, recordingId })) : [],
    });
  }, [messageCwd, onTaskArtifactsChange, presentationMessages, session?.id, sessionIdRef, toolResultsMap]);
  const availableThinkingLevels = displayModelValue
    ? (modelThinkingLevels[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentThinkingLevelMap = displayModelValue
    ? (modelThinkingLevelMaps[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;
  const pendingPlanQuestions = getPendingPlanQuestionGroup(planMode);

  const pendingQuestionGroup = blockingClarification(clarification);
  const recordingAvailable = Boolean(browserRecording && !legacyCreationHistory && !automation.enabled && !planMode.planModeActive);
  const apiRecordingPrompt = recording.apiPrompt;
  const readonlyConfirmation = extensionDialog?.method === "confirm" && extensionDialog.presentation === "clarification" ? extensionDialog : null;
  const recordingQuestionElement = (readonlyConfirmation || apiRecordingPrompt) && !pendingQuestionGroup && !pendingPlanQuestions.length ? (
    <div style={{ padding: "0 16px 1px", paddingRight: isMobile ? 16 : CHAT_INPUT_RIGHT_PADDING }}>
      <div style={{ maxWidth: "var(--chat-content-width)", margin: "0 auto" }}>
        {readonlyConfirmation ? <UserInputCardFrame label={readonlyConfirmation.title}>
          <div className="px-3.5 py-3 sm:px-4">
            <div className="text-sm font-semibold">{readonlyConfirmation.title}</div>
            <p className="mt-1 whitespace-pre-wrap text-[13px] text-[var(--text-muted)]">{readonlyConfirmation.message}</p>
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--border)] px-3.5 py-2.5 sm:px-4">
            <Button type="button" size="sm" variant="outline" onClick={() => void respondToExtensionUi(readonlyConfirmation, { confirmed: false })}>取消</Button>
            <Button type="button" size="sm" onClick={() => void respondToExtensionUi(readonlyConfirmation, { confirmed: true })}>确认只读并查询</Button>
          </div>
        </UserInputCardFrame> : apiRecordingPrompt ? <UserInputCardFrame label="API 回放">
          <div className="px-3.5 py-3 text-sm font-semibold sm:px-4" role="status">请在侧栏完成登录，然后继续查询</div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--border)] px-3.5 py-2.5 sm:px-4">
            <Button type="button" size="sm" variant="outline" onClick={apiRecordingPrompt.cancel}>取消</Button>
            <Button type="button" size="sm" variant="outline" onClick={apiRecordingPrompt.openLogin}>重新打开录制网站</Button>
            <Button type="button" size="sm" onClick={apiRecordingPrompt.resume}>已登录，继续查询</Button>
          </div>
        </UserInputCardFrame> : null}
      </div>
    </div>
  ) : null;
  const automationFileRequest = [...chatAutomations.snapshots.values()].find(snapshot => snapshot.invocation.interaction?.kind === "file" && snapshot.invocation.interaction.groupId === pendingQuestionGroup?.id);
  const planQuestionElement = !legacyCreationHistory && (pendingQuestionGroup || pendingPlanQuestions.length > 0) ? (
    <div style={{ flexShrink: 0, padding: "0 16px 1px", paddingRight: isMobile ? 16 : CHAT_INPUT_RIGHT_PADDING }}>
      <div style={{ width: "100%", maxWidth: "var(--chat-content-width)", margin: "0 auto" }}>
        {pendingQuestionGroup ? automationFileRequest ? <AutomationChatFilePicker key={pendingQuestionGroup.id} snapshot={automationFileRequest} group={pendingQuestionGroup} onAction={handleClarificationAction} /> : <ClarificationGroupCard key={pendingQuestionGroup.id} group={pendingQuestionGroup} onAction={handleClarificationAction} /> : <PlanQuestionCard questions={pendingPlanQuestions} onAnswer={handlePlanQuestionAnswer} />}
      </div>
    </div>
  ) : null;

  const chatInputElement = (
    <ChatInput
      ref={chatInputRef}
      onSend={handleSend}
      onAbort={automationCreation||automation.enabled?()=>{window.dispatchEvent(new CustomEvent("eureka:automation-pause",{detail:{sessionId:session?.id,taskId:automation.task?.id}}));void handleAbort();}:handleAbort}
      automationMode={automation}
      automationPrompt={isEmptyNew && automation.ready && !automation.error && automation.task?.baseApp && automation.applicationName ? { taskId: automation.task.id, text: t("automation.command.modifyPrefill", { name: automation.applicationName, version: automation.task.baseApp.version }) } : undefined}
      onAutomationRetry={automation.retry}
      onAutomationModeChange={legacyCreationHistory || subagent ? undefined : automation.change}
      browserRecordingAvailable={recordingAvailable && !subagent}
      onSteer={agentRunning ? handleSteer : undefined}
      onFollowUp={agentRunning ? handleFollowUp : undefined}
      onPromptWithStreamingBehavior={agentRunning ? handlePromptWithStreamingBehavior : undefined}
      isStreaming={sessionBusy}
      contextControl={contextControl}
      inputLocked={legacyCreationHistory || Boolean(pendingQuestionGroup) || planMode.questions.some((question) => question.status === "pending")}
      model={displayModelValue}
      isAutoModelSelection={isAutoModelSelection}
      modelNames={modelNames}
      modelList={modelList}
      modelsLoading={modelsLoading}
      modelError={modelError}
      modelScopeWarnings={modelScopeWarnings}
      onModelChange={subagent ? undefined : handleModelChange}
      modelSwitching={modelSwitching}
      onCompact={session || isNew ? handleCompact : undefined}
      onAbortCompaction={handleAbortCompaction}
      isCompacting={isCompacting}
      compactError={compactError}
      compactResult={compactResult}
      planMode={planMode}
      onPlanModeChange={!automationCreation && !subagent && (session || isNew) ? handlePlanModeChange : undefined}
      onCancelPlan={session || isNew ? handleAbandonPlan : undefined}
      thinkingLevel={thinkingLevel}
      onThinkingLevelChange={!subagent && (session || isNew) ? handleThinkingLevelChange : undefined}
      availableThinkingLevels={availableThinkingLevels}
      thinkingLevelMap={currentThinkingLevelMap}
      retryInfo={retryInfo}
      queuedMessages={queuedMessages}
      inputHistory={inputHistory}
      onRecallQueue={handleRecallQueue}
      slashCommands={slashCommands}
      slashCommandsLoading={slashCommandsLoading}
      onLoadSlashCommands={subagent ? undefined : loadSlashCommands}
      commandDirectoryKey={commandDirectoryKey}
      commandPreloadActive={keyboardActive}
      onBuiltinCommand={handleBuiltinSlashCommand}
      subagentChat={Boolean(subagent)}
      subagentName={subagent?.name}
      enableSubagentDelegation={enableSubagentDelegation && !subagent && !automationCreation && !legacyCreationHistory && toolPreset !== "none" && Boolean(chatCwd)}
      onAudioUnlock={unlockAudio}
      draftKey={session?.id ?? newSessionDraftKey ?? undefined}
      sessionId={session?.id ?? sessionIdRef.current ?? undefined}
      cwd={chatCwd}
      onOpenReference={onOpenComposerReference}
    />
  );

  if (loading) {
    return (
      <div className="flex h-full min-w-0 flex-col overflow-hidden bg-[var(--chat-bg)]" role="status" aria-busy="true" aria-label={t("chat.loadingSession")}>
        <div className="mx-auto flex w-full max-w-[var(--chat-content-width)] flex-1 flex-col gap-7 overflow-hidden px-6 py-8">
          <div className="flex max-w-[74%] flex-col gap-3"><Skeleton className="h-3.5 w-24" /><Skeleton className="h-3.5 w-full" /><Skeleton className="h-3.5 w-4/5" /><Skeleton className="h-3 w-16" /></div>
          <div className="ml-auto flex w-[min(70%,30rem)] flex-col gap-3 rounded-2xl bg-[var(--bg-panel)] p-4"><Skeleton className="h-3.5 w-full" /><Skeleton className="h-3.5 w-3/4" /><Skeleton className="ml-auto h-3 w-14" /></div>
          <div className="flex max-w-[62%] flex-col gap-3"><Skeleton className="h-3.5 w-20" /><Skeleton className="h-3.5 w-full" /><Skeleton className="h-3.5 w-2/3" /><Skeleton className="h-3 w-12" /></div>
        </div>
      </div>
    );
  }

  if (error || (!data && session && session.messageCount > 0 && historyDisplay.messages.length === 0 && !agentRunning)) {
    return (
      <div className="flex h-full flex-col items-start gap-3 p-5" role="alert">
        <NotificationNotice message={error ?? t("chat.historyNotLoaded")} type="error" />
        <Button type="button" variant="outline" onClick={() => void reloadSession()}>{t("chat.retryHistory")}</Button>
      </div>
    );
  }

  return (
    <div
      className="relative flex h-full min-w-0 flex-col overflow-hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)", background: "var(--chat-bg)" }}
      onDragEnter={archived ? undefined : handleDragEnter}
      onDragOver={archived ? undefined : handleDragOver}
      onDragLeave={archived ? undefined : handleDragLeave}
      onDrop={archived ? undefined : handleDrop}
    >
      {legacyCreationHistory && <div className="border-b border-[var(--border)] px-5 py-3 text-xs text-[var(--text-muted)]">这是旧版创建会话，仅供查看。请在首页普通对话选择“自动化”命令，开始新的创建任务。</div>}
      {subagent && !subagentTarget && <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-5 py-3 text-xs text-[var(--text-muted)]"><BotIcon size={15} aria-hidden="true" />{t("subagents.chatWith", { name: subagent.name })}</div>}
      {archived && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-2 text-xs text-[var(--text-muted)]">
        <span className="flex items-center gap-2"><ArchiveIcon size={14} aria-hidden="true" />{t("archive.readOnly")}</span>
        {onRestoreArchive && <Button size="sm" className="gap-1.5 bg-black text-white dark:bg-white dark:text-black" disabled={restoringArchive} onClick={() => void restoreArchive()}>
          <ArchiveRestoreIcon size={14} aria-hidden="true" />{t(restoringArchive ? "archive.restoring" : "archive.restore")}
        </Button>}
      </div>}
      {isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex animate-[drop-zone-in_0.15s_ease_both] items-center justify-center bg-[rgba(37,99,235,0.06)] backdrop-blur-[1px]">
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {[0, 0.8, 1.6].map((delay) => (
              <div
                key={delay}
                className="absolute h-[720px] w-[720px] rounded-full border-[1.5px] border-solid border-[rgba(37,99,235,0.5)] animate-[drop-ripple_2.4s_ease-out_infinite_backwards]"
                style={{ transformOrigin: "center", animationDelay: `${delay}s` }}
              />
            ))}
          </div>
          <svg
            width="280" height="280" viewBox="0 0 140 140" fill="none" xmlns="http://www.w3.org/2000/svg"
            className="drop-shadow-[0_6px_18px_rgba(37,99,235,0.18)]"
          >
            <rect x="28" y="44" width="84" height="60" rx="8" fill="rgba(37,99,235,0.08)" stroke="rgba(37,99,235,0.50)" strokeWidth="1.8"/>
            <path d="M36 100 L54 72 L68 88 L80 74 L104 100Z" fill="rgba(37,99,235,0.16)" stroke="rgba(37,99,235,0.40)" strokeWidth="1.4" strokeLinejoin="round"/>
            <circle cx="96" cy="58" r="8" fill="rgba(37,99,235,0.22)" stroke="rgba(37,99,235,0.55)" strokeWidth="1.6"/>
            <g stroke="rgba(37,99,235,0.45)" strokeWidth="1.4" strokeLinecap="round">
              <line x1="96" y1="46" x2="96" y2="43"/>
              <line x1="96" y1="70" x2="96" y2="73"/>
              <line x1="84" y1="58" x2="81" y2="58"/>
              <line x1="108" y1="58" x2="111" y2="58"/>
              <line x1="87.5" y1="49.5" x2="85.4" y2="47.4"/>
              <line x1="104.5" y1="66.5" x2="106.6" y2="68.6"/>
              <line x1="104.5" y1="49.5" x2="106.6" y2="47.4"/>
              <line x1="87.5" y1="66.5" x2="85.4" y2="68.6"/>
            </g>
          </svg>
        </div>
      )}

      {!archived && extensionDialog && !readonlyConfirmation && (
        <ExtensionDialog
          request={extensionDialog}
          onRespond={respondToExtensionUi}
        />
      )}

      {!archived && extensionCustomUi && (
        <ExtensionCustomPanel
          request={extensionCustomUi}
          onInput={sendExtensionCustomInput}
        />
      )}

      {isEmptyNew && !subagentTarget ? (
        <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8">
          <div className="w-full max-w-[var(--chat-content-width)]">
            <div className="mb-16 flex justify-center px-4 text-[var(--text)]">
              <div className="flex min-w-0 items-center justify-center gap-4">
                <img
                  src={isDark ? "/icons/logo-white-transparent.png" : "/icons/logo-black-transparent.png"}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  style={{ width: isMobile ? 58 : 76, height: isMobile ? 58 : 76, objectFit: "contain", flex: "0 0 auto" }}
                />
                <div className="min-w-0 text-left">
                  <h1 style={{ margin: 0, fontSize: isMobile ? 24 : 28, fontWeight: 600, letterSpacing: "-0.02em", lineHeight: 1.15, overflowWrap: "anywhere" }}>
                    <HomeGreeting userName={userName} />
                  </h1>
                  <p style={{ margin: "8px 0 0", color: "var(--text-muted)", fontSize: isMobile ? 14 : 16, lineHeight: 1.5 }}>
                    {t("chat.homeSubtitle")}
                  </p>
                </div>
              </div>
            </div>
            {planQuestionElement}
            {chatInputElement}
          </div>
        </div>
      ) : (
      <>
      <div className="relative flex min-w-0 flex-1 overflow-hidden">
        <div ref={scrollContainerRef} className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto pt-4 [scrollbar-width:none]">
          <div style={{ minWidth: 0, minHeight: "100%", display: "flex", flexDirection: "column", padding: `0 ${CHAT_COLUMN_PADDING}px` }}>
            <div ref={messageContentRef} style={{ width: "100%", minWidth: 0, maxWidth: "var(--chat-content-width)", margin: "0 auto", flex: "1 0 auto", display: "flex", flexDirection: "column", justifyContent: "flex-start" }}>
            <ChatTextRevealVisibilityContext.Provider value={revealVisible}>
            <ChatTextRevealContext.Provider value={textReveals}>
            {(() => {
              let streamingConsumed = false;
              // Compaction summaries may anchor a live segment after the last user prompt.
              let lastAnchorIdx = -1;
              for (let i = messages.length - 1; i >= 0; i--) {
                if (!continuationIndices.has(i) && isTaskTurnAnchor(messages[i])) { lastAnchorIdx = i; break; }
              }

              const visibleRefIndexByMessage = new Map<number, number>();
              let refIdx = 0;
              messages.forEach((msg, idx) => {
                if (!continuationIndices.has(idx) && (msg.role === "user" || msg.role === "assistant")) {
                  visibleRefIndexByMessage.set(idx, refIdx++);
                }
              });

              const attachVisibleRef = (refIndex: number) => (el: HTMLDivElement | null) => {
                messageRefs.current[refIndex] = el;
              };

              const renderMessage = (idx: number, options: { attachRef?: boolean; keyPrefix?: string; messageOverride?: AgentMessage; showTimestamp?: boolean; writtenFiles?: WrittenFile[]; renderPlan?: boolean; isStreaming?: boolean; sourceBlockIndices?: number[]; replyAppendix?: ReactNode } = {}): ReactNode => {
                if (continuationIndices.has(idx)) return null;
                const msg = options.messageOverride ?? messages[idx];
                const draft = subagent && subagentSessionId ? readScheduleDraft(msg) : undefined;
                if (draft && subagent && subagentSessionId) {
                  return <SubagentReply key={"schedule-draft-" + draft.id} id={subagent.id} avatar={subagentTarget?.avatar} running={false}>
                    <SubagentScheduleDraftCard draft={draft} botId={subagent.id} sessionId={subagentSessionId}
                      readOnly={archived || messageReadOnly[idx]} confirmed={Boolean(scheduledTasks.confirmedDrafts[draft.id])} onManage={onOpenSubagentSchedules} />
                  </SubagentReply>;
                }
                const prevAssistantEntryId =
                  msg.role === "user" && idx > 0 && messages[idx - 1].role === "assistant"
                    ? entryIds[idx - 1]
                    : editAnchorEntryIds[idx] || undefined;
                const isVisible = msg.role === "user" || msg.role === "assistant";
                const currentRefIdx = visibleRefIndexByMessage.get(idx);
                const keyPrefix = options.keyPrefix ?? "message";
                const readOnly = archived || messageReadOnly[idx];
                let showTimestamp = false;
                if (msg.role === "assistant") {
                  showTimestamp = true;
                  for (let j = idx + 1; j < messages.length; j++) {
                    const r = messages[j].role;
                    if (r === "user") break;
                    if (r === "assistant") { showTimestamp = false; break; }
                  }
                  // Hide on the currently-streaming tail (the streaming bubble owns the live timestamp)
                  if (showTimestamp && streamState.isStreaming && idx === messages.length - 1) {
                    showTimestamp = false;
                  }
                }
                if (options.showTimestamp !== undefined) showTimestamp = options.showTimestamp;
                const messageView = (
                  <MessageView
                    key={`${keyPrefix}-view-${messageKeys[idx]}`}
                    message={msg}
                    slashCommands={slashCommands}
                    isStreaming={options.isStreaming}
                    sourceBlockIndices={options.sourceBlockIndices}
                    toolResults={toolResultsMap}
                    runningToolIds={runningToolIds}
                    modelNames={modelNames}
                    cwd={messageCwd}
                    onOpenFile={onOpenFile}
                    onPreviewRecording={onPreviewRecording}
                    onOpenReference={onOpenComposerReference}
                    entryId={entryIds[idx]}
                    onFork={subagent || readOnly || sessionBusy || isNew || !entryIds[idx] || (!historyHasMore && idx === 0 && msg.role === "user") ? undefined : handleFork}
                    forking={forkingEntryId === entryIds[idx]}
                    onNavigate={readOnly || sessionBusy ? undefined : handleNavigate}
                    prevAssistantEntryId={readOnly || sessionBusy ? undefined : prevAssistantEntryId}
                    onEditContent={readOnly ? undefined : handleEditContent}
                    showTimestamp={showTimestamp}
                    prevTimestamp={idx > 0 ? (messages[idx - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined}
                    sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                    writtenFiles={options.writtenFiles}
                    onOpenChanges={onOpenChanges}
                    replyAppendix={options.replyAppendix}
                    subagentReply={Boolean(subagent)}
                  />
                );
                const canSubmitPlan = planMode.planModeActive
                  && !readOnly
                  && planMode.phase === "planning"
                  && msg.role === "assistant"
                  && (msg as AssistantMessage).stopReason !== "error"
                  && (msg as AssistantMessage).stopReason !== "aborted"
                  && idx === latestAssistantMessageIndex
                  && isDraftPlanEntry(planMode, entryIds, idx)
                  && !sessionBusy
                  && Boolean(onOpenPlanReview)
                  && isReviewablePlan(getAssistantText(msg as AssistantMessage));
                // A final assistant entry may be rendered twice: once for its
                // thinking/tool process and once for its final text. The plan
                // belongs to the final text only, never the process duplicate.
                const sourcePlan = options.renderPlan === false || !entryIds[idx]
                  ? undefined
                  : getSessionPlans(planMode).find((plan) => plan.sourceEntryId === entryIds[idx]);
                // A plan is editable only when both its stable record id and
                // source assistant message match the active plan. The source
                // check also protects legacy snapshots that may share an id.
                const sourcePlanIsCurrent = sourcePlan?.activePlanId === planMode.activePlanId
                  && sourcePlan?.sourceEntryId === planMode.sourceEntryId;
                // Every persisted plan remains inspectable after plan mode ends.
                // Only the active review may open with editing controls; archived,
                // stopped, and executed plans always use the read-only view.
                const currentPlanAction = Boolean(sourcePlan && onOpenPlanReview);
                const planQuestionGroups = groupPlanQuestions(getPlanQuestionsForMessage(msg, planMode.questions)
                  .filter((question) => question.status === "answered"));
                const planMarkdown = sourcePlan?.content ?? (canSubmitPlan ? getAssistantText(msg as AssistantMessage) : "");
                const planPrimaryAction = canSubmitPlan ? {
                  label: t("plan.submitReview"),
                  onClick: async () => {
                    const next = await handleSubmitPlan(planMarkdown, entryIds[idx]);
                    if (next) onOpenPlanReview?.(next, planReviewControls);
                  },
                } : currentPlanAction && sourcePlan ? {
                  label: sourcePlanIsCurrent && sourcePlan.phase === "reviewing" ? t("plan.openReview") : t("plan.view"),
                  onClick: () => onOpenPlanReview?.(sourcePlan, planReviewControls, readOnly || !sourcePlanIsCurrent || sourcePlan.phase !== "reviewing"),
                } : undefined;
                const content = planMarkdown ? (<>
                  <PlanCard
                    id={sourcePlan?.activePlanId ?? `draft-${entryIds[idx] ?? idx}`}
                    markdown={planMarkdown}
                    revision={sourcePlan?.revision}
                    defaultCollapsed={!canSubmitPlan && !sourcePlanIsCurrent}
                    cwd={messageCwd}
                    onOpenFile={onOpenFile}
                    primaryAction={planPrimaryAction}
                  />
                  {options.replyAppendix}
                </>) : messageView;
                const view = planQuestionGroups.length > 0 ? (
                  <div>
                    {content}
                    {planQuestionGroups.map((questions) => (
                      <PlanQuestionCard
                        key={questions[0]?.toolCallId}
                        questions={questions}
                        readOnly
                      />
                    ))}
                  </div>
                ) : content;
                if (!isVisible || options.attachRef === false || currentRefIdx === undefined) return <Fragment key={`${keyPrefix}-${messageKeys[idx]}`}>{view}</Fragment>;
                return (
                  <div key={`${keyPrefix}-${messageKeys[idx]}`} data-history-entry={messageKeys[idx]} ref={attachVisibleRef(currentRefIdx)}>
                    {view}
                  </div>
                );
              };

              const rendered: ReactNode[] = [];
              let nextScheduled = 0;
              const appendScheduledBefore = (timestamp: number) => {
                if (!subagent || !subagentSessionId) return;
                while (nextScheduled < scheduleRuns.length) {
                  const run = scheduleRuns[nextScheduled];
                  if (Date.parse(run.finishedAt ?? run.at) > timestamp) break;
                  nextScheduled++;
                  rendered.push(<SubagentReply key={run.id} id={subagent.id} avatar={subagentTarget?.avatar} running={run.status === "running"}>
                    <SubagentScheduledResultCard run={run} botId={subagent.id} sessionId={subagentSessionId} onManage={onOpenSubagentSchedules} />
                  </SubagentReply>);
                }
              };
              if (subagentTarget && !historyHasMore && loadedGreetingForKey
                && (loadedGreetingForKey.data || (loadedGreetingForKey.loading && messages.length === 0 && !agentRunning))) {
                const idleEmptyChat = messages.length === 0 && !agentRunning && !archived && !streamState.isStreaming;
                rendered.push(
                  <SubagentGreetingBubble
                    key={`subagent-greeting-${greetingKey}`}
                    id={subagentTarget.id}
                    avatar={subagentTarget.avatar}
                    loading={loadedGreetingForKey.loading && !loadedGreetingForKey.data}
                    greeting={loadedGreetingForKey.data}
                    blink={idleEmptyChat}
                  />,
                );
              }
              const persistedDelegationIds = new Set(
                messages.flatMap(message => {
                  const card = subagentDelegationFromMessage(message);
                  return card ? [card.id] : [];
                }),
              );
              const liveDelegations = subagentDelegations.filter(card => !persistedDelegationIds.has(card.id));
              const renderedLiveDelegationIds = new Set<string>();
              let logicalTurnId = "";
              const previousUserTurn = (before: number) => {
                let reply: string | null = null;
                for (let i = before - 1; i >= 0; i--) {
                  if (continuationIndices.has(i)) continue;
                  const prior = messages[i];
                  if (prior.role === "user") return { request: getUserInputText(prior), reply };
                  if (!reply && prior.role === "assistant" && prior.stopReason === "stop") reply = getAssistantText(prior) || null;
                }
              };
              for (let idx = 0; idx < messages.length;) {
                const msg = messages[idx];
                if (msg.timestamp) appendScheduledBefore(msg.timestamp);
                const standaloneDelegation = subagentDelegationFromMessage(msg);
                if (standaloneDelegation) {
                  rendered.push(<SubagentDelegationCard key={standaloneDelegation.id} delegation={standaloneDelegation} />);
                  idx += 1;
                  continue;
                }
                const hasAnchor = isTaskTurnAnchor(msg);
                if (!hasAnchor && !(subagent && msg.role === "assistant")) {
                  rendered.push(renderMessage(idx));
                  idx += 1;
                  continue;
                }

                const userIdx = idx;
                if (msg.role === "user") logicalTurnId = messageKeys[idx];
                let endIdx = userIdx + 1;
                while (endIdx < messages.length && (continuationIndices.has(endIdx) || !isTaskTurnAnchor(messages[endIdx]))) endIdx += 1;

                const isLiveTail = (agentRunning || streamState.isStreaming) && endIdx === messages.length
                  && (userIdx === lastAnchorIdx || (!hasAnchor && lastAnchorIdx < 0));
                if (isLiveTail) streamingConsumed = true;
                const assistantIndices: number[] = [];
                const extraIndices: number[] = [];
                const replayResultIndices: number[] = [];
                const delegationCards = [];
                const sources: TaskPhaseSource[] = [];
                for (let sourceIdx = hasAnchor ? userIdx + 1 : userIdx; sourceIdx < endIdx; sourceIdx++) {
                  if (continuationIndices.has(sourceIdx)) continue;
                  const sourceMessage = messages[sourceIdx];
                  const delegation = subagentDelegationFromMessage(sourceMessage);
                  if (delegation) {
                    delegationCards.push(delegation);
                  } else if (sourceMessage.role === "assistant") {
                    assistantIndices.push(sourceIdx);
                    sources.push({ message: sourceMessage as AssistantMessage, messageIndex: sourceIdx, entryId: entryIds[sourceIdx] });
                  } else if (isRecordingApiReplayResult(sourceMessage)) {
                    replayResultIndices.push(sourceIdx);
                  } else if (sourceMessage.role !== "toolResult") {
                    extraIndices.push(sourceIdx);
                  }
                }
                if (isLiveTail && streamState.isStreaming && streamState.streamingMessage) {
                  sources.push({ message: streamState.streamingMessage, messageIndex: messages.length, isStreaming: true });
                  streamingConsumed = true;
                }
                const protectedPlanIndices = new Set(assistantIndices.filter((sourceIdx) =>
                  entryIds[sourceIdx] && getSessionPlans(planMode).some((plan) => plan.sourceEntryId === entryIds[sourceIdx])
                  && getAssistantText(messages[sourceIdx] as AssistantMessage).length > 0));
                const turn = buildTaskPhases(sources, {
                  running: isLiveTail,
                  toolResults: toolResultsMap,
                  runningToolIds,
                  summaryExcludedMessageIndices: protectedPlanIndices,
                  clarificationGroups,
                });
                if (hasAnchor) rendered.push(renderMessage(userIdx));
                if (liveDelegations.length > 0 && userIdx === lastAnchorIdx && msg.role === "user") {
                  const userText = getUserInputText(msg)?.trim();
                  for (const liveCard of liveDelegations) {
                    if (userText === liveCard.request.trim()) {
                      delegationCards.push(liveCard);
                      renderedLiveDelegationIds.add(liveCard.id);
                    }
                  }
                }
                for (const delegation of delegationCards) rendered.push(<SubagentDelegationCard key={delegation.id} delegation={delegation} />);
                const answer = turn.answerSource;
                const finalAnswer = answer && withAssistantBlocks(answer.message, turn.answerBlockIndices.map(blockIndex => answer.message.content[blockIndex]));
                const text = subagent && finalAnswer && !isLiveTail ? getAssistantText(finalAnswer) : undefined;
                const turnContent = sources.flatMap((source) => source.message.content ?? []);
                const writtenFiles = extractTurnWrittenFiles(turnContent, toolResultsMap, messageCwd);
                const replayResults = isLiveTail ? [] : replayResultIndices.map(sourceIdx => renderMessage(sourceIdx));
                const answerView = answer && finalAnswer ? renderMessage(answer.messageIndex, {
                  messageOverride: finalAnswer, writtenFiles, isStreaming: answer.isStreaming,
                  sourceBlockIndices: turn.answerBlockIndices,
                  keyPrefix: "final-answer", replyAppendix: replayResults.length ? replayResults : undefined,
                }) : null;
                const waitingForInput = isLiveTail && agentPhase?.kind === "waiting_user";
                const linkedAnswer = subagent && answerView ? (
                  <KnowledgeCitations key={messageKeys[userIdx]} messages={messages} start={userIdx} end={endIdx}>{answerView}</KnowledgeCitations>
                ) : answerView;
                const subagentContent = subagent ? linkedAnswer ?? (isLiveTail && <SubagentReplyPending
                  request={getUserInputText(msg)} previousTurn={previousUserTurn(userIdx)} turn={turn}
                  runningToolIds={runningToolIds} toolResults={toolResultsMap} ack={subagentAck} waitingForInput={waitingForInput} />) : undefined;
                let taskView: ReactNode;
                let taskElement: HTMLDivElement | null = null;
                if (turn.phases.length > 0 || subagentContent || (sources.length > 0 && turn.status !== "completed" && turn.status !== "running")) {
                  const tail = sources.at(-1);
                  const turnKey = subagent ? messageKeys[userIdx] : messageKeys[userIdx] + ":" + (isLiveTail ? "live" : tail?.entryId ?? String(tail?.message.timestamp ?? endIdx));
                  taskView = <div key={"task-turn-" + turnKey} ref={(element) => {
                    taskElement = element;
                    for (const sourceIdx of assistantIndices) {
                      if (subagent && sourceIdx === answer?.messageIndex) continue;
                      const refIndex = visibleRefIndexByMessage.get(sourceIdx);
                      if (refIndex === undefined) continue;
                      const current = messageRefs.current[refIndex];
                      if (element && current && element.contains(current)) continue;
                      messageRefs.current[refIndex] = element;
                    }
                  }}>
                    <TaskTurnView turn={turn} toolResults={toolResultsMap} runningToolIds={runningToolIds}
                      subagentReply={subagent ? { content: subagentContent, text, metadata: !isLiveTail && answer && <ProcessMessageMetadata message={answer.message} modelNames={modelNames} /> } : undefined}
                      turnId={logicalTurnId || messageKeys[userIdx]}
                      continuation={endIdx < messages.length && messages[endIdx].role === "custom" && (messages[endIdx] as CustomMessage).customType === "compaction"}
                      archived={archived || messageReadOnly[userIdx]}
                      agentPhase={isLiveTail ? agentPhase : null}
                      cwd={messageCwd} onOpenFile={onOpenFile} sessionId={session?.id ?? sessionIdRef.current ?? undefined} modelNames={modelNames}
                      phaseRef={(phase) => (element) => {
                        for (const sourceIdx of new Set([...phase.summary, ...phase.items].map((ref) => ref.source.messageIndex))) {
                          if (subagent && sourceIdx === answer?.messageIndex) continue;
                          const refIndex = visibleRefIndexByMessage.get(sourceIdx);
                          if (refIndex !== undefined) messageRefs.current[refIndex] = element ?? (subagent ? taskElement : null);
                        }
                      }}
                      renderExtras={(phase) => {
                        const phaseIndex = turn.phases.indexOf(phase);
                        const next = turn.phases[phaseIndex + 1];
                        const start = phaseIndex === 0 ? userIdx : Math.min(...[...phase.summary, ...phase.items].map((ref) => ref.source.messageIndex));
                        const end = next ? Math.min(...[...next.summary, ...next.items].map((ref) => ref.source.messageIndex)) : endIdx;
                        const indices = new Set([...phase.summary, ...phase.items].map((ref) => ref.source.messageIndex));
                        const phaseToolIds = new Set(phase.items.flatMap((ref) => ref.block.type === "toolCall" ? [ref.block.toolCallId] : []));
                        return <>
                          {!subagent && extraIndices.filter((sourceIdx) => sourceIdx >= start && sourceIdx < end).map((sourceIdx) => renderMessage(sourceIdx, { attachRef: false }))}
                          {[...indices].filter((sourceIdx) => sourceIdx < messages.length && !protectedPlanIndices.has(sourceIdx)).flatMap((sourceIdx) =>
                            groupPlanQuestions(getPlanQuestionsForMessage(messages[sourceIdx], planMode.questions).filter((question) => question.status === "answered" && phaseToolIds.has(question.toolCallId)))
                              .map((questions) => <PlanQuestionCard key={questions[0]?.toolCallId} questions={questions} readOnly />))}
                        </>;
                      }} />
                  </div>;
                }
                if (!subagent && taskView) rendered.push(taskView);
                else {
                  for (const sourceIdx of extraIndices) rendered.push(renderMessage(sourceIdx));
                }
                for (const sourceIdx of protectedPlanIndices) {
                  if (sourceIdx !== turn.answerSource?.messageIndex) rendered.push(renderMessage(sourceIdx));
                }
                if (subagent && taskView) {
                  rendered.push(<SubagentReply key={"subagent-reply-" + messageKeys[userIdx]}
                    id={subagent.id} avatar={subagentTarget?.avatar} running={isLiveTail}
                    waitingForInput={waitingForInput}>
                    {taskView}
                  </SubagentReply>);
                } else if (linkedAnswer) rendered.push(linkedAnswer);
                if (!answer && writtenFiles.length > 0) {
                  rendered.push(
                    <div key={`turn-files-${entryIds[userIdx] ?? userIdx}`} className="mb-4">
                      <TurnWrittenFiles files={writtenFiles} cwd={messageCwd} sessionId={session?.id ?? sessionIdRef.current ?? undefined} onOpenFile={onOpenFile} onOpenChanges={onOpenChanges} />
                    </div>,
                  );
                }
                if (!turn.answerSource) rendered.push(...replayResults);
                idx = endIdx;
              }
              appendScheduledBefore(Infinity);
              const unrenderedLiveDelegations = liveDelegations.filter(card => !renderedLiveDelegationIds.has(card.id));
              if (unrenderedLiveDelegations.length > 0) {
                const requestText = unrenderedLiveDelegations[0].request;
                rendered.push(<MessageView key={unrenderedLiveDelegations[0].id + "-request"} message={{
                  role: "user", content: requestText, timestamp: 0,
                }} />);
                for (const liveCard of unrenderedLiveDelegations) {
                  rendered.push(<SubagentDelegationCard key={liveCard.id} delegation={liveCard} />);
                }
              }
              const { startIndex, hasMore } = getVisibleRenderWindow(rendered.length, visibleCount);
              const showSubagentTail = subagent && !streamingConsumed && (agentRunning || streamState.isStreaming);
              const tailMessage = showSubagentTail && streamState.streamingMessage;
              const tailTurn = showSubagentTail ? buildTaskPhases(tailMessage ? [{
                message: tailMessage, isStreaming: true, messageIndex: messages.length,
              }] : [], { running: true, runningToolIds, toolResults: toolResultsMap }) : undefined;
              return (
                <>
                  {(hasMore || historyHasMore) && (
                     <div ref={sentinelRef} data-local-more={String(hasMore)} className="py-3 text-center text-xs text-text-muted">
                       <LabelTooltip content={historyError ?? undefined}><button type="button" disabled={historyLoading} onClick={() => void revealEarlierHistory()}>
                         {historyLoading ? t("chat.historyLoading") : historyError ? t("chat.historyRetry") : hasMore ? t("chat.loadEarlier", { count: startIndex }) : t("chat.historyEarlier")}
                       </button></LabelTooltip>
                    </div>
                  )}
                  {rendered.slice(startIndex)}
                  {showSubagentTail && subagent && tailTurn && (
                    <SubagentReply id={subagent.id} avatar={subagentTarget?.avatar} running waitingForInput={agentPhase?.kind === "waiting_user"}>
                      <TaskTurnView turn={tailTurn} subagentReply={{
                        content: tailMessage && tailTurn.answerSource
                          ? <MessageView message={withAssistantBlocks(tailMessage, tailTurn.answerBlockIndices.map(index => tailMessage.content[index]))}
                            isStreaming subagentReply sourceBlockIndices={tailTurn.answerBlockIndices} modelNames={modelNames} cwd={messageCwd} onOpenFile={onOpenFile} sessionId={session?.id ?? sessionIdRef.current ?? undefined} />
                          : <SubagentReplyPending turn={tailTurn} runningToolIds={runningToolIds} toolResults={toolResultsMap} ack={subagentAck} waitingForInput={agentPhase?.kind === "waiting_user"} />,
                      }} toolResults={toolResultsMap} runningToolIds={runningToolIds} agentPhase={agentPhase}
                        cwd={messageCwd} onOpenFile={onOpenFile} sessionId={session?.id ?? sessionIdRef.current ?? undefined} modelNames={modelNames} />
                    </SubagentReply>
                  )}
                  {!subagent && !streamingConsumed && streamState.isStreaming && hasStreamingContent && streamState.streamingMessage && (
                    <MessageView message={streamState.streamingMessage} isStreaming modelNames={modelNames} cwd={messageCwd} onOpenFile={onOpenFile} sessionId={session?.id ?? sessionIdRef.current ?? undefined} />
                  )}
                  {!subagent && !streamingConsumed && agentRunning && !hasStreamingContent && agentPhase && (
                    <div className="py-2 text-[13px] text-text-muted"><AgentActivityStatus phase={agentPhase} /></div>
                  )}
                </>
              );
            })()}
            </ChatTextRevealContext.Provider>
            </ChatTextRevealVisibilityContext.Provider>
            {bashRunning && !pendingBash && (
              <div className="py-2 text-[13px] text-text-muted">
                <AgentActivityStatus phase={{ kind: "running_command" }} />
              </div>
            )}

            {pendingBash && (
              <MessageView
                message={{
                  role: "bashExecution",
                  command: pendingBash.command,
                  output: "",
                  excludeFromContext: pendingBash.excludeFromContext,
                } as BashExecutionMessage}
                sessionId={session?.id ?? sessionIdRef.current ?? undefined}
              />
            )}

            {!archived && (automation.enabled||data?.hasAutomationTask||authoringSeenSession===session?.id)&&session?.id&&<AutomationAuthoringCard sessionId={session.id}/>}
            <div ref={messagesEndRef} />
            </div>
          </div>
        </div>
        <JumpToLatestButton scrollContainer={scrollContainerRef} content={messageContentRef}
          ready={!loading} rightInset={isMobile ? 0 : CHAT_MINIMAP_WIDTH} onJump={followTail} />
        {isMobile ? null : (
          <ChatMinimap
            messages={presentationMessages}
            streamingMessage={streamState.streamingMessage}
            scrollContainer={scrollContainerRef}
            messageRefs={messageRefs}
            onRevealHistory={revealHistoryForMinimap}
          />
        )}
      </div>

      <div className="relative">
        {!archived && <>
          {recordingQuestionElement}
          {planQuestionElement}
          {chatInputElement}
        </>}
      </div>
      </>
      )}
      {!archived && <ExtensionStatusBar
        statuses={extensionStatuses}
        widgets={extensionWidgets}
      />}
    </div>
  );
}

type ExtensionDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;

function ExtensionDialog({
  request,
  onRespond,
}: {
  request: ExtensionDialogRequest;
  onRespond: (request: ExtensionDialogRequest, response: { value: string } | { confirmed: boolean } | { cancelled: true }) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(request.method === "editor" ? request.prefill ?? "" : "");

  useEffect(() => {
    setValue(request.method === "editor" ? request.prefill ?? "" : "");
  }, [request]);

  const submitValue = () => {
    if (request.method === "confirm") {
      onRespond(request, { confirmed: true });
    } else {
      onRespond(request, { value });
    }
  };

  return (
    <div className="absolute inset-0 z-[90] flex items-center justify-center bg-black/35 p-5 backdrop-blur-[2px] dark:bg-black/60">
      <div
        role="dialog"
        aria-modal="true"
        className="eureka-top-panel-card flex w-[min(560px,100%)] flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text)] shadow-[var(--shadow-floating)]"
      >
        <div className="border-b border-[var(--border)] px-5 py-4">
          <div className="text-base font-medium tracking-[-0.01em] text-[var(--text)]">{request.title}</div>
          <div className="mt-1 font-mono text-[11px] text-[var(--text-dim)]">{t("chat.extensionRequest")}</div>
        </div>

        <div className="p-5">
          {request.method === "confirm" && (
            <div className="whitespace-pre-wrap text-sm leading-6 text-[var(--text-muted)]">{request.message}</div>
          )}
          {request.method === "select" && (
            <div className="grid gap-2">
              {request.options.map((option) => (
                <Button
                  key={option}
                  type="button"
                  variant="outline"
                  onClick={() => onRespond(request, { value: option })}
                  className="h-auto w-full justify-start px-3 py-2.5 text-left text-sm font-normal"
                >
                  {option}
                </Button>
              ))}
            </div>
          )}
          {request.method === "input" && (
            <Input
              autoFocus
              value={value}
              placeholder={request.placeholder}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitValue();
                if (e.key === "Escape") onRespond(request, { cancelled: true });
              }}
            />
          )}
          {request.method === "editor" && (
            <Textarea
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") onRespond(request, { cancelled: true });
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submitValue();
              }}
              className="min-h-[220px] font-mono text-sm leading-relaxed"
            />
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => onRespond(request, { cancelled: true })}>
            {t("chat.cancel")}
          </Button>
          {request.method === "confirm" ? (
            <Button type="button" size="sm" onClick={submitValue}>
              {t("chat.confirm")}
            </Button>
          ) : request.method !== "select" ? (
            <Button type="button" size="sm" onClick={submitValue}>
              {t("chat.submit")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

type ExtensionCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;

function renderAnsiLine(line: string, keyPrefix: string): ReactNode[] {
  return parseAnsiLine(line).map((segment, index) => (
    Object.keys(segment.style).length > 0
      ? <span key={`${keyPrefix}-${index}`} style={segment.style}>{segment.text}</span>
      : segment.text
  ));
}

function ExtensionCustomPanel({
  request,
  onInput,
}: {
  request: ExtensionCustomRequest;
  onInput: (request: ExtensionCustomRequest, data: string) => void;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const displayLines = normalizeCustomPanelLines(request.lines);

  useEffect(() => {
    inputRef.current?.focus();
  }, [request.id]);

  return (
    <div className="absolute inset-0 z-[95] flex items-center justify-center bg-black/35 p-5 backdrop-blur-[2px] dark:bg-black/60">
      <div
        role="dialog"
        aria-modal="true"
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("button")) inputRef.current?.focus();
        }}
        className="eureka-top-panel-card relative max-h-[min(760px,calc(100vh-40px))] w-[min(920px,100%)] overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)] shadow-[var(--shadow-floating)] outline-none"
      >
        <textarea
          ref={inputRef}
           aria-label={t("chat.extensionInput")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onKeyDown={(event) => {
            if (composingRef.current || event.nativeEvent.isComposing) return;
            const data = toTerminalKeyData(event);
            if (!data) return;
            event.preventDefault();
            event.stopPropagation();
            onInput(request, data);
          }}
          onInput={(event) => {
            if (composingRef.current || event.nativeEvent.isComposing) return;
            const text = event.currentTarget.value;
            event.currentTarget.value = "";
            if (text) onInput(request, text);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            const input = event.currentTarget;
            queueMicrotask(() => {
              const text = input.value;
              input.value = "";
              if (text) onInput(request, text);
            });
          }}
          onPaste={(event) => {
            event.preventDefault();
            const text = event.clipboardData.getData("text");
            if (text) onInput(request, asBracketedPaste(text));
          }}
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            padding: 0,
            border: 0,
            opacity: 0,
            pointerEvents: "none",
          }}
        />
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-2.5">
          <div className="text-[13px] font-semibold text-[var(--text)]">{t("chat.extensionPanel")}</div>
          <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={() => onInput(request, "\x03")}>
            {t("chat.close")}
          </Button>
        </div>
        <pre
          style={{
            margin: 0,
            padding: 14,
            maxHeight: "calc(min(760px, 100vh - 40px) - 48px)",
            overflow: "auto",
            background: "var(--bg-panel)",
            color: "var(--text)",
            fontFamily: "var(--font-mono)",
            fontSize: 13,
            lineHeight: 1.45,
            whiteSpace: "pre",
          }}
        >
          {(displayLines.length ? displayLines : [""]).map((line, index, allLines) => (
            <Fragment key={index}>
              {renderAnsiLine(line, `line-${index}`)}
              {index < allLines.length - 1 ? "\n" : null}
            </Fragment>
          ))}
        </pre>
      </div>
    </div>
  );
}
