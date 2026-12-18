"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { parseTimeValue, TimePicker } from "@/components/ui/time-picker";
import { useI18n } from "@/hooks/useI18n";
import { WEEKDAYS, type SubagentScheduleInput } from "../shared/subagent-schedule";

type Translate = ReturnType<typeof useI18n>["t"];
const weekday = (locale: string, day: number) => new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(Date.UTC(2026, 0, 4 + day));

export function scheduleDate(value: string, locale: string, timeZone?: string) {
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(value));
}

export function scheduleTiming(input: SubagentScheduleInput, locale: string, t: Translate) {
  if (input.repeat === "once") return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(input.date + "T00:00:00Z")) + " " + input.time;
  if (input.repeat === "daily") return t("subagents.scheduleDaily") + " " + input.time;
  if (input.days?.join() === WEEKDAYS.join()) return t("subagents.scheduleWeekdays") + " " + input.time;
  return t("subagents.scheduleWeekly") + " " + input.days?.map(day => weekday(locale, day)).join("、") + " " + input.time;
}

export function scheduleError(error: unknown, t: Translate) {
  const code = error instanceof Error ? error.message : String(error);
  const known = ["scheduleInvalid", "schedulePast", "scheduleLimit", "scheduleIdentity", "scheduleBusy",
    "scheduleDraftExpired", "scheduleTimeZoneChanged", "scheduleChatUnavailable", "editConflict", "notFound"];
  return t("subagents." + (known.includes(code) ? code : "storageError"));
}

export function SubagentScheduleEditor({ initial, timeZone, onClose, onSave }: {
  initial: SubagentScheduleInput;
  timeZone: string;
  onClose: () => void;
  onSave: (input: SubagentScheduleInput) => Promise<void> | void;
}) {
  const { t, locale } = useI18n();
  const repeatId = useId();
  const timeId = useId();
  const dateId = useId();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = (changes: Partial<SubagentScheduleInput>) => setValue(previous => ({ ...previous, ...changes }));
  const repeat = value.repeat === "weekly" && value.days?.join() === WEEKDAYS.join() ? "weekdays" : value.repeat;
  const repeatOptions = [
    { value: "once", label: t("subagents.scheduleOnce") },
    { value: "daily", label: t("subagents.scheduleDaily") },
    { value: "weekdays", label: t("subagents.scheduleWeekdays") },
    { value: "weekly", label: t("subagents.scheduleWeekly") },
  ];

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-w-[480px]">
      <DialogHeader>
        <DialogTitle>{t("subagents.scheduleEdit")}</DialogTitle>
        <DialogDescription>{timeZone} · {t("subagents.scheduleThisChat")}</DialogDescription>
      </DialogHeader>
      <form className="flex min-h-0 flex-col" onSubmit={async event => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        try { await onSave(value); onClose(); }
        catch (failure) { setError(scheduleError(failure, t)); }
        finally { setBusy(false); }
      }}>
        <DialogBody className="grid gap-4 text-sm">
          <label className="grid gap-1.5">{t("subagents.scheduleName")}
            <Input required maxLength={80} disabled={busy} value={value.name} onChange={event => patch({ name: event.target.value })} />
          </label>
          <label className="grid gap-1.5">{t("subagents.scheduleInstructions")}
            <Textarea required maxLength={8_000} rows={3} disabled={busy} value={value.instructions} onChange={event => patch({ instructions: event.target.value })} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <label htmlFor={repeatId}>{t("subagents.scheduleRepeat")}</label>
              <Select
                items={repeatOptions}
                value={repeat}
                disabled={busy}
                onValueChange={selected => {
                  if (!selected) return;
                  if (selected === "weekdays") patch({ repeat: "weekly", days: [...WEEKDAYS] });
                  else if (selected === "weekly") patch({ repeat: "weekly", days: value.days?.length ? value.days : [1] });
                  else patch({ repeat: selected === "daily" ? "daily" : "once" });
                }}
              >
                <SelectTrigger id={repeatId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {repeatOptions.map(option => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <label htmlFor={timeId}>{t("subagents.scheduleTime")}</label>
              <TimePicker
                id={timeId}
                value={value.time}
                disabled={busy}
                pickerLabel={t("subagents.scheduleTime")}
                onValueChange={time => patch({ time })}
              />
            </div>
          </div>
          {value.repeat === "once" && <div className="grid gap-1.5">
            <label htmlFor={dateId}>{t("subagents.scheduleDay")}</label>
            <DatePicker
              id={dateId}
              required
              disabled={busy}
              calendarLabel={t("subagents.scheduleDay")}
              value={value.date ?? ""}
              onValueChange={date => patch({ date })}
            />
          </div>}
          {value.repeat === "weekly" && <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-2">{t("subagents.scheduleDays")}</legend>
            {[1, 2, 3, 4, 5, 6, 0].map(day => <label key={day} className="flex items-center gap-1.5">
              <input type="checkbox" disabled={busy} checked={value.days?.includes(day) ?? false} onChange={event => patch({
                days: event.target.checked ? [...(value.days ?? []), day].sort((a, b) => a - b) : value.days?.filter(item => item !== day),
              })} />{weekday(locale, day)}
            </label>)}
          </fieldset>}
          {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>{t("extensions.cancel")}</Button>
          <Button type="submit" size="sm" disabled={busy || !parseTimeValue(value.time) || (value.repeat === "weekly" && !value.days?.length)}>{t("subagents.scheduleSave")}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
