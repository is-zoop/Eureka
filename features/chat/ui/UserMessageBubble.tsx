import type { ReactNode } from "react";

export function UserMessageBubble({ children }: { children: ReactNode }) {
  return <div style={{
    flex: 1,
    minWidth: 0,
    background: "var(--user-bg)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-card)",
    padding: "8px 12px",
    fontSize: 15,
    lineHeight: 1.6,
    color: "var(--text)",
    wordBreak: "break-word",
    maxHeight: 300,
    overflowY: "auto",
  }}>{children}</div>;
}
