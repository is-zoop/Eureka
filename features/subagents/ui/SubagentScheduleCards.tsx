"use client";

import { useEffect, useId, useState } from "react";
import { CalendarIcon, CheckIcon, ChevronDownIcon, ClockIcon } from "lucide-react";
import { MarkdownBody } from "@/components/content/MarkdownBody";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/useI18n";
import { changeSchedule, readScheduleResponse, scheduleEndpoint } from "../client/subagent-schedules";
import type { ScheduleDraft, ScheduledRun, SubagentScheduleInput } from "../shared/subagent-schedule";
import { scheduleDate, scheduleError, scheduleTiming, SubagentScheduleEditor } from "./SubagentScheduleEditor";

const scheduleActionClass = "h-[24px] rounded-[var(--radius-sm)]";
const scheduleLinkClass = scheduleActionClass + " border border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text)] [html.dark_&]:bg-[var(--text)] [html.dark_&]:text-[var(--bg-panel)]";

export function SubagentScheduleDraftCard({ draft, botId, sessionId, confirmed, readOnly, onManage }: {
  draft: ScheduleDraft;
  botId: string;
  sessionId: string;
  confirmed: boolean;
  readOnly?: boolean;
  onManage?: () => void;
}) {
  const { locale, t } = useI18n();
  const [input, setInput] = useState<SubagentScheduleInput>(draft.input);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = confirmed || created;
  const timing = scheduleTiming(input, locale, t);
  const originalTiming = input.time === draft.input.time && input.repeat === draft.input.repeat
    && input.date === draft.input.date && input.days?.join() === draft.input.days?.join();
  return <article className="w-full min-w-0 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)] p-3.5 text-sm">
    <header className="mb-2 flex items-center gap-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-control)] bg-[var(--bg-subtle)]">
        {saved ? <CheckIcon size={17} aria-hidden /> : <CalendarIcon size={17} aria-hidden />}
      </span>
      <div className="min-w-0">
        <h3 className="font-semibold">{t(saved ? "subagents.scheduleCreated" : "subagents.scheduleConfirmTitle")}</h3>
        <p className="break-words text-xs text-[var(--text-muted)]">{input.name} {saved ? " · " + timing : ""}</p>
      </div>
    </header>
    {saved ? <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs text-[var(--text-muted)]">{t("subagents.scheduleThisChat")}</span>
      {onManage && <Button type="button" size="sm" className={scheduleLinkClass} onClick={onManage}>{t("subagents.scheduleManage")}</Button>}
    </div> : <>
      <p className="whitespace-pre-wrap break-words">{input.instructions}</p>
      <dl className="my-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-[var(--text-muted)]">{t("subagents.scheduleTime")}</dt><dd>{timing} · {draft.timeZone}</dd>
        {originalTiming && <><dt className="text-[var(--text-muted)]">{t("subagents.scheduleFirstRun")}</dt><dd>{scheduleDate(draft.nextAt, locale, draft.timeZone)}</dd></>}
        <dt className="text-[var(--text-muted)]">{t("subagents.scheduleCapability")}</dt>
        <dd>{t(input.mode === "reminder" ? "subagents.scheduleReminder" : "subagents.schedulePartnerPermissions")}</dd>
        <dt className="text-[var(--text-muted)]">{t("subagents.scheduleDelivery")}</dt><dd>{t("subagents.scheduleThisChat")}</dd>
      </dl>
      {error && <p role="alert" className="mb-2 text-xs text-[var(--danger)]">{error}</p>}
      {!readOnly && <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--border)] pt-2.5">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(true)}>{t("subagents.scheduleEdit")}</Button>
        <Button type="button" size="sm" disabled={busy} onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await changeSchedule(botId, { action: "confirm", draftId: draft.id, sessionId, input });
            setCreated(true);
          } catch (failure) { setError(scheduleError(failure, t)); }
          finally { setBusy(false); }
        }}>{t("subagents.scheduleCreate")}</Button>
      </div>}
    </>}
    {editing && <SubagentScheduleEditor initial={input} timeZone={draft.timeZone} onClose={() => setEditing(false)} onSave={setInput} />}
  </article>;
}

export function scheduleRunAnchor(id: string) {
  return "partner-schedule-run-" + id;
}

export function SubagentScheduledResultCard({ run, botId, sessionId, onManage }: {
  run: ScheduledRun;
  botId: string;
  sessionId: string;
  onManage?: () => void;
}) {
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState<string>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reportId = useId();
  useEffect(() => {
    if (!expanded || !run.hasFullText || text !== undefined) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ runId: run.id, sessionId });
    void fetch(scheduleEndpoint(botId) + "?" + query, { signal: controller.signal, cache: "no-store" })
      .then(readScheduleResponse<{ text: string }>).then(report => {
        if (!controller.signal.aborted) setText(report.text);
      }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [expanded, botId, run.id, run.hasFullText, sessionId, text, attempt]);
  const time = run.finishedAt ?? run.at;
  return <article id={scheduleRunAnchor(run.id)} className="w-full min-w-0 scroll-mt-4 break-words rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5 text-sm">
    <header className="mb-2 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-1"><ClockIcon size={13} aria-hidden />{t(run.trigger === "scheduled" ? "subagents.scheduleRunLabel" : "subagents.scheduleManual")}</span>
        <time dateTime={time} className="tabular-nums">{scheduleDate(time, locale)}</time>
      </div>
      <h3 className="font-semibold">{run.name}</h3>
    </header>
    {run.summary && <MarkdownBody remote>{run.summary}</MarkdownBody>}
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-[var(--text-muted)]" role={run.status === "running" ? "status" : undefined}>
        {t("subagents.scheduleStatus." + run.status)}{run.reason ? " · " + t("subagents.scheduleReason." + run.reason) : ""}
      </p>
      <div className="ml-auto flex flex-wrap items-center gap-1">
        {run.hasFullText && <Button type="button" size="sm" variant="outline" className={scheduleActionClass} aria-expanded={expanded} aria-controls={reportId}
          onClick={() => { setError(false); setExpanded(value => !value); }}>
          {t(expanded ? "subagents.scheduleCollapseReport" : "subagents.scheduleViewReport")}
          <ChevronDownIcon aria-hidden size={14} className={expanded ? "ml-1 rotate-180" : "ml-1"} />
        </Button>}
        {onManage && <Button type="button" size="sm" className={scheduleLinkClass} onClick={onManage}>{t("subagents.scheduleViewTask")}</Button>}
      </div>
    </div>
    {run.hasFullText && <div id={reportId} hidden={!expanded} className="mt-3 min-w-0 border-t border-[var(--border)] pt-3">
      {expanded && (text !== undefined ? <MarkdownBody remote>{text}</MarkdownBody> : error ? <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-xs text-[var(--danger)]">{t("subagents.scheduleReportError")}</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => { setError(false); setAttempt(value => value + 1); }}>{t("subagents.retry")}</Button>
      </div> : <p role="status" className="text-xs text-[var(--text-muted)]">{t("subagents.scheduleReportLoading")}</p>)}
    </div>}
  </article>;
}
