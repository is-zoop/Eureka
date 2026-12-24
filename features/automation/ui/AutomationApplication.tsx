"use client";
import { browserPreferenceStorage } from "../../settings/client/browser-preference-storage";
import { AutomationSchedules } from "./AutomationSchedules";
import { AutomationBusinessAi } from "./AutomationBusinessAi";
import { useI18n } from "@/hooks/useI18n";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AutomationAppDetail, AutomationAppIndex } from "@/features/automation/shared/automation-app";
import { appFormFields, parseAppFormLayout, seedAppForm, type AppFormPreferences } from "@/features/automation/shared/automation-form";
import type { CSSProperties } from "react";
import { DatePicker } from "@/components/ui/date-picker";
import { appActionDetail, appActions } from "@/features/automation/runtime/automation-app-actions";
import { appJsonValue, appRunActive, newestAppRuns, type AppConfiguration, type AppFileRef, type AppJson, type AppRunEvent, type AppRunRecord } from "@/features/automation/runtime/automation-app-run";
import type { UserInputResponse } from "@/features/chat/shared/user-input";
import { saveArtifactAs } from "@/features/files/shared/save-artifact";
import { saveFileAs } from "@/features/files/shared/save-file";
import { UserInputCard } from "../../chat/ui/UserInputCard";
import { NotificationNotice } from "../../workspace/ui/Notifications";
import { notify } from "@/features/workspace/shared/notification-store";
import { automationRunFailureNotice } from "@/features/automation/shared/automation-run-notice";
import { AutomationRequestError as RequestError, automationRequestErrorKey, readAutomationResponse } from "@/features/automation/shared/automation-response";
import { fetchLocalRead, isTransientLocalReadError } from "@/features/files/server/local-read";
import { AutomationApplicationBrowser } from "./AutomationApplicationBrowser";
import { AutomationAppIcon } from "./AutomationAppIcon";
import { LabelTooltip } from "../../workspace/ui/LabelTooltip";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { CheckIcon, PlayIcon, SquareIcon, SlidersHorizontalIcon, ChevronDownIcon, DownloadIcon, LocateFixedIcon, XIcon, CircleHelpIcon, LoaderCircleIcon, AlertCircleIcon, ClockIcon, ArrowLeftIcon, ArrowRightIcon, PanelRightIcon } from "lucide-react";
import styles from "./AutomationApplication.module.css";

const display = (value: unknown) => value === undefined ? "—" : typeof value === "string" ? value : JSON.stringify(value);
const formatDuration = (ms: number | null) => {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
};
export interface AutomationApplicationHandle { canManage: () => boolean; openHistory: () => void; refresh: () => void }
interface ApplicationProps { detail: AutomationAppDetail; index: AutomationAppIndex; active: boolean;taskId?:string;authoringPreview?:boolean;providedRunId?:string;providedActionId?:string;providedRunIds?:Record<string,string>;onRunningChange?:(running:boolean)=>void;onRunChange?:(appId:string,runId:string|null)=>void }
export const AutomationApplication = forwardRef<AutomationApplicationHandle, ApplicationProps>(function AutomationApplication(props, ref) {
  const options = appActions(props.detail);
  const preferenceKey=`eureka:app-function:${props.index.ownerKey}:${props.detail.install.id}`;
  const [selected, setSelected] = useState(() => {
    if (props.providedActionId) return props.providedActionId;
    try { return browserPreferenceStorage.getItem(preferenceKey) ?? sessionStorage.getItem(preferenceKey) ?? options[0]?.id ?? ""; }
    catch { return options[0]?.id ?? ""; }
  });
  useEffect(() => {
    if (props.providedActionId && options.some(action => action.id === props.providedActionId)) setSelected(props.providedActionId);
  }, [props.providedActionId, props.providedRunId]);
  useEffect(() => {
    setSelected(previous => options.some(action => action.id === previous) ? previous : options[0]?.id ?? "");
  }, [props.detail.actions, props.detail.ui.buttons]);
  if (!options.length) return null;
  const id = options.some(action => action.id === selected) ? selected : options[0].id;
  const detail = appActionDetail(props.detail, id);
  const providedRunId = props.providedRunIds?.[id] ?? ((!props.providedActionId || props.providedActionId === id) ? props.providedRunId : undefined);
  return <AutomationActionApplication {...props} ref={ref} key={`${props.detail.install.id}:${id}:${props.detail.install.revision}`} detail={detail} providedRunId={providedRunId} actionOptions={options} onActionSelect={value => {
    setSelected(value);
    try { browserPreferenceStorage.setItem(preferenceKey, value); } catch { /* The action remains selected on this page. */ }
  }} />;
});
const AutomationActionApplication = forwardRef<AutomationApplicationHandle, ApplicationProps & {actionOptions:{id:string;label:string;description?:string}[];onActionSelect:(id:string)=>void}>(function AutomationActionApplication({ detail, index, active,taskId,authoringPreview=false,providedRunId,onRunningChange,onRunChange,actionOptions,onActionSelect }, ref) {
  const { t, locale } = useI18n();
  const translation = useRef(t); translation.current = t;
  const statusNames: Record<string, string> = { running: t("automationUi.running"), "waiting-user": t("automationUi.waitingAnswer"), "waiting-browser": t("automationUi.waitingBrowser"), cancelling: t("automationUi.cancelling"), completed: t("automationUi.completed"), failed: t("automationUi.failed"), cancelled: t("automationUi.cancelled"), interrupted: t("automationUi.interrupted"), idle: t("automationUi.notRun"), info: t("automationUi.logs"), progress: t("automationUi.progress"), console: t("automationUi.console"), created: t("automationUi.generated"), answered: t("automationUi.answered"), browser: t("automationUi.browserActivity"), authorized: t("automationUi.authorized") };
  const nodeKindNames: Record<string, string> = { script: t("automationUi.node.script"), browser: t("automationUi.node.browser"), ai: t("automationUi.node.ai"), branch: t("automationUi.node.branch"), loop: t("automationUi.node.loop"), "wait-user": t("automationUi.node.waitUser") };
  const [config, setConfig] = useState<AppConfiguration | null>(null), [values, setValues] = useState<Record<string, AppJson>>({}), [editors, setEditors] = useState<Record<string, string>>({});
  const [paths, setPaths] = useState<Record<string, string>>({}), [access, setAccess] = useState<Record<string, "read" | "readwrite">>({});
  const [history, setHistory] = useState<AppRunRecord[]>([]), [runId, setRunId] = useState<string | null>(null), [run, setRun] = useState<AppRunRecord | null>(null);
  const previousNoticeRun = useRef<Pick<AppRunRecord,"id"|"status"|"error"> | null>(null);
  const noticeScope = `${index.ownerKey}:${index.runtimeId}:${detail.install.id}:${detail.actionId??"default"}:${taskId ?? "installed"}`;
  useEffect(() => {
    if (!active) { previousNoticeRun.current = null; return; }
    if (!run) return;
    const notice = automationRunFailureNotice(noticeScope, previousNoticeRun.current, run);
    previousNoticeRun.current = { id: run.id, status: run.status, error: run.error };
    if (notice) notify(notice);
  }, [active, noticeScope, run?.id, run?.status, run?.error]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [loaded, setLoaded] = useState(false), [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState(""), [runReadError, setRunReadError] = useState("");
  useEffect(() => {
    onRunChange?.(detail.install.id, active && loaded ? runId : null);
    return () => onRunChange?.(detail.install.id, null);
  }, [active, loaded, runId, detail.install.id, onRunChange]);
  const [selectedEvent, setSelectedEvent] = useState<AppRunEvent | null>(null), [io, setIo] = useState<{ input?: unknown; output?: unknown }>({}), [result, setResult] = useState<unknown>(undefined);
  const alive = useRef(true), activeRef = useRef(active), sequence = useRef(0), acting = useRef(false), scrubberRef = useRef<HTMLDivElement>(null), followRef = useRef(true);
  const [follow, setFollow] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [configOpen, setConfigOpen] = useState(false), [historyOpen, setHistoryOpen] = useState(false), [detailsOpen, setDetailsOpen] = useState(false), [assistanceOpen, setAssistanceOpen] = useState(false);
  const [configTab,setConfigTab]=useState("parameters");
  const [formPreferences,setFormPreferences]=useState<AppFormPreferences>({}),[editingLayout,setEditingLayout]=useState(false);
  const formKey=`eureka:app-form:${index.ownerKey}:${detail.install.id}:${detail.actionId??"default"}`;
  const formLayout=formPreferences.layout??detail.ui.layout;
  const orderedFields=appFormFields(detail.ui,formLayout);
  function updateFormPreferences(next:AppFormPreferences){
    try{browserPreferenceStorage.setItem(formKey,JSON.stringify(next));setFormPreferences(next);}catch{setError(t("automationUi.formPreferenceFailed"));}
  }
  function updateLayout(patch:Partial<NonNullable<typeof formLayout>>){
    const columns=patch.columns??formLayout?.columns??2;
    const spans=Object.fromEntries(Object.entries(formLayout?.spans??{}).map(([id,span])=>[id,Math.min(span,columns)]));
    updateFormPreferences({...formPreferences,layout:{columns,order:orderedFields.map(field=>field.id),spans,...patch}});
  }
  function moveField(id:string,offset:number){
    const order=orderedFields.map(field=>field.id),from=order.indexOf(id),to=from+offset;
    if(to<0||to>=order.length)return;
    [order[from],order[to]]=[order[to],order[from]];updateLayout({order});
  }
  const [dataTab, setDataTab] = useState("results"), [detailTab, setDetailTab] = useState("input"), [selectedNode, setSelectedNode] = useState<string | null>(null);
  const actionId = detail.actionId ?? detail.ui.buttons[0]?.id ?? "";
  const logsRef = useRef<HTMLDivElement>(null), logFollow = useRef(true), dataTabTouched = useRef(false);

  const pendingStart = useRef<{ runId: string; configRevision: number; values: Record<string, AppJson>; actionId: string; resumeFrom?: string } | null>(null);
  const [retryStart, setRetryStart] = useState(false);
  activeRef.current = active;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const endpoint = `/api/automation/apps/${detail.install.id}/runtime`;
  function query(mode: string, extra: Record<string, string> = {}) { return new URLSearchParams({ mode, ...(!taskId?{version:detail.manifest.version}:{}), ownerKey: index.ownerKey, runtimeId: index.runtimeId,...(taskId?{taskId}:{}), ...(detail.actionId?{actionId:detail.actionId}:{}), ...extra }); }
  async function get<T>(mode: string, extra: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
    const response = await fetchLocalRead(`${endpoint}?${query(mode, extra)}`, { signal, timeoutMs: 15000 });
    return readAutomationResponse<T>(response, translation.current("automationUi.readFailed"), translation.current("automationUi.invalidResponse", { status: response.status }));
  }
  async function post<T>(action: string, data: Record<string, unknown>): Promise<T> {
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...(!taskId?{version:detail.manifest.version}:{}), ownerKey: index.ownerKey, runtimeId: index.runtimeId,taskId, actionId:detail.actionId, revision: detail.install.revision, ...data }), signal: AbortSignal.timeout(30000) });
    return readAutomationResponse<T>(response, translation.current("automationUi.incomplete"), translation.current("automationUi.invalidResponse", { status: response.status }));
  }
  function failure(cause: unknown, operation: "read" | "write" | "start" = "read") {
    const key = automationRequestErrorKey(cause, operation);
    return key ? translation.current(key) : cause instanceof Error ? cause.message : translation.current("automationUi.operationFailed");
  }
  function transientRead(cause: unknown) { return isTransientLocalReadError(cause) || cause instanceof RequestError && [502, 503, 504].includes(cause.status); }
  useEffect(() => {
    if (!active) return;
    const abort = new AbortController(); setLoaded(false); setError(""); setLoadError("");
    let timer: ReturnType<typeof setTimeout> | undefined, failures = 0;
    const load = () => { void Promise.allSettled([get<AppConfiguration>("config", {}, abort.signal), get<AppRunRecord[]>("runs", {}, abort.signal)]).then(([configurationResult, runsResult]) => {
      if (abort.signal.aborted) return;
      if (configurationResult.status === "rejected") throw configurationResult.reason;
      if (runsResult.status === "rejected") throw runsResult.reason;
      const configuration = configurationResult.value, runs = runsResult.value;
      const preferences:AppFormPreferences={};
      try{
        const raw=JSON.parse(browserPreferenceStorage.getItem(formKey)??"{}");
        if(raw.layout){
          const ids=detail.ui.fields.map(field=>field.id);
          const layout={...raw.layout,order:Array.isArray(raw.layout.order)?raw.layout.order.filter((id:string)=>ids.includes(id)):undefined,spans:Object.fromEntries(Object.entries(raw.layout.spans??{}).filter(([id])=>ids.includes(id)))};
          preferences.layout=parseAppFormLayout(layout,ids);
        }
      }catch{/* Discard obsolete browser layout preferences without blocking the application. */}
      setFormPreferences(preferences);
      const merged=Object.fromEntries(Object.entries(seedAppForm(detail.ui,configuration.values)).map(([id,value])=>[id,appJsonValue(value)]));
      const orderedRuns = newestAppRuns(runs.filter(record=>record.version===detail.manifest.version));
      setConfig(configuration); setValues(merged); setEditors({}); setHistory(orderedRuns); setRunId(providedRunId ?? (authoringPreview ? null : orderedRuns.find(item => appRunActive(item.status))?.id ?? orderedRuns[0]?.id ?? null)); setLoadError(""); setLoaded(true);
    }).catch(cause => { if (!abort.signal.aborted) {
      setLoadError(failure(cause));
      if (transientRead(cause)) timer = setTimeout(load, Math.min(15000, 1500 * 2 ** Math.min(failures++, 4)));
    } }); };
    load();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [active, detail.install.id, detail.manifest.version, refresh,providedRunId,authoringPreview]);
  useEffect(() => {
    const token = ++sequence.current; setRun(null); setRunReadError(""); setSelectedEvent(null); setSelectedNode(null); setDetailsOpen(false); setIo({}); setResult(undefined);
    if (!active || !runId) return;
    const abort = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined, snapshot: AppRunRecord | null = null, failures = 0;
    const poll = async () => {
      try {
        const record = await get<AppRunRecord>("run", { runId, after: String(snapshot?.events.at(-1)?.seq ?? 0) }, abort.signal);
        if (abort.signal.aborted || token !== sequence.current) return;
        if (detail.actionId && record.actionId !== detail.actionId) throw new Error(translation.current("automationUi.wrongActionRun"));
        const merged: AppRunRecord = { ...record, events: [...new Map([...(snapshot?.events ?? []), ...record.events].map(event => [event.seq, event])).values()] };
        snapshot = merged; failures = 0; setRunReadError(""); setRun(merged); setHistory(previous => newestAppRuns([merged, ...previous.filter(item => item.id !== merged.id)]));
        const current = [...merged.events].reverse().find(event => event.kind === "node");
        if (current) setSelectedEvent(previous => !previous || followRef.current ? current : previous);
        if (appRunActive(merged.status)) timer = setTimeout(() => void poll(), 1200);
      } catch (cause) { if (!abort.signal.aborted && token === sequence.current) {
        setRunReadError(failure(cause));
        if (transientRead(cause)) timer = setTimeout(() => void poll(), Math.min(15000, 1500 * 2 ** Math.min(failures++, 4)));
      } }
    };
    void poll(); return () => { abort.abort(); if (timer) clearTimeout(timer); };
  }, [active, runId, detail.install.id, refresh]);
  useEffect(() => {
    if (!follow || !selectedEvent?.nodeId) return;
    setSelectedNode(selectedEvent.nodeId);
  }, [follow, selectedEvent?.seq]);
  useEffect(() => {
    const abort = new AbortController(); setResult(undefined);
    if (active && run?.resultRef) void get("value", { runId: run.id, ref: run.resultRef }, abort.signal).then(value => { if (!abort.signal.aborted) setResult(value); }).catch(cause => { if (!abort.signal.aborted) setError(failure(cause)); });
    return () => abort.abort();
  }, [active, run?.id, run?.resultRef]);
  useEffect(() => {
    const abort = new AbortController(); setIo({}); if (!active || !run || !selectedEvent) return;
    const start = run.events.find(event => event.kind === "node" && event.nodeId === selectedEvent.nodeId && event.execution === selectedEvent.execution && event.status === "running");
    void Promise.all([start?.inputRef ? get("value", { runId: run.id, ref: start.inputRef }, abort.signal) : undefined, selectedEvent.outputRef ? get("value", { runId: run.id, ref: selectedEvent.outputRef }, abort.signal) : undefined]).then(([input, output]) => { if (!abort.signal.aborted) setIo({ input, output }); }).catch(cause => { if (!abort.signal.aborted) setError(failure(cause)); });
    return () => abort.abort();
  }, [active, run?.id, selectedEvent?.seq]);
  async function work(task: () => Promise<void>, operation: "write" | "start" = "write") {
    if (acting.current || !active) return; acting.current = true; setBusy(true); setError("");
    try { await task(); } catch (cause) { if (alive.current) setError(failure(cause, operation)); }
    finally { acting.current = false; if (alive.current) setBusy(false); }
  }
  function collect() {
    return Object.fromEntries(detail.ui.fields.map(field => {
      if (["object", "list"].includes(field.type) && Object.hasOwn(editors, field.id)) {
        try { return [field.id, editors[field.id].trim() ? JSON.parse(editors[field.id]) : null]; }
        catch { throw new Error(t("automationUi.invalidJson", { name: field.label })); }
      }
      return [field.id, values[field.id] ?? null];
    }));
  }
  async function save() { await work(async () => { const saved = await post<AppConfiguration>("save", { configRevision: config!.revision, values: collect() }); if (alive.current) { setConfig(saved); setConfigOpen(false); } }); }
  async function start(actionId?: string, resumeFrom?: string) {
    await work(async () => {
      if (!pendingStart.current) pendingStart.current = { runId: crypto.randomUUID(), configRevision: config!.revision, values: collect(), actionId: actionId ?? detail.ui.buttons[0]?.id ?? "", ...(resumeFrom ? { resumeFrom } : {}) };
      let accepted = false;
      try {
        const submitted = pendingStart.current;
        const record = await post<AppRunRecord>("start", submitted); accepted = true; if (!alive.current) return;
        // An explicit start may already return a terminal failure. Unlike
        // loading history, this is feedback for the user's current action.
        const startNotice = automationRunFailureNotice(noticeScope, { id: record.id, status: "running" }, record);
        if (startNotice) notify(startNotice);
        pendingStart.current = null; setRetryStart(false); followRef.current = true; setFollow(true); setRun(record); setHistory(previous => newestAppRuns([record, ...previous.filter(item => item.id !== record.id)])); setRunId(record.id); setDataTab("logs"); dataTabTouched.current = false; logFollow.current = true;
        setConfig(previous => previous ? { ...previous, revision: submitted.configRevision + 1 } : previous); setConfig(await get<AppConfiguration>("config"));
      } catch (cause) {
        if (accepted) { setError(t("automationUi.configReadFailed")); return; }
        if (cause instanceof RequestError && cause.status >= 400 && cause.status < 500) { pendingStart.current = null; setRetryStart(false); }
        else setRetryStart(true);
        throw cause;
      }
    }, "start");
  }
  async function choose(fieldId: string, type: "file" | "directory") {
    await work(async () => {
      let selected = paths[fieldId] ?? "";
      if ("__TAURI_INTERNALS__" in window) {
        if (type === "directory") selected = await invoke<string | null>("desktop_select_directory", { cwd: null }) ?? "";
        else { const files = await invoke<string[]>("desktop_select_attachments", { cwd: null }); if (files.length > 1) throw new Error(t("automationUi.oneFile")); selected = files[0] ?? ""; }
      }
      if (!selected || !alive.current || !activeRef.current) return;
      const previous = values[fieldId] as unknown as AppFileRef | null;
      const ref = await post<AppFileRef>("grant", { fieldId, path: selected, access: access[fieldId] ?? previous?.access ?? "read" }); if (alive.current) setValues(old => ({ ...old, [fieldId]: ref as unknown as AppJson }));
    });
  }
  async function stop() { if (!run) return; await work(async () => { const record = await post<AppRunRecord>("stop", { runId: run.id }); if (alive.current) setRun(record); }); }
  async function answer(responses: UserInputResponse[]) {
    if (!run?.question) return false;
    let ok = false; await work(async () => { const record = await post<AppRunRecord>("answer", { runId: run.id, questionId: run.question!.id, responses }); if (alive.current) { setRun(record); ok = true; } }); return ok;
  }
  async function downloadArtifact(id: string, name: string) {
    if (!run) return;
    const token = sequence.current;
    await work(async () => {
      await saveArtifactAs(name, `${endpoint}?${query("artifact", { runId: run.id, artifactId: id })}`, () => alive.current && activeRef.current && sequence.current === token);
    });
  }
  const running = Boolean(run && appRunActive(run.status)), readingRun = Boolean(runId && !run), locked = busy || !active || !loaded || running || readingRun || retryStart;
  const scheduledRunRead = useRef(get);
  scheduledRunRead.current = get;
  useEffect(() => {
    if (!active || !loaded || busy || running || readingRun || configOpen || historyOpen || taskId || authoringPreview || providedRunId) return;
    const controller = new AbortController(); let reading = false;
    const poll = async () => {
      if (reading || document.visibilityState === "hidden") return; reading = true;
      try {
        const runs = await scheduledRunRead.current<AppRunRecord[]>("runs", {}, controller.signal);
        if (controller.signal.aborted) return;
        const visible = newestAppRuns(runs.filter(item => item.version === detail.manifest.version));
        setHistory(visible);
        const scheduled = visible.find(item => item.scheduleId && appRunActive(item.status));
        if (scheduled) setRunId(scheduled.id);
      } catch { /* Discovery does not replace an existing run or form on read failure. */ }
      finally { reading = false; }
    };
    const timer = setInterval(() => void poll(), 15000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [active, loaded, busy, running, readingRun, configOpen, historyOpen, taskId, authoringPreview, providedRunId, detail.install.id, detail.manifest.version, detail.actionId, index.ownerKey, index.runtimeId]);
  const workflow = run?.workflow ?? detail.workflow, nodes = workflow.nodes;
  const rows = Array.isArray(result) ? result : result && typeof result === "object" ? [result] : null;
  const columns = run?.resultColumns ?? detail.ui.results.columns;
  useImperativeHandle(ref, () => ({
    canManage: () => !authoringPreview && active && !busy && !running && !retryStart && !readingRun,
    openHistory: () => { if (!authoringPreview && active && !busy && !running && !retryStart && !readingRun) setHistoryOpen(true); },
    refresh: () => { if (active && !busy && !running && !retryStart && !readingRun) setRefresh(n => n + 1); },
  }));
  useEffect(() => { onRunningChange?.(active && (busy || running || retryStart || readingRun)); }, [active, busy, running, retryStart, readingRun, onRunningChange]);
  useEffect(() => { const waiting = Boolean(run?.status === "waiting-user" && (run.question || run.browserApproval)); setAssistanceOpen(waiting); if (waiting) setDetailsOpen(false); }, [run?.question?.id, run?.browserApproval?.id, run?.status]);
  useEffect(() => { if (result !== undefined && !dataTabTouched.current) setDataTab("results"); }, [result]);
  useEffect(() => { if (dataTab === "logs" && logFollow.current && logsRef.current) logsRef.current.scrollTop = logsRef.current.scrollHeight; }, [run?.events.length, dataTab]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  async function downloadResult() {
    if (result === undefined || !run) return;
    const token = sequence.current;
    await work(async () => {
      await saveFileAs(`${detail.manifest.name}-${run.id}.json`, async () => new Blob([JSON.stringify(result, null, 2)], { type: "application/json;charset=utf-8" }), () => alive.current && activeRef.current && sequence.current === token);
    });
  }
  const layoutToggle=<Button type="button" size="sm" variant="ghost" className="ml-auto" disabled={locked} aria-expanded={editingLayout} onClick={()=>setEditingLayout(value=>!value)}>{t(editingLayout?"automationUi.finishLayout":"automationUi.arrangeFields")}</Button>;
  const fieldsForm = <>
    {editingLayout&&<div className={styles.formToolbar}>
      <label htmlFor={`form-columns-${detail.install.id}`}>{t("automationUi.fieldsPerRow")}</label>
      <Select disabled={locked} value={String(formLayout?.columns??2)} onValueChange={value=>{if(value)updateLayout({columns:Number(value)});}}><SelectTrigger id={`form-columns-${detail.install.id}`} className="w-20"><SelectValue /></SelectTrigger><SelectContent>{[1,2,3,4].map(count=><SelectItem key={count} value={String(count)}>{count}</SelectItem>)}</SelectContent></Select>
    </div>}
    <div className={`${styles.fields} ${styles.configFields}`} style={{"--form-columns":formLayout?.columns??2} as CSSProperties}>{orderedFields.map((field,fieldIndex) => {
      const value = values[field.id], fileRef = value && typeof value === "object" ? value as unknown as AppFileRef : null;
      return <div key={field.id} className={styles.field} style={{"--field-span":formLayout?.spans?.[field.id]??(["object","list"].includes(field.type)||field.multiline?(formLayout?.columns??2):1)} as CSSProperties}>
        {editingLayout&&<div className={styles.fieldLayoutControls}>
          <Button type="button" size="sm" variant="outline" disabled={locked||fieldIndex===0} aria-label={t("automationUi.moveFieldEarlier",{name:field.label})} onClick={()=>moveField(field.id,-1)}>←</Button>
          <Button type="button" size="sm" variant="outline" disabled={locked||fieldIndex===orderedFields.length-1} aria-label={t("automationUi.moveFieldLater",{name:field.label})} onClick={()=>moveField(field.id,1)}>→</Button>
          <Select disabled={locked} items={Array.from({length:formLayout?.columns??2},(_,i)=>({value:String(i+1),label:t("automationUi.columnSpan",{count:i+1})}))} value={String(formLayout?.spans?.[field.id]??(["object","list"].includes(field.type)||field.multiline?(formLayout?.columns??2):1))} onValueChange={value=>{if(value)updateLayout({spans:{...formLayout?.spans,[field.id]:Number(value)}});}}><SelectTrigger aria-label={t("automationUi.fieldWidth",{name:field.label})}><SelectValue /></SelectTrigger><SelectContent>{Array.from({length:formLayout?.columns??2},(_,i)=><SelectItem key={i} value={String(i+1)}>{t("automationUi.columnSpan",{count:i+1})}</SelectItem>)}</SelectContent></Select>
        </div>}
        <div className={styles.fieldLabel}><label htmlFor={`app-${field.id}`}>{field.label}{field.required&&<span className={styles.requiredMark}> *</span>}</label>{field.description&&<LabelTooltip content={field.description}><Button type="button" variant="ghost" size="icon" className="h-5 w-5 text-[var(--text-muted)]" aria-label={t("automationUi.fieldHelp",{name:field.label})}><CircleHelpIcon size={13}/></Button></LabelTooltip>}</div>
        {field.type === "file" || field.type === "directory" ? <>
          <div className={styles.file}><Input id={`app-${field.id}`} readOnly value={fileRef?.label ?? t("automationUi.notSelected")} /><Button type="button" variant="outline" disabled={locked} onClick={() => void choose(field.id, field.type as "file" | "directory")}>{t(field.type === "file" ? "automationUi.selectFile" : "automationUi.selectFolder")}</Button></div>
          {typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window) && <Input disabled={locked} value={paths[field.id] ?? ""} placeholder={t("automationUi.fullPath")} onChange={e => setPaths(old => ({ ...old, [field.id]: e.target.value }))} />}
          {detail.manifest.automation.capabilities.includes("files.write") && <label className={styles.check}><input type="checkbox" disabled={locked} checked={(access[field.id] ?? fileRef?.access ?? "read") === "readwrite"} onChange={e => { setAccess(old => ({ ...old, [field.id]: e.target.checked ? "readwrite" : "read" })); setValues(old => ({ ...old, [field.id]: null })); }} />{t("automationUi.allowWrite")}</label>}
        </> : field.type === "boolean" ? <Select disabled={locked} value={value === null || value === undefined ? "unset" : value ? "true" : "false"} items={[{value:"unset",label:t("automationUi.unset")},{value:"false",label:t("automationUi.no")},{value:"true",label:t("automationUi.yes")}]} onValueChange={next => {if(next!==null)setValues(old => ({ ...old, [field.id]: next === "unset" ? null : next === "true" }));}}><SelectTrigger id={`app-${field.id}`}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unset">{t("automationUi.unset")}</SelectItem><SelectItem value="false">{t("automationUi.no")}</SelectItem><SelectItem value="true">{t("automationUi.yes")}</SelectItem></SelectContent></Select>
          : field.type === "text" && field.multiline ? <Textarea id={`app-${field.id}`} disabled={locked} rows={4} value={value===null||value===undefined?"":String(value)} onChange={e=>setValues(old=>({...old,[field.id]:e.target.value}))}/>
          : field.type === "object" || field.type === "list" ? <Textarea id={`app-${field.id}`} disabled={locked} rows={4} value={editors[field.id] ?? (value === null || value === undefined ? "" : JSON.stringify(value, null, 2))} onChange={e => setEditors(old => ({ ...old, [field.id]: e.target.value }))} placeholder={field.type === "list" ? t("automationUi.jsonList") : t("automationUi.jsonObject")} />
          : field.type === "date" ? <DatePicker id={`app-${field.id}`} aria-label={field.label} calendarLabel={t("automationUi.chooseDate",{name:field.label})} disabled={locked} value={value===null||value===undefined?"":String(value)} onValueChange={next=>setValues(old=>({...old,[field.id]:next}))}/>
          : <Input id={`app-${field.id}`} disabled={locked} type={field.type === "number" || field.type === "percentage" ? "number" : "text"} step="any" value={value === null || value === undefined ? "" : String(value)} onChange={e => setValues(old => ({ ...old, [field.id]: ["number", "percentage"].includes(field.type) ? e.target.value === "" ? null : Number(e.target.value) : e.target.value }))} />}

      </div>;
    })}</div></>;
  const resultBody = result === undefined ? <div className={styles.empty}>{running ? t("automationUi.waitingResults") : t("automationUi.noResults")}</div> : rows && columns.length ? <div className={styles.table}><table><thead><tr>{columns.map(column => <th key={column.key}>{column.label}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{columns.map(column => <td key={column.key}>{row && typeof row === "object" && Object.hasOwn(row, column.key) ? display((row as Record<string, unknown>)[column.key]) : "—"}</td>)}</tr>)}</tbody></table>{rows.length === 0 && <p>{t("automationUi.emptyResults")}</p>}</div> : <pre className={styles.json}>{JSON.stringify(result, null, 2)}</pre>;
  const downloadMenu = <DropdownMenu><DropdownMenuTrigger disabled={busy || !active || running || (!run?.artifacts.length && (result === undefined || !detail.ui.results.download))} render={<Button variant="outline" size="sm" />}><DownloadIcon size={14}/>{t("automationUi.download")}<ChevronDownIcon size={13}/></DropdownMenuTrigger><DropdownMenuContent align="end">
    {result !== undefined && detail.ui.results.download && <DropdownMenuItem onClick={() => void downloadResult()}>{t("automationUi.fullJson")}</DropdownMenuItem>}
    {run?.artifacts.map(artifact => <DropdownMenuItem key={artifact.id} onClick={() => void downloadArtifact(artifact.id, artifact.name)}>{artifact.name}</DropdownMenuItem>)}
  </DropdownMenuContent></DropdownMenu>;
  const requests = <><AutomationApplicationBrowser view="requests" detail={detail} index={index} run={run} running={running} active={active} taskId={taskId}/>{run?.question && run.status === "waiting-user" && <UserInputCard key={run.question.id} questions={run.question.questions} onAnswer={(_, responses) => answer(responses)} />}</>;
  const waiting = run?.status === "waiting-user";
  const allEvents = run?.events ?? [];
  const stepViews = nodes.map((node, i) => {
    const nodeEvents = allEvents.filter(event => event.kind === "node" && event.nodeId === node.id);
    const last = nodeEvents.at(-1) ?? null;
    const count = nodeEvents.filter(event => event.status === "running").length;
    const stepStatus = last?.status === "running" && run && !appRunActive(run.status) ? "interrupted" : waiting && last?.status === "running" ? "waiting-user" : last?.status ?? "idle";
    const latestExecution = last?.execution;
    const startEvent = latestExecution !== undefined ? nodeEvents.find(event => event.execution === latestExecution && event.status === "running") : undefined;
    const endEvent = latestExecution !== undefined ? [...nodeEvents].reverse().find(event => event.execution === latestExecution && event.status !== "running") : undefined;
    const startMs = startEvent ? Date.parse(startEvent.at) : NaN;
    const endMs = endEvent ? Date.parse(endEvent.at) : stepStatus === "running" ? nowMs : NaN;
    const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : null;
    const latestProgress = [...allEvents].reverse().find(event => event.kind === "progress" && event.nodeId === node.id && (latestExecution === undefined || event.execution === latestExecution)) ?? null;
    const latestLog = [...allEvents].reverse().find(event => event.kind === "log" && event.nodeId === node.id && event.message && (latestExecution === undefined || event.execution === latestExecution)) ?? null;
    const branchLabels = [...new Set(workflow.edges.filter(edge => edge.from === node.id && edge.label?.trim()).map(edge => edge.label!.trim()))].slice(0, 2);
    return { node, index: i, events: nodeEvents, last, count, status: stepStatus, durationMs, latestProgress, latestLog, branchLabels };
  });
  const focusedStepIndex = Math.max(0, stepViews.findIndex(step => step.node.id === (selectedNode ?? selectedEvent?.nodeId ?? nodes[0]?.id)));
  const focusedStep = stepViews[focusedStepIndex] ?? null;
  const focusedNode = focusedStep?.node ?? null;
  const focusedNodeId = focusedNode?.id;
  useEffect(() => {
    const viewport = scrubberRef.current;
    if (!viewport || !focusedNodeId) return;
    const segment = viewport.querySelector(`[data-node-id="${CSS.escape(focusedNodeId)}"]`);
    if (!segment) return;
    const { left, right } = segment.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    const offset = left < bounds.left ? left - bounds.left : Math.max(0, right - bounds.right);
    if (offset) viewport.scrollBy({ left: offset, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, [focusedNodeId]);
  const completed = stepViews.filter(step => step.status === "completed").length;
  const readError = loadError || runReadError;
  const status = !active ? "inactive" : readError ? "read-failed" : !loaded || readingRun ? "loading" : detail.install.disabled && !running ? "disabled" : run?.status ?? "idle";
  const statusText = status === "inactive" ? t("automationUi.leftRun") : status === "read-failed" ? t("automationUi.loadFailed") : status === "loading" ? t("automationUi.reading") : status === "disabled" ? t("automationUi.disabled") : status === "idle" ? t("automationUi.ready") : statusNames[status];
  function focusStep(indexToFocus: number) {
    const target = stepViews[indexToFocus];
    if (!target) return;
    followRef.current = false;
    setFollow(false);
    setSelectedNode(target.node.id);
    setSelectedEvent(target.last);
    if (detailsOpen) setAssistanceOpen(false);
  }
  function toggleIoInspector() {
    if (!focusedStep) return;
    const opening = !detailsOpen;
    if (opening) {
      setSelectedNode(focusedStep.node.id);
      if (!selectedEvent || selectedEvent.nodeId !== focusedStep.node.id) setSelectedEvent(focusedStep.last);
      setAssistanceOpen(false);
    }
    setDetailsOpen(opening);
  }
  function selectEvent(event: AppRunEvent) { followRef.current = false; setFollow(false); setSelectedNode(event.nodeId ?? null); setSelectedEvent(event); setDetailsOpen(true); setAssistanceOpen(false); }
  function renderStepGlyph(stepStatus: string) {
    if (stepStatus === "running") return <LoaderCircleIcon size={15} className={styles.focusSpinner} aria-hidden="true" />;
    if (stepStatus === "completed") return <CheckIcon size={15} aria-hidden="true" />;
    if (stepStatus === "failed" || stepStatus === "interrupted") return <AlertCircleIcon size={15} aria-hidden="true" />;
    if (stepStatus === "waiting-user" || stepStatus === "waiting-browser") return <ClockIcon size={15} aria-hidden="true" />;
    return <span className={styles.focusIdleDot} aria-hidden="true" />;
  }
  const focusedProgress = focusedStep?.latestProgress?.progress;
  const focusedProgressPct = focusedProgress && focusedProgress.total && focusedProgress.current !== undefined ? Math.min(100, Math.max(0, Math.round((focusedProgress.current / focusedProgress.total) * 100))) : null;
  const focusedSubtitle = focusedStep
    ? focusedStep.latestProgress?.message
      ?? ((focusedStep.status === "failed" || focusedStep.status === "interrupted") ? focusedStep.last?.message : undefined)
      ?? focusedStep.latestLog?.message
      ?? focusedStep.node.description
      ?? (statusNames[focusedStep.status] ?? focusedStep.status)
    : "";
  const activeInspectorEvent = selectedEvent && focusedNode && selectedEvent.nodeId === focusedNode.id ? selectedEvent : focusedStep?.last ?? null;
  return <section className={styles.executionPage} aria-label={t("automationUi.workbench")}>
    <header className={styles.runHeader}><div className={styles.runTitle}><AutomationAppIcon app={detail.install} identity={index} size={18} /><LabelTooltip content={detail.manifest.displayName}><h2>{detail.manifest.displayName}</h2></LabelTooltip><span className={styles.runVersion}>v{detail.manifest.version}</span></div><div className={styles.runActions}>
      <Button variant="outline" size="sm" disabled={locked} onClick={() => {setEditingLayout(false);setConfigOpen(true);}}><SlidersHorizontalIcon size={14}/>{t("automationUi.configure")}</Button>
      <ButtonGroup aria-label={t("automationUi.runMode")}>
        {!running && !taskId && detail.manifest.automation.checkpoints && run?.checkpoint && !run.checkpoint.unsafe && !run.checkpoint.claimedBy && run.status !== "completed" && run.digest === detail.install.versions.find(version => version.version === detail.manifest.version)?.digest && <Button size="sm" variant="outline" disabled={busy || !active || !loaded || readingRun || detail.install.disabled || retryStart} onClick={() => void start(actionId, run.id)}>{t("automationUi.resumeCheckpoint")}</Button>}
        {running ? <Button size="sm" disabled={busy || !active || run?.status === "cancelling"} onClick={() => void stop()}><SquareIcon size={13}/>{run?.status === "cancelling" ? t("automationUi.stopping") : t("automationUi.stop")}</Button> : <Button size="sm" className="min-w-0" disabled={busy || !active || !loaded || readingRun || detail.install.disabled || !detail.ui.buttons.length} onClick={() => void start(actionId)}><PlayIcon size={14} className="shrink-0"/><span className="truncate">{retryStart ? t("automationUi.retryStart") : actionOptions.length > 1 ? t("automationUi.runAction", {action:detail.ui.buttons[0]?.label??""}) : t(authoringPreview ? "automationUi.manualTrial" : "automationUi.start")}</span></Button>}
        {actionOptions.length > 1 && <>
          <ButtonGroupSeparator />
          <DropdownMenu>
            <LabelTooltip content={t("automationUi.selectAction")}><DropdownMenuTrigger disabled={locked} aria-label={t("automationUi.selectAction")} render={<Button size="icon"/>}><ChevronDownIcon size={13}/></DropdownMenuTrigger></LabelTooltip>
            <DropdownMenuContent align="end" className="w-max min-w-48 max-w-[min(18rem,calc(100vw-24px))]">
              <DropdownMenuRadioGroup value={detail.actionId ?? actionId} onValueChange={onActionSelect}>
                {actionOptions.map(action => <DropdownMenuRadioItem key={action.id} value={action.id} label={action.label} indicatorPosition="none" closeOnClick className="py-2"><span className={styles.actionOption}><span>{action.label}</span>{action.description&&<span>{action.description}</span>}</span></DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </>}
      </ButtonGroup>
    </div></header>
    <div className={styles.runSummary}><span className={styles.runStatus} data-state={status} role="status"><span className={styles.runStatusDot} aria-hidden="true"/>{statusText}</span><span>{t("automationUi.stepCount", { count: nodes.length })}</span>{run && <><span>{t("automationUi.completedSteps", { count: completed })}</span><time>{new Date(run.startedAt).toLocaleString(locale)}</time></>}{waiting && <Button variant="ghost" size="sm" onClick={() => {setAssistanceOpen(true); setDetailsOpen(false);}}><CircleHelpIcon size={14}/>{t("automationUi.needsInput")}</Button>}</div>
    <NotificationNotice message={active ? error : undefined} type="error" eventKey={`automation-operation:${noticeScope}:${runId ?? "idle"}:${error}`} />
    {active && readError && <div className={styles.actions} role="alert"><span className={styles.error}>{readError}</span><Button variant="outline" size="sm" disabled={busy} onClick={() => setRefresh(n => n + 1)}>{t("automationUi.retryRead")}</Button></div>}
    <div className={styles.workbenchBody}>
      <Card className={styles.flowStage}>
        <div className={styles.stageHeader}>
          <div className={styles.stageHeading}>
            <h3>{t("automationUi.workflow")}{actionOptions.length > 1 ? ` · ${detail.ui.buttons[0]?.label ?? ""}` : ""}</h3>
            {nodes.length > 0 && <span className={styles.stageCounter}>{completed}/{nodes.length}</span>}
          </div>
          {nodes.length > 0 && <Button variant="ghost" size="sm" aria-pressed={follow} onClick={() => { const next = !follow; followRef.current = next; setFollow(next); if (next) { const latest = [...allEvents].reverse().find(event => event.kind === "node"); if (latest?.nodeId) { setSelectedNode(latest.nodeId); setSelectedEvent(latest); } } }}><LocateFixedIcon size={14}/>{follow ? t("automationUi.follow") : t("automationUi.resumeFollow")}</Button>}
        </div>
        {nodes.length > 0 && focusedStep ? <div className={styles.stageBody}>
          <ScrollArea orientation="horizontal" viewportProps={{ ref: scrubberRef, className: "overscroll-x-contain" }}>
            <div className={styles.scrubberTrack} data-scrollable={nodes.length > 9 || undefined} style={{ "--step-count": nodes.length } as CSSProperties} role="tablist" aria-label={t("automationUi.stepScrubber")}>
              {stepViews.map(step => {
                const isFocused = step.index === focusedStepIndex;
                const num = String(step.index + 1).padStart(2, "0");
                const tip = `${num} ${step.node.label} · ${statusNames[step.status] ?? step.status}`;
                return <LabelTooltip key={step.node.id} content={tip} side="bottom">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isFocused}
                    className={styles.scrubberSegment}
                    data-node-id={step.node.id}
                    data-status={step.status}
                    data-focused={isFocused || undefined}
                    onClick={() => focusStep(step.index)}
                  >
                    <span className={styles.scrubberBar} aria-hidden="true" />
                    <span className={styles.scrubberLabel}>
                      <span className={styles.scrubberIndex}>{num}</span>
                      <span className={styles.scrubberName}>{step.node.label}</span>
                    </span>
                  </button>
                </LabelTooltip>;
              })}
            </div>
          </ScrollArea>
          <div className={styles.focusCard} data-status={focusedStep.status}>
            <div className={styles.focusLead}>
              <span className={styles.focusGlyph} data-status={focusedStep.status}>{renderStepGlyph(focusedStep.status)}</span>
              <div className={styles.focusMeta}>
                <div className={styles.focusTitleRow}>
                  <span className={styles.focusStepBadge}>{t("automationUi.stepPosition", { current: String(focusedStep.index + 1).padStart(2, "0"), total: String(nodes.length).padStart(2, "0") })}</span>
                  <span className={styles.focusTitle}>{focusedStep.node.label}</span>
                  {nodeKindNames[focusedStep.node.kind] && <span className={styles.focusTag}>{nodeKindNames[focusedStep.node.kind]}</span>}
                  {focusedStep.count > 1 && <span className={styles.focusTag}>{t("automationUi.iteration", { count: focusedStep.count })}</span>}
                  {focusedStep.branchLabels.map(label => <span key={label} className={styles.focusBranchTag}>{label}</span>)}
                  {focusedStep.durationMs !== null && <span className={styles.focusDuration}>{formatDuration(focusedStep.durationMs)}</span>}
                </div>
                <div className={styles.focusSubtitleRow}>
                  <LabelTooltip content={focusedSubtitle}><span className={styles.focusSubtitle}>{focusedSubtitle}</span></LabelTooltip>
                  {focusedProgressPct !== null && <span className={styles.focusProgressWrap}>
                    <span className={styles.focusProgressBar} aria-hidden="true"><span className={styles.focusProgressFill} style={{ width: `${focusedProgressPct}%` }} /></span>
                    <span className={styles.focusProgressCount}>{focusedProgress!.current}/{focusedProgress!.total}</span>
                  </span>}
                </div>
              </div>
            </div>
            <div className={styles.focusActions}>
              {nodes.length > 1 && <>
                <LabelTooltip content={focusedStepIndex > 0 ? `${t("automationUi.previousStep")}: ${stepViews[focusedStepIndex - 1].node.label}` : t("automationUi.previousStep")}>
                  <Button type="button" variant="outline" size="icon" className={styles.stepNavBtn} disabled={focusedStepIndex <= 0} aria-label={t("automationUi.previousStep")} onClick={() => focusStep(focusedStepIndex - 1)}><ArrowLeftIcon size={14} /></Button>
                </LabelTooltip>
                <LabelTooltip content={focusedStepIndex < nodes.length - 1 ? `${t("automationUi.nextStep")}: ${stepViews[focusedStepIndex + 1].node.label}` : t("automationUi.nextStep")}>
                  <Button type="button" variant="outline" size="icon" className={styles.stepNavBtn} disabled={focusedStepIndex >= nodes.length - 1} aria-label={t("automationUi.nextStep")} onClick={() => focusStep(focusedStepIndex + 1)}><ArrowRightIcon size={14} /></Button>
                </LabelTooltip>
              </>}
              <Button type="button" variant="outline" size="sm" className={styles.ioToggleBtn} data-active={detailsOpen || undefined} aria-expanded={detailsOpen} onClick={toggleIoInspector}><PanelRightIcon size={14} />{detailsOpen ? t("automationUi.hideIo") : t("automationUi.viewIo")}</Button>
            </div>
          </div>
        </div> : <div className={styles.empty}>{t("automationUi.noWorkflow")}</div>}
      </Card>
      {assistanceOpen && waiting && <Card className={styles.assistanceCard} aria-label={t("automationUi.assistance")}><div className={styles.panelHeader}><h3>{t("automationUi.needsInput")}</h3><Button variant="ghost" size="icon" onClick={() => setAssistanceOpen(false)} aria-label={t("automationUi.collapseAssistance")}><XIcon size={15}/></Button></div><div className={styles.assistanceBody}>{requests}</div></Card>}
      <div className={styles.dataStage}>
        <Card className={styles.dataPanel}><Tabs className={styles.dataTabs} value={dataTab} onValueChange={value => {dataTabTouched.current = true; setDataTab(value);}}><div className={styles.panelHeader}><TabsList><TabsTrigger value="results">{t("automationUi.results")}{rows?.length ?? 0}</TabsTrigger><TabsTrigger value="logs">{t("automationUi.logs")}{run?.events.length ?? 0}</TabsTrigger></TabsList>{downloadMenu}</div><TabsContent className={styles.resultPane} value="results">{resultBody}</TabsContent><TabsContent className={styles.logPane} value="logs"><div ref={logsRef} className={styles.logScroll} onScroll={() => {const el = logsRef.current;if(el)logFollow.current=el.scrollHeight-el.scrollTop-el.clientHeight<50;}}>{run?.events.length ? run.events.map(event => <Button variant="ghost" key={event.seq} className={styles.logLine} onClick={() => {if(event.kind === "node")selectEvent(event); else if (event.nodeId) { const idx = nodes.findIndex(n => n.id === event.nodeId); if (idx >= 0) focusStep(idx); }}}><time>{new Date(event.at).toLocaleTimeString(locale)}</time><span>{event.nodeId ? nodes.find(node => node.id === event.nodeId)?.label : t("automationUi.run")} · {statusNames[event.status] ?? event.status}{event.execution ? ` #${event.execution}` : ""}{event.progress && event.progress.total && event.progress.current !== undefined ? ` (${event.progress.current}/${event.progress.total})` : ""}{event.message ? ` · ${event.message}` : ""}</span></Button>) : <div className={styles.empty}>{t("automationUi.noLogs")}</div>}</div></TabsContent></Tabs></Card>
        {detailsOpen && focusedNode && <Card className={styles.inspectorPanel} aria-label={t("automationUi.stepDetails")}><div className={styles.panelHeader}><h3>{focusedNode.label}</h3><Button size="icon" variant="ghost" aria-label={t("automationUi.closeStepDetails")} onClick={() => setDetailsOpen(false)}><XIcon size={15}/></Button></div><div className={styles.inspectorBody}>
          <p className={styles.muted}>{activeInspectorEvent ? statusNames[activeInspectorEvent.status] ?? activeInspectorEvent.status : t("automationUi.notRun")}{activeInspectorEvent?.execution ? t("automationUi.executionSuffix", { execution: activeInspectorEvent.execution }) : ""}</p>
          {activeInspectorEvent && <div className={styles.eventPicker}><label htmlFor={`execution-${focusedNode.id}`}>{t("automationUi.executionHistory")}</label><Select value={String(activeInspectorEvent.seq)} items={run?.events.filter(event => event.kind === "node" && event.nodeId === focusedNode.id).map(event => ({value:String(event.seq),label:t("automationUi.executionStatus", { execution: event.execution ?? "—", status: statusNames[event.status] ?? event.status })}))} onValueChange={value => {if(value===null)return;const event = run?.events.find(item => item.seq === Number(value));if(event)selectEvent(event);}}><SelectTrigger id={`execution-${focusedNode.id}`}><SelectValue /></SelectTrigger><SelectContent>{run?.events.filter(event => event.kind === "node" && event.nodeId === focusedNode.id).map(event => <SelectItem key={event.seq} value={String(event.seq)}>{t("automationUi.executionPrefix")}{event.execution} · {statusNames[event.status] ?? event.status}</SelectItem>)}</SelectContent></Select></div>}
          <Tabs value={detailTab} onValueChange={setDetailTab}><TabsList><TabsTrigger value="input">{t("automationUi.input")}</TabsTrigger><TabsTrigger value="output">{t("automationUi.output")}</TabsTrigger></TabsList><TabsContent value="input"><pre className={styles.json}>{io.input === undefined ? t("automationUi.noInput") : JSON.stringify(io.input,null,2)}</pre></TabsContent><TabsContent value="output"><pre className={styles.json}>{io.output === undefined ? t("automationUi.noOutput") : JSON.stringify(io.output,null,2)}</pre></TabsContent></Tabs>
        </div></Card>}
      </div>
    </div>
    <Dialog open={configOpen} onOpenChange={setConfigOpen}><DialogContent className={styles.configDialog}><DialogHeader><DialogTitle>{t("automationUi.runConfig")}{actionOptions.length > 1 ? ` · ${detail.ui.buttons[0]?.label ?? ""}` : ""}</DialogTitle></DialogHeader><DialogBody><Tabs value={configTab} onValueChange={setConfigTab}><div className={styles.configTabsHeader}><TabsList><TabsTrigger value="parameters">{t("automationUi.parameterTab")}</TabsTrigger>{Boolean(detail.manifest.automation.browser?.sites.length) && <TabsTrigger value="browser">{t("automationUi.browserConfig")}</TabsTrigger>}{!taskId && detail.manifest.automation.capabilities.includes("ai") && <TabsTrigger value="ai">{t("automationUi.businessAi")}</TabsTrigger>}{!taskId && <TabsTrigger value="schedules">{t("automationSchedule.title")}</TabsTrigger>}</TabsList>{configTab==="parameters"&&layoutToggle}</div><TabsContent value="parameters">{fieldsForm}</TabsContent><TabsContent value="browser"><AutomationApplicationBrowser view="settings" detail={detail} index={index} run={run} running={running} active={active && configOpen} taskId={taskId}/></TabsContent>{!taskId && <TabsContent value="ai"><AutomationBusinessAi detail={detail} index={index} disabled={locked}/></TabsContent>}{!taskId && <TabsContent value="schedules"><AutomationSchedules index={index} detail={detail} getValues={collect} disabled={locked}/></TabsContent>}</Tabs></DialogBody><DialogFooter><Button variant="outline" disabled={busy} onClick={() => setConfigOpen(false)}>{t("automationUi.close")}</Button>{configTab === "parameters" && <Button disabled={locked} onClick={() => void save()}>{t("automationUi.saveConfig")}</Button>}</DialogFooter></DialogContent></Dialog>
    {run?.aiModel && <p className={styles.muted}>{t("automationUi.businessAi")} · {run.aiModel.provider}/{run.aiModel.modelId}{run.aiSettings?.thinkingLevel ? ` · ${run.aiSettings.thinkingLevel}` : ""}</p>}
    <Dialog open={historyOpen} onOpenChange={setHistoryOpen}><DialogContent><DialogHeader><DialogTitle>{t("automationUi.history")}</DialogTitle></DialogHeader><DialogBody><div className={styles.historyList}>{history.map(item => <Button variant="outline" key={item.id} data-selected={item.id === runId} aria-current={item.id === runId ? "true" : undefined} disabled={busy || running || retryStart || !active} onClick={() => {setRunId(item.id);setHistoryOpen(false);followRef.current=true;setFollow(true);}}><span>{new Date(item.startedAt).toLocaleString(locale)}</span><span className={styles.historyStatus}>{item.id === runId && <CheckIcon size={14} aria-hidden="true" />}<span className={styles.runStatus} data-state={item.status}>{statusNames[item.status]}</span></span></Button>)}{!history.length && <p className={styles.muted}>{t("automationUi.noHistory")}</p>}</div></DialogBody></DialogContent></Dialog>
  </section>;
});
