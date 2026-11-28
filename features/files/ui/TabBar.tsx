"use client";

import { useState } from "react";
import { AppWindowIcon, GlobeIcon, PlusIcon } from "lucide-react";
import { getFileIcon } from "./FileIcons";
import { useI18n } from "@/hooks/useI18n";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { FileViewerDisplayMode, FileViewerState } from "@/features/files/shared/file-viewer-state";
import type { GitDiffMode } from "@/features/files/shared/git-types";
import type { RecordingFileRef } from "@/features/browser-recording/shared/recording-transcript";

export type Tab = {
  id: string;
  label: string;
  sourceSessionId?: string | null;
  initialDisplayMode?: FileViewerDisplayMode;
  gitDiffMode?: GitDiffMode;
  viewerState?: FileViewerState;
  viewerRevision?: number;
} & ({ filePath: string; recording?: never } | { recording: RecordingFileRef; filePath?: never });

interface Props {
  tabs: { id: string; label: string; filePath?: string; kind?: "new" | "web" }[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTab: () => void;
}

export function TabBar({ tabs, activeTabId, onSelectTab, onCloseTab, onNewTab }: Props) {
  const { t } = useI18n();
  const [hoveredClose, setHoveredClose] = useState<string | null>(null);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        background: "var(--bg-panel)",
        flexShrink: 0,
        height: 36,
      }}
    >
      <div style={{ display: "flex", minWidth: 0, overflowX: "auto", scrollbarWidth: "none" }}>
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        return (
          <div
            key={tab.id}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button !== 1) return;
              e.preventDefault();
              e.stopPropagation();
              onCloseTab(tab.id);
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              height: 36,
              paddingRight: 6,
              borderRight: "1px solid var(--border)",
              background: isActive ? "var(--bg)" : "var(--bg-panel)",
              cursor: "pointer",
              fontSize: 12,
              color: isActive ? "var(--text)" : "var(--text-muted)",
              whiteSpace: "nowrap",
              maxWidth: 180,
              minWidth: 80,
              flexShrink: 0,
              userSelect: "none",
              transition: "background 0.1s, color 0.1s",
            }}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <button type="button" aria-pressed={isActive} onClick={() => onSelectTab(tab.id)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "0 0 0 12px",
                      height: "100%",
                      border: 0,
                      background: "transparent",
                      color: "inherit",
                      cursor: "pointer",
                      fontWeight: isActive ? 500 : 400,
                    }}
                  >
                    <span style={{ flexShrink: 0, opacity: isActive ? 1 : 0.7, display: "flex", alignItems: "center" }}>
                      {tab.kind === "new" ? <AppWindowIcon size={14} aria-hidden="true" />
                        : tab.kind === "web" ? <GlobeIcon size={14} aria-hidden="true" /> : getFileIcon(tab.label, 13)}
                    </span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{tab.label}</span>
                  </button>
                }
              />
              <TooltipContent>{tab.filePath ?? tab.label}</TooltipContent>
            </Tooltip>
            {(tab.kind !== "new" || tabs.length > 1) && <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onCloseTab(tab.id); }}
                    onMouseEnter={() => setHoveredClose(tab.id)}
                    onMouseLeave={() => setHoveredClose(null)}
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "center",
                      width: 24, height: 24,
                      background: hoveredClose === tab.id ? "var(--bg-hover)" : "transparent",
                      border: "none",
                      borderRadius: 4,
                      color: hoveredClose === tab.id ? "var(--text)" : "var(--text-dim)",
                      cursor: "pointer",
                      padding: 0,
                      flexShrink: 0,
                      transition: "background 0.1s, color 0.1s",
                    }}
                    aria-label={`${t("i18n.close")} ${tab.label}`}
                  >
                    <svg width="11" height="11" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                      <line x1="2" y1="2" x2="8" y2="8" />
                      <line x1="8" y1="2" x2="2" y2="8" />
                    </svg>
                  </button>
                }
              />
              <TooltipContent>{t("i18n.close")}</TooltipContent>
            </Tooltip>}
          </div>
        );
      })}
      </div>
      <Tooltip>
        <TooltipTrigger render={<button type="button" aria-label={t("rightPanel.addTab")} onClick={onNewTab}
          className="flex size-9 shrink-0 items-center justify-center border-0 bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
          <PlusIcon size={16} aria-hidden="true" />
        </button>} />
        <TooltipContent>{t("rightPanel.addTab")}</TooltipContent>
      </Tooltip>
    </div>
  );
}
