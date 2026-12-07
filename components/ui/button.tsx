import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "default" | "outline" | "ghost" | "link" | "destructive"; size?: "default" | "sm" | "icon" };
function Button({ className, variant = "default", size = "default", ...props }: Props) {
  const variants = { default: "bg-[var(--text)] text-[var(--bg-panel)] hover:opacity-90", outline: "border border-[var(--border)] bg-transparent hover:bg-[var(--bg-hover)]", ghost: "bg-transparent text-[var(--text)] hover:bg-[var(--bg-hover)]", link: "bg-transparent text-[var(--text)] hover:underline", destructive: "bg-[var(--danger-hover)] text-[var(--danger)] hover:opacity-80" };
  const pressFeedback = variant === "link" ? "" : size === "icon" ? "active:scale-[0.94] motion-reduce:active:scale-100" : "active:scale-[0.97] motion-reduce:active:scale-100";
  return <button data-slot="button" className={cn("inline-flex items-center justify-center rounded-[var(--radius-control)] font-medium transition-[color,background-color,border-color,opacity,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:pointer-events-none disabled:opacity-50", size === "icon" ? "h-8 w-8 p-0" : size === "sm" ? "h-8 px-3 text-xs" : "h-10 px-4 text-sm", variants[variant], pressFeedback, className)} {...props} />;
}
export { Button };
