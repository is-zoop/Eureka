"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function SettingsSelect({ label, value, options, onValueChange, disabled = false, closeOnSelect: _closeOnSelect }: {
  disabled?: boolean;
  closeOnSelect?: boolean;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onValueChange: (value: string) => void;
}) {
  void _closeOnSelect;
  const matched = options.some((option) => option.value === value);
  return (
    <Select
      items={options}
      value={matched ? value : null}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && options.some((option) => option.value === next)) onValueChange(next);
      }}
    >
      <SelectTrigger aria-label={label} className="h-9 w-[168px] max-w-full bg-[var(--bg-panel)] text-xs">
        <SelectValue placeholder={value} />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} className="py-1.5 text-xs">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
