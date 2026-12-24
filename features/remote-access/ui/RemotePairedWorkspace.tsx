"use client";

import { lazy, startTransition, Suspense, useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LabelTooltip } from "@/components/ui/tooltip";
import { ComposerActionButton, ComposerSurface } from "@/features/chat/ui/ChatComposerParts";
import { composerReferenceText } from "@/features/chat/shared/composer-references";
import { JumpToLatestButton } from "@/features/chat/ui/JumpToLatestButton";
import { UserMessageBubble } from "@/features/chat/ui/UserMessageBubble";
import { FolderIcon } from "@/features/files/ui/FileIcons";
import { SessionRowTitle } from "@/features/sessions/ui/SessionRowTitle";
import { useIsMobile } from "@/features/workspace/client/useIsMobile";
import { useTheme } from "@/features/workspace/client/useTheme";
import { useViewportHeight } from "@/features/workspace/client/useViewportHeight";
import sidebarStyles from "@/features/workspace/ui/Sidebar.module.css";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import type { RemoteMessage, RemoteModel, RemoteProgress, RemoteProgressUpdate, RemoteProject, RemoteSessionDetails, RemoteSessionInfo, RemoteWorkspaceOptions } from "../shared/types";
import { isRemoteThinkingLevel, REMOTE_THINKING_LEVELS } from "../shared/types";
import { API, isRemoteUnauthorized, RemoteClientError, remoteRequest } from "./remote-client";
import { RemoteFileTree, type RemoteFileReference } from "./RemoteFileTree";
import { RemoteAddMenu, RemoteChoiceMenu } from "./RemoteMenus";
import { RemoteAccount } from "./RemoteAccount";
import styles from "./RemoteWorkspace.module.css";

const RemoteFilePreview = lazy(() => import("./RemoteFilePreview"));
const MarkdownBody = lazy(() => import("@/components/content/MarkdownBody").then(module => ({ default: module.MarkdownBody })));

type SessionsPage = { sessions: RemoteSessionInfo[]; next: number | null };

export default function RemotePairedWorkspace({ unauthorized }: { unauthorized: () => void }) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  useViewportHeight(isMobile);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const sidebarId = useId();
  const sidebarTrigger = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const [list, setList] = useState<SessionsPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<RemoteSessionInfo>();
  const [projects, setProjects] = useState<RemoteProject[]>([]);
  const [projectsError, setProjectsError] = useState(false);
  const [project, setProject] = useState("");
  const [panel, setPanel] = useState("sessions");
  const tabId = useId();
  const [draft, setDraft] = useState<{ project: string; key: number }>();
  const [file, setFile] = useState<{ project: string; path: string }>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [pickFile, setPickFile] = useState<((file: RemoteFileReference) => void) | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLElement>(null);
  const sidebarVisible = !isMobile || sidebarOpen;
  const showSessions = sidebarVisible && panel === "sessions";
  const fileProject = projects.find(item => item.id === (project || selected?.project));
  const mobileDrawerOpen = isMobile && sidebarOpen;

  function closeSidebar(restoreFocus = false) {
    setSidebarOpen(false);
    setPickFile(null);
    if (restoreFocus) requestAnimationFrame(() => sidebarTrigger.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setSidebarOpen(false);
      setPickFile(null);
      requestAnimationFrame(() => sidebarTrigger.current?.focus({ preventScroll: true }));
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [mobileDrawerOpen]);

  useEffect(() => {
    if (!sidebarVisible) return;
    const controller = new AbortController();
    void remoteRequest<{ projects: RemoteProject[] }>("/projects", undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) { setProjects(result.projects); setProjectsError(false); }
    }).catch(reason => {
      if (controller.signal.aborted) return;
      if (isRemoteUnauthorized(reason)) unauthorized();
      else setProjectsError(true);
    });
    return () => controller.abort();
  }, [sidebarVisible, retry, unauthorized]);

  useEffect(() => {
    if (!showSessions) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (document.visibilityState !== "hidden") {
          const params = new URLSearchParams({ offset: String(offset) });
          if (project) params.set("project", project);
          const result = await remoteRequest<SessionsPage>(`/sessions?${params}`, undefined, controller.signal);
          if (!controller.signal.aborted) {
            setList(previous => {
              if (!offset || !previous) return result;
              const sessions = new Map(previous.sessions.map(item => [item.id, item]));
              for (const item of result.sessions) sessions.set(item.id, item);
              return { sessions: [...sessions.values()], next: result.next };
            });
            setError(false);
          }
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (isRemoteUnauthorized(reason)) return unauthorized();
        setError(true);
      } finally {
        if (!controller.signal.aborted && offset === 0) timer = setTimeout(refresh, 4_000);
      }
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [offset, project, retry, showSessions, unauthorized]);

  const next = list?.next;
  useEffect(() => {
    if (!showSessions || error || next == null || offset === next || !end.current || !navigation.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setOffset(next);
    }, { root: navigation.current, rootMargin: "120px" });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [error, list, next, offset, showSessions]);

  function resetList() {
    setList(null);
    setOffset(0);
    setError(false);
    setRetry(value => value + 1);
  }

  function chooseProject(value: string) {
    setProject(value);
    setFile(undefined);
    setExpanded(new Set());
    setPickFile(null);
    setSelected(undefined);
    setDraft(undefined);
    resetList();
  }

  function startDraft() {
    const target = project || selected?.project || projects[0]?.id;
    if (!target) return;
    if (target !== project) chooseProject(target);
    setSelected(undefined);
    setDraft({ project: target, key: Date.now() });
    setFile(undefined);
    setPanel("sessions");
    if (isMobile) closeSidebar();
  }

  function browseForReference(onPick: (reference: RemoteFileReference) => void) {
    if (!fileProject) return;
    setPickFile(() => onPick);
    setPanel("files");
    setSidebarOpen(true);
  }

  function changePanel(value: string) {
    setPanel(value);
    setPickFile(null);
    if (value === "sessions") setFile(undefined);
  }

  const sidebar = <>
    <div className="grid shrink-0 gap-2 px-3 pt-3">
      <RemoteChoiceMenu label={t("remote.projects")} value={project} onChange={chooseProject} searchable sizing="anchor"
        choices={[{ value: "", label: t("remote.allProjects") }, ...projects.map(item => ({ value: item.id, label: item.name, detail: item.path }))]} />
      {projectsError && <Button type="button" variant="ghost" size="sm" onClick={() => setRetry(value => value + 1)}>{t("remote.retry")}</Button>}
      <Button type="button" className="h-9 w-full justify-start bg-black px-2 text-[13px] text-white" disabled={!projects.length} onClick={startDraft}>
        <span className="me-1.5" aria-hidden="true">+</span>{t("remote.newTask")}
      </Button>
    </div>
    <Tabs value={panel} onValueChange={changePanel} className={sidebarStyles.panelTabs}>
      <TabsList className={sidebarStyles.panelTabList} aria-label={t("remote.title")} onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? "sessions" : event.key === "End" ? "files" : panel === "sessions" ? "files" : "sessions";
        changePanel(next);
        document.getElementById(`${tabId}-${next}-tab`)?.focus();
      }}>
        <TabsTrigger className={sidebarStyles.panelTab} value="sessions" id={`${tabId}-sessions-tab`} aria-controls={`${tabId}-sessions`} tabIndex={panel === "sessions" ? 0 : -1}>{t("remote.sessions")}</TabsTrigger>
        <TabsTrigger className={sidebarStyles.panelTab} value="files" id={`${tabId}-files-tab`} aria-controls={`${tabId}-files`} tabIndex={panel === "files" ? 0 : -1}><FolderIcon />{t("remote.projectFiles")}</TabsTrigger>
      </TabsList>
    </Tabs>
    <div role="tabpanel" id={`${tabId}-sessions`} aria-labelledby={`${tabId}-sessions-tab`} hidden={panel !== "sessions"} className={sidebarStyles.contentPanel}>
    <nav ref={navigation} aria-label={t("remote.sessions")} className={`${sidebarStyles.taskList} py-2`}>
      {error && <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm text-[var(--text-muted)]">
        {t("remote.unavailable")}
        <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>{t("remote.retry")}</Button>
      </div>}
      {!list && !error && <p role="status" className="px-4 py-2 text-sm text-[var(--text-muted)]">{t("remote.loading")}</p>}
      {list?.sessions.length === 0 && <p className="px-4 py-2 text-sm text-[var(--text-muted)]">{t("remote.noSessions")}</p>}
      {list && <ul>
        {list.sessions.filter(item => !item.archived).map(item => <li key={item.id} className="flex">
          <button type="button" className={`${sidebarStyles.sessionRow} flex min-h-11 flex-1 items-center gap-2 px-2.5 text-start sm:min-h-[30px]`}
            data-selected={selected?.id === item.id} aria-current={selected?.id === item.id ? "page" : undefined}
            onClick={() => {
              if (selected?.project !== item.project && !project) setExpanded(new Set());
              setSelected(item); setDraft(undefined); setFile(undefined);
              if (isMobile) closeSidebar();
            }}>
            <SessionRowTitle title={item.title || t("remote.untitled")} />
            {item.running && <span aria-label={t("remote.running")} role="img" className="size-1.5 shrink-0 rounded-full bg-[var(--accent)]" />}
          </button>
        </li>)}
      </ul>}
      {next != null && <div ref={end} aria-hidden="true" className="h-px" />}
    </nav>
    </div>
    <div role="tabpanel" id={`${tabId}-files`} aria-labelledby={`${tabId}-files-tab`} hidden={panel !== "files"} className={sidebarStyles.contentPanel}>
      {sidebarVisible && panel === "files" && (fileProject ? <RemoteFileTree key={fileProject.id} project={fileProject.id}
        expanded={expanded} selected={file?.path} unauthorized={unauthorized}
        onToggle={path => setExpanded(previous => {
          const updated = new Set(previous);
          if (updated.has(path)) updated.delete(path);
          else updated.add(path);
          return updated;
        })}
        onOpen={path => {
          setFile({ project: fileProject.id, path });
          if (isMobile) closeSidebar();
        }}
        onPick={pickFile ? reference => {
          const root = fileProject.path.replace(/\\/g, "/").replace(/\/$/, "");
          pickFile({ ...reference, path: `${root}/${reference.path}` });
          setPickFile(null);
          setPanel("sessions");
          if (isMobile) closeSidebar();
        } : undefined}
      /> : <p className={sidebarStyles.emptyPanel}>{t("remote.pickProject")}</p>)}
    </div>
    <RemoteAccount unauthorized={unauthorized} />
  </>;
  const selectedTitle = list?.sessions.find(item => item.id === selected?.id)?.title ?? selected?.title;

  return <main className={`${styles.surface} relative flex h-full min-h-0 bg-[var(--chat-bg)] text-[var(--text)]`}>
      {mobileDrawerOpen && <>
        <button type="button" tabIndex={-1} aria-hidden="true" className={styles.drawerBackdrop}
          onClick={() => closeSidebar()} />
        <aside id={sidebarId} role="dialog" aria-label={t("remote.sessions")} className={styles.drawer}>
          <div className="flex min-h-12 shrink-0 items-center justify-between border-b border-[var(--border)] px-4">
            <h2 className="text-sm font-medium">{t("remote.sessions")}</h2>
            <button type="button" ref={drawerClose} className="grid size-10 place-items-center rounded-md text-[var(--text-muted)]"
              aria-label={t("chat.close")} onClick={event => closeSidebar(event.detail === 0)}>
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="m4 4 8 8m0-8-8 8" /></svg>
            </button>
          </div>
          {sidebar}
        </aside>
      </>}
      {!isMobile && <aside className="flex w-[260px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)]">
        <h2 className="border-b border-[var(--border)] px-4 py-3 text-sm font-medium">{t("remote.sessions")}</h2>
        {sidebar}
      </aside>}
      <section className="flex min-w-0 flex-1 flex-col" inert={mobileDrawerOpen}>
        <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-2 sm:px-4"
          style={{ minHeight: "calc(48px + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)" }}>
          {isMobile && <button type="button" className="grid size-11 shrink-0 place-items-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            ref={sidebarTrigger} aria-label={t("sidebar.show")} aria-expanded={mobileDrawerOpen} aria-controls={sidebarId}
            onClick={event => {
              setSidebarOpen(true);
              if (event.detail === 0) requestAnimationFrame(() => drawerClose.current?.focus({ preventScroll: true }));
            }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 6h18M3 12h18M3 18h18" />
            </svg>
          </button>}
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{file ? file.path.split("/").at(-1)
            : draft ? t("remote.newTask") : selected ? selectedTitle || t("remote.untitled") : "Eureka"}</h1>
          {file && <Button type="button" size="sm" variant="ghost" onClick={() => setFile(undefined)}>{t("remote.backToChat")}</Button>}
        </header>
        {file && <Suspense fallback={<p role="status" className="p-4 text-sm text-[var(--text-muted)]">{t("remote.loading")}</p>}>
          <RemoteFilePreview key={`${file.project}:${file.path}`} {...file} unauthorized={unauthorized} />
        </Suspense>}
        <div className={file ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          {draft ? <PhoneSession key={draft.key} project={draft.project} unauthorized={unauthorized} onBrowseFiles={fileProject ? browseForReference : undefined}
            onCreated={item => {
            setSelected(item);
            setDraft(undefined);
            resetList();
          }} /> : selected ? <PhoneSession key={selected.id} id={selected.id} unauthorized={unauthorized}
              onBrowseFiles={fileProject ? browseForReference : undefined}
              onRenamed={title => { setSelected(current => current ? { ...current, title } : current); resetList(); }} />
            : <p className="m-auto px-4 text-center text-sm text-[var(--text-muted)]">{t("remote.selectSession")}</p>}
        </div>
      </section>
    </main>;
}

function PhoneSession({ id, project, unauthorized, onCreated, onBrowseFiles, onRenamed }: {
  id?: string;
  project?: string;
  unauthorized: () => void;
  onCreated?: (session: RemoteSessionInfo) => void;
  onBrowseFiles?: (pick: (file: RemoteFileReference) => void) => void;
  onRenamed?: (title: string) => void;
}) {
  const { t } = useI18n();
  const { isDark } = useTheme();
  const [session, setSession] = useState<RemoteSessionInfo | null>(null);
  const [messages, setMessages] = useState<RemoteMessage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [progress, setProgress] = useState<RemoteProgress | null>(null);
  const [streamConnected, setStreamConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [input, setInput] = useState("");
  const [options, setOptions] = useState<RemoteWorkspaceOptions>();
  const [optionsError, setOptionsError] = useState(false);
  const [optionsRetry, setOptionsRetry] = useState(0);
  const [model, setModel] = useState<RemoteModel | null>(null);
  const [thinking, setThinking] = useState("auto");
  const [selectedCommand, setSelectedCommand] = useState("");
  const [references, setReferences] = useState<RemoteFileReference[]>([]);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const refresh = useRef<() => Promise<void>>(async () => {});
  const reconnect = useRef<() => void>(() => {});
  const transcript = useRef<HTMLDivElement>(null);
  const messageContent = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const earlierLoaded = useRef(false);
  const latestIds = useRef(new Set<string>());
  const controller = useRef<AbortController | null>(null);
  const path = id ? `/sessions/${encodeURIComponent(id)}` : "/sessions";
  const running = (streamConnected ? progress?.running : undefined) ?? session?.running ?? false;

  const handleError = useCallback((reason: unknown) => {
    if (reason instanceof RemoteClientError) {
      if (isRemoteUnauthorized(reason)) { unauthorized(); return; }
      const codes: Record<string, string> = {
        invalid_message: "remote.invalidMessage", session_busy: "remote.busy", session_archived: "remote.archived",
        session_missing: "remote.sessionMissing", session_changed: "remote.sessionMissing",
        task_rejected: "remote.taskRejected", history_changed: "remote.historyChanged",
        model_unavailable: "remote.modelUnavailable", project_missing: "remote.projectMissing",
        command_unavailable: "remote.commandUnavailable",
        invalid_thinking: "remote.thinkingUnavailable", invalid_name: "remote.invalidName",
        timeout: "remote.requestTimedOut",
      };
      setError(codes[reason.code] ?? "remote.unavailable");
    } else {
      setError("remote.unavailable");
    }
  }, [unauthorized]);

  useEffect(() => {
    if (session?.archived) return;
    const request = new AbortController();
    const params = new URLSearchParams(id ? { session: id } : { project: project ?? "" });
    void remoteRequest<RemoteWorkspaceOptions>(`/options?${params}`, undefined, request.signal).then(data => {
      if (request.signal.aborted) return;
      setOptions(data);
      setModel(data.model);
      setThinking(data.thinkingLevel ?? "auto");
      setOptionsError(false);
    }).catch(reason => {
      if (request.signal.aborted) return;
      if (isRemoteUnauthorized(reason)) unauthorized();
      else setOptionsError(true);
    });
    return () => request.abort();
  }, [id, optionsRetry, project, session?.archived, unauthorized]);

  useEffect(() => {
    const lifetime = new AbortController();
    controller.current = lifetime;
    if (!id) return () => lifetime.abort();
    let events: EventSource | undefined;
    let healthy = false;
    let runningNow = false;
    let lastPacket = Date.now();
    let reading = false;
    let readAgain = false;
    const update = async () => {
      if (reading) { readAgain = true; return; }
      reading = true;
      try {
        const result = await remoteRequest<RemoteSessionDetails>(path, undefined, lifetime.signal);
        if (lifetime.signal.aborted) return;
        if (!healthy) runningNow = result.session.running;
        setSession(result.session);
        if (latestIds.current.size && result.messages.every(message => !latestIds.current.has(message.id))) earlierLoaded.current = false;
        latestIds.current = new Set(result.messages.map(message => message.id));
        if (!earlierLoaded.current) setCursor(result.before);
        setMessages(previous => {
          const firstId = result.messages[0]?.id;
          const first = previous.findIndex(message => message.id === firstId);
          if (first < 0) return result.messages;
          return [...previous.slice(0, first), ...result.messages];
        });
      } catch (reason) {
        if (!lifetime.signal.aborted) {
          if (reason instanceof RemoteClientError && (reason.status === 0 || reason.status >= 500 || reason.status === 403)) {
            setReconnecting(true);
          } else handleError(reason);
        }
      } finally {
        reading = false;
        if (readAgain && !lifetime.signal.aborted) {
          readAgain = false;
          void update();
        }
      }
    };
    refresh.current = update;
    void update();
    const markDisconnected = () => {
      healthy = false;
      setStreamConnected(false);
      setReconnecting(true);
    };
    const connect = () => {
      if (lifetime.signal.aborted) return;
      events?.close();
      healthy = false;
      setStreamConnected(false);
      lastPacket = Date.now();
      const source = new EventSource(`${API}${path}/events`);
      events = source;
      const current = () => !lifetime.signal.aborted && events === source;
      source.addEventListener("heartbeat", () => { if (current()) lastPacket = Date.now(); });
      source.onopen = () => { if (current()) lastPacket = Date.now(); };
      source.onmessage = event => {
        if (!current()) return;
        const next = JSON.parse(event.data) as RemoteProgressUpdate;
        lastPacket = Date.now();
        healthy = true;
        runningNow = next.running;
        setReconnecting(false);
        startTransition(() => {
          setStreamConnected(true);
          setProgress(previous => ({
            running: next.running, text: next.text ?? ((previous?.text ?? "") + (next.append ?? "")),
          }));
        });
        if (next.failed) setError("remote.taskRejected");
        if (next.refresh) void update();
      };
      source.onerror = () => {
        if (!current()) return;
        markDisconnected();
        void update();
      };
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      connect();
      void update();
    };
    reconnect.current = onVisible;
    connect();
    const watchdog = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastPacket > 35_000) {
        setReconnecting(true);
        connect();
      }
      if (runningNow || !healthy) void update();
    }, 5_000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener("offline", markDisconnected);
    window.addEventListener("pageshow", onVisible);
    return () => {
      lifetime.abort();
      clearInterval(watchdog);
      events?.close();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("offline", markDisconnected);
      window.removeEventListener("pageshow", onVisible);
    };
  }, [id, path, handleError]);

  useEffect(() => {
    const viewport = transcript.current;
    if (follow.current && viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [messages, progress]);

  async function loadEarlier() {
    if (!cursor || loadingEarlier) return;
    follow.current = false;
    setLoadingEarlier(true);
    setError("");
    try {
      const viewport = transcript.current;
      const height = viewport?.scrollHeight ?? 0;
      const result = await remoteRequest<RemoteSessionDetails>(`${path}?before=${encodeURIComponent(cursor)}`, undefined, controller.current?.signal);
      if (controller.current?.signal.aborted) return;
      earlierLoaded.current = true;
      setCursor(result.before);
      setMessages(previous => {
        const ids = new Set(previous.map(message => message.id));
        return [...result.messages.filter(message => !ids.has(message.id)), ...previous];
      });
      requestAnimationFrame(() => { if (viewport) viewport.scrollTop += viewport.scrollHeight - height; });
    } catch (reason) {
      if (!controller.current?.signal.aborted) {
        handleError(reason);
        if (reason instanceof RemoteClientError && reason.code === "history_changed") {
          earlierLoaded.current = false;
          void refresh.current();
        }
      }
    } finally {
      setLoadingEarlier(false);
    }
  }

  async function command(action: "send" | "stop") {
    const draft = input;
    const matchesName = selectedCommand === "name";
    const consumesReferences = !matchesName && selectedCommand !== "compact";
    const message = consumesReferences && references.length ? [...composerReferenceText(references), draft].join("\n").trim() : draft;
    if ((action === "send" ? busy : stopping) || (id && !session) || session?.archived
      || (action === "send" && (running || (!message.trim() && (!selectedCommand || matchesName)))) || (action === "stop" && !id)) return;
    if (action === "send") setBusy(true);
    else setStopping(true);
    setError("");
    setNotice("");
    if (action === "send") follow.current = true;
    try {
      const payload = action === "stop" ? { action } : selectedCommand
        ? { action: "command", command: selectedCommand, message } : { action, message };
      const result = await remoteRequest<{ session?: RemoteSessionInfo }>(path,
        id ? payload : { ...payload, project, ...(model ? { model } : {}), ...(isRemoteThinkingLevel(thinking) ? { thinkingLevel: thinking } : {}) },
        controller.current?.signal, selectedCommand === "compact" && action === "send" ? 90_000 : undefined);
      if (controller.current?.signal.aborted) return;
      if (result.session) onCreated?.(result.session);
      if (action === "send") {
        setInput(value => value === draft ? "" : value);
        setSelectedCommand("");
        if (consumesReferences) setReferences([]);
        if (matchesName) onRenamed?.(draft.trim());
      }
      void refresh.current();
    } catch (reason) {
      if (!controller.current?.signal.aborted) {
        handleError(reason);
        if (reason instanceof RemoteClientError && reason.status === 0) void refresh.current();
      }
    } finally {
      if (action === "send") setBusy(false);
      else setStopping(false);
    }
  }

  function modelKey(value: RemoteModel) {
    return JSON.stringify([value.provider, value.modelId]);
  }

  async function switchModel(value: string) {
    const target = options?.models.find(entry => modelKey(entry) === value);
    if (!target || busy || running) return;
    const selection = { provider: target.provider, modelId: target.modelId };
    if (!id) {
      setModel(selection);
      if (!target.thinkingLevels?.includes(thinking)) setThinking("auto");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await remoteRequest<{ thinkingLevel?: string }>(path, { action: "model", ...selection }, controller.current?.signal);
      if (!controller.current?.signal.aborted) {
        setModel(selection);
        setThinking(result.thinkingLevel ?? "auto");
      }
    } catch (reason) {
      if (!controller.current?.signal.aborted) handleError(reason);
    } finally {
      setBusy(false);
    }
  }

  async function switchThinking(level: string) {
    if (busy || running) return;
    if (level === "auto") { setThinking(level); return; }
    if (!isRemoteThinkingLevel(level)) return;
    if (!id) { setThinking(level); return; }
    setBusy(true);
    setError("");
    try {
      const result = await remoteRequest<{ thinkingLevel?: string }>(path, { action: "thinking", level }, controller.current?.signal);
      if (!controller.current?.signal.aborted) setThinking(result.thinkingLevel ?? level);
    } catch (reason) {
      if (!controller.current?.signal.aborted) handleError(reason);
    } finally {
      setBusy(false);
    }
  }

  const send = (event: FormEvent) => { event.preventDefault(); void command("send"); };
  const hasInput = Boolean(input.trim() || (selectedCommand === "name" ? false : selectedCommand || references.length));
  const activeModel = options?.models.find(entry => model && modelKey(entry) === modelKey(model));
  const modelChoices = options?.models.map(entry => ({ value: modelKey(entry), label: entry.name || entry.modelId, group: entry.provider })) ?? [];
  if (model && !activeModel) modelChoices.unshift({ value: modelKey(model), label: model.modelId, group: model.provider });
  const availableThinking = REMOTE_THINKING_LEVELS.filter(level => activeModel?.thinkingLevels?.includes(level));
  const thinkingLabel = (level: string) => t(`chat.reasoningLevel.${activeModel?.thinkingLevelMap?.[level] ?? level}`);
  const shownThinking = availableThinking.some(level => level === thinking) ? thinking : "auto";
  const lastReply = messages.findLast(message => message.role === "assistant")?.text;
  const controlsDisabled = busy || running || Boolean(id && !session);
  return <>
    {reconnecting && <div role="status" className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 text-xs text-[var(--text-muted)]">
      <span className="min-w-0 flex-1">{t("remote.reconnecting")}</span>
      <Button type="button" size="sm" variant="ghost" onClick={() => reconnect.current()}>{t("remote.retry")}</Button>
    </div>}
    <div className="relative min-h-0 flex-1">
      <div ref={transcript} className="h-full overflow-y-auto overscroll-contain px-4" onScroll={event => {
        const viewport = event.currentTarget;
        follow.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 75;
      }}>
        <div ref={messageContent} className="mx-auto w-full max-w-[var(--chat-content-width)] py-5">
          {cursor && <Button variant="outline" size="sm" className="mb-4" disabled={loadingEarlier} onClick={() => void loadEarlier()}>{t("remote.earlier")}</Button>}
          {id && !session && !error && <p role="status" className="text-sm text-[var(--text-muted)]">{t("remote.loading")}</p>}
          {session && !messages.length && !running && <p className="text-sm text-[var(--text-muted)]">{t("remote.noMessages")}</p>}
          {messages.map(message => <Message key={message.id} message={message} />)}
          {running && <p role="status" className="mb-2 text-xs text-[var(--text-muted)]">{t("remote.running")}</p>}
          {running && progress?.text && messages.at(-1)?.text !== progress.text
            ? <Message message={{ id: "streaming", role: "assistant", text: progress.text }} streaming /> : null}
        </div>
      </div>
      <JumpToLatestButton scrollContainer={transcript} content={messageContent} ready={Boolean(session)} rightInset={0}
        onJump={() => { follow.current = true; if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight; }} />
    </div>
    <div className="mx-auto w-full max-w-[calc(var(--chat-content-width)+32px)] shrink-0 px-4 pt-2 pb-[max(12px,env(safe-area-inset-bottom))]">
      {error && <p role="alert" className="mb-2 text-sm text-[var(--text-muted)]">{t(error)}</p>}
      {notice && <p role="status" className="mb-2 text-xs text-[var(--text-muted)]">{t(notice)}</p>}
      {session?.archived ? <p className="border-t border-[var(--border)] pt-3 text-sm text-[var(--text-muted)]">{t("remote.archivedHint")}</p>
        : <form onSubmit={send}>
          <ComposerSurface>
            {(selectedCommand || references.length > 0) && <div className="flex max-w-full flex-wrap gap-1">
              {selectedCommand && <button type="button" aria-label={t("chat.removeCommand", { name: selectedCommand })}
                onClick={() => setSelectedCommand("")} className="rounded bg-[var(--bg-hover)] px-2 py-1 text-xs">/{selectedCommand} ×</button>}
              {references.map(reference => <LabelTooltip key={reference.path} content={reference.path}>
                <button type="button"
                  onClick={() => setReferences(items => items.filter(item => item !== reference))}
                  className="max-w-full truncate rounded bg-[var(--bg-hover)] px-2 py-1 text-xs">{reference.path.split("/").at(-1)} ×</button>
              </LabelTooltip>)}
            </div>}
            <textarea aria-label={t("remote.message")} placeholder={t(selectedCommand === "name" ? "remote.namePlaceholder" : "chat.messagePlaceholder")}
              value={input} onChange={event => setInput(event.target.value)}
              className="min-h-9 w-full resize-none border-0 bg-transparent py-1 text-base outline-none [field-sizing:content] max-h-32"
              rows={1} maxLength={8000} />
            <div className="flex w-full items-center gap-1">
              <RemoteAddMenu commands={options?.commands ?? []} disabled={controlsDisabled}
                onCommand={setSelectedCommand}
                onFiles={onBrowseFiles ? () => onBrowseFiles(reference => setReferences(items =>
                  items.some(item => item.path === reference.path) ? items : [...items, reference])) : undefined}
                onCopy={lastReply ? () => { void copyText(lastReply).then(() => setNotice("i18n.copied")).catch(() => setError("session.copyFailed")); } : undefined} />
              {optionsError ? <Button type="button" size="sm" variant="ghost" className="min-w-0 truncate" onClick={() => {
                setOptionsError(false);
                setOptionsRetry(value => value + 1);
              }}>{t("remote.retryOptions")}</Button> : <div className="flex min-w-0 flex-1 items-center gap-1">
                <RemoteChoiceMenu label={t("remote.models")} value={model ? modelKey(model) : ""} choices={modelChoices}
                  above searchable grouped disabled={controlsDisabled || !options?.models.length} onChange={value => void switchModel(value)} />
                <RemoteChoiceMenu label={t("chat.reasoningEffort")} value={shownThinking}
                  triggerText={`${t("chat.reasoningEffort")} ${thinkingLabel(shownThinking)}`}
                  choices={[{ value: "auto", label: thinkingLabel("auto") }, ...availableThinking.map(level => ({ value: level, label: thinkingLabel(level) }))]}
                  above sizing="compact" disabled={controlsDisabled || !availableThinking.some(level => level !== "off")} onChange={value => void switchThinking(value)} />
              </div>}
              <div className="ms-auto shrink-0">
              {running ? <ComposerActionButton action="stop" isDark={isDark} className="min-h-11 disabled:opacity-60"
                disabled={!session || stopping} onClick={() => void command("stop")}>{t("remote.stop")}</ComposerActionButton>
                : <ComposerActionButton action="send" isDark={isDark} type="submit" emphasized={hasInput}
                  className="min-h-11 disabled:opacity-60" disabled={Boolean(id && !session) || busy || !hasInput}>{t("remote.send")}</ComposerActionButton>}
              </div>
            </div>
          </ComposerSurface>
        </form>}
    </div>
  </>;
}

function Message({ message, streaming }: { message: RemoteMessage; streaming?: boolean }) {
  const content = <Suspense fallback={<div className="whitespace-pre-wrap break-words">{message.text}</div>}>
    <MarkdownBody className={message.role === "user" ? "markdown-user-message" : undefined} isStreaming={streaming} remote>{message.text}</MarkdownBody>
  </Suspense>;
  if (message.role === "user") {
    return <article className="mb-4 flex justify-end">
      <div className="min-w-0 max-w-[85%]">
        <UserMessageBubble>{content}</UserMessageBubble>
      </div>
    </article>;
  }
  return <article className="mb-4 min-w-0">
    {content}
  </article>;
}
