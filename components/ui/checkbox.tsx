"use client";

import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { CheckIcon, MinusIcon } from "lucide-react";
import { cn } from "@/lib/utils";

type CheckboxProps = Omit<CheckboxPrimitive.Root.Props, "className"> & {
  className?: string;
};

function Checkbox({ className, indeterminate, ...props }: CheckboxProps) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      indeterminate={indeterminate}
      className={cn(
        "peer relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--bg-panel)] shadow-xs outline-none transition-[color,background-color,border-color,box-shadow] focus-visible:border-[var(--input-focus-border)] focus-visible:ring-2 focus-visible:ring-[var(--input-focus-ring)] data-disabled:cursor-not-allowed data-disabled:opacity-50 data-checked:border-[var(--text)] data-checked:bg-[var(--text)] data-checked:text-[var(--bg-panel)] data-indeterminate:border-[var(--text)] data-indeterminate:bg-[var(--text)] data-indeterminate:text-[var(--bg-panel)] dark:bg-white/5",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none"
      >
        {indeterminate ? <MinusIcon size={12} strokeWidth={2.75} aria-hidden="true" /> : <CheckIcon size={12} strokeWidth={2.75} aria-hidden="true" />}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
