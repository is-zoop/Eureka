"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent } from "react";
import { ClockIcon } from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const HOURS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0"));
export const MINUTES = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, "0"));

export function parseTimeValue(value: string): { hour: string; minute: string } | null {
  const match = TIME_PATTERN.exec(value);
  return match ? { hour: match[1], minute: match[2] } : null;
}

export function updateTimePart(value: string, part: "hour" | "minute", next: string): string {
  const current = parseTimeValue(value);
  const hour = part === "hour" ? next : (current?.hour ?? "00");
  const minute = part === "minute" ? next : (current?.minute ?? "00");
  return `${hour}:${minute}`;
}

function centerSelected(container: HTMLDivElement | null) {
  if (!container) return;
  const selected = container.querySelector<HTMLElement>("[aria-selected='true']");
  if (!selected) return;
  container.scrollTop = Math.max(0, selected.offsetTop - (container.clientHeight - selected.offsetHeight) / 2);
}

function scrollOptionIntoView(container: HTMLDivElement, option: HTMLElement) {
  if (option.offsetTop < container.scrollTop) {
    container.scrollTop = option.offsetTop;
  } else if (option.offsetTop + option.offsetHeight > container.scrollTop + container.clientHeight) {
    container.scrollTop = option.offsetTop + option.offsetHeight - container.clientHeight;
  }
}

function onColumnKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  options: readonly string[],
  current: string | null,
  onSelect: (value: string) => void,
) {
  const currentIndex = current ? options.indexOf(current) : -1;
  let nextIndex: number | null = null;
  if (event.key === "ArrowDown") nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % options.length;
  else if (event.key === "ArrowUp") nextIndex = currentIndex < 0 ? options.length - 1 : (currentIndex - 1 + options.length) % options.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = options.length - 1;
  if (nextIndex === null) return;
  event.preventDefault();
  const nextValue = options[nextIndex];
  onSelect(nextValue);
  const button = event.currentTarget.querySelector<HTMLButtonElement>(`[data-value='${nextValue}']`);
  if (button) {
    button.focus();
    scrollOptionIntoView(event.currentTarget, button);
  }
}

export type TimePickerProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  readOnly?: boolean;
  required?: boolean;
  placeholder?: string;
  pickerLabel?: string;
};

/** Popover Time Picker with scrollable 24-hour and minute columns, emitting HH:mm values. */
function TimePicker({
  value,
  onValueChange,
  disabled,
  readOnly,
  required: _required,
  placeholder = "--:--",
  pickerLabel,
  className,
  ...props
}: TimePickerProps) {
  void _required;
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const hourListRef = useRef<HTMLDivElement>(null);
  const minuteListRef = useRef<HTMLDivElement>(null);
  const parsed = parseTimeValue(value);
  const locked = Boolean(disabled || readOnly);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      centerSelected(hourListRef.current);
      centerSelected(minuteListRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  function selectPart(part: "hour" | "minute", next: string) {
    if (locked) return;
    onValueChange(updateTimePart(value, part, next));
  }

  return (
    <Popover open={open && !locked} onOpenChange={next => { if (!locked) setOpen(next); }}>
      <PopoverTrigger
        {...props}
        type="button"
        disabled={locked}
        data-slot="time-picker"
        className={cn(
          "inline-flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-transparent px-3 text-sm text-[var(--text)] outline-none transition-[border-color,box-shadow] focus-visible:border-[var(--input-focus-border)] focus-visible:ring-2 focus-visible:ring-[var(--input-focus-ring)] data-popup-open:border-[var(--input-focus-border)] data-popup-open:ring-2 data-popup-open:ring-[var(--input-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
      >
        <span className={cn("min-w-0 flex-1 truncate text-left tabular-nums", !parsed && "text-[var(--text-muted)]")}>
          {parsed ? `${parsed.hour}:${parsed.minute}` : placeholder}
        </span>
        <ClockIcon aria-hidden="true" size={15} className="shrink-0 text-[var(--text-muted)]" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={pickerLabel ?? t("timePicker.choose")}
        className="w-auto min-w-[max(var(--anchor-width),176px)] overflow-hidden p-0"
      >
        <div className="grid grid-cols-2 divide-x divide-[var(--border)] border-b border-[var(--border)] text-center text-xs font-medium text-[var(--text-muted)]">
          <div className="py-1.5">{t("timePicker.hour")}</div>
          <div className="py-1.5">{t("timePicker.minute")}</div>
        </div>
        <div className="grid grid-cols-2 divide-x divide-[var(--border)]">
          <div
            ref={hourListRef}
            role="listbox"
            aria-label={t("timePicker.hour")}
            onKeyDown={event => onColumnKeyDown(event, HOURS, parsed?.hour ?? null, hour => selectPart("hour", hour))}
            className="relative h-52 overflow-y-auto overscroll-contain p-1"
          >
            {HOURS.map(hour => {
              const selected = parsed?.hour === hour;
              return (
                <button
                  key={hour}
                  type="button"
                  role="option"
                  data-value={hour}
                  aria-selected={selected}
                  onClick={() => selectPart("hour", hour)}
                  className={cn(
                    "flex h-8 w-full cursor-default items-center justify-center rounded-[calc(var(--radius-control)-2px)] text-sm tabular-nums outline-none transition-colors",
                    selected
                      ? "bg-[var(--text)] font-medium text-[var(--bg-panel)]"
                      : "text-[var(--text)] hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)]",
                  )}
                >
                  {hour}
                </button>
              );
            })}
          </div>
          <div
            ref={minuteListRef}
            role="listbox"
            aria-label={t("timePicker.minute")}
            onKeyDown={event => onColumnKeyDown(event, MINUTES, parsed?.minute ?? null, minute => selectPart("minute", minute))}
            className="relative h-52 overflow-y-auto overscroll-contain p-1"
          >
            {MINUTES.map(minute => {
              const selected = parsed?.minute === minute;
              return (
                <button
                  key={minute}
                  type="button"
                  role="option"
                  data-value={minute}
                  aria-selected={selected}
                  onClick={() => selectPart("minute", minute)}
                  className={cn(
                    "flex h-8 w-full cursor-default items-center justify-center rounded-[calc(var(--radius-control)-2px)] text-sm tabular-nums outline-none transition-colors",
                    selected
                      ? "bg-[var(--text)] font-medium text-[var(--bg-panel)]"
                      : "text-[var(--text)] hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)]",
                  )}
                >
                  {minute}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex items-center justify-end border-t border-[var(--border)] px-2 py-1.5">
          <Button type="button" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setOpen(false)}>
            {t("timePicker.confirm")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export { TimePicker };
