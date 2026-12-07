"use client";

import type { ReactNode } from "react";
import { CapabilityTypeBadge } from "./CapabilityTypeBadge";

export function InstalledCapabilityHeader({ name, icon, kind, tags, status, actions }: {
  name: string;
  icon: ReactNode;
  kind: "Skill" | "MCP" | "Plugin";
  tags: string[];
  status?: ReactNode;
  actions?: ReactNode;
}) {
  return <div className="flex flex-wrap items-start justify-between gap-5">
    <div className="flex min-w-0 flex-1 items-start gap-4">
      {icon}
      <div className="min-w-0 flex-1">
        <h2 className="break-words text-xl font-semibold">{name}</h2>
        <div data-capability-labels className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
          <CapabilityTypeBadge type={kind} className="rounded-[var(--radius-control)] px-2 py-1" />
          {tags.map(tag => <span key={tag} className="rounded-[var(--radius-control)] bg-[var(--bg-hover)] px-2 py-1 text-xs text-[var(--text-muted)]">{tag}</span>)}
          {status}
        </div>
      </div>
    </div>
    {actions}
  </div>;
}
