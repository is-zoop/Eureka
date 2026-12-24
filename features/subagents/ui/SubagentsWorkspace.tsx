"use client";

import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { ChevronDownIcon, PanelRightIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChatWindow } from "@/features/chat/ui/ChatWindow";
import type { ChatInputHandle } from "@/features/chat/client/useAgentSession";
import { rekeyDraft } from "@/features/chat/shared/draft-store";
import { useI18n } from "@/hooks/useI18n";
import { notify } from "@/features/workspace/shared/notification-store";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { NotificationNotice } from "@/features/workspace/ui/Notifications";
import type { BlockingExtensionUiRequest, SessionInfo } from "@/lib/types";
import sidebarStyles from "@/features/extensions/ui/InstalledCapabilitiesSidebar.module.css";
import { requestSubagentChat } from "../client/subagent-chat";
import { subagentDirectory } from "../client/subagent-directory";
import { summarizeSubagent, type SubagentDefinition, type SubagentSummary } from "../shared/subagent";
import { subagentAvatarUrl } from "../shared/subagent-avatar";
import { SubagentAvatar } from "./SubagentAvatar";
import { SubagentReplyAvatar } from "./SubagentReplyAvatar";
import { SubagentEditor, type SubagentEditorHandle } from "./SubagentEditor";
import { SubagentsOverview } from "./SubagentsOverview";
import { SubagentSchedulesPanel } from "./SubagentSchedulesPanel";

type ChatState = { botId: string; session: SessionInfo | null; cwd: string; instance: number };

interface Props {
  active: boolean;
  onCreateKnowledge?: (account: string) => void;
  onSubscribeKnowledge?: () => void;
  openRequest: { id: string } | null;
  homeSessionId?: string;
  runningSessionIds: ReadonlySet<string>;
  sessionRevision: number;
  onBotSelected: (id: string | null) => void;
  onSessionOwnershipChange: (id: string | null) => void;
  onSessionsChanged: () => void;
  onRestoreArchive: (id: string) => Promise<boolean>;
  onAttentionNeeded: (request: BlockingExtensionUiRequest, target: SessionInfo | null) => void;
  browserRecording?: ComponentProps<typeof ChatWindow>["browserRecording"];
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  onOpenFile?: (filePath: string) => void;
  onOpenChanges?: ComponentProps<typeof ChatWindow>["onOpenChanges"];
  playDoneSound: () => void;
  unlockAudio: () => void;
}

export function SubagentsWorkspace({ active, onCreateKnowledge, onSubscribeKnowledge, openRequest, homeSessionId, runningSessionIds, sessionRevision, onBotSelected, onSessionOwnershipChange, onSessionsChanged, onRestoreArchive, onAttentionNeeded, browserRecording, rightPanelOpen = false, onToggleRightPanel, onOpenFile, onOpenChanges, playDoneSound, unlockAudio }: Props) {
  const { t, locale } = useI18n();
  const [subagents, setSubagents] = useState<SubagentSummary[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [listAttempt, setListAttempt] = useState(0);
  const [editor, setEditor] = useState<{ initial?: SubagentDefinition } | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [directoryExpanded, setDirectoryExpanded] = useState(true);
  const [pane, setPane] = useState<"chat" | "config" | "schedules">("chat");
  const [scheduleRunTarget, setScheduleRunTarget] = useState<{ id: string }>();
  const [configVisited, setConfigVisited] = useState(false);
  const [chat, setChat] = useState<ChatState | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatAttempt, setChatAttempt] = useState(0);
  const opening = useRef(false);
  const consumedOpenRequest = useRef<Props["openRequest"]>(null);
  const chatRef = useRef<ChatState | null>(null);
  const lookupGeneration = useRef(0);
  const firstSubmissionBot = useRef<string | null>(null);
  const chatInputRef = useRef<ChatInputHandle>(null);
  const editorRef = useRef<SubagentEditorHandle>(null);
  const bot = editor?.initial;
  const botId = bot?.id;
  const botIdRef = useRef(botId);
  botIdRef.current = botId;
  const resolvedChat = chat?.botId === botId ? chat : null;
  const session = resolvedChat?.session ?? null;

  const showChat = useCallback(() => {
    setPane("chat");
    setDirectoryExpanded(false);
  }, []);

  const applyChat = useCallback((id: string, nextSession: SessionInfo | null, cwd: string) => {
    const previous = chatRef.current;
    const oldSession = previous?.botId === id ? previous.session : null;
    const replaced = Boolean(oldSession && oldSession.id !== nextSession?.id);
    if (replaced && oldSession) rekeyDraft(oldSession.id, nextSession?.id ?? `subagent:${id}`);
    if (!oldSession && nextSession) rekeyDraft(`subagent:${id}`, nextSession.id);
    const next: ChatState = { botId: id, session: nextSession, cwd, instance: (previous?.instance ?? 0) + Number(replaced) };
    chatRef.current = next;
    setChat(next);
    onSessionOwnershipChange(nextSession?.id ?? null);
  }, [onSessionOwnershipChange]);

  const retryChat = useCallback(() => setChatAttempt(attempt => attempt + 1), []);

  useEffect(() => {
    if (!active || !botId || firstSubmissionBot.current === botId) return;
    const controller = new AbortController();
    const generation = ++lookupGeneration.current;
    setChatError(null);
    void requestSubagentChat(botId, { signal: controller.signal }).then(next => {
      if (!controller.signal.aborted && generation === lookupGeneration.current) applyChat(botId, next.session, next.cwd);
    }).catch(error => {
      if (controller.signal.aborted || generation !== lookupGeneration.current) return;
      setChatError(error instanceof Error && error.message === "notFound" ? "notFound" : "chatOpenFailed");
    });
    return () => controller.abort();
  }, [active, applyChat, botId, chatAttempt, sessionRevision]);

  useEffect(() => {
    if (!active || !botId) return;
    window.addEventListener("focus", retryChat);
    return () => window.removeEventListener("focus", retryChat);
  }, [active, botId, retryChat]);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/subagents", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data: { subagents: SubagentSummary[] } = await response.json();
        if (!controller.signal.aborted) setSubagents(data.subagents);
      })
      .catch(() => { if (!controller.signal.aborted) setListFailed(true); });
    return () => controller.abort();
  }, [listAttempt]);

  const openSubagent = useCallback(async (id: string) => {
    if (opening.current) return;
    opening.current = true;
    setOpeningId(id);
    setEditor(null);
    setConfigVisited(false);
    firstSubmissionBot.current = null;
    onSessionOwnershipChange(null);
    try {
      const response = await fetch(`/api/subagents/${id}`);
      if (!response.ok) throw new Error();
      const { subagent }: { subagent: SubagentDefinition } = await response.json();
      setEditor({ initial: subagent });
      onBotSelected(subagent.id);
      showChat();
    } catch {
      notify({ type: "error", message: t("subagents.openError") });
    } finally {
      opening.current = false;
      setOpeningId(null);
    }
  }, [onBotSelected, onSessionOwnershipChange, showChat, t]);

  const leaveEditor = useCallback((next: () => void) => {
    if (editorRef.current) editorRef.current.requestLeave(next);
    else next();
  }, []);

  useEffect(() => {
    if (!active || !openRequest || consumedOpenRequest.current === openRequest || openingId) return;
    consumedOpenRequest.current = openRequest;
    if (openRequest.id === botId) showChat();
    else leaveEditor(() => { void openSubagent(openRequest.id); });
  }, [active, botId, leaveEditor, openRequest, openSubagent, openingId, showChat]);

  function createSubagent() {
    if (editor && !editor.initial) {
      setDirectoryExpanded(false);
      return;
    }
    leaveEditor(() => {
      setEditor({});
      setPane("config");
      setConfigVisited(true);
      firstSubmissionBot.current = null;
      onBotSelected(null);
      onSessionOwnershipChange(null);
      setDirectoryExpanded(false);
    });
  }

  function closeEditor() {
    if (botId) {
      setConfigVisited(false);
      showChat();
      return;
    }
    setEditor(null);
    setDirectoryExpanded(true);
  }

  function onSaved(subagent: SubagentDefinition) {
    const wasNew = !editor?.initial;
    subagentDirectory.invalidate();
    setSubagents(current => [summarizeSubagent(subagent), ...(current ?? []).filter(item => item.id !== subagent.id)]);
    setEditor({ initial: subagent });
    onBotSelected(subagent.id);
    // Pre-warm the opening greeting immediately after creating or updating the partner.
    void fetch(`/api/subagents/${encodeURIComponent(subagent.id)}/greeting`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locale }),
    }).catch(() => {});
    if (wasNew) showChat();
  }

  const renderChat = resolvedChat !== null && (active || !session || session.id !== homeSessionId);
  const configEditor = editor && configVisited ? (
    <SubagentEditor key={bot?.id ?? "new"} ref={editorRef} initial={bot} onCancel={closeEditor} onSaved={onSaved}
      active={active} onCreateKnowledge={onCreateKnowledge} onSubscribeKnowledge={onSubscribeKnowledge} />
  ) : null;

  return (
    <div className={sidebarStyles.workspace}>
      <aside className={sidebarStyles.sidebar} data-expanded={directoryExpanded} aria-label={t("subagents.directory")}>
        <div className={sidebarStyles.header}>
          <h2 className="min-w-0 flex-1 truncate p-1 text-[15px] font-semibold min-[960px]:text-[18px]">{t("subagents.directory")}</h2>
          <LabelTooltip content={t("subagents.new")}>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-7 w-7 shrink-0"
              aria-label={t("subagents.new")}
              disabled={subagents === null || openingId !== null}
              onClick={createSubagent}
            >
              <PlusIcon size={16} strokeWidth={1.65} aria-hidden="true" />
            </Button>
          </LabelTooltip>
          <button type="button" className={sidebarStyles.toggle} aria-label={t(directoryExpanded ? "subagents.hideDirectory" : "subagents.showDirectory")} aria-expanded={directoryExpanded} aria-controls="local-subagent-directory" onClick={() => setDirectoryExpanded(open => !open)}>
            <ChevronDownIcon size={16} strokeWidth={1.65} aria-hidden="true" className={directoryExpanded ? "rotate-180" : undefined} />
          </button>
        </div>
        <div id="local-subagent-directory" className={sidebarStyles.body}>
          {listFailed ? (
            <div className="flex flex-col items-start gap-2 px-3 pb-4">
              <NotificationNotice message={t("subagents.listError")} />
              <Button type="button" variant="outline" size="sm" onClick={() => {
                setListFailed(false);
                setListAttempt(attempt => attempt + 1);
              }}>{t("subagents.retry")}</Button>
            </div>
          ) : subagents === null || subagents.length === 0 ? (
            <p role={subagents === null ? "status" : undefined} className={`${sidebarStyles.empty} mx-2`}>{t(subagents === null ? "subagents.loading" : "subagents.empty")}</p>
          ) : (
            <div className={sidebarStyles.list}>
              <ul
                className={`${sidebarStyles.items} subagent-directory-list flex flex-col gap-1`}
                aria-label={t("subagents.directory")}
              >
                {subagents.map(subagent => {
                  const selected = (editor?.initial?.id ?? openingId) === subagent.id;
                  return (
                    <li key={subagent.id}>
                      <button
                        type="button"
                        className={`${sidebarStyles.item} subagent-directory-item disabled:cursor-wait`}
                        data-selected={selected || undefined}
                        disabled={openingId !== null}
                        aria-current={selected ? "page" : undefined}
                        aria-busy={openingId === subagent.id || undefined}
                        onClick={() => {
                          if (selected) showChat();
                          else leaveEditor(() => { void openSubagent(subagent.id); });
                        }}
                      >
                        <SubagentReplyAvatar
                          id={subagent.id}
                          avatar={subagent.avatar}
                          running={false}
                          blink={selected}
                          className="subagent-directory-avatar shrink-0"
                          iconSize={selected ? 20 : 15}
                        />
                        <span className={`${sidebarStyles.name} subagent-directory-name min-w-0 flex-1`}>{subagent.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {bot ? (
          <Tabs className="flex min-h-0 flex-1 flex-col" value={pane} onValueChange={value => {
            if (value === "config") {
              setConfigVisited(true);
              setPane("config");
            } else if (value === "schedules") setPane("schedules");
            else showChat();
          }}>
            <header className="flex min-h-16 shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-3 sm:px-5">
              <div className="flex min-w-0 items-center gap-2.5">
                <SubagentAvatar src={subagentAvatarUrl(bot)} className="size-9 border border-[var(--border)] bg-[var(--bg-panel)]" />
                <h2 className="truncate text-sm font-semibold">{bot.name}</h2>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <TabsList className="shrink-0" aria-label={t("subagents.navigation")}>
                  <TabsTrigger value="chat" id="subagent-chat-tab" aria-controls="subagent-chat-panel">{t("subagents.chatTab")}</TabsTrigger>
                  <TabsTrigger value="schedules" id="subagent-schedules-tab" aria-controls="subagent-schedules-panel">{t("subagents.tasksTab")}</TabsTrigger>
                  <TabsTrigger value="config" id="subagent-config-tab" aria-controls="subagent-config-panel">{t("subagents.configTab")}</TabsTrigger>
                </TabsList>
                {onToggleRightPanel && (
                  <LabelTooltip content={rightPanelOpen ? t("files.hidePanel") : t("files.showPanel")}>
                    <button
                      type="button"
                      onClick={onToggleRightPanel}
                      aria-controls="file-panel"
                      aria-expanded={rightPanelOpen}
                      aria-label={rightPanelOpen ? t("files.hidePanel") : t("files.showPanel")}
                      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border-0 bg-transparent p-0 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                      style={{ color: rightPanelOpen ? "var(--text)" : "var(--text-muted)" }}
                    >
                      <PanelRightIcon size={16} strokeWidth={1.65} aria-hidden="true" />
                    </button>
                  </LabelTooltip>
                )}
              </div>
            </header>
            <div role="tabpanel" id="subagent-chat-panel" aria-labelledby="subagent-chat-tab" inert={pane !== "chat"} className={pane === "chat" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              {renderChat ? <ChatWindow
                key={`${bot.id}:${resolvedChat.instance}`}
                subagentTarget={bot}
                onOpenSubagentSchedules={() => setPane("schedules")}
                subagentScheduleRunTarget={scheduleRunTarget}
                keyboardActive={active && pane === "chat"}
                session={session}
                sessionRunning={Boolean(session && runningSessionIds.has(session.id))}
                newSessionCwd={session ? null : resolvedChat.cwd}
                newSessionDraftKey={`subagent:${bot.id}`}
                browserRecording={browserRecording}
                onOpenFile={onOpenFile}
                onOpenChanges={onOpenChanges}
                chatInputRef={chatInputRef}
                onNewSessionFirstMessage={(_key, message) => {
                  if (botIdRef.current !== bot.id) return;
                  firstSubmissionBot.current = message === null ? null : bot.id;
                  // Let the submission attach its new session to this window.
                  if (message !== null) lookupGeneration.current++;
                }}
                onSessionCreated={created => {
                  if (botIdRef.current !== bot.id) return;
                  firstSubmissionBot.current = null;
                  lookupGeneration.current++;
                  applyChat(bot.id, created, created.cwd);
                  onSessionsChanged();
                }}
                onAgentEnd={onSessionsChanged}
                onSubagentSessionInvalidated={retryChat}
                onAttentionNeeded={request => {
                  if (active) showChat();
                  onAttentionNeeded(request, chatRef.current?.botId === bot.id ? chatRef.current.session : null);
                }}
                onRestoreArchive={async id => {
                  if (!await onRestoreArchive(id)) return false;
                  const current = chatRef.current;
                  if (current?.session?.id === id && botIdRef.current === bot.id) applyChat(bot.id, { ...current.session, archivedAt: undefined }, current.cwd);
                  return true;
                }}
                playDoneSound={playDoneSound}
                unlockAudio={unlockAudio}
              /> : (active && chatError ? (
                <div className="m-auto flex flex-col items-center gap-3 p-6 text-center">
                  <NotificationNotice message={t(`subagents.${chatError}`)} />
                  <Button type="button" variant="outline" size="sm" onClick={retryChat}>{t("subagents.retry")}</Button>
                </div>
              ) : <p role="status" className="m-auto p-6 text-sm text-[var(--text-muted)]">{t("subagents.chatLoading")}</p>)}
            </div>
            <div role="tabpanel" id="subagent-schedules-panel" aria-labelledby="subagent-schedules-tab" hidden={pane !== "schedules"} className={pane === "schedules" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              {active && pane === "schedules" && <SubagentSchedulesPanel key={bot.id} botId={bot.id} sessionId={session?.id}
                onShowRun={id => { setScheduleRunTarget({ id }); showChat(); }} />}
            </div>
            <div role="tabpanel" id="subagent-config-panel" aria-labelledby="subagent-config-tab" inert={pane !== "config"} className={pane === "config" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}>{configEditor}</div>
          </Tabs>
        ) : editor ? configEditor : (
          <SubagentsOverview
            subagents={subagents}
            listFailed={listFailed}
            openingId={openingId}
            onSelect={(id) => { leaveEditor(() => { void openSubagent(id); }); }}
            onCreate={createSubagent}
            onRetry={() => {
              setListFailed(false);
              setListAttempt(attempt => attempt + 1);
            }}
          />
        )}
      </div>
    </div>
  );
}
