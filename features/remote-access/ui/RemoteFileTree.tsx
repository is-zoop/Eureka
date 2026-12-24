"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { LabelTooltip } from "@/components/ui/tooltip";
import { FolderIcon, getFileIcon } from "@/features/files/ui/FileIcons";
import sidebarStyles from "@/features/workspace/ui/Sidebar.module.css";
import { useI18n } from "@/hooks/useI18n";
import type { RemoteFileEntry } from "../shared/types";
import { isRemoteUnauthorized, remoteRequest } from "./remote-client";

export interface RemoteFileReference { path: string; isDir: boolean }

export function RemoteFileTree({ project, expanded, onToggle, selected, onOpen, onPick, unauthorized }: {
  project: string;
  expanded: ReadonlySet<string>;
  onToggle: (path: string) => void;
  selected?: string;
  onOpen: (path: string) => void;
  onPick?: (file: RemoteFileReference) => void;
  unauthorized: () => void;
}) {
  const { t } = useI18n();
  return <div className={`${sidebarStyles.fileList} py-2`} aria-label={t("remote.projectFiles")}>
    <RemoteDirectory path="" depth={0} {...{ project, expanded, onToggle, selected, onOpen, onPick, unauthorized }} />
  </div>;
}

function RemoteDirectory({ path, depth, ...tree }: Parameters<typeof RemoteFileTree>[0] & { path: string; depth: number }) {
  const { t } = useI18n();
  const { project, unauthorized, expanded, selected, onToggle, onOpen, onPick } = tree;
  const [entries, setEntries] = useState<RemoteFileEntry[]>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void remoteRequest<{ entries: RemoteFileEntry[] }>(
      `/projects/${project}/files?${new URLSearchParams({ path })}`, undefined, controller.signal,
    ).then(data => {
      if (!controller.signal.aborted) { setEntries(data.entries); setError(false); }
    }).catch(reason => {
      if (controller.signal.aborted) return;
      if (isRemoteUnauthorized(reason)) unauthorized();
      else setError(true);
    });
    return () => controller.abort();
  }, [path, project, retry, unauthorized]);

  if (error) return <div role="alert" className="flex items-center gap-1 px-3 py-1 text-xs text-[var(--text-muted)]">
    {t("remote.fileMissing")}
    <Button type="button" variant="ghost" size="sm" onClick={() => { setError(false); setRetry(value => value + 1); }}>{t("remote.retry")}</Button>
  </div>;
  if (!entries) return <p role="status" className="px-3 py-2 text-xs text-[var(--text-muted)]">{t("remote.loading")}</p>;
  if (!entries.length) return <p className="px-3 py-2 text-xs text-[var(--text-muted)]">{t("remote.emptyFolder")}</p>;
  return <ul>
    {entries.map(entry => {
      const relative = path ? `${path}/${entry.name}` : entry.name;
      const opened = expanded.has(relative);
      const pick = () => onPick?.({ path: relative, isDir: entry.directory });
      return <li key={entry.name}>
        <div className={`${sidebarStyles.sessionRow} flex min-w-0`} data-selected={selected === relative}>
          <LabelTooltip content={entry.name}>
            <button type="button" aria-expanded={entry.directory ? opened : undefined}
              className={`${sidebarStyles.sessionTitle} flex min-h-9 min-w-0 flex-1 items-center gap-1.5 px-1 text-start`}
              style={{ paddingInlineStart: 6 + Math.min(depth, 12) * 12 }}
              onClick={() => entry.directory ? onToggle(relative) : onPick ? pick() : onOpen(relative)}>
              <span className="flex w-3 shrink-0 items-center justify-center text-[var(--text-dim)]" aria-hidden="true">
                {entry.directory ? opened ? "⌄" : "›" : ""}
              </span>
              <span className="flex shrink-0" aria-hidden="true">{entry.directory ? <FolderIcon open={opened} /> : getFileIcon(entry.name)}</span>
              <span className="min-w-0 truncate">{entry.name}</span>
            </button>
          </LabelTooltip>
          {onPick && entry.directory && <Button type="button" variant="ghost" size="icon"
            aria-label={t("remote.referenceFolder", { folder: entry.name })} onClick={pick}>+</Button>}
        </div>
        {entry.directory && opened && <RemoteDirectory {...tree} path={relative} depth={depth + 1} />}
      </li>;
    })}
  </ul>;
}
