import { nextScheduleAt, type ScheduleTiming } from "@/features/automation/shared/automation-schedule";
import type { SubagentScheduleInput } from "../shared/subagent-schedule";
import { SubagentError } from "./subagent-store";

export function scheduleTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function timingForSubagentSchedule(input: SubagentScheduleInput): ScheduleTiming {
  const { repeat, time, date, days } = input;
  if (repeat === "once") return { kind: "once", at: new Date(date + "T" + time + ":00").toISOString() };
  if (repeat === "weekly") return { kind: "weekly", time, days: days! };
  return { kind: "daily", time };
}

export function nextSubagentScheduleAt(input: SubagentScheduleInput, now: number) {
  return nextScheduleAt(timingForSubagentSchedule(input), now);
}

export function parseSubagentScheduleInput(value: unknown): SubagentScheduleInput {
  const invalid = () => new SubagentError("scheduleInvalid", 400);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const { name, instructions, mode, repeat, time, date, days } = value as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || name.length > 80
    || typeof instructions !== "string" || !instructions.trim() || instructions.length > 8_000
    || (mode !== "task" && mode !== "reminder")
    || (repeat !== "once" && repeat !== "daily" && repeat !== "weekly")
    || typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw invalid();
  const input: SubagentScheduleInput = { name: name.trim(), instructions: instructions.trim(), mode, repeat, time };
  if (repeat === "weekly") {
    if (!Array.isArray(days) || !days.length || days.length > 7
      || new Set(days).size !== days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw invalid();
    input.days = [...days].sort((a, b) => a - b);
  }
  if (repeat === "once") {
    if (typeof date !== "string" || !/^(?:20|21)\d{2}-\d{2}-\d{2}$/.test(date)) throw invalid();
    const local = new Date(date + "T" + time + ":00");
    if (!Number.isFinite(local.getTime())) throw invalid();
    const [year, month, day] = date.split("-").map(Number);
    if (local.getFullYear() !== year || local.getMonth() + 1 !== month || local.getDate() !== day
      || local.getHours() !== Number(time.slice(0, 2)) || local.getMinutes() !== Number(time.slice(3))) throw invalid();
    input.date = date;
  }
  return input;
}
