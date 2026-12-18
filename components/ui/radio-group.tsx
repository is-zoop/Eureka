"use client";

import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { CheckIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function RadioGroup({ className = "", ...props }: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="radio-group" className={className} {...props} />;
}

export function RadioGroupItem({ className, indicator = "dot", ...props }: ComponentProps<typeof RadioGroupPrimitive.Item> & { indicator?: "dot" | "check" }) {
  return <RadioGroupPrimitive.Item data-slot="radio-group-item" className={cn(
    "grid size-4 shrink-0 place-items-center border border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text)] outline-none transition-colors hover:border-[var(--text-muted)] focus-visible:ring-2 focus-visible:ring-[var(--text-muted)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[var(--text)]",
    indicator === "check" ? "rounded-[4px] data-[state=checked]:bg-[var(--text)] data-[state=checked]:text-[var(--bg-panel)]" : "rounded-full",
    className,
  )} {...props}>
    <RadioGroupPrimitive.Indicator className="grid size-full place-items-center" aria-hidden="true">
      {indicator === "check" ? <CheckIcon size={12} strokeWidth={2.75} /> : <span className="size-2 rounded-full bg-current" />}
    </RadioGroupPrimitive.Indicator>
  </RadioGroupPrimitive.Item>;
}
