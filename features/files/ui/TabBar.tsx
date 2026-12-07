"use client";

import { AppWindowIcon, GlobeIcon, PlusIcon, XIcon } from "lucide-react";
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

  return (
    <div className="flex h-9 shrink-0 items-center gap-1 bg-[var(--chat-bg)] px-1.5">
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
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
              className={`group flex h-7 min-w-[76px] max-w-[184px] shrink-0 select-none items-center gap-1 rounded-[var(--radius-sm)] border pr-1 text-xs transition-colors ${
                isActive
                  ? "border-[var(--border)] bg-[var(--bg)] text-[var(--text)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:bg-[var(--bg-panel)]"
                  : "border-transparent bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
              }`}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => onSelectTab(tab.id)}
                      className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent pl-2.5 pr-0.5 font-normal text-inherit outline-none"
                    >
                      <span className={`flex shrink-0 items-center ${isActive ? "opacity-100" : "opacity-70"}`}>
                        {tab.kind === "new" ? <AppWindowIcon size={13} strokeWidth={1.75} aria-hidden="true" />
                          : tab.kind === "web" ? <GlobeIcon size={13} strokeWidth={1.75} aria-hidden="true" /> : getFileIcon(tab.label, 13)}
                      </span>
                      <span className="truncate">{tab.label}</span>
                    </button>
                  }
                />
                <TooltipContent>{tab.filePath ?? tab.label}</TooltipContent>
              </Tooltip>
              {(tab.kind !== "new" || tabs.length > 1) && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onCloseTab(tab.id); }}
                        className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--text-dim)] transition-colors hover:bg-[var(--bg-selected)] hover:text-[var(--text)]"
                        aria-label={`${t("i18n.close")} ${tab.label}`}
                      >
                        <XIcon size={12} strokeWidth={1.8} aria-hidden="true" />
                      </button>
                    }
                  />
                  <TooltipContent>{t("i18n.close")}</TooltipContent>
                </Tooltip>
              )}
            </div>
          );
        })}
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={t("rightPanel.addTab")}
              onClick={onNewTab}
              className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border-0 bg-transparent text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
            >
              <PlusIcon size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          }
        />
        <TooltipContent>{t("rightPanel.addTab")}</TooltipContent>
      </Tooltip>
    </div>
  );
}
