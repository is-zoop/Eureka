"use client";

import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { parseAnsiLine, stripAnsi } from "@/components/content/ansi";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/types";
import { ExtensionWidgets } from "./ExtensionWidgets";

export function sanitizeExtensionStatusText(text: string): string {
  return text
    .replace(/[\r\n\t]/g, " ")
    .replace(/ +/g, " ")
    .trim();
}

export function formatExtensionStatusLine(statuses: ExtensionStatusItem[]): string {
  return [...statuses]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ text }) => sanitizeExtensionStatusText(text))
    .join(" ");
}

export function ExtensionStatusBar({
  statuses,
  widgets = [],
}: {
  statuses: ExtensionStatusItem[];
  widgets?: ExtensionWidgetItem[];
}) {
  const displayStatuses = statuses.filter(({ key }) => key !== "mcp");
  if (!displayStatuses.length && !widgets.length) return null;
  const statusLine = formatExtensionStatusLine(displayStatuses);
  const plainStatusLine = stripAnsi(statusLine);

  return (
    <div
      className={`extension-status-shelf${widgets.length > 0 ? " has-widgets" : ""}${displayStatuses.length > 0 ? " has-status" : ""}`}
    >
      {widgets.length > 0 && <ExtensionWidgets widgets={widgets} />}
      {displayStatuses.length > 0 && (
        <LabelTooltip content={plainStatusLine}><div
          role="status"
          className="extension-status-line"
          aria-label={plainStatusLine}
        >
          <span className="extension-status-text">
            {displayStatuses.sort((a, b) => a.key.localeCompare(b.key)).map((status, index) => {
              const text = sanitizeExtensionStatusText(status.text) + (index < displayStatuses.length - 1 ? " " : "");
              const content = parseAnsiLine(text).map((segment, segmentIndex) => <span key={segmentIndex} style={segment.style}>{segment.text}</span>);
              return <span key={status.key}>{content}</span>;
            })}
          </span>
        </div></LabelTooltip>
      )}
    </div>
  );
}
