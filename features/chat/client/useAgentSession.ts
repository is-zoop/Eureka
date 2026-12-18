"use client";
import { fetchLocalRead } from "@/features/files/server/local-read";
import { composerReferenceText } from "@/features/chat/shared/composer-references";
import { useAutomationMode } from "../../automation/client/useAutomationMode";
import type { AutomationLaunchRequest } from "@/features/automation/shared/automation-mode";

import { EMPTY_CLARIFICATION, blockingClarification, type ClarificationState, type ClarificationQueuedInput } from "@/features/chat/shared/clarification";
import { submissionClarificationPreference, rememberClarificationSubmission, forgetClarificationSubmission } from "@/features/chat/shared/clarification-preference";
import type { UserInputResponse } from "@/features/chat/shared/user-input";
import { dedupePlugins, splitPluginSelection, selectionEnvelope, type SelectedPlugin } from "@/features/extensions/shared/plugin-selection";
import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo, useId } from "react";
import { useStreamingState } from "./useStreamingState";
import { COMMAND_DIRECTORY_CHANGED_EVENT } from "./use-command-directory";
import { useSessionHistory } from "../../sessions/client/useSessionHistory";
import type {
  AgentMessage,
  BlockingExtensionUiRequest,
  ExtensionStatusItem,
  ExtensionUiRequest,
  ExtensionWidgetItem,
  SessionInfo,
  SessionHistoryPage,
  SessionTreeNode,
  UserMessage,
} from "@/lib/types";
import { isBlockingExtensionUiRequest } from "@/features/workspace/platform/browser-notifications";
import { normalizeToolCalls } from "@/features/chat/shared/normalize";
import { useChatTailFollow } from "./useChatTailFollow";
import { preserveRunningToolActivity } from "@/features/chat/shared/agent-activity";
import { readSubagentDelegation, readSubagentDelegations, subagentDelegationFromMessage, type SubagentDelegationCard } from "@/features/subagents/shared/subagent-delegation";
import { observeThinkingEvent, observeThinkingSnapshot, finishMessageThinking, transferMessageThinking, bindMessageThinkingTimings } from "@/features/chat/shared/thinking-timing";
import { observeThinkingPreviewEvent, rememberMessageThinkingPreviews, transferThinkingPreviews } from "@/features/chat/shared/thinking-preview-cache";
import { AgentCommandError, DESKTOP_REPLY_SENT_EVENT, isPromptRejectedError, sendAgentCommand } from "@/features/chat/shared/agent-client";
import { requestSubagentChat } from "@/features/subagents/client/subagent-chat";
import type { SubagentChat, SubagentSummary } from "@/features/subagents/shared/subagent";
import { useI18n } from "@/hooks/useI18n";
import { clearDraft, rekeyDraft, restoreDraftSubmission, type ChatDraftReference } from "@/features/chat/shared/draft-store";
import { getPreferredToolPreset, subscribeToolPresetPreference } from "@/features/chat/shared/tool-preset-preference";
import { getToolNamesForPreset, type ToolEntry, type ToolPreset } from "@/features/chat/shared/tool-presets";
import { EMPTY_PLAN_STATE, getPendingPlanQuestion, getPlanDoneIndexes, normalizePlanForReview, PLAN_MODE_COMPLETE_TOOL, type EurekaPlanAnnotation, type EurekaPlanQuestion, type EurekaPlanQuestionResponse, type EurekaPlanState } from "@/features/chat/shared/plan-mode";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { userMessageKey, appendDeliveredUserMessage } from "@/server/agent/prompt-recovery";
import { AgentEventConnection } from "@/features/chat/shared/agent-event-connection";
import { CommandRequestCache } from "@/features/chat/shared/command-request-cache";
import { chatMessageFromEvent } from "@/features/chat/shared/streaming-message";
import { getCachedModelCatalog, getCatalogDefaultModel, getCatalogThinkingPin, loadModelCatalog, type ModelCatalog, type SelectedModel } from "./model-catalog-cache";
import { assistantRevealKey, ChatTextReveals, recordingRevealKey } from "@/features/chat/shared/stream-reveal";
import { BROWSER_RECORDING_MESSAGE } from "@/features/browser-recording/shared/recording-transcript";
import type { ClientAssistantMessageEvent } from "@/features/chat/shared/streaming-message";
import type { RecordingDesktopDispatch, RecordingReplayReply } from "@/features/browser-recording/shared/recording-replay-bridge";
import type { RecordingBrowserTaskResult } from "@/features/browser-recording/shared/recording-archive";
import { isRecordReplayCommand } from "@/features/browser-recording/shared/recording-command";
import { RecordingReplaySubmissions } from "@/features/browser-recording/shared/recording-replay-submissions";

export interface SessionData {
  sessionId: string;
  info?: SessionInfo | null;
  filePath: string;
  totalActiveMs: number;
  tree: SessionTreeNode[];
  leafId: string | null;
  planMode?: EurekaPlanState;
  clarification?: ClarificationState;
  history?: SessionHistoryPage;
  hasAutomationTask?: boolean;
  legacyAutomationCreation?: boolean;
  context: {
    messages: AgentMessage[];
    entryIds: string[];
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
  };
}

interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

interface CompactCommandResult {
  tokensBefore?: number;
  estimatedTokensAfter?: number;
}

interface LastAssistantTextResponse {
  text?: string;
}

type AgentStateResponse = {
  contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
  systemPrompt?: string;
  thinkingLevel?: string;
  isStreaming?: boolean;
  isPromptRunning?: boolean;
  subagentDelegation?: SubagentDelegationCard | SubagentDelegationCard[];
  waitingForUser?: boolean;
  isBashRunning?: boolean;
  isCompacting?: boolean;
  extensionStatuses?: ExtensionStatusItem[];
  extensionWidgets?: ExtensionWidgetItem[];
  queuedMessages?: { steering?: string[]; followUp?: string[] } | null;
  planMode?: EurekaPlanState;
  clarification?: ClarificationState;
};

export interface QueuedMessages {
  steering: string[];
  followUp: string[];
}

function normalizeQueuedMessages(q?: { steering?: string[]; followUp?: string[] } | null): QueuedMessages {
  return { steering: q?.steering ?? [], followUp: q?.followUp ?? [] };
}

function planToolsAreTemporarilyRestricted(plan?: EurekaPlanState): boolean {
  return Boolean(
    plan?.planModeActive
    && (plan.phase === "planning" || plan.phase === "reviewing"),
  );
}

/** Never let an older compatibility/polling snapshot move an executing plan backwards. */
function keepNewestPlanProgress(current: EurekaPlanState, next: EurekaPlanState): EurekaPlanState {
  if (
    current.phase === "executing"
    && next.phase === "executing"
    && current.activePlanId === next.activePlanId
    && next.todos.filter((todo) => todo.done).length < current.todos.filter((todo) => todo.done).length
  ) return current;
  return next;
}

type ExtensionUiDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;
type ExtensionUiCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;
import { notify, type NoticeType } from "@/features/workspace/shared/notification-store";

export type AgentPhase =
  | { kind: "waiting_model" }
  | { kind: "waiting_user" }
  | { kind: "running_command" }
  | { kind: "running_tools"; tools: { id: string; name: string }[] }
  | null;

export interface CompactResultInfo {
  reason: "manual" | "threshold" | "overflow" | "auto" | string;
  tokensBefore: number;
  estimatedTokensAfter: number;
}

export interface SlashCommandInfo {
  organizationCapability?: import("@/features/extensions/shared/organization-capability").OrganizationCapabilityRef;
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
  sourceInfo?: {
    path: string;
    source: string;
    scope: "user" | "project" | "temporary";
    origin: "package" | "top-level";
    baseDir?: string;
  };
}

export type BuiltinSlashCommandResult =
  | { handled: false }
  | { handled: true; message?: string; error?: string; action?: "openSessionStats"; submission?: string };

export interface UseAgentSessionOptions {
  subagentTarget?: SubagentChat;
  onSubagentSessionInvalidated?: () => void;
  automationLaunch?: AutomationLaunchRequest | null;
  onAutomationLaunchHandled?: () => void;
  session: SessionInfo | null;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  onAgentEnd?: () => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string, generateTitle?: boolean) => void;
  onNewSessionFirstMessage?: (sourceDraftKey: string, message: string | null) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  /** Registers an action that lazily starts the session and returns its system prompt. */
  onSystemPromptLoaderChange?: (loader: (() => Promise<void>) | null) => void;
  onSessionStatsPanelOpen?: () => void;
  setToolPreset?: (preset: ToolPreset) => void;
  recordingReplayHandler?: React.RefObject<((request: RecordingDesktopDispatch, sessionId: string, signal: AbortSignal) => Promise<RecordingReplayReply | RecordingBrowserTaskResult>) | null>;
}

export type ThinkingLevelOption = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

const PROMPT_SETTLE_INITIAL_DELAY_MS = 800;
const PROMPT_SETTLE_POLL_MS = 600;
const PROMPT_SETTLE_MAX_MS = 20_000;
const EVENT_STREAM_IDLE_GRACE_MS = 30_000;
const AGENT_STATE_RECONCILE_MS = 15_000;
const BASH_STATE_RECONCILE_MS = 1_000;
const EVENT_STREAM_READY_TIMEOUT_MS = 60_000;
const EVENT_STREAM_RECONNECT_DELAY_MS = 1_000;
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readCompactResult(result: unknown, reason: string): CompactResultInfo | null {
  if (!result || typeof result !== "object") return null;
  const r = result as CompactCommandResult;
  if (typeof r.tokensBefore !== "number" || typeof r.estimatedTokensAfter !== "number") return null;
  return { reason, tokensBefore: r.tokensBefore, estimatedTokensAfter: r.estimatedTokensAfter };
}

function mergeSubagentDelegations(
  current: SubagentDelegationCard[],
  incoming: SubagentDelegationCard[],
): SubagentDelegationCard[] {
  if (incoming.length === 0) return current;
  const next = [...current];
  for (const card of incoming) {
    const byId = next.findIndex(item => item.id === card.id);
    if (byId !== -1) {
      if (next[byId].revision <= card.revision) {
        next[byId] = card;
      }
      continue;
    }
    const optimisticIdx = next.findIndex(item => item.id.startsWith("optimistic:") && item.botId === card.botId);
    if (optimisticIdx !== -1) {
      next[optimisticIdx] = card;
    } else {
      next.push(card);
    }
  }
  return next;
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  insertIfEmpty: (content: string) => void;
  replaceMessage: (message: UserMessage) => void;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  addFiles: (files: File[]) => void;
  addReferences: (references: ChatDraftReference[]) => void;
  rekeyDraft: (previousKey: string, nextKey: string) => void;
  restoreSubmission: (text: string, images?: Array<{ data: string; mimeType: string }>, references?: ChatDraftReference[], targetDraftKey?: string, selectedPlugins?: SelectedPlugin[]) => void;
}

export interface AttachedImage {
  data: string;
  mimeType: string;
  previewUrl: string;
}

const EMPTY_MODEL_CATALOG: Required<Pick<ModelCatalog, "models" | "modelList" | "thinkingLevels" | "thinkingLevelMaps" | "modelScopeWarnings">> = {
  models: {}, modelList: [], thinkingLevels: {}, thinkingLevelMaps: {}, modelScopeWarnings: [],
};

type SlashCommandsResponse = {
  commands?: SlashCommandInfo[];
};

export function useAgentSession(opts: UseAgentSessionOptions) {
  const { t } = useI18n();
  const noticeScope = useId();
  const {
    session, sessionRunning, newSessionCwd, newSessionDraftKey, onAgentEnd, onAttentionNeeded, onSessionCreated, onSessionForked, onNewSessionFirstMessage,
    subagentTarget, onSubagentSessionInvalidated,
    modelsRefreshKey, onBranchDataChange, onSystemPromptChange, onSystemPromptLoaderChange, onSessionStatsPanelOpen, recordingReplayHandler,
  } = opts;
  const recordingReplays = useRef(new RecordingReplaySubmissions());
  const recordedSessionId = session?.id;
  useEffect(() => {
    const submissions = recordingReplays.current;
    return () => submissions.clear();
  }, []);
  useEffect(() => {
    // Promotion publishes the same identity that ensure_session already assigned to the submission.
    if (recordedSessionId) recordingReplays.current.retainSession(recordedSessionId);
  }, [recordedSessionId]);

  const isNew = session === null && newSessionCwd !== null;
  const modelCwd = newSessionCwd ?? session?.cwd ?? "";

  const [data, setData] = useState<SessionData | null>(null);
  const isSubagentChat = Boolean(subagentTarget || session?.subagent || (data?.sessionId === session?.id && data?.info?.subagent));
  const canLoadModelCatalog = !isSubagentChat && (!session || data?.sessionId === session.id);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<string | null>(null);
  const [activeLeafId, setActiveLeafId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [entryIds, setEntryIds] = useState<string[]>([]);
  const [streamState, dispatch] = useStreamingState();
  const [textReveals] = useState(() => new ChatTextReveals());
  const [agentRunning, setAgentRunning] = useState(false);
  const [subagentAck, setSubagentAck] = useState<string | null>(null);
  const [subagentDelegations, setSubagentDelegations] = useState<SubagentDelegationCard[]>([]);
  const [bashRunning, setBashRunning] = useState(false);
  const [pendingBash, setPendingBash] = useState<{ command: string; excludeFromContext: boolean } | null>(null);
  const [catalogSnapshot, setCatalogSnapshot] = useState(() => ({ cwd: modelCwd, data: getCachedModelCatalog(modelCwd) }));
  const [catalogFailure, setCatalogFailure] = useState<{ cwd: string; message: string } | null>(null);
  const modelCatalog = catalogSnapshot.cwd === modelCwd ? catalogSnapshot.data : getCachedModelCatalog(modelCwd);
  const catalogDefaultModel = useMemo(() => getCatalogDefaultModel(modelCatalog), [modelCatalog]);
  const modelError = (catalogFailure?.cwd === modelCwd ? catalogFailure.message : undefined) ?? modelCatalog?.modelError ?? null;
  const modelsLoading = !modelCatalog && !modelError;
  const modelNames = modelCatalog?.models ?? EMPTY_MODEL_CATALOG.models;
  const modelList = modelCatalog?.modelList ?? EMPTY_MODEL_CATALOG.modelList;
  const modelScopeWarnings = modelCatalog?.modelScopeWarnings ?? EMPTY_MODEL_CATALOG.modelScopeWarnings;
  const modelThinkingLevels = modelCatalog?.thinkingLevels ?? EMPTY_MODEL_CATALOG.thinkingLevels;
  const modelThinkingLevelMaps = modelCatalog?.thinkingLevelMaps ?? EMPTY_MODEL_CATALOG.thinkingLevelMaps;
  const activeModelCwdRef = useRef(modelCwd);
  const modelRequestRef = useRef(0);
  activeModelCwdRef.current = modelCwd;
  const [newSessionModel, setNewSessionModel] = useState<SelectedModel | null>(null);
  const [newSessionDefaultModel, setNewSessionDefaultModel] = useState<SelectedModel | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>("default");
  const toolPermissionsRevisionRef = useRef(0);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevelOption>(() =>
    isNew ? (getCatalogThinkingPin(modelCatalog, catalogDefaultModel) as ThinkingLevelOption | undefined) ?? "auto" : "auto",
  );
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  // SSE may report compaction_end before the blocking POST has returned.
  const pendingCompactRef = useRef<string | null>(null);
  const [pendingCompactSession, setPendingCompactSession] = useState<string | null>(null);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactResult, setCompactResult] = useState<CompactResultInfo | null>(null);
  const [waitingForUser, setWaitingForUser] = useState(false);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [slashCommandsLoading, setSlashCommandsLoading] = useState(false);
  const slashCommandCacheRef = useRef(new CommandRequestCache<SlashCommandInfo[]>());
  const slashCommandRequestRef = useRef(0);
  const [sessionStatsOverride, setSessionStatsOverride] = useState<SessionStatsInfo | null>(null);
  const [extensionDialog, setExtensionDialog] = useState<ExtensionUiDialogRequest | null>(null);
  const [extensionCustomUi, setExtensionCustomUi] = useState<ExtensionUiCustomRequest | null>(null);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessages>({ steering: [], followUp: [] });
  const [planMode, setPlanMode] = useState<EurekaPlanState>(EMPTY_PLAN_STATE);
  const [clarification, setClarification] = useState<ClarificationState>(EMPTY_CLARIFICATION);
  const updateClarification = useCallback((next: ClarificationState) => setClarification((current) => next.revision >= current.revision ? next : current), []);

  const eventConnectionRef = useRef<AgentEventConnection | null>(null);
  const eventStreamGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventStreamGraceGenerationRef = useRef(0);
  const eventStreamGraceActiveRef = useRef(false);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  const { display: historyDisplay, hasMore: historyHasMore, loading: historyLoading, error: historyError,
    loadEarlier: loadEarlierHistory, reset: resetHistory, invalidate: invalidateHistory,
    begin: beginHistorySnapshot, current: isCurrentHistorySnapshot, apply: applyHistorySnapshot,
  } = useSessionHistory(messages, entryIds, sessionIdRef);
  const liveMessageRevisionRef = useRef(0);
  const historyRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updateLiveMessages = useCallback((update: (previous: AgentMessage[]) => AgentMessage[]) => {
    liveMessageRevisionRef.current++;
    setMessages(update);
  }, []);
  const sessionPropIdRef = useRef<string | null>(session?.id ?? null);
  const sessionRunningRef = useRef(Boolean(sessionRunning));
  const agentRunningRef = useRef(false);
  const sdkAgentActiveRef = useRef(false);
  const rpcPromptPendingRef = useRef(false);
  const submittingPromptRunIdRef = useRef<number | null>(null);
  const agentActivityVersionRef = useRef(0);
  const notifiedPromptRunIdRef = useRef(-1);
  const bashRunningRef = useRef(false);
  const bashRecoveryIdRef = useRef(0);
  const handleAgentEventRef = useRef<((event: AgentEvent) => void) | null>(null);
  const initialScrollDoneRef = useRef(false);
  const pendingScrollToTailRef = useRef(false);
  const thinkingMessageTimestampRef = useRef<number | undefined>(undefined);
  const { scrollContainerRef, messageContentRef, messagesEndRef, isNearBottomRef, scrollToBottom, scheduleLiveFollow, followTail } = useChatTailFollow({
    active: agentRunning || bashRunning, ready: !loading, contentVersion: messages.length,
  });
  const executeBashRef = useRef<(command: string, excludeFromContext: boolean) => Promise<void> | undefined>(undefined);
  const ensuringNewSessionRef = useRef<Promise<string | null> | null>(null);
  const openedSubagentSessionRef = useRef<SessionInfo | null>(null);
  const newSessionPromotedRef = useRef(false);
  const newSessionModelOverrideRef = useRef<SelectedModel | null>(null);
  const thinkingLevelOverrideRef = useRef<Exclude<ThinkingLevelOption, "auto"> | null>(null);
  const promptRunIdRef = useRef(0);
  const optimisticUserMessageKeyRef = useRef<string | null>(null);
  const modelSwitchPendingRef = useRef(false);
  const draftKeyAliasesRef = useRef(new Map<string, string>());
  const sessionHookMountedRef = useRef(true);
  const planProgressSignatureRef = useRef("");
  const planProgressRequestRef = useRef(0);
  const planCompletionToolCallsRef = useRef(new Set<string>());
  const planSnapshotRequestRef = useRef(0);

  sessionPropIdRef.current = session?.id ?? null;
  sessionRunningRef.current = Boolean(sessionRunning);

  if (!eventConnectionRef.current) {
    eventConnectionRef.current = new AgentEventConnection({
      createSource: (sid) => new EventSource(`/api/agent/${encodeURIComponent(sid)}/events`),
      onEvent: (event) => handleAgentEventRef.current?.(event as AgentEvent),
      shouldMaintain: (sid) => (
        sessionHookMountedRef.current
        && sessionIdRef.current === sid
        && (
          agentRunningRef.current
          || eventStreamGraceActiveRef.current
          || (sessionPropIdRef.current === sid && sessionRunningRef.current)
        )
      ),
      readinessTimeoutMs: EVENT_STREAM_READY_TIMEOUT_MS,
      reconnectDelayMs: EVENT_STREAM_RECONNECT_DELAY_MS,
      onUnexpectedError: (error) => {
        console.error("Failed to maintain the agent event stream:", error);
      },
    });
  }

  const setToolPresetState = opts.setToolPreset ?? setToolPreset;

  useLayoutEffect(() => {
    if (!isNew || isSubagentChat || sessionIdRef.current) return;
    setToolPresetState(getPreferredToolPreset());
    return subscribeToolPresetPreference(() => {
      if (!sessionIdRef.current && !ensuringNewSessionRef.current) setToolPresetState(getPreferredToolPreset());
    });
  }, [isNew, isSubagentChat, setToolPresetState]);

  const currentModel = currentModelOverride ?? data?.context.model ?? pendingModel ?? null;
  const displayModel = isNew ? (newSessionModel ?? newSessionDefaultModel ?? catalogDefaultModel) : currentModel;
  const composerDraftKey = session?.id ?? newSessionDraftKey ?? undefined;

  const resolveComposerDraftKey = useCallback((key: string | undefined) => {
    if (!key) return undefined;
    let resolved = key;
    const visited = new Set<string>();
    while (!visited.has(resolved)) {
      visited.add(resolved);
      const next = draftKeyAliasesRef.current.get(resolved);
      if (!next) break;
      resolved = next;
    }
    return resolved;
  }, []);

  const restoreSubmission = useCallback((
    text: string,
    images: AttachedImage[] | undefined,
    references: ChatDraftReference[] | undefined,
    targetDraftKey: string | undefined,
    selectedPlugins?: SelectedPlugin[],
  ) => {
    const draftImages = images?.map(({ data, mimeType }) => ({ data, mimeType }));
    const destinationDraftKey = resolveComposerDraftKey(targetDraftKey);
    if (
      !sessionHookMountedRef.current
      && !newSessionPromotedRef.current
      && !subagentTarget
      && targetDraftKey === newSessionDraftKey
    ) return;
    const input = opts.chatInputRef?.current;
    if (input) {
      input.restoreSubmission(text, draftImages, references, destinationDraftKey, selectedPlugins);
    } else if (destinationDraftKey) {
      restoreDraftSubmission(destinationDraftKey, text, draftImages, references, selectedPlugins);
    }
  }, [newSessionDraftKey, opts.chatInputRef, resolveComposerDraftKey, subagentTarget]);

  const sessionStats = useMemo(() => {
    if (sessionStatsOverride) {
      return { ...sessionStatsOverride, totalActiveMs: data?.totalActiveMs };
    }
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    let cost = 0;
    let userMessages = 0;
    let assistantMessages = 0;
    let toolResults = 0;
    let toolCalls = 0;
    for (const msg of messages) {
      if (msg.role === "user") userMessages += 1;
      if (msg.role === "toolResult") toolResults += 1;
      if (msg.role !== "assistant") continue;
      assistantMessages += 1;
      const u = (msg as import("@/lib/types").AssistantMessage).usage;
      toolCalls += (msg as import("@/lib/types").AssistantMessage).content.filter((c) => c.type === "toolCall").length;
      if (!u) continue;
      tokens.input += u.input ?? 0;
      tokens.output += u.output ?? 0;
      tokens.cacheRead += u.cacheRead ?? 0;
      tokens.cacheWrite += u.cacheWrite ?? 0;
      cost += u.cost?.total ?? 0;
    }
    tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    if (tokens.total === 0 && messages.length === 0) return null;
    return {
      sessionFile: data?.filePath || undefined,
      sessionId: sessionIdRef.current ?? session?.id ?? "",
      sessionName: session?.name,
      userMessages,
      assistantMessages,
      toolCalls,
      toolResults,
      totalMessages: messages.length,
      tokens,
      cost,
      totalActiveMs: data?.totalActiveMs,
      ...(contextUsage ? { contextUsage } : {}),
    } satisfies SessionStatsInfo;
  }, [messages, sessionStatsOverride, contextUsage, data?.filePath, data?.totalActiveMs, session?.id, session?.name]);

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false, reload = false, recordingRefresh = false, isExpected: () => boolean = () => true): Promise<{ running: boolean; state?: AgentStateResponse } | null> => {
    const historyRequest = beginHistorySnapshot();
    const messageRevision = liveMessageRevisionRef.current;
    const requestedRun = promptRunIdRef.current;
    let messagesLoaded = false;
    try {
      if (showLoading) setLoading(true);
      const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", includeHistory: "1" });
      if (reload) params.set("reload", "1");
      const url = `/api/sessions/${encodeURIComponent(sid)}?${params}`;
      const res = recordingRefresh ? await fetchLocalRead(url, { timeoutMs: 30000 })
        : await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30000) });
      if (sessionIdRef.current !== sid || !isCurrentHistorySnapshot(historyRequest) || !isExpected()) return null;
      if (res.status === 404) {
        if (recordingRefresh) throw new Error("录制会话暂时无法读取。");
        if (showLoading) {
          setData(null);
          setActiveLeafId(null);
          setMessages([]);
          setError("这条会话暂时没有找到，可能是列表或路径缓存尚未更新。请点击重新读取。");
        }
        return null;
      }
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "会话读取未获授权，请确认当前登录后重新读取。" : `会话读取失败（HTTP ${res.status}），请重新读取。`);
      const d = await res.json() as SessionData;
      if (sessionIdRef.current !== sid) return null;
      if (!isCurrentHistorySnapshot(historyRequest) || requestedRun !== promptRunIdRef.current || !isExpected()) return null;
      if (messageRevision !== liveMessageRevisionRef.current) {
        if (historyRetryTimerRef.current === null) historyRetryTimerRef.current = setTimeout(() => {
          historyRetryTimerRef.current = null;
          if (sessionIdRef.current === sid && isCurrentHistorySnapshot(historyRequest) && isExpected()) void loadSession(sid, showLoading, includeState, reload, recordingRefresh, isExpected);
        }, 150);
        return null;
      }
      const persistedMessages = d.context.messages;
      persistedMessages.forEach((message, index) => {
        if (message.role === "assistant") {
          rememberMessageThinkingPreviews(sid, message, d.context.entryIds?.[index]);
          bindMessageThinkingTimings(sid, message, d.context.entryIds?.[index]);
        }
      });
      setData(d);
      setActiveLeafId(d.leafId);
      applyHistorySnapshot(d.history, persistedMessages.length);
      setMessages(persistedMessages);
      setEntryIds(d.context.entryIds ?? []);
      if (d.planMode !== undefined) setPlanMode(d.planMode);
      if (d.clarification !== undefined) {
        setClarification(d.clarification);
        setQueuedMessages({ steering: d.clarification.queue.filter((q) => q.behavior === "steer").map((q) => selectionEnvelope(q.message, q.selectedPlugins ?? [])), followUp: d.clarification.queue.filter((q) => q.behavior === "followUp").map((q) => selectionEnvelope(q.message, q.selectedPlugins ?? [])) });
      }
      setCurrentModelOverride((current) => modelSwitchPendingRef.current ? current : null);
      setError(null);
      if (d.context.thinkingLevel && d.context.thinkingLevel !== "off") {
        setThinkingLevel(d.context.thinkingLevel as ThinkingLevelOption);
      }

      messagesLoaded = true;
      if (showLoading) setLoading(false);
      if (!includeState) return null;

      try {
        const stateRes = await fetch(`/api/sessions/${encodeURIComponent(sid)}/state`);
        if (!stateRes.ok) throw new Error(`HTTP ${stateRes.status}`);
        const agentState = await stateRes.json() as { running: boolean; state?: AgentStateResponse };
        if (sessionIdRef.current !== sid) return null;
        if (!isCurrentHistorySnapshot(historyRequest) || requestedRun !== promptRunIdRef.current || !isExpected()) return null;

        const liveState = agentState.state;
        if (liveState) {
          const delegations = readSubagentDelegations(liveState.subagentDelegation);
          if (liveState.isPromptRunning && delegations.length > 0) {
            setSubagentDelegations(current => mergeSubagentDelegations(current, delegations));
          }
          if (liveState.contextUsage !== undefined) setContextUsage(liveState.contextUsage ?? null);
          if (liveState.systemPrompt !== undefined) setSystemPrompt(liveState.systemPrompt ?? null);
          if (liveState.thinkingLevel !== undefined) setThinkingLevel((liveState.thinkingLevel as ThinkingLevelOption) ?? "auto");
          if (liveState.extensionStatuses !== undefined) setExtensionStatuses(liveState.extensionStatuses ?? []);
          if (liveState.extensionWidgets !== undefined) setExtensionWidgets(liveState.extensionWidgets ?? []);
          if (liveState.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(liveState.queuedMessages));
          if (liveState.planMode !== undefined) setPlanMode(liveState.planMode);
          if (liveState.clarification !== undefined) updateClarification(liveState.clarification);
        } else if (!agentState.running) {
          if (!d.clarification?.queue.length) setQueuedMessages({ steering: [], followUp: [] });
        }
        return agentState;
      } catch (e) {
        console.error("Failed to load agent state:", e);
        return null;
      }
    } catch (e) {
      if (sessionIdRef.current === sid && isCurrentHistorySnapshot(historyRequest) && isExpected()) {
        const message = e instanceof DOMException && e.name === "TimeoutError" ? "会话读取超时，请稍后重新读取。" : e instanceof Error ? e.message : String(e);
        if (recordingRefresh) notify({ type: "warning", message: `录制消息已保存。读取会话历史时遇到问题。${message}` });
        else setError(message);
      }
      return null;
    } finally {
      if (showLoading && !messagesLoaded && sessionIdRef.current === sid && isCurrentHistorySnapshot(historyRequest)) setLoading(false);
    }
  }, [updateClarification, beginHistorySnapshot, isCurrentHistorySnapshot, applyHistorySnapshot]);

  const loadContext = useCallback(async (sid: string, leafId: string | null) => {
    const request = beginHistorySnapshot();
    setLoading(true);
    try {
      const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", includeHistory: "1" });
      if (leafId) params.set("leafId", leafId);
      const url = `/api/sessions/${encodeURIComponent(sid)}/context?${params}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json() as { context: { messages: AgentMessage[]; entryIds: string[] }; history?: SessionHistoryPage; clarification?: ClarificationState };
      d.context.messages.forEach((message, index) => {
        if (message.role === "assistant") {
          rememberMessageThinkingPreviews(sid, message, d.context.entryIds[index]);
          bindMessageThinkingTimings(sid, message, d.context.entryIds[index]);
        }
      });
      if (sessionIdRef.current !== sid) return;
      if (!isCurrentHistorySnapshot(request)) return;
      applyHistorySnapshot(d.history, d.context.messages.length);
      setSubagentDelegations([]);
      setError(null);
      setMessages(d.context.messages);
      setEntryIds(d.context.entryIds ?? []);
      setClarification(d.clarification ?? EMPTY_CLARIFICATION);
    } catch (e) {
      console.error("Failed to load context:", e);
      if (sessionIdRef.current === sid && isCurrentHistorySnapshot(request)) setError(String(e));
    } finally {
      if (sessionIdRef.current === sid && isCurrentHistorySnapshot(request)) setLoading(false);
    }
  }, [beginHistorySnapshot, isCurrentHistorySnapshot, applyHistorySnapshot]);

  const loadTools = useCallback(async (sid: string, options: { preservePreset?: boolean } = {}) => {
    const revision = toolPermissionsRevisionRef.current;
    try {
      const tools = await sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" });
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return false;
      if (toolPermissionsRevisionRef.current !== revision) return Boolean(tools);
      // Planning and review deliberately expose a reduced, read-only runtime
      // tool set. That temporary restriction must never overwrite the user's
      // normal composer preset.
      if (tools && !options.preservePreset) {
        const { getPresetFromTools } = await import("@/features/chat/shared/tool-presets");
        setToolPresetState(getPresetFromTools(tools));
      }
      return Boolean(tools);
    } catch (e) {
      console.error("Failed to load tools:", e);
      return false;
    }
  }, [setToolPresetState]);

  const promoteNewSession = useCallback((messageCount = 0, firstMessage = "(no messages)", path = "", generateTitle = false) => {
    const sid = sessionIdRef.current;
    if (!isNew || !newSessionCwd || !sid || newSessionPromotedRef.current) return;
    newSessionPromotedRef.current = true;
    const provisionalDraftKey = newSessionDraftKey;
    if (!provisionalDraftKey) return;
    if (provisionalDraftKey !== sid) {
      draftKeyAliasesRef.current.set(provisionalDraftKey, sid);
      const input = opts.chatInputRef?.current;
      if (input) input.rekeyDraft(provisionalDraftKey, sid);
      else rekeyDraft(provisionalDraftKey, sid);
    }
    const subagentSession = openedSubagentSessionRef.current;
    onSessionCreated?.(subagentSession ?? {
      id: sid,
      path,
      cwd: newSessionCwd,
      name: undefined,
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount,
      firstMessage,
      transient: !path,
    }, provisionalDraftKey, !subagentSession && generateTitle);
  }, [isNew, newSessionCwd, newSessionDraftKey, onSessionCreated, opts.chatInputRef]);

  const ensureNewSession = useCallback(async (fromPrompt = false) => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!isNew || !newSessionCwd) return sessionIdRef.current;
    if (subagentTarget && !fromPrompt) return null;
    if (ensuringNewSessionRef.current) return ensuringNewSessionRef.current;

    const promise = (async () => {
      if (subagentTarget) {
        try {
          const { session: chat } = await requestSubagentChat(subagentTarget.id, { create: true });
          if (!chat) throw new Error();
          openedSubagentSessionRef.current = chat;
          sessionIdRef.current = chat.id;
          return chat.id;
        } catch (error) {
          const code = error instanceof Error && ["chatDirectoryUnavailable", "notFound"].includes(error.message) ? error.message : "chatOpenFailed";
          throw new Error(t(`subagents.${code}`));
        }
      }
      // Only send explicit user overrides. The server resolves the current
      // enabledModels scope atomically with AgentSession construction.
      const selectedModel = newSessionModelOverrideRef.current;
      const selectedThinkingLevel = thinkingLevelOverrideRef.current;
      if (selectedModel) setPendingModel(selectedModel);
      const initialToolPreset = getPreferredToolPreset();
      const toolNames = getToolNamesForPreset(initialToolPreset);
      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: newSessionCwd,
          type: "ensure_session",
          toolNames,
          ...(selectedModel ? { provider: selectedModel.provider, modelId: selectedModel.modelId } : {}),
          ...(selectedThinkingLevel
            ? { thinkingLevel: selectedThinkingLevel }
            : {}),
        }),
      });
      const result = await res.json().catch(() => null) as {
        sessionId: string;
        model?: SelectedModel | null;
        thinkingLevel?: ThinkingLevelOption;
        error?: string;
      } | null;
      if (!res.ok) throw new Error(result?.error ?? `HTTP ${res.status}`);
      if (!result?.sessionId) throw new Error("The server did not return a session id.");
      const realId = result.sessionId;
      sessionIdRef.current = realId;
      setToolPresetState(initialToolPreset);
      if (result.model && newSessionModelOverrideRef.current === selectedModel) {
        setPendingModel(result.model);
        if (!selectedModel) setNewSessionDefaultModel(result.model);
      }
      if (
        result.thinkingLevel
        && thinkingLevelOverrideRef.current === selectedThinkingLevel
      ) {
        setThinkingLevel(result.thinkingLevel);
      }
      return realId;
    })();

    ensuringNewSessionRef.current = promise;
    try {
      return await promise;
    } finally {
      ensuringNewSessionRef.current = null;
    }
  }, [isNew, newSessionCwd, setToolPresetState, subagentTarget, t]);

  // Opening the System panel is also allowed to initialize an otherwise dormant
  // session. This is deliberately a non-prompt command: it creates no message
  // or model run, but lets users inspect the exact prompt before sending one.
  const loadSystemPrompt = useCallback(async () => {
    const sid = sessionIdRef.current ?? await ensureNewSession();
    if (!sid) return;

    const state = await sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" });
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
    setSystemPrompt(state.systemPrompt ?? "");
  }, [ensureNewSession]);

  const loadSlashCommands = useCallback(async (force = false) => {
    const sid = sessionIdRef.current;
    const cwd = session?.cwd ?? newSessionCwd;
    if (!cwd) return [] as SlashCommandInfo[];
    const key = sid ?? cwd;
    const cache = slashCommandCacheRef.current;
    const cached = cache.peek(key);
    if (!force && cached && cache.isFresh(key)) { setSlashCommands(cached); return cached; }
    const request = ++slashCommandRequestRef.current;
    if (!cached) setSlashCommandsLoading(true);
    try {
      const commands = await cache.load(key, async () => {
        const params = new URLSearchParams({ cwd });
        if (sid) params.set("sessionId", sid);
        if (force) params.set("force", "1");
        const res = await fetchLocalRead(`/api/commands?${params}`, { timeoutMs: 15_000 });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as SlashCommandsResponse;
        return data.commands ?? [];
      }, force);
      if (sessionHookMountedRef.current && sessionIdRef.current === sid && slashCommandRequestRef.current === request) setSlashCommands(commands);
      return commands;
    } catch (e) {
      console.error("Failed to load slash commands:", e);
      return cached ?? [] as SlashCommandInfo[];
    } finally {
      if (sessionHookMountedRef.current && slashCommandRequestRef.current === request) setSlashCommandsLoading(false);
    }
  }, [session?.cwd, newSessionCwd]);

  useEffect(() => {
    slashCommandCacheRef.current.invalidate();
    slashCommandRequestRef.current++;
    setSlashCommandsLoading(false);
  }, [agentRunning, modelsRefreshKey]);

  // Warm the metadata directory while opening the chat, without starting an agent.
  useEffect(() => {
    if (!isSubagentChat) void loadSlashCommands();
  }, [isSubagentChat, loadSlashCommands, modelsRefreshKey]);

  const cancelEventStreamGrace = useCallback(() => {
    eventStreamGraceGenerationRef.current += 1;
    eventStreamGraceActiveRef.current = false;
    if (eventStreamGraceTimerRef.current) {
      clearTimeout(eventStreamGraceTimerRef.current);
      eventStreamGraceTimerRef.current = null;
    }
  }, []);

  const closeEvents = useCallback(() => {
    eventConnectionRef.current?.close();
  }, []);

  const ensureEventsConnected = useCallback((sid: string) => (
    eventConnectionRef.current!.ensureConnected(sid)
  ), []);

  const maintainEventsConnected = useCallback((sid: string) => {
    eventConnectionRef.current!.maintain(sid);
  }, []);

  // A different browser can start this session after it was opened here.
  // The sidebar's lightweight running-state poll gives us a cheap signal to
  // attach to the existing SSE stream without adding another synchronization
  // protocol to the chat.
  useEffect(() => {
    if (!session?.id || !sessionRunning) return;
    maintainEventsConnected(session.id);
    return () => {
      if (
        sessionIdRef.current === session.id
        && !agentRunningRef.current
        && !eventStreamGraceActiveRef.current
        && (sessionPropIdRef.current !== session.id || !sessionRunningRef.current)
      ) {
        eventConnectionRef.current?.close();
      }
    };
  }, [maintainEventsConnected, session?.id, sessionRunning]);

  const respondToExtensionUi = useCallback(async (
    request: ExtensionUiDialogRequest,
    response: { value: string } | { confirmed: boolean } | { cancelled: true },
  ) => {
    const sid = sessionIdRef.current;
    setExtensionDialog((current) => current?.id === request.id ? null : current);
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_response",
        id: request.id,
        ...response,
      });
    } catch (e) {
      console.error("Failed to send extension UI response:", e);
    }
  }, []);

  const sendExtensionCustomInput = useCallback(async (request: ExtensionUiCustomRequest, data: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_input",
        id: request.id,
        data,
      });
    } catch (e) {
      console.error("Failed to send extension custom UI input:", e);
    }
  }, []);

  const addNotice = useCallback((notice: { id?: string; message: string; type?: NoticeType }) => {
    const message = notice.message.trim();
    if (!message) return;
    notify({ ...notice, message, id: notice.id ? `session:${sessionIdRef.current}:${/^(prompt|extension)-error:/.test(notice.id) ? noticeScope + ":" : ""}${notice.id}` : undefined });
  }, [noticeScope]);

  const automation = useAutomationMode({ draftKey: composerDraftKey, sessionId: session?.id ?? null, launchRequest: opts.automationLaunch, onLaunchHandled: opts.onAutomationLaunchHandled, recover: data?.hasAutomationTask === true, busy: agentRunning || bashRunning, planActive: planMode.planModeActive || planMode.phase === "executing", toolsOff: toolPreset === "none", notify: message => addNotice({ type: "warning", message }) });

  const handleExtensionUiRequest = useCallback((request: ExtensionUiRequest) => {
    if (isBlockingExtensionUiRequest(request)) onAttentionNeeded?.(request);

    switch (request.method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        setExtensionDialog(request);
        break;
      case "notify": {
        addNotice({
          id: request.id,
          message: request.message,
          type: request.notifyType ?? "info",
        });
        break;
      }
      case "setStatus":
        setExtensionStatuses((prev) => {
          const rest = prev.filter((item) => item.key !== request.statusKey);
          return request.statusText !== undefined
            ? [...rest, { key: request.statusKey, text: request.statusText }]
            : rest;
        });
        break;
      case "setWidget":
        setExtensionWidgets((prev) => {
          const rest = prev.filter((item) => item.key !== request.widgetKey);
          return request.widgetLines
            ? [...rest, {
                key: request.widgetKey,
                lines: request.widgetLines,
                placement: request.widgetPlacement ?? "aboveEditor",
              }]
            : rest;
        });
        break;
      case "setTitle":
        if (request.title) document.title = request.title;
        break;
      case "set_editor_text":
        opts.chatInputRef?.current?.insertText(request.text);
        break;
      case "custom":
        setExtensionCustomUi((current) => {
          if (request.closed) return current?.id === request.id ? null : current;
          return request;
        });
        break;
    }
  }, [addNotice, onAttentionNeeded, opts.chatInputRef]);

  const settleUiStage = useCallback(() => {
    const wasRunning = agentRunningRef.current;
    agentActivityVersionRef.current++;
    finishMessageThinking(sessionIdRef.current ?? undefined, thinkingMessageTimestampRef.current, Date.now(), true);
    thinkingMessageTimestampRef.current = undefined;
    agentRunningRef.current = false;
    setAgentRunning(false);
    setAgentPhase(null);
    setSubagentAck(null);
    setRetryInfo(null);
    dispatch({ type: "end" });
    return wasRunning;
  }, [dispatch]);

  const notifyPromptStage = useCallback((runId: number) => {
    if (notifiedPromptRunIdRef.current === runId) return false;
    notifiedPromptRunIdRef.current = runId;
    onAgentEnd?.();
    return true;
  }, [onAgentEnd]);

  const scheduleEventStreamClose = useCallback((sid: string) => {
    cancelEventStreamGrace();
    eventStreamGraceActiveRef.current = true;
    const generation = eventStreamGraceGenerationRef.current;

    const checkServerIdle = async () => {
      if (
        generation !== eventStreamGraceGenerationRef.current
        || sessionIdRef.current !== sid
        || !eventStreamGraceActiveRef.current
      ) return;

      try {
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { running?: boolean; state?: AgentStateResponse };
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;

        const state = data.state;
        const promptActive = Boolean(data.running && state && (state.isStreaming || state.isPromptRunning));
        if (promptActive) {
          eventStreamGraceActiveRef.current = false;
          eventStreamGraceTimerRef.current = null;
          sdkAgentActiveRef.current = Boolean(state?.isStreaming);
          rpcPromptPendingRef.current = Boolean(state?.isPromptRunning);
          agentRunningRef.current = true;
          setAgentRunning(true);
          setWaitingForUser(state?.waitingForUser === true);
          setAgentPhase(state?.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
          return;
        }

        if (data.running && state?.isCompacting) {
          setIsCompacting(true);
          eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
          return;
        }

        eventStreamGraceActiveRef.current = false;
        eventStreamGraceTimerRef.current = null;
        closeEvents();
      } catch {
        // Keep the stream alive while state cannot be verified.
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;
        eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
      }
    };

    eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), EVENT_STREAM_IDLE_GRACE_MS);
  }, [cancelEventStreamGrace, closeEvents]);

  useEffect(() => {
    const syncDesktopReply = (event: Event) => {
      const sid = sessionIdRef.current;
      if (!sid || (event as CustomEvent<string>).detail !== sid) return;
      if (!agentRunningRef.current) scheduleEventStreamClose(sid);
      maintainEventsConnected(sid);
      void loadSession(sid);
    };
    window.addEventListener(DESKTOP_REPLY_SENT_EVENT, syncDesktopReply);
    return () => window.removeEventListener(DESKTOP_REPLY_SENT_EVENT, syncDesktopReply);
  }, [loadSession, maintainEventsConnected, scheduleEventStreamClose]);

  const finishPromptWithoutStream = useCallback(async (sid: string | null = sessionIdRef.current, runId = promptRunIdRef.current, activityVersion = agentActivityVersionRef.current) => {
    // Bail out before loadSession too: a stale finish for a previous run
    // must not overwrite the messages of the run currently streaming.
    const isExpected = () => promptRunIdRef.current === runId
      && submittingPromptRunIdRef.current !== runId
      && agentActivityVersionRef.current === activityVersion
      && sessionIdRef.current === sid;
    if (!isExpected()) return;
    try {
      if (sid) await loadSession(sid, false, false, false, false, isExpected);
    } finally {
      if (!isExpected()) return;
      const promptWasPending = rpcPromptPendingRef.current;
      const agentWasActive = sdkAgentActiveRef.current;
      recordingReplays.current.clear();
      rpcPromptPendingRef.current = false;
      sdkAgentActiveRef.current = false;
      optimisticUserMessageKeyRef.current = null;
      const wasRunning = settleUiStage();
      if (promptWasPending) {
        notifyPromptStage(runId);
      } else if (agentWasActive && wasRunning) {
        onAgentEnd?.();
      }
      if (sid) scheduleEventStreamClose(sid);
    }
  }, [loadSession, notifyPromptStage, onAgentEnd, scheduleEventStreamClose, settleUiStage]);

  const waitForPromptSettlement = useCallback(async (sid: string, runId = promptRunIdRef.current) => {
    await delay(PROMPT_SETTLE_INITIAL_DELAY_MS);
    const startedAt = Date.now();

    while (agentRunningRef.current && Date.now() - startedAt < PROMPT_SETTLE_MAX_MS) {
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
      const activityVersion = agentActivityVersionRef.current;
      try {
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`);
        if (res.ok) {
          const data = await res.json() as { running?: boolean; state?: AgentStateResponse };
          const state = data.state;
          if (activityVersion === agentActivityVersionRef.current
            && (!data.running || !state || (!state.isStreaming && !state.isPromptRunning))) {
            await finishPromptWithoutStream(sid, runId, activityVersion);
            return;
          }
        }
      } catch {
        // SSE remains the primary completion path.
      }
      await delay(PROMPT_SETTLE_POLL_MS);
    }
  }, [finishPromptWithoutStream]);

  const waitForBashSettlement = useCallback(async (sid: string) => {
    const recoveryId = bashRecoveryIdRef.current + 1;
    bashRecoveryIdRef.current = recoveryId;

    while (
      bashRunningRef.current
      && bashRecoveryIdRef.current === recoveryId
      && sessionIdRef.current === sid
    ) {
      await delay(BASH_STATE_RECONCILE_MS);
      try {
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`);
        if (!res.ok) continue;
        const data = await res.json() as { state?: AgentStateResponse };
        if (data.state?.isBashRunning) continue;

        await loadSession(sid);
        if (bashRecoveryIdRef.current !== recoveryId || sessionIdRef.current !== sid) return;
        bashRunningRef.current = false;
        setBashRunning(false);
        setPendingBash(null);
        return;
      } catch {
        // Keep polling while the page is mounted; network recovery is transparent.
      }
    }
  }, [loadSession]);

  // Reconcile client streaming state with the server. When SSE events are
  // missed (network drop, mobile tab backgrounded, half-open connection),
  // agent_end never arrives and the UI stays in streaming state forever.
  // If the server reports idle while we still think it's running, finish
  // through the same settlement path used by non-streaming prompts.
  const reconcileAgentState = useCallback(async (sid: string) => {
    if (!agentRunningRef.current || sessionIdRef.current !== sid) return;
    const runId = promptRunIdRef.current;
    // The runtime can still be idle while we connect or wait for preflight.
    if (submittingPromptRunIdRef.current === runId) return;
    const activityVersion = agentActivityVersionRef.current;
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`);
      if (!res.ok) return;
      const data = await res.json() as { running?: boolean; state?: AgentStateResponse };
      // A slow response can straddle a run boundary (previous run finished
      // and the user already started the next one while this request was in
      // flight) — everything in it is stale, drop it.
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
      if (activityVersion !== agentActivityVersionRef.current) return;
      const state = data.state;
      // Mirror compaction state unconditionally: a missed compaction_end
      // would otherwise leave the "Stop compaction" UI stuck. No state
      // (wrapper destroyed) means nothing is compacting.
      setIsCompacting(state?.isCompacting ?? false);
      setQueuedMessages(normalizeQueuedMessages(state?.queuedMessages));
      if (state?.clarification !== undefined) updateClarification(state.clarification);
      if (state?.planMode !== undefined) setPlanMode((current) => keepNewestPlanProgress(current, state.planMode!));
      const busy = data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting);
      if (busy) {
        sdkAgentActiveRef.current = Boolean(state.isStreaming);
        rpcPromptPendingRef.current = Boolean(state.isPromptRunning);
        return;
      }
      if (!agentRunningRef.current) return;
      if (state) {
        if (state.contextUsage !== undefined) setContextUsage(state.contextUsage ?? null);
        if (state.systemPrompt !== undefined) setSystemPrompt(state.systemPrompt ?? null);
        setWaitingForUser(state.waitingForUser === true);
        if (state.extensionStatuses !== undefined) setExtensionStatuses(state.extensionStatuses ?? []);
        if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
      }
      await finishPromptWithoutStream(sid, runId, activityVersion);
    } catch {
      // Network still down — the next poll / visibility / online tick retries.
    }
  }, [finishPromptWithoutStream, updateClarification]);

  // Recovery net for missed SSE events: while the agent is running, verify
  // against the server periodically and whenever the tab returns to the
  // foreground or the network comes back.
  useEffect(() => {
    if (!agentRunning) return;
    const reconcile = () => {
      // Read the ref on every tick: for brand-new sessions the id is
      // assigned only after ensure_session returns.
      const sid = sessionIdRef.current;
      if (sid) void reconcileAgentState(sid);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reconcile();
    };
    const interval = setInterval(reconcile, AGENT_STATE_RECONCILE_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", reconcile);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", reconcile);
    };
  }, [agentRunning, reconcileAgentState]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [updateClarification, agentRunning]);

  const acceptRecordingTask = useCallback((request: Extract<ExtensionUiRequest, { method: "recordingApiReplay" }>) => {
    const handler = recordingReplayHandler?.current;
    const sid = sessionIdRef.current;
    if (!handler || !sid || (request.expiresAt ?? 0) <= Date.now()) return;
    const submissions = recordingReplays.current;
    const controller = submissions.claim(request.clientId, sid, request.id);
    if (!controller) return;
    void (async () => {
      let acknowledged = false;
      try {
        acknowledged = await sendAgentCommand<boolean>(sid, { type: "extension_ui_response", id: request.id, acknowledged: true });
        if (!acknowledged || controller.signal.aborted || sessionIdRef.current !== sid) return;
        const reply = await handler(request.request, sid, controller.signal);
        if (!controller.signal.aborted && sessionIdRef.current === sid) {
          await sendAgentCommand(sid, { type: "extension_ui_response", id: request.id, value: JSON.stringify(reply) });
        }
      } catch {
        if (!acknowledged) submissions.release(request.clientId, request.id, controller);
        else if (!controller.signal.aborted && sessionIdRef.current === sid) addNotice({ type: "error", message: "桌面端与回放服务通信失败，请回到当前会话后重试。" });
      }
    })();
  }, [recordingReplayHandler, addNotice]);

  useEffect(() => {
    if (!agentRunning || !recordingReplayHandler?.current) return;
    let pending = false;
    const abort = new AbortController();
    const recover = async () => {
      const sid = sessionIdRef.current;
      const clientId = sid && recordingReplays.current.clientFor(sid);
      if (!sid || !clientId || pending) return;
      pending = true;
      try {
        const query = new URLSearchParams({ recordingReplayClient: clientId });
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}?${query}`, { cache: "no-store", signal: abort.signal });
        if (!response.ok) return;
        const { request } = await response.json() as { request?: Extract<ExtensionUiRequest, { method: "recordingApiReplay" }> };
        if (!abort.signal.aborted && sessionIdRef.current === sid && request?.method === "recordingApiReplay" && request.clientId === clientId) acceptRecordingTask(request);
      } catch { /* SSE remains primary; retry the lookup on the next tick. */ }
      finally { pending = false; }
    };
    const interval = setInterval(() => void recover(), 3000);
    return () => { abort.abort(); clearInterval(interval); };
  }, [agentRunning, recordingReplayHandler, acceptRecordingTask]);

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    switch (event.type) {
      case "clarification_state":
        updateClarification(event.state as ClarificationState);
        break;
      case "connected": {
        const cards = readSubagentDelegations(event.subagentDelegation);
        if (cards.length > 0) {
          setSubagentDelegations(current => {
            if (current.some(item => item.id.startsWith("optimistic:")) && !cards.some(card => card.status === "running")) {
              return current;
            }
            return mergeSubagentDelegations(current, cards);
          });
        }
        dispatch({ type: "end" });
        if (event.isStreaming === true) {
          agentActivityVersionRef.current++;
          cancelEventStreamGrace();
          sdkAgentActiveRef.current = true;
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase({ kind: "waiting_model" });
        }
        break;
      }
      case "subagent_delegation": {
        const card = readSubagentDelegation(event.card);
        if (card) {
          setSubagentDelegations(current => mergeSubagentDelegations(current, [card]));
          if (card.status === "running") scheduleLiveFollow();
        }
        break;
      }
      case "agent_start":
        agentActivityVersionRef.current++;
        cancelEventStreamGrace();
        sdkAgentActiveRef.current = true;
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        dispatch({ type: "start" });
        break;
      case "agent_end":
        // One logical prompt can emit multiple agent_end events before retrying,
        // compacting, or continuing messages queued by extension handlers.
        // Keep the stream open until prompt_done/agent_settled and the idle grace.
        if (!agentRunningRef.current) break;
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        if (sessionIdRef.current) {
          loadSession(sessionIdRef.current);
          fetch(`/api/agent/${encodeURIComponent(sessionIdRef.current)}`)
            .then((r) => r.json())
            .then((d: { state?: AgentStateResponse }) => {
              if (d.state?.contextUsage !== undefined) setContextUsage(d.state.contextUsage ?? null);
              if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
              if (d.state?.extensionStatuses !== undefined) setExtensionStatuses(d.state.extensionStatuses ?? []);
              if (d.state?.extensionWidgets !== undefined) setExtensionWidgets(d.state.extensionWidgets ?? []);
              if (d.state?.clarification !== undefined) updateClarification(d.state.clarification);
              if (d.state?.planMode !== undefined) setPlanMode(d.state.planMode);
              // Aborted turns can leave messages queued in pi (delivered with the
              // next turn); dead wrapper (no state) means the queue is gone.
              setQueuedMessages(normalizeQueuedMessages(d.state?.queuedMessages));
            })
            .catch(() => {});
        }
        break;
      case "agent_settled": {
        const agentWasActive = sdkAgentActiveRef.current;
        sdkAgentActiveRef.current = false;
        if (!agentWasActive || rpcPromptPendingRef.current) break;

        const sid = sessionIdRef.current;
        const wasRunning = settleUiStage();
        setSubagentDelegations(current => current.filter(item => !item.id.startsWith("optimistic:")));
        setIsCompacting(false);
        if (sid) {
          void loadSession(sid);
          scheduleEventStreamClose(sid);
        }
        if (wasRunning) onAgentEnd?.();
        break;
      }
      case "prompt_done":
        {
          if (typeof event.recordingReplayClient === "string") recordingReplays.current.remove(event.recordingReplayClient);
          const runId = promptRunIdRef.current;
          const promptWasPending = rpcPromptPendingRef.current;
          rpcPromptPendingRef.current = false;
          optimisticUserMessageKeyRef.current = null;
          const firstNotification = notifyPromptStage(runId);
          setSubagentDelegations(current => current.filter(item => !item.id.startsWith("optimistic:")));
          if (!promptWasPending && !firstNotification) break;

          const sid = sessionIdRef.current;
          if (sid) void loadSession(sid);
          // An extension-injected agent may already have started before the
          // command's prompt_done. Keep that active stage visible and let its
          // agent_settled event perform the next completion transition.
          if (!sdkAgentActiveRef.current) {
            settleUiStage();
            if (sid) scheduleEventStreamClose(sid);
          }
        }
        break;
      case "prompt_error":
        addNotice({ id: `prompt-error:${promptRunIdRef.current}:${event.errorMessage}`, type: "error", message: (event.errorMessage as string | undefined) ?? "Command failed" });
        break;
      case "extension_error":
        addNotice({
          id: `extension-error:${promptRunIdRef.current}:${event.error}`,
          type: "error",
          message: (event.error as string | undefined) ?? "Extension command failed",
        });
        break;
      case "subagent_ack":
        if (agentRunningRef.current && typeof event.text === "string" && event.text.trim()) {
          setSubagentAck(event.text.trim());
        }
        break;
      case "message_start":
      case "message_update": {
        // Ignore streaming events arriving after this run already finished
        // (e.g. SSE data buffered while the tab was frozen, flushed after
        // reconcile) — they would resurrect a ghost streaming bubble.
        if (!agentRunningRef.current) break;
        if (event.type === "message_start") {
          const msg = chatMessageFromEvent(event.message);
          if (!msg) break;
          if (msg?.role === "user") break;
          if (msg?.role === "assistant") {
            agentActivityVersionRef.current++;
            thinkingMessageTimestampRef.current = msg.timestamp;
            textReveals.observe(assistantRevealKey(msg.timestamp), event.recoveredSnapshot !== true);
            observeThinkingSnapshot(sessionIdRef.current ?? undefined, msg, Date.now());
            rememberMessageThinkingPreviews(sessionIdRef.current ?? undefined, msg, undefined, true);
            dispatch({ type: "snapshot", message: msg });
            if (msg.content.length > 0) setAgentPhase((previous) => preserveRunningToolActivity(previous, null));
          } else if (msg && msg.role !== "toolResult") {
            setAgentPhase((previous) => preserveRunningToolActivity(previous, null));
          }
        } else {
          const delta = event.assistantMessageEvent as ClientAssistantMessageEvent | undefined;
          if (delta) {
            observeThinkingEvent(sessionIdRef.current ?? undefined, thinkingMessageTimestampRef.current, delta, Date.now());
            observeThinkingPreviewEvent(sessionIdRef.current ?? undefined, thinkingMessageTimestampRef.current, delta);
            dispatch({ type: "delta", event: delta });
            if (delta.type !== "toolcall_start" && delta.type !== "toolcall_delta") {
              setAgentPhase((previous) => preserveRunningToolActivity(previous, delta.type === "thinking_end" ? { kind: "waiting_model" } : null));
            }
          }
        }
        // Follow after React commits the latest model content.
        if (!pendingScrollToTailRef.current) scheduleLiveFollow();
        break;
      }
      case "message_end": {
        // Same late-event guard: after reconcile finished this run,
        // loadSession already loaded this message from the session file —
        // appending it again would duplicate it.
        if (!agentRunningRef.current) break;
        const completed = chatMessageFromEvent(event.message);
        if (!completed) break;
        agentActivityVersionRef.current++;
        const completionObservedAt = Date.now();
        if (completed?.role === "assistant") {
          const streamedTimestamp = thinkingMessageTimestampRef.current;
          thinkingMessageTimestampRef.current = undefined;
          const key = assistantRevealKey(completed.timestamp);
          textReveals.alias(assistantRevealKey(streamedTimestamp), key);
          textReveals.observe(key);
          const now = completionObservedAt;
          const sid = sessionIdRef.current ?? undefined;
          finishMessageThinking(sid, streamedTimestamp, now);
          transferMessageThinking(sid, streamedTimestamp, completed.timestamp);
          transferThinkingPreviews(sid, streamedTimestamp, completed.timestamp);
          rememberMessageThinkingPreviews(sid, completed);
          finishMessageThinking(sid, completed.timestamp, now);
        } else if (completed.role === "toolResult") {
          textReveals.observe(`tool:${completed.toolCallId}`);
        } else if (completed.role === "custom" && completed.customType === BROWSER_RECORDING_MESSAGE) {
          const recordingId = (completed.details as { recordingId?: unknown } | undefined)?.recordingId;
          textReveals.observe(recordingRevealKey(recordingId));
        }
        if (completed && completed.role === "user") {
          // Delivered steering/follow-up messages surface here as user
          // messages. The run's initial prompt also emits one, but handleSend
          // already appended it optimistically. Consume only the still-adjacent
          // optimistic bubble; later same-text queue deliveries must render.
          const delivered = normalizeToolCalls(completed);
          const optimisticKey = optimisticUserMessageKeyRef.current;
          optimisticUserMessageKeyRef.current = null;
          updateLiveMessages((prev) => appendDeliveredUserMessage(prev, delivered, optimisticKey));
        } else if (completed) {
          const delegation = subagentDelegationFromMessage(completed);
          if (delegation) setSubagentDelegations(current => current.filter(item => item.id !== delegation.id));
          const displayMessage = completed.role === "assistant"
            ? { ...completed, generationCompletedAt: completionObservedAt }
            : completed;
          updateLiveMessages((prev) => [...prev, normalizeToolCalls(displayMessage)]);
        }
        dispatch({ type: "end" });
        setAgentPhase((previous) => preserveRunningToolActivity(previous, { kind: "waiting_model" }));
        break;
      }
      case "tool_execution_start": {
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        setAgentPhase((prev) => {
          const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
          if (!tools.some((t) => t.id === id)) tools.push({ id, name });
          return { kind: "running_tools", tools };
        });
        if (name === PLAN_MODE_COMPLETE_TOOL) planCompletionToolCallsRef.current.add(id);
        break;
      }
      case "tool_execution_end": {
        const id = event.toolCallId as string;
        setAgentPhase((prev) => {
          if (prev?.kind !== "running_tools") return prev;
          const tools = prev.tools.filter((t) => t.id !== id);
          if (tools.length === 0) return { kind: "waiting_model" };
          return { kind: "running_tools", tools };
        });
        if (planCompletionToolCallsRef.current.delete(id)) {
          const sid = sessionIdRef.current;
          const requestId = planSnapshotRequestRef.current + 1;
          planSnapshotRequestRef.current = requestId;
          if (sid) {
            void fetch(`/api/agent/${encodeURIComponent(sid)}`)
              .then((response) => response.ok ? response.json() : null)
              .then((data: { state?: AgentStateResponse } | null) => {
                if (requestId === planSnapshotRequestRef.current && sessionIdRef.current === sid && data?.state?.planMode !== undefined) {
                  setPlanMode((current) => keepNewestPlanProgress(current, data.state!.planMode!));
                }
              })
              .catch(() => {});
          }
        }
        break;
      }
      case "queue_update":
        setQueuedMessages({
          steering: [...((event.steering as string[] | undefined) ?? [])],
          followUp: [...((event.followUp as string[] | undefined) ?? [])],
        });
        break;
      case "auto_retry_start":
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "auto_retry_end":
        setRetryInfo(null);
        break;
      case "auto_compaction_start":
      case "compaction_start":
        setIsCompacting(true);
        setCompactError(null);
        setCompactResult(null);
        break;
      case "auto_compaction_end":
      case "compaction_end":
        setIsCompacting(false);
        if (event.errorMessage) {
          setCompactError(event.errorMessage as string);
          setCompactResult(null);
        } else if (!event.aborted) {
          setCompactResult(readCompactResult(event.result, (event.reason as string | undefined) ?? "auto"));
          if (sessionIdRef.current) loadSession(sessionIdRef.current);
        }
        break;
      case "extension_ui_closed":
        setExtensionDialog(current => current?.id === event.id ? null : current);
        if (typeof event.id === "string") recordingReplays.current.closeRequest(event.id);
        break;
      case "ui_wait_state":
        setWaitingForUser(event.waitingForUser === true);
        break;
      case "extension_ui_request":
        if (event.method === "recordingApiReplay") {
          acceptRecordingTask(event as Extract<ExtensionUiRequest, { method: "recordingApiReplay" }>);
          break;
        }
        handleExtensionUiRequest(event as ExtensionUiRequest);
        break;
    }
  }, [dispatch, updateClarification, addNotice, cancelEventStreamGrace, handleExtensionUiRequest, loadSession, notifyPromptStage, onAgentEnd, acceptRecordingTask, scheduleEventStreamClose, scheduleLiveFollow, settleUiStage, textReveals, updateLiveMessages]);
  handleAgentEventRef.current = handleAgentEvent;

  const handleSend = useCallback(async (message: string, images?: AttachedImage[], references?: ChatDraftReference[], options?: SelectedPlugin[] | { bypassPlanQuestionGuard?: boolean; executePlan?: boolean }, delegateSubagents?: SubagentSummary[] | SubagentSummary | string) => {
    const delegatedList: SubagentSummary[] = Array.isArray(delegateSubagents)
      ? delegateSubagents
      : delegateSubagents && typeof delegateSubagents !== "string"
        ? [delegateSubagents]
        : [];
    const delegateSubagentIds = typeof delegateSubagents === "string"
      ? [delegateSubagents]
      : delegatedList.map(bot => bot.id);
    const hasDelegation = delegateSubagentIds.length > 0;
    const delegationPayload = delegateSubagentIds.length > 1
      ? { delegateSubagentIds }
      : delegateSubagentIds.length === 1
        ? { delegateSubagentId: delegateSubagentIds[0] }
        : {};
    let automationTask;
    try { automationTask = automation.submission(); } catch (e) { addNotice({ type: "warning", message: e instanceof Error ? e.message : "自动化任务不可用。" }); restoreSubmission(message, images, references, composerDraftKey, Array.isArray(options) ? options : undefined); return false; }
    const selectedPlugins = Array.isArray(options) ? options : [];
    const clarificationEnabled = submissionClarificationPreference(resolveComposerDraftKey(composerDraftKey), message);
    options = Array.isArray(options) ? undefined : options;
    const wireMessage = [...composerReferenceText(references), message.trim()].filter(Boolean).join(" ");
    const trimmedMessage = wireMessage.trim();
    if (!trimmedMessage && !images?.length) return false;
    if (agentRunningRef.current || rpcPromptPendingRef.current || bashRunningRef.current) {
      restoreSubmission(message, images, references, composerDraftKey, selectedPlugins);
      return false;
    }
    if (blockingClarification(clarification)) {
      addNotice({ type: "warning", message: "请先回答、重试继续或取消当前澄清问题。" });
      restoreSubmission(message, images, references, composerDraftKey, selectedPlugins);
      return false;
    }
    if (!options?.bypassPlanQuestionGuard && getPendingPlanQuestion(planMode)) {
      addNotice({ type: "warning", message: "请先回答当前规划澄清问题。" });
      restoreSubmission(message, images, references, composerDraftKey, selectedPlugins);
      return false;
    }
    const isSlashCommandPrompt = !isSubagentChat && !images?.length && trimmedMessage.startsWith("/") && !isRecordReplayCommand(trimmedMessage);
    const replayClientId = recordingReplayHandler?.current && !hasDelegation && !automationTask && !options?.executePlan && !planMode.planModeActive
      && (!isSlashCommandPrompt || /^\/skill:/i.test(trimmedMessage)) ? crypto.randomUUID() : undefined;

    const isBashCommand = !isSubagentChat && !images?.length && trimmedMessage.startsWith("!");
    if (isBashCommand) {
      if (automationTask) { addNotice({ type: "warning", message: "请先退出自动化创建，再执行本地命令。" }); restoreSubmission(message, images, references, composerDraftKey, selectedPlugins); return; }
      if (planMode.planModeActive) {
        addNotice({ type: "warning", message: "规划模式不允许执行本地命令。" });
        restoreSubmission(message, images, references, composerDraftKey, selectedPlugins);
        return;
      }
      const isExcluded = trimmedMessage.startsWith("!!");
      const bashCmd = (isExcluded ? trimmedMessage.slice(2) : trimmedMessage.slice(1)).trim();
      if (!bashCmd) {
        restoreSubmission(message, images, references, composerDraftKey, selectedPlugins);
        return;
      }
      pendingScrollToTailRef.current = true;
      await executeBashRef.current?.(bashCmd, isExcluded);
      return;
    }

    const promptRunId = promptRunIdRef.current + 1;
    cancelEventStreamGrace();
    rpcPromptPendingRef.current = true;
    submittingPromptRunIdRef.current = promptRunId;
    const finishSubmission = () => {
      if (submittingPromptRunIdRef.current === promptRunId) submittingPromptRunIdRef.current = null;
    };

    const imageBlocks = images?.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType, data: img.data } }));
    const userMsg: AgentMessage = {
      role: "user",
      content: imageBlocks?.length
        ? [...(wireMessage ? [{ type: "text" as const, text: selectionEnvelope(wireMessage, selectedPlugins) }] : []), ...imageBlocks]
        : selectionEnvelope(wireMessage, selectedPlugins),
      timestamp: Date.now(),
    };
    if (isNew && newSessionDraftKey) onNewSessionFirstMessage?.(newSessionDraftKey, wireMessage);
    updateLiveMessages((prev) => [...prev, userMsg]);
    optimisticUserMessageKeyRef.current = userMessageKey(userMsg);
    promptRunIdRef.current = promptRunId;
    agentRunningRef.current = true;
    setAgentRunning(true);
    const optimisticDelegations: SubagentDelegationCard[] = delegatedList.map(bot => ({
      id: `optimistic:${promptRunId}:${bot.id}`,
      botId: bot.id,
      name: bot.name,
      avatar: bot.avatar,
      ...(bot.model ? { model: { provider: bot.model.provider, modelId: bot.model.modelId } } : {}),
      request: wireMessage,
      status: delegatedList.length > 1 ? "queued" : "running",
      text: "",
      revision: 0,
    }));
    const optimisticDelegationIds = new Set(optimisticDelegations.map(item => item.id));
    setSubagentAck(null);
    setSubagentDelegations(optimisticDelegations);
    setAgentPhase(isSlashCommandPrompt ? { kind: "running_command" } : { kind: "waiting_model" });
    dispatch({ type: "start" });
    pendingScrollToTailRef.current = true;

    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let sentSessionId: string | null = null;
    let promptRequestStarted = false;

    try {
      if (isNew && newSessionCwd) {
        const selectedModel = newSessionModel;
        const existingSid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
        const sid = existingSid ?? (subagentTarget ? await ensureNewSession(true) : await ensureNewSession());

        if (!sid) throw new Error("Unable to create a session for the prompt");
        if (subagentTarget) {
          if (!sessionHookMountedRef.current) throw new Error(t("subagents.chatOpenFailed"));
          // Attach the persisted identity before receiving tool confirmation or
          // reply events, including when a different window bound the chat first.
          promoteNewSession();
          if (openedSubagentSessionRef.current?.archivedAt) throw new Error(t("archive.readOnly"));
        }
        sentSessionId = sid;
        if (selectedModel) {
          setPendingModel(selectedModel);
          if (existingSid) {
            await sendAgentCommand(sid, { type: "set_model", provider: selectedModel.provider, modelId: selectedModel.modelId });
          }
        }
        await ensureEventsConnected(sid);
        if (subagentTarget && !sessionHookMountedRef.current) throw new Error(t("subagents.chatOpenFailed"));
        if (replayClientId) recordingReplays.current.add(replayClientId, sid);
        promptRequestStarted = true;
        await sendAgentCommand(sid, {
          type: options?.executePlan ? "execute_plan" : "prompt",
          automationTask,
          message: wireMessage,
          selectedPlugins: selectedPlugins.length ? selectedPlugins : undefined,
          clarificationEnabled,
          ...delegationPayload,
          ...(replayClientId ? { recordingReplayClient: replayClientId } : {}),
          ...(options?.executePlan ? {} : piImages?.length ? { images: piImages } : {}),
        });
        automation.accepted(sid);
        if (!subagentTarget) promoteNewSession(1, wireMessage, "", true);
      } else if (session) {
        sentSessionId = session.id;
        await ensureEventsConnected(session.id);
        if (subagentTarget && !sessionHookMountedRef.current) throw new Error(t("subagents.chatOpenFailed"));
        if (replayClientId) recordingReplays.current.add(replayClientId, session.id);
        promptRequestStarted = true;
        await sendAgentCommand(session.id, {
          type: options?.executePlan ? "execute_plan" : "prompt",
          automationTask,
          message: wireMessage,
          selectedPlugins: selectedPlugins.length ? selectedPlugins : undefined,
          clarificationEnabled,
          ...delegationPayload,
          ...(replayClientId ? { recordingReplayClient: replayClientId } : {}),
          ...(options?.executePlan ? {} : piImages?.length ? { images: piImages } : {}),
        });
      } else {
        throw new Error("No active session for the prompt");
      }
      finishSubmission();
      forgetClarificationSubmission(resolveComposerDraftKey(composerDraftKey));
      if (isSlashCommandPrompt && sentSessionId) {
        void waitForPromptSettlement(sentSessionId, promptRunId);
      }
      return true;
    } catch (e) {
      finishSubmission();
      console.error("Failed to send message:", e);
      const needsChatRefresh = Boolean(subagentTarget && sentSessionId && (!promptRequestStarted
        || (e instanceof AgentCommandError && (e.status === 404 || e.code === "session_archived"))));
      const definitivelyRejected = !promptRequestStarted || isPromptRejectedError(e) || needsChatRefresh;
      // A transport/proxy failure after dispatch is ambiguous: the server may
      // have accepted the prompt before the response was lost. Keep SSE alive
      // until server state confirms the run is idle.
      if (!definitivelyRejected && sentSessionId) {
        void waitForPromptSettlement(sentSessionId, promptRunId);
        return true;
      }
      if (replayClientId) recordingReplays.current.remove(replayClientId);
      if (isNew && newSessionDraftKey) onNewSessionFirstMessage?.(newSessionDraftKey, null);
      rememberClarificationSubmission(resolveComposerDraftKey(composerDraftKey), message, clarificationEnabled);
      rpcPromptPendingRef.current = false;
      if (optimisticDelegationIds.size > 0) {
        setSubagentDelegations(current => current.filter(item => !optimisticDelegationIds.has(item.id)));
      }
      updateLiveMessages((prev) => {
        const optimisticIndex = prev.lastIndexOf(userMsg);
        return optimisticIndex === -1
          ? prev
          : [...prev.slice(0, optimisticIndex), ...prev.slice(optimisticIndex + 1)];
      });
      if (!subagentTarget || sessionHookMountedRef.current) addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      restoreSubmission(message, images, references, composerDraftKey, selectedPlugins);
      if (subagentTarget && !sessionHookMountedRef.current) return false;
      if (needsChatRefresh || (subagentTarget && e instanceof Error && e.message === t("subagents.chatDirectoryUnavailable"))) onSubagentSessionInvalidated?.();
      optimisticUserMessageKeyRef.current = null;
      // Rejection only describes this submission. Another tab or an event we
      // missed may still have a real run active for the same session, so keep
      // its SSE connection until server state says the wrapper is idle.
      if (sentSessionId) {
        void reconcileAgentState(sentSessionId);
        return false;
      }
      agentRunningRef.current = false;
      closeEvents();
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
      return false;
    }
  }, [dispatch, resolveComposerDraftKey, clarification, isNew, newSessionCwd, newSessionDraftKey, newSessionModel, session, isSubagentChat, ensureNewSession, ensureEventsConnected, promoteNewSession, onNewSessionFirstMessage, waitForPromptSettlement, addNotice, cancelEventStreamGrace, closeEvents, composerDraftKey, reconcileAgentState, recordingReplayHandler, restoreSubmission, planMode, updateLiveMessages, automation.submission, automation.accepted, subagentTarget, onSubagentSessionInvalidated, t]);

  const executeBash = useCallback(async (command: string, excludeFromContext: boolean) => {
    if (agentRunningRef.current || bashRunningRef.current) return;
    const inputText = `${excludeFromContext ? "!!" : "!"}${command}`;
    bashRunningRef.current = true;
    setPendingBash({ command, excludeFromContext });
    setBashRunning(true);
    try {
      const sid = sessionIdRef.current ?? session?.id ?? await ensureNewSession();
      if (!sid) throw new Error("Unable to create a session for the shell command");
      await sendAgentCommand(sid, {
        type: "bash",
        command,
        excludeFromContext,
      });
      await loadSession(sid);
      promoteNewSession(1, inputText);
    } catch (e) {
      console.error("Failed to execute shell command:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      restoreSubmission(inputText, undefined, undefined, composerDraftKey);
    } finally {
      bashRunningRef.current = false;
      setPendingBash(null);
      setBashRunning(false);
    }
  }, [addNotice, composerDraftKey, ensureNewSession, loadSession, promoteNewSession, restoreSubmission, session]);
  executeBashRef.current = executeBash;

  const handleAbort = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    if (bashRunningRef.current) {
      try {
        await sendAgentCommand(sid, { type: "abort_bash" });
      } catch (e) {
        console.error("Failed to abort bash:", e);
      }
      return;
    }
    try {
      await sendAgentCommand(sid, { type: "abort" });
      // Recover the stop button and streaming bubble if the terminal SSE event
      // was missed while this tab was in the background.
      await reconcileAgentState(sid);
    } catch (e) {
      console.error("Failed to abort:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, [addNotice, reconcileAgentState]);

  const handleFork = useCallback(async (entryId: string) => {
    if (bashRunningRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    setForkingEntryId(entryId);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId,
      });
      const { cancelled, newSessionId } = result ?? {};
      if (!cancelled && newSessionId) {
        onSessionForked?.(newSessionId);
      }
    } catch (e) {
      console.error("Fork failed:", e);
    } finally {
      setForkingEntryId(null);
    }
  }, [onSessionForked]);

  const handleNavigate = useCallback(async (entryId: string) => {
    if (bashRunningRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    resetHistory();
    sendAgentCommand(sid, { type: "navigate_tree", targetId: entryId }).catch(() => {});
    setActiveLeafId(entryId);
    await loadContext(sid, entryId);
  }, [loadContext, resetHistory]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    if (bashRunningRef.current) return;
    resetHistory();
    setActiveLeafId(leafId);
    const sid = sessionIdRef.current;
    if (!sid) return;
    await loadContext(sid, leafId);
    if (leafId && !session?.archivedAt) {
      sendAgentCommand(sid, { type: "navigate_tree", targetId: leafId }).catch(() => {});
    }
  }, [loadContext, resetHistory, session?.archivedAt]);

  const handleModelChange = useCallback(async (provider: string, modelId: string) => {
    if (isNew) {
      const selectedModel = { provider, modelId };
      newSessionModelOverrideRef.current = selectedModel;
      setNewSessionModel(selectedModel);
      setPendingModel(selectedModel);
      const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
      if (!sid) return;
      try {
        await sendAgentCommand(sid, { type: "set_model", provider, modelId });
      } catch (e) {
        console.error("Failed to set model:", e);
      }
      return;
    }
    const sid = sessionIdRef.current;
    if (!sid || modelSwitchPendingRef.current) return;
    const target = { provider, modelId };
    const previousOverride = currentModelOverride;
    modelSwitchPendingRef.current = true;
    setCurrentModelOverride(target);
    setModelSwitching(true);
    try {
      await sendAgentCommand(sid, { type: "set_model", provider, modelId });
      // Pi persists model_change synchronously. Reload the canonical session so
      // the model, thinking level, and active leaf all advance together.
      modelSwitchPendingRef.current = false;
      await loadSession(sid);
    } catch (e) {
      console.error("Failed to set model:", e);
      modelSwitchPendingRef.current = false;
      setCurrentModelOverride(previousOverride);
      addNotice({
        type: "error",
        message: `Failed to switch model: ${e instanceof Error ? e.message : String(e)}`,
      });
      // A failed response can still follow a server-side write (for example, a
      // dropped connection), so let the session file settle the displayed model.
      await loadSession(sid);
    } finally {
      modelSwitchPendingRef.current = false;
      setModelSwitching(false);
    }
  }, [addNotice, currentModelOverride, isNew, loadSession, setNewSessionModel]);

  const handleCompact = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting || pendingCompactRef.current || agentRunningRef.current || bashRunningRef.current) return;
    pendingCompactRef.current = sid;
    setPendingCompactSession(sid);
    setIsCompacting(true);
    setCompactError(null);
    setCompactResult(null);
    try {
      const result = await sendAgentCommand<CompactCommandResult>(sid, { type: "compact" });
      if (sessionIdRef.current !== sid) return;
      setCompactResult(readCompactResult(result, "manual"));
      await loadSession(sid, false, true);
    } catch (e) {
      if (sessionIdRef.current !== sid) return;
      setCompactError(e instanceof Error ? e.message : String(e));
      setCompactResult(null);
    } finally {
      if (pendingCompactRef.current === sid) {
        pendingCompactRef.current = null;
        setPendingCompactSession(null);
      }
      if (sessionIdRef.current === sid) setIsCompacting(false);
    }
  }, [isCompacting, loadSession]);

  const loadModels = useCallback(async (signal?: AbortSignal, force = false) => {
    const request = ++modelRequestRef.current;
    const isCurrent = () => sessionHookMountedRef.current && !signal?.aborted
      && activeModelCwdRef.current === modelCwd && modelRequestRef.current === request;
    try {
      const catalog = await loadModelCatalog(modelCwd, force);
      if (!isCurrent()) return;
      setCatalogSnapshot({ cwd: modelCwd, data: catalog });
      setCatalogFailure(null);
      if (isNew && !sessionIdRef.current) {
        // Only the selected catalog's implicit thinking pin is refreshed.
        const pinned = getCatalogThinkingPin(catalog, getCatalogDefaultModel(catalog));
        if (thinkingLevelOverrideRef.current === null) {
          setThinkingLevel((pinned as ThinkingLevelOption | undefined) ?? "auto");
        }
      }
    } catch (error) {
      if (isCurrent()) setCatalogFailure({ cwd: modelCwd, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }, [isNew, modelCwd]);

  const handleBuiltinSlashCommand = useCallback(async (text: string): Promise<BuiltinSlashCommandResult> => {
    let compactStarted = false;
    if (!text.startsWith("/")) return { handled: false };
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match) return { handled: false };

    const [, commandName, rawArgs = ""] = match;
    if (isSubagentChat && ["automation", "自动化", "reload"].includes(commandName)) return { handled: false };
    const args = rawArgs.trim();
    if (["automation", "自动化"].includes(commandName)) {
      try { await automation.enable(); return { handled: true, ...(args ? { submission: args } : {}) }; }
      catch (e) { const message = e instanceof Error ? e.message : "自动化模式无法开启。"; addNotice({ type: "warning", message }); return { handled: true, error: message }; }
    }
    const sid = sessionIdRef.current ?? await ensureNewSession();
    const complete = (result: BuiltinSlashCommandResult): BuiltinSlashCommandResult => {
      if (!result.handled) return result;
      if (result.error) {
        addNotice({ type: "error", message: result.error });
      } else if (result.action !== "openSessionStats") {
        addNotice({ type: "success", message: result.message ?? "Command completed" });
      }
      return result;
    };

    try {
      switch (commandName) {
        case "compact": {
          if (!sid || isCompacting || pendingCompactRef.current || agentRunningRef.current || bashRunningRef.current) return complete({ handled: true, error: "Wait for the active operation to finish before compacting" });
          pendingCompactRef.current = sid;
          setPendingCompactSession(sid);
          compactStarted = true;
          setIsCompacting(true);
          setCompactError(null);
          setCompactResult(null);
          const result = await sendAgentCommand<CompactCommandResult>(sid, {
            type: "compact",
            ...(args ? { customInstructions: args } : {}),
          });
          if (sessionIdRef.current !== sid) return { handled: true };
          setCompactResult(readCompactResult(result, "manual"));
          if (await loadSession(sid, false, true)) promoteNewSession();
          return complete({ handled: true, message: "Compacted context" });
        }

        case "reload": {
          if (!sid) return complete({ handled: true, error: "No active session to reload" });
          await sendAgentCommand(sid, { type: "reload" });
          window.dispatchEvent(new Event(COMMAND_DIRECTORY_CHANGED_EVENT));
          await Promise.all([
            loadSession(sid, false, true),
            loadTools(sid),
            loadSlashCommands(true),
            loadModels(undefined, true),
          ]);
          return complete({ handled: true, message: "Reloaded session resources" });
        }

        case "name": {
          if (!sid) return complete({ handled: true, error: "No active session to name" });
          if (!args) return complete({ handled: true, error: "Usage: /name <name>" });
          await sendAgentCommand(sid, { type: "set_session_name", name: args });
          if (await loadSession(sid)) promoteNewSession();
          return complete({ handled: true, message: `Session renamed to ${args}` });
        }

        case "session": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const stats = await sendAgentCommand<SessionStatsInfo>(sid, { type: "get_session_stats" });
          if (stats) {
            setSessionStatsOverride(stats);
          }
          onSessionStatsPanelOpen?.();
          return complete({ handled: true, action: "openSessionStats" });
        }

        case "copy": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const data = await sendAgentCommand<LastAssistantTextResponse>(sid, { type: "get_last_assistant_text" });
          const textToCopy = data?.text ?? "";
          if (!textToCopy) return complete({ handled: true, error: "No assistant message to copy" });
          await navigator.clipboard.writeText(textToCopy);
          return complete({ handled: true, message: "Copied last assistant message" });
        }

        default:
          return { handled: false };
      }
    } catch (e) {
      return complete({ handled: true, error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (compactStarted && pendingCompactRef.current === sid) {
        pendingCompactRef.current = null;
        setPendingCompactSession(null);
        if (sessionIdRef.current === sid) setIsCompacting(false);
      }
    }
  }, [addNotice, ensureNewSession, isCompacting, loadModels, loadSession, loadSlashCommands, loadTools, promoteNewSession, onSessionStatsPanelOpen, automation.enable, isSubagentChat]);

  // Let AgentSession.prompt decide atomically whether to queue against the
  // current run or start a new turn if it settled while the request was in
  // flight. Direct steer/followUp calls can strand a message in an idle queue.
  const sendStreamingPrompt = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
    references?: ChatDraftReference[],
    selectedPlugins: SelectedPlugin[] = [],
  ) => {
    const clarificationEnabled = submissionClarificationPreference(resolveComposerDraftKey(composerDraftKey), message);
    const sid = sessionIdRef.current;
    const restore = () => restoreSubmission(message, images, references, composerDraftKey, selectedPlugins);
    if (!sid) {
      restore();
      addNotice({ type: "error", message: "No active session for the queued message" });
      return;
    }
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let promptRequestStarted = false;
    try {
      await ensureEventsConnected(sid);
      promptRequestStarted = true;
      await sendAgentCommand(sid, {
        type: "prompt",
        message: [...composerReferenceText(references), message.trim()].filter(Boolean).join(" "),
        selectedPlugins: selectedPlugins.length ? selectedPlugins : undefined,
        clarificationEnabled,
        streamingBehavior: behavior,
        automationTask: automation.submission(),
        ...(piImages?.length ? { images: piImages } : {}),
      });
      forgetClarificationSubmission(resolveComposerDraftKey(composerDraftKey));
    } catch (e) {
      console.error("Failed to submit streaming prompt:", e);
      // A transport failure after dispatch is ambiguous: the server may have
      // accepted the queued prompt before the response was lost. Restoring in
      // that case would invite a duplicate turn.
      if (!promptRequestStarted || isPromptRejectedError(e)) {
        rememberClarificationSubmission(resolveComposerDraftKey(composerDraftKey), message, clarificationEnabled);
        restore();
      }
      addNotice({
        type: "error",
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }, [addNotice, composerDraftKey, ensureEventsConnected, restoreSubmission, resolveComposerDraftKey, automation.submission]);

  const handleSteer = useCallback(async (message: string, images?: AttachedImage[], references?: ChatDraftReference[], selectedPlugins?: SelectedPlugin[]) => {
    await sendStreamingPrompt(message, "steer", images, references, selectedPlugins);
  }, [sendStreamingPrompt]);

  const handlePromptWithStreamingBehavior = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
    references?: ChatDraftReference[],
    selectedPlugins?: SelectedPlugin[],
  ) => {
    await sendStreamingPrompt(message, behavior, images, references, selectedPlugins);
  }, [sendStreamingPrompt]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[], references?: ChatDraftReference[], selectedPlugins?: SelectedPlugin[]) => {
    await sendStreamingPrompt(message, "followUp", images, references, selectedPlugins);
  }, [sendStreamingPrompt]);

  const handleAbortCompaction = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "abort_compaction" });
    } catch (e) {
      console.error("Failed to abort compaction:", e);
    }
  }, []);

  const handleRecallQueue = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const result = await sendAgentCommand<{ steering?: string[]; followUp?: string[]; submissions?: ClarificationQueuedInput[] }>(sid, { type: "clear_queue" });
      // clearQueue also emits an empty queue_update, but that only reaches us
      // while SSE is connected — clear locally so idle recalls update the UI.
      setQueuedMessages({ steering: [], followUp: [] });
      const texts = [...(result?.steering ?? []), ...(result?.followUp ?? [])];
      const recalledTasks = result?.submissions?.flatMap(item => item.automationTask ? [item.automationTask] : []) ?? [];
      if (recalledTasks.length) {
        automation.restore(recalledTasks[0]);
        if (recalledTasks.length !== result?.submissions?.length || recalledTasks.some(task => task.id !== recalledTasks[0].id)) addNotice({ type: "warning", message: "召回内容包含不同任务，请核对后分开提交；已保留自动化标签，未作为普通命令执行。" });
      }
      if (texts.length > 0) {
        const selections = texts.map(splitPluginSelection);
        const restoredText = selections.map((item) => item.text).join("\n\n");
        const images = result?.submissions?.flatMap((item) => item.images ?? []).map(({ data, mimeType }) => ({ data, mimeType }));
        if (texts.length === 1 && result?.submissions?.length === 1) rememberClarificationSubmission(sid, restoredText, result.submissions[0].clarificationEnabled);
        opts.chatInputRef?.current?.restoreSubmission(restoredText, images, undefined, undefined, dedupePlugins(selections.flatMap((item) => item.plugins)));
      }
    } catch (e) {
      console.error("Failed to recall queued messages:", e);
      addNotice({ type: "error", message: "Failed to recall queued messages" });
    }
  }, [opts.chatInputRef, addNotice, automation.restore]);

  const handleThinkingLevelChange = useCallback(async (level: ThinkingLevelOption) => {
    setThinkingLevel(level);
    if (isNew && !sessionIdRef.current) {
      thinkingLevelOverrideRef.current = level === "auto" ? null : level;
    }
    if (level === "auto") return; // "auto" leaves pi's current setting untouched
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "set_thinking_level", level });
    } catch (e) {
      console.error("Failed to set thinking level:", e);
    }
  }, [isNew]);

  const handleToolPresetChange = useCallback(async (preset: ToolPreset) => {
    if (!sessionHookMountedRef.current) return false;
    if (planMode.planModeActive || planMode.phase === "executing") {
      addNotice({ type: "warning", message: "计划流程期间暂时无法修改工具权限。" });
      return false;
    }
    const toolNames = getToolNamesForPreset(preset);
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid || !sessionHookMountedRef.current) return false;
    toolPermissionsRevisionRef.current++;
    try {
      await sendAgentCommand(sid, { type: "set_tools", toolNames });
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return false;
      setToolPresetState(preset);
      return true;
    } catch (e) {
      if (sessionHookMountedRef.current && sessionIdRef.current === sid) addNotice({ type: "error", message: `修改工具权限失败：${e instanceof Error ? e.message : String(e)}` });
      return false;
    }
  }, [setToolPresetState, planMode.planModeActive, planMode.phase, addNotice]);

  const loadToolPermissions = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return false;
    return loadTools(sid, { preservePreset: planToolsAreTemporarilyRestricted(planMode) });
  }, [loadTools, planMode]);

  const handlePlanModeChange = useCallback(async (planning: boolean) => {
    if (planning && automation.enabled) { addNotice({ type: "warning", message: "请先退出自动化创建，再进入计划模式。" }); return; }
    if (!planning && planMode.phase !== "idle") {
      const sid = sessionIdRef.current;
      if (!sid) return;
      try {
        const next = await sendAgentCommand<EurekaPlanState>(sid, { type: "cancel_plan" });
        setPlanMode(next);
        await loadTools(sid);
      } catch (error) {
        addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (agentRunningRef.current || bashRunningRef.current) {
      addNotice({ type: "warning", message: "请等待当前任务完成后再切换规划模式。" });
      return;
    }
    if (planning === planMode.planModeActive) return;
    try {
      const sid = sessionIdRef.current ?? await ensureNewSession();
      if (!sid) throw new Error("无法初始化会话");
      const next = await sendAgentCommand<EurekaPlanState>(sid, {
        type: "set_plan_mode",
        phase: planning ? "planning" : "idle",
        originalToolPreset: toolPreset,
      });
      setPlanMode(next);
      if (!planToolsAreTemporarilyRestricted(next)) await loadTools(sid);
    } catch (error) {
      addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [addNotice, ensureNewSession, loadTools, toolPreset, planMode.phase, planMode.planModeActive, automation.enabled]);

  const handleSubmitPlan = useCallback(async (content: string, sourceEntryId?: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return null;
    try {
      const next = await sendAgentCommand<EurekaPlanState>(sid, { type: "submit_plan", content: normalizePlanForReview(content), sourceEntryId });
      setPlanMode(next);
      return next;
    } catch (error) {
      addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }, [addNotice]);

  const handleClarificationAction = useCallback(async (type: "answer_clarification" | "retry_clarification" | "cancel_clarification", groupId: string, responses?: UserInputResponse[]): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (!sid) return false;
    const replayClientId = (type === "answer_clarification" || type === "retry_clarification") && recordingReplayHandler?.current
      ? crypto.randomUUID()
      : undefined;
    try {
      await ensureEventsConnected(sid);
      if (replayClientId) recordingReplays.current.add(replayClientId, sid);
      const next = await sendAgentCommand<ClarificationState>(sid, {
        type,
        groupId,
        responses,
        ...(replayClientId ? { recordingReplayClient: replayClientId } : {}),
      });
      if (sessionIdRef.current !== sid) return true;
      updateClarification(next);
      void loadSession(sid);
      return true;
    } catch (error) {
      if (replayClientId) recordingReplays.current.remove(replayClientId);
      if (sessionIdRef.current === sid) {
        void sendAgentCommand<ClarificationState>(sid, { type: "get_clarification" }).then(updateClarification).catch(() => {});
        addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
      }
      return false;
    }
  }, [addNotice, ensureEventsConnected, loadSession, recordingReplayHandler, updateClarification]);

  const handlePlanQuestionAnswer = useCallback(async (questions: EurekaPlanQuestion[], answers: EurekaPlanQuestionResponse[]): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (!sid || questions.length === 0) return false;
    try {
      const next = await sendAgentCommand<EurekaPlanState>(sid, {
        type: "answer_plan_questions",
        toolCallId: questions[0].toolCallId,
        responses: answers,
      });
      setPlanMode(next);
      const questionById = new Map(questions.map((question) => [question.id, question]));
      const summary = answers.map((answer) => {
        const question = questionById.get(answer.questionId);
        const selected = answer.skipped
          ? "已跳过"
          : answer.customAnswer?.trim()
            ? answer.customAnswer.trim()
            : (answer.optionIds ?? []).map((optionId) => question?.options.find((option) => option.id === optionId)?.label ?? optionId).join("、");
        return `- ${question?.title ?? answer.questionId}：${selected}`;
      }).join("\n");
      await handleSend(`已回答规划澄清：\n${summary}`, undefined, undefined, { bypassPlanQuestionGuard: true });
      return true;
    } catch (error) {
      addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }, [addNotice, handleSend]);

  const handlePlanReviewUpdate = useCallback(async (annotations: EurekaPlanAnnotation[], generalNote: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return null;
    try {
      const next = await sendAgentCommand<EurekaPlanState>(sid, { type: "update_plan_review", annotations, generalNote });
      setPlanMode(next);
      return next;
    } catch (error) {
      addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }, [addNotice]);

  const handleReturnPlanForRevision = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const next = await sendAgentCommand<EurekaPlanState>(sid, { type: "return_plan_for_revision" });
      setPlanMode(next);
      const comments = next.annotations.map((annotation, index) => `${index + 1}. “${annotation.quote}”：${annotation.note}`).join("\n");
      const feedback = [
        "请根据计划评审反馈修改并重新提交计划。不要开始实施。",
        next.generalNote ? `总体说明：${next.generalNote}` : "",
        comments ? `逐段批注：\n${comments}` : "",
      ].filter(Boolean).join("\n\n");
      await handleSend(feedback);
    } catch (error) {
      addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [addNotice, handleSend]);

  const handleApprovePlan = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const next = await sendAgentCommand<EurekaPlanState>(sid, { type: "approve_plan" });
      setPlanMode(next);
      await loadTools(sid);
      await handleSend("执行计划", undefined, undefined, { executePlan: true });
    } catch (error) {
      addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [addNotice, handleSend, loadTools]);

  const handleAbandonPlan = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const next = await sendAgentCommand<EurekaPlanState>(sid, { type: "cancel_plan" });
      setPlanMode(next);
      await loadTools(sid);
    } catch (error) {
      addNotice({ type: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }, [addNotice, loadTools]);

  const reloadSession = useCallback(() => { const sid = sessionIdRef.current ?? session?.id; if (sid) return loadSession(sid, true, true, true); }, [loadSession, session?.id]);

  // Read when the selected identity changes, even if the parent preserves this component.
  useEffect(() => {
    sessionHookMountedRef.current = true;
    if (session) {
      if (newSessionPromotedRef.current && sessionIdRef.current === session.id) return;
      if (sessionIdRef.current !== session.id) { textReveals.clear(); setWaitingForUser(false); setSubagentAck(null); setSubagentDelegations([]); closeEvents(); promptRunIdRef.current++; agentRunningRef.current = false; sdkAgentActiveRef.current = false; rpcPromptPendingRef.current = false; setAgentRunning(false); setData(null); setMessages([]); setEntryIds([]); setCurrentModelOverride(null); }
      resetHistory();
      sessionIdRef.current = session.id;
      loadSession(session.id, true, true).then((agentState) => {
        if (agentState?.running) {
          void loadTools(session.id, { preservePreset: planToolsAreTemporarilyRestricted(agentState.state?.planMode) });
          if (agentState.state?.isStreaming || agentState.state?.isPromptRunning) {
            sdkAgentActiveRef.current = Boolean(agentState.state.isStreaming);
            rpcPromptPendingRef.current = Boolean(agentState.state.isPromptRunning);
            agentRunningRef.current = true;
            setAgentRunning(true);
            setWaitingForUser(agentState.state.waitingForUser === true);
            setAgentPhase(agentState.state.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
            dispatch({ type: "start" });
            void maintainEventsConnected(session.id);
            if (!agentState.state.isStreaming && agentState.state.isPromptRunning) {
              void waitForPromptSettlement(session.id);
            }
          }
          if (agentState.state?.isBashRunning) {
            bashRunningRef.current = true;
            setBashRunning(true);
            void waitForBashSettlement(session.id);
          }
        }
        if (agentState?.state) {
          setWaitingForUser(agentState.state.waitingForUser === true);
          if (agentState.state.isCompacting !== undefined) setIsCompacting(agentState.state.isCompacting);
          if (agentState.state.contextUsage !== undefined) setContextUsage(agentState.state.contextUsage ?? null);
          if (agentState.state.systemPrompt !== undefined) setSystemPrompt(agentState.state.systemPrompt ?? null);
          if (agentState.state.thinkingLevel !== undefined) setThinkingLevel((agentState.state.thinkingLevel as ThinkingLevelOption) ?? "auto");
          if (agentState.state.extensionStatuses !== undefined) setExtensionStatuses(agentState.state.extensionStatuses ?? []);
          if (agentState.state.extensionWidgets !== undefined) setExtensionWidgets(agentState.state.extensionWidgets ?? []);
          if (agentState.state.clarification !== undefined) updateClarification(agentState.state.clarification);
          if (agentState.state.planMode !== undefined) setPlanMode(agentState.state.planMode);
          if (agentState.state.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(agentState.state.queuedMessages));
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id]);

  useEffect(() => {
    sessionHookMountedRef.current = true;
    return () => {
      sessionHookMountedRef.current = false;
      invalidateHistory();
      if (historyRetryTimerRef.current !== null) clearTimeout(historyRetryTimerRef.current);
      const abandonedDraftKey = isNew && !subagentTarget ? newSessionDraftKey : null;
      if (abandonedDraftKey) {
        queueMicrotask(() => {
          if (!sessionHookMountedRef.current && !newSessionPromotedRef.current) {
            clearDraft(abandonedDraftKey);
          }
        });
      }
      bashRecoveryIdRef.current += 1;
      cancelEventStreamGrace();
      closeEvents();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onSystemPromptChange?.(systemPrompt);
  }, [systemPrompt, onSystemPromptChange]);

  useEffect(() => {
    onSystemPromptLoaderChange?.(loadSystemPrompt);
    return () => onSystemPromptLoaderChange?.(null);
  }, [loadSystemPrompt, onSystemPromptLoaderChange]);

  useEffect(() => {
    if (!onBranchDataChange) return;
    onBranchDataChange(data?.tree ?? [], activeLeafId, handleLeafChange);
  }, [data?.tree, activeLeafId, handleLeafChange, onBranchDataChange]);

  useLayoutEffect(() => {
    if (messages.length > 0) {
      if (pendingScrollToTailRef.current) {
        pendingScrollToTailRef.current = false;
        initialScrollDoneRef.current = true;
        followTail();
      } else if (!initialScrollDoneRef.current) {
        initialScrollDoneRef.current = true;
        scrollToBottom("instant");
      } else if (isNearBottomRef.current) {
        scrollToBottom("auto");
      }
    }
  }, [messages.length, agentRunning, bashRunning, followTail, isNearBottomRef, scrollToBottom]);

  // Load model list
  const previousModelsRefreshKey = useRef(modelsRefreshKey);
  useEffect(() => {
    if (!canLoadModelCatalog) return;
    const controller = new AbortController();
    const force = previousModelsRefreshKey.current !== modelsRefreshKey;
    previousModelsRefreshKey.current = modelsRefreshKey;
    void loadModels(controller.signal, force).catch(() => {});
    return () => controller.abort();
  }, [canLoadModelCatalog, loadModels, modelsRefreshKey]);

  // Background catalog updates invalidate the server cache. Refresh visible
  // selectors without remounting the conversation or changing its active model.
  useEffect(() => {
    if (!canLoadModelCatalog) return;
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState === "visible") void loadModels(controller.signal).catch(() => {});
    };
    const refreshAfterCatalogUpdate = () => {
      if (document.visibilityState === "visible") void loadModels(controller.signal, true).catch(() => {});
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("eureka-models-updated", refreshAfterCatalogUpdate);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("eureka-models-updated", refreshAfterCatalogUpdate);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [canLoadModelCatalog, loadModels]);



  useEffect(() => {
    setSessionStatsOverride(null);
  }, [messages.length, contextUsage?.tokens, contextUsage?.percent, contextUsage?.contextWindow]);

  useEffect(() => {
    if (planMode.phase !== "executing") {
      planProgressSignatureRef.current = "";
      planProgressRequestRef.current += 1;
      return;
    }
    const assistant = streamState.streamingMessage ?? [...messages].reverse().find((message) => message.role === "assistant");
    if (!assistant || assistant.role !== "assistant") return;
    const text = assistant.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    const progressSignature = getPlanDoneIndexes(text).join(",");
    if (!progressSignature || progressSignature === planProgressSignatureRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    planProgressSignatureRef.current = progressSignature;
    const requestId = planProgressRequestRef.current + 1;
    planProgressRequestRef.current = requestId;
    void sendAgentCommand<EurekaPlanState>(sid, { type: "sync_plan_progress", assistantText: text })
      .then((next) => {
        // A later streaming marker may have already produced a newer state.
        if (requestId === planProgressRequestRef.current && sessionIdRef.current === sid) {
          setPlanMode((current) => keepNewestPlanProgress(current, next));
        }
      })
      .catch(() => {
        if (requestId === planProgressRequestRef.current) planProgressSignatureRef.current = "";
      });
  }, [messages, planMode.phase, streamState.streamingMessage]);

  return {
    // State
    data, loading, error, activeLeafId, messages, entryIds, streamState, textReveals,
    historyDisplay, historyHasMore, historyLoading, historyError, loadEarlierHistory,
    agentRunning, modelNames, modelList, modelsLoading, modelError, modelScopeWarnings, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, toolPreset, thinkingLevel,
    retryInfo, contextUsage, systemPrompt, forkingEntryId,
    isCompacting: isCompacting || (pendingCompactSession !== null && pendingCompactSession === sessionIdRef.current), compactError, compactResult, currentModel, displayModel, modelSwitching, sessionStats,
    slashCommands, slashCommandsLoading, queuedMessages, planMode, clarification, handleClarificationAction, automation,
    extensionDialog, extensionCustomUi, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput,
    isAutoModelSelection: isNew && newSessionModel === null,
    agentPhase: waitingForUser ? { kind: "waiting_user" } as AgentPhase : agentPhase,
    subagentAck,
    subagentDelegations,
    isNew,
    // Refs
    sessionIdRef, messagesEndRef, scrollContainerRef, messageContentRef,
    pendingScrollToTailRef, initialScrollDoneRef,
    // Actions
    handleSend, handleAbort, handleFork, handleNavigate, handleModelChange,
    reloadSession,
    handleCompact, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    handleRecallQueue,
    handleBuiltinSlashCommand,
    handleToolPresetChange, loadToolPermissions, handleThinkingLevelChange, loadTools, loadSlashCommands, setActiveLeafId, setData, setMessages,
    handlePlanModeChange, handleSubmitPlan, handlePlanQuestionAnswer, handlePlanReviewUpdate, handleReturnPlanForRevision, handleApprovePlan, handleAbandonPlan,
    scrollToBottom, followTail, addNotice,
    dispatch, setAgentRunning, setForkingEntryId,
    bashRunning, pendingBash,
    // Subscriptions
    handleAgentEventRef,
  };
}
