"use client";

import * as React from "react";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LabelTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const statusStyles: Record<string, string> = {
  published: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
  live: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
  active: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
  success: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
  pass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
  idle: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400",
  draft: "bg-amber-500/12 text-amber-700 dark:text-amber-400",
  pending: "bg-amber-500/12 text-amber-700 dark:text-amber-400",
  warning: "bg-amber-500/12 text-amber-700 dark:text-amber-400",
  reviewing: "bg-blue-500/12 text-blue-700 dark:text-blue-400",
  testing: "bg-blue-500/12 text-blue-700 dark:text-blue-400 motion-safe:animate-pulse",
  running: "bg-blue-500/12 text-blue-700 dark:text-blue-400 motion-safe:animate-pulse",
  fail: "bg-rose-500/12 text-rose-700 dark:text-rose-400",
  failed: "bg-rose-500/12 text-rose-700 dark:text-rose-400",
  rejected: "bg-rose-500/12 text-rose-700 dark:text-rose-400",
  offline: "bg-[var(--bg-hover)] text-[var(--text-muted)]",
  revoked: "bg-[var(--bg-hover)] text-[var(--text-muted)]",
  withdrawn: "bg-[var(--bg-hover)] text-[var(--text-muted)]",
};

export function StatusBadge({ status, label, className }: { status: string; label: string; className?: string }) {
  const key = (status || "").toLowerCase();
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
        statusStyles[key] ?? "bg-[var(--bg-hover)] text-[var(--text-muted)]",
        className,
      )}
    >
      {label}
    </span>
  );
}

export function PillBadge({ children, title, className }: { children: React.ReactNode; title?: string; className?: string }) {
  const badge = (
    <span
      className={cn(
        "inline-flex max-w-48 items-center rounded-md bg-[var(--bg-hover)] px-2.5 py-0.5 text-xs font-medium text-[var(--text)]",
        className,
      )}
    >
      <span className="truncate">{children}</span>
    </span>
  );
  return title ? <LabelTooltip content={title}>{badge}</LabelTooltip> : badge;
}

type RefreshButtonProps = Omit<React.ComponentProps<typeof Button>, "children"> & {
  loading?: boolean;
  label?: React.ReactNode;
  minSpinMs?: number;
};

export function RefreshButton({
  loading = false,
  label,
  minSpinMs = 650,
  variant = "outline",
  size = "sm",
  type = "button",
  disabled,
  onClick,
  className,
  ...props
}: RefreshButtonProps) {
  const [pulseSpinning, setPulseSpinning] = React.useState(false);
  const [pendingAsync, setPendingAsync] = React.useState(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (minSpinMs > 0) {
      if (timerRef.current) clearTimeout(timerRef.current);
      setPulseSpinning(true);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current) setPulseSpinning(false);
      }, minSpinMs);
    }
    if (!onClick) return;
    const result = onClick(event) as unknown;
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      setPendingAsync(true);
      Promise.resolve(result).finally(() => {
        if (mountedRef.current) setPendingAsync(false);
      });
    }
  };

  const spinning = loading || pendingAsync || pulseSpinning;

  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      disabled={disabled || loading || pendingAsync}
      aria-busy={loading || pendingAsync || undefined}
      onClick={handleClick}
      className={cn("gap-1.5", className)}
      {...props}
    >
      <RefreshCwIcon
        size={14}
        aria-hidden="true"
        className={cn("shrink-0 transition-transform", spinning && "motion-safe:animate-spin")}
      />
      {label ? <span>{label}</span> : null}
    </Button>
  );
}
