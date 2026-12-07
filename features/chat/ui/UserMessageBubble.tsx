import type { ReactNode } from "react";

export function UserMessageBubble({ children }: { children: ReactNode }) {
  return <div style={{
    flex: 1,
    minWidth: 0,
    background: "var(--user-bg)",
    border: "1px solid color-mix(in srgb, var(--border) 55%, transparent)",
    borderRadius: "var(--radius-card)",
    padding: "9px 14px",
    fontSize: "var(--message-font-size)",
    lineHeight: "var(--message-line-height)",
    color: "var(--text)",
    wordBreak: "break-word",
    maxHeight: 300,
    overflowY: "auto",
  }}>{children}</div>;
}
