import type { AgentMessage } from "@/lib/types";

export const SUBAGENT_SCHEDULE_DRAFT = "eureka_subagent_schedule_draft";
export const SUBAGENT_SCHEDULE_TOOL = "eureka_subagent_schedule";
export const SUBAGENT_SCHEDULE_RESULT_TOOL = "eureka_subagent_schedule_results";
export const SCHEDULE_TEXT_LIMIT = 256_000;
export const SCHEDULE_SUMMARY_LIMIT = 1_600;
export const WEEKDAYS = [1, 2, 3, 4, 5] as const;

export interface SubagentScheduleInput {
  name: string;
  instructions: string;
  mode: "task" | "reminder";
  repeat: "once" | "daily" | "weekly";
  time: string;
  date?: string;
  days?: number[];
}

export interface ScheduleDraft {
  id: string;
  input: SubagentScheduleInput;
  timeZone: string;
  nextAt: string;
}

export type ScheduledRunStatus = "running" | "completed" | "failed" | "missed" | "blocked" | "interrupted";
export type ScheduledRunReason = "offline" | "identity" | "settings" | "chat" | "permission" | "timeout" | "model" | "busy"
  | "toolsChanged" | "atlasUnavailable" | "atlasSession" | "atlasNotQueried" | "atlasQueryFailed" | "atlasPending" | "atlasEmpty" | "atlasUnverified";

export interface ScheduledRun {
  id: string;
  taskId: string;
  name: string;
  trigger: "scheduled" | "manual";
  status: ScheduledRunStatus;
  at: string;
  finishedAt?: string;
  reason?: ScheduledRunReason;
  summary?: string;
  hasFullText?: boolean;
}

export interface SubagentSchedule {
  id: string;
  sessionId: string;
  input: SubagentScheduleInput;
  enabled: boolean;
  nextAt: string | null;
  revision: number;
  timeZone: string;
  runs: ScheduledRun[];
}

export interface SubagentScheduleView {
  tasks: SubagentSchedule[];
  confirmedDrafts: Record<string, string>;
}

export function isScheduleId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
}

export function readScheduleDraft(message: AgentMessage): ScheduleDraft | undefined {
  if (message.role !== "custom" || message.customType !== SUBAGENT_SCHEDULE_DRAFT) return;
  const draft = message.details as Partial<ScheduleDraft> | undefined;
  if (isScheduleId(draft?.id) && typeof draft.timeZone === "string" && typeof draft.nextAt === "string"
    && typeof draft.input?.name === "string" && typeof draft.input.instructions === "string") {
    return draft as ScheduleDraft;
  }
}
