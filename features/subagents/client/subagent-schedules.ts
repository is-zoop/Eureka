"use client";

import { useCallback, useEffect, useState } from "react";
import type { ScheduledRun, SubagentSchedule, SubagentScheduleInput, SubagentScheduleView } from "../shared/subagent-schedule";

const SCHEDULES_CHANGED = "eureka:partner-schedules-changed";
const emptyView: SubagentScheduleView = { tasks: [], confirmedDrafts: {} };

export function scheduleEndpoint(botId: string) {
  return "/api/subagents/" + encodeURIComponent(botId) + "/schedules";
}

export async function readScheduleResponse<T>(response: Response): Promise<T> {
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.error ?? "storageError");
  return value as T;
}

type Mutation = { action: "confirm"; draftId: string; sessionId: string; input: SubagentScheduleInput }
  | { action: "edit"; taskId: string; revision: number; input: SubagentScheduleInput }
  | { action: "pause" | "resume" | "run"; taskId: string; revision: number };

export async function changeSchedule(botId: string, change: Mutation) {
  const data = await readScheduleResponse<{ task?: SubagentSchedule; run?: ScheduledRun }>(await fetch(scheduleEndpoint(botId), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
  }));
  window.dispatchEvent(new CustomEvent(SCHEDULES_CHANGED, { detail: botId }));
  return data;
}

export function useSubagentSchedules(botId: string | undefined, active: boolean, viewerKey?: string) {
  const key = botId ? botId + ":" + (viewerKey ?? "") : "";
  const [query, setQuery] = useState<{ key: string; view: SubagentScheduleView; error: string | null }>();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    if (!active || !botId) return;
    const controller = new AbortController();
    let pending = false;
    const sync = async () => {
      if (pending || controller.signal.aborted || document.visibilityState === "hidden") return;
      pending = true;
      try {
        const response = await fetch(scheduleEndpoint(botId), { cache: "no-store", signal: controller.signal });
        const data = await readScheduleResponse<SubagentScheduleView>(response);
        if (!Array.isArray(data.tasks) || !data.confirmedDrafts) throw new Error("storageError");
        if (!controller.signal.aborted) setQuery({ key, view: data, error: null });
      } catch (error) {
        if (!controller.signal.aborted) setQuery({ key, view: emptyView, error: error instanceof Error ? error.message : "storageError" });
      } finally { pending = false; }
    };
    const onChanged = (event: Event) => {
      if ((event as CustomEvent<unknown>).detail === botId) refresh();
    };
    const timer = setInterval(() => void sync(), 3_000);
    window.addEventListener(SCHEDULES_CHANGED, onChanged);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    void sync();
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener(SCHEDULES_CHANGED, onChanged);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [active, botId, key, refresh, revision]);
  return query?.key === key ? { ...query, loading: false, refresh } : { view: emptyView, error: null, loading: Boolean(botId), refresh };
}
