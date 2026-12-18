"use client";

import { useState } from "react";
import { CalendarIcon, ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/useI18n";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { changeSchedule, useSubagentSchedules } from "../client/subagent-schedules";
import type { SubagentSchedule } from "../shared/subagent-schedule";
import { scheduleDate, scheduleError, scheduleTiming, SubagentScheduleEditor } from "./SubagentScheduleEditor";

export function SubagentSchedulesPanel({ botId, sessionId, onShowRun }: {
  botId: string;
  sessionId?: string;
  onShowRun: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const { view, error: loadError, loading, refresh } = useSubagentSchedules(botId, true, sessionId);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<SubagentSchedule>();

  async function mutate(task: SubagentSchedule, action: "pause" | "resume" | "run") {
    setBusy(task.id);
    setError(undefined);
    try {
      const data = await changeSchedule(botId, { action, taskId: task.id, revision: task.revision });
      if (data.run && task.sessionId === sessionId) onShowRun(data.run.id);
    } catch (failure) {
      setError(scheduleError(failure, t));
      refresh();
    } finally { setBusy(undefined); }
  }

  return <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto w-full max-w-[880px] px-4 py-5 sm:px-6">
      <h3 className="border-b border-[var(--border)] pb-3 text-sm font-semibold">{t("subagents.tasksTab")}</h3>
      {loading && <p className="py-5 text-sm text-[var(--text-muted)]" role="status">{t("subagents.scheduleLoading")}</p>}
      {(error || loadError) && <div className="flex flex-wrap items-center gap-2 py-3">
        <p role="alert" className="text-sm text-[var(--danger)]">{error ?? scheduleError(loadError, t)}</p>
        {loadError && <Button type="button" size="sm" variant="ghost" onClick={refresh}>{t("subagents.retry")}</Button>}
      </div>}
      {!loading && !loadError && !view.tasks.length && <p className="py-6 text-sm text-[var(--text-muted)]">{t("subagents.scheduleEmpty")}</p>}
      {view.tasks.map(task => {
        const open = expanded.has(task.id);
        const last = task.runs[0];
        const running = last?.status === "running";
        const endedOnce = task.input.repeat === "once" && !task.nextAt && Boolean(last && last.status !== "blocked");
        const status = task.enabled ? "enabled" : endedOnce && last ? last.status : "paused";
        const disabled = busy === task.id || running;
        return <article key={task.id} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3 gap-y-2 border-b border-[var(--border)] py-3.5 sm:grid-cols-[2rem_minmax(0,1fr)_auto]">
          <span className="grid size-8 place-items-center rounded-[var(--radius-control)] bg-[var(--bg-subtle)]"><CalendarIcon size={17} aria-hidden /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="break-words text-sm font-medium">{task.input.name}</h4>
              <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                <span className={status === "enabled" ? "size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" : "size-1.5 rounded-full bg-current"} aria-hidden />
                {t("subagents.scheduleStatus." + (running ? "running" : status))}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              {scheduleTiming(task.input, locale, t)}{task.nextAt && " · " + t("subagents.scheduleNext", { time: scheduleDate(task.nextAt, locale, task.timeZone) })}
            </p>
          </div>
          <div className="col-start-2 flex flex-wrap items-start gap-1.5 sm:col-start-3">
            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setEditing(task)}>{t("subagents.scheduleEdit")}</Button>
            {!endedOnce && <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => void mutate(task, task.enabled ? "pause" : "resume")}>
              {t(task.enabled ? "subagents.schedulePause" : "subagents.scheduleResume")}
            </Button>}
            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => void mutate(task, "run")}>
              {t(last?.status === "missed" ? "subagents.scheduleRunMissed" : "subagents.scheduleRunNow")}
            </Button>
            <LabelTooltip content={t("subagents.scheduleRuns")}><Button type="button" variant={open ? "ghost" : "outline"} size="icon"
              className="size-8 shrink-0" aria-label={t("subagents.scheduleRunsFor", { name: task.input.name })}
              aria-expanded={open} aria-controls={"partner-runs-" + task.id}
              onClick={() => setExpanded(previous => {
                const next = new Set(previous);
                if (next.has(task.id)) next.delete(task.id);
                else next.add(task.id);
                return next;
              })}>
              <ChevronDownIcon size={15} strokeWidth={1.75} aria-hidden className={open ? "rotate-180" : undefined} />
            </Button></LabelTooltip>
          </div>
          <div hidden={!open} id={"partner-runs-" + task.id} className="col-span-full col-start-2 border-l border-[var(--border)] pl-2.5">
            {!task.runs.length && <p className="py-1 text-xs text-[var(--text-muted)]">{t("subagents.scheduleNoRuns")}</p>}
            {task.runs.map(run => <div key={run.id} className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 py-0.5 text-xs text-[var(--text-muted)]">
              <time className="tabular-nums" dateTime={run.at}>{scheduleDate(run.at, locale, task.timeZone)}</time>
              <span>{t("subagents.scheduleStatus." + run.status)}{run.reason ? " · " + t("subagents.scheduleReason." + run.reason) : ""}</span>
              {task.sessionId === sessionId && run.status === "completed" &&
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => onShowRun(run.id)}>{t("subagents.scheduleViewResult")}</Button>}
            </div>)}
          </div>
        </article>;
      })}
    </div>
    {editing && <SubagentScheduleEditor key={editing.id} initial={editing.input} timeZone={editing.timeZone}
      onClose={() => setEditing(undefined)} onSave={async input => {
        await changeSchedule(botId, { action: "edit", taskId: editing.id, revision: editing.revision, input });
      }} />}
  </div>;
}
