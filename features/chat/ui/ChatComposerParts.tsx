import type { ComponentPropsWithRef } from "react";

export function ComposerSurface({ style, ...props }: ComponentPropsWithRef<"div">) {
  return <div {...props} style={{
    position: "relative",
    // Keep the desktop composer's overlapping action bar clickable.
    zIndex: "auto",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 8,
    alignItems: "flex-start",
    background: "var(--input-bg)",
    border: "1px solid color-mix(in srgb, var(--border) 70%, transparent)",
    borderRadius: "var(--radius-card)",
    padding: "10px 10px 10px 14px",
    boxShadow: "var(--shadow-soft)",
    transition: "border-color var(--transition-ui), background var(--transition-ui), box-shadow var(--transition-ui)",
    ...style,
  }} />;
}

export function ComposerActionButton({ action, emphasized = true, isDark, type = "button", style, children, ...props }: ComponentPropsWithRef<"button"> & {
  action: "send" | "stop";
  emphasized?: boolean;
  isDark: boolean;
}) {
  return <button type={type} {...props} style={{
    pointerEvents: "auto",
    flexShrink: 0,
    display: "flex", alignItems: "center", gap: 6,
    padding: "7px 14px", height: 32,
    background: emphasized ? (isDark ? "#ffffff" : "#080707") : "var(--bg-panel)",
    border: "none",
    borderRadius: 16,
    color: emphasized ? (isDark ? "#080707" : "#fff") : "var(--text-dim)",
    cursor: emphasized ? "pointer" : "not-allowed",
    fontSize: 13, fontWeight: 500, letterSpacing: "-0.01em",
    boxShadow: emphasized ? "0 4px 12px rgba(0,0,0,0.25)" : "none",
    transition: action === "send" ? "background var(--transition-ui), box-shadow var(--transition-ui)" : undefined,
    ...style,
  }}>
    {action === "stop"
      ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><rect x="1.5" y="1.5" width="7" height="7" rx="1.5" fill="currentColor" /></svg>
      : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
        <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
        <path d="m21.854 2.147-10.94 10.939" />
      </svg>}
    {children}
  </button>;
}
