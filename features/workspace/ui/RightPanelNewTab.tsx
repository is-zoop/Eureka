"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FolderOpenIcon, GlobeIcon, SearchIcon } from "lucide-react";
import { LabelTooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { FolderIcon, getFileIcon } from "@/features/files/ui/FileIcons";
import { buildEntriesFromFiles, type FileIndexEntry } from "@/features/files/shared/file-fuzzy";
import { getFileName, joinFilePath, normalizeFilePathSlashes } from "@/features/files/shared/file-paths";
import { readRightPanelRecents, RIGHT_PANEL_FILE_LIMIT, webAddress } from "../shared/right-panel-recents";
import styles from "./RightPanelNewTab.module.css";

export type NewTabItem = { id: string; label: string; detail?: string; icon?: ReactNode; open: () => void };
type Suggestion = { kind: "page"; title: string; url: string } | { kind: "file"; entry: FileIndexEntry };

interface Props {
  cwd: string | null;
  historyKey: string | null;
  focusRequest: number;
  artifacts: NewTabItem[];
  onViewChanges?: () => void;
  onOpenFile: (path: string, label: string) => void;
  onOpenPage: (url: string) => Promise<void>;
}

const SUGGESTION_LIMIT = 12;

function fileQuery(input: string, cwd: string | null): string {
  const root = cwd ? normalizeFilePathSlashes(cwd).replace(/\/$/, "") : "";
  const windows = Boolean(cwd && /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(cwd));
  const path = windows ? input.replace(/\\/g, "/") : input;
  const insideRoot = root && (windows ? path.toLowerCase().startsWith(`${root.toLowerCase()}/`) : path.startsWith(`${root}/`));
  return insideRoot ? path.slice(root.length + 1) : path.replace(/^\.\//, "");
}

export function RightPanelNewTab({ cwd, historyKey, focusRequest, artifacts, onViewChanges, onOpenFile, onOpenPage }: Props) {
  const { t } = useI18n();
  const fieldId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const seenFocus = useRef(0);
  const submitting = useRef(false);
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [opening, setOpening] = useState(false);
  const [pageError, setPageError] = useState("");
  const [recents, setRecents] = useState(() => readRightPanelRecents(null));
  const [search, setSearch] = useState<{ key: string; entries: FileIndexEntry[]; failed?: boolean }>();
  const value = input.trim();
  const address = webAddress(value);
  const showHistory = !value && !browsing;
  const query = fileQuery(value, cwd);
  const searchKey = JSON.stringify([cwd, query]);
  const canSearch = open && Boolean(cwd) && !showHistory && !address;
  const currentSearch = search?.key === searchKey ? search : undefined;
  const suggestions: Suggestion[] = showHistory ? recents.pages.map((page) => ({ kind: "page", ...page }))
    : address ? [{ kind: "page", title: address.href, url: address.href }]
      : (currentSearch?.entries ?? []).map((entry) => ({ kind: "file", entry }));
  const highlighted = suggestions[highlight];

  useEffect(() => { setRecents(readRightPanelRecents(historyKey)); }, [historyKey]);
  useEffect(() => {
    if (focusRequest !== seenFocus.current) inputRef.current?.focus();
    seenFocus.current = focusRequest;
  }, [focusRequest]);
  useEffect(() => {
    if (open && highlight >= 0) document.getElementById(`${fieldId}-${highlight}`)?.scrollIntoView({ block: "nearest" });
  }, [fieldId, highlight, open]);

  useEffect(() => {
    if (!canSearch || !cwd) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ cwd, ...(query ? { q: query } : {}) });
      try {
        const response = await fetch(`/api/file-index?${params}`, { signal: abort.signal });
        if (!response.ok) throw new Error();
        const data: { matches?: FileIndexEntry[]; files?: string[] } = await response.json();
        const entries = data.matches ?? buildEntriesFromFiles(data.files ?? []);
        if (!abort.signal.aborted) setSearch({ key: searchKey, entries: entries.slice(0, SUGGESTION_LIMIT) });
      } catch {
        if (!abort.signal.aborted) setSearch({ key: searchKey, entries: [], failed: true });
      }
    }, query ? 140 : 0);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [canSearch, cwd, query, searchKey]);

  function dismiss() {
    setOpen(false);
    setBrowsing(false);
    setHighlight(-1);
  }

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target)) dismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function openSuggestions() {
    if (open) return;
    setRecents(readRightPanelRecents(historyKey));
    setOpen(true);
  }

  async function choose(item: Suggestion) {
    if (submitting.current) return;
    if (item.kind === "file") {
      if (!cwd) return;
      if (item.entry.isDir) {
        setInput(`${item.entry.path}/`);
        setHighlight(-1);
        inputRef.current?.focus();
        return;
      }
      dismiss();
      onOpenFile(joinFilePath(cwd, item.entry.path), getFileName(item.entry.path));
      return;
    }
    submitting.current = true;
    setOpening(true);
    setPageError("");
    dismiss();
    try {
      await onOpenPage(item.url);
      setInput("");
    } catch (error) {
      setPageError(error instanceof Error && error.message ? error.message : t("rightPanel.webError"));
    } finally {
      submitting.current = false;
      setOpening(false);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openSuggestions();
      if (!suggestions.length) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((index) => index < 0 ? (step > 0 ? 0 : suggestions.length - 1) : (index + step + suggestions.length) % suggestions.length);
    }
  }

  const status = showHistory ? t("rightPanel.noRecentPages") : !cwd ? t("rightPanel.noProject")
    : !currentSearch ? t("sidebar.loading") : currentSearch.failed ? t("rightPanel.searchError") : t("rightPanel.noFiles");

  return <section className={styles.scroll} aria-label={t("rightPanel.newTab")}>
    <div className={styles.content}>
      <div className={styles.actions}>
        <button type="button" onClick={() => {
          inputRef.current?.focus(); setBrowsing(true); setOpen(true); setHighlight(-1);
        }}><FolderOpenIcon size={15} aria-hidden="true" />{t("rightPanel.browseFiles")}</button>
        <button type="button" onClick={() => {
          inputRef.current?.focus(); setBrowsing(false); setOpen(true); setHighlight(-1);
        }}><GlobeIcon size={15} aria-hidden="true" />{t("rightPanel.openPage")}</button>
      </div>
      <div ref={pickerRef} className={styles.picker} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) dismiss();
      }}>
        <form className={styles.search} onSubmit={(event) => {
          event.preventDefault();
          const choice = (open ? highlighted : undefined) ?? (!showHistory ? suggestions[0] : undefined);
          if (choice) void choose(choice);
          else openSuggestions();
        }}>
          <SearchIcon size={16} aria-hidden="true" />
          <input ref={inputRef} role="combobox" aria-label={t("rightPanel.search")} aria-autocomplete="list" aria-expanded={open}
            aria-controls={`${fieldId}-results`} aria-activedescendant={open && highlighted ? `${fieldId}-${highlight}` : undefined}
            placeholder={t("rightPanel.search")} value={input} autoComplete="off" spellCheck={false}
            onFocus={openSuggestions} onClick={openSuggestions} onKeyDown={handleKeyDown} onChange={(event) => {
              setInput(event.target.value); setHighlight(-1); setPageError(""); setOpen(true);
            }} />
        </form>
        <div className={styles.suggestions} hidden={!open}>
          <h3>{t(showHistory ? "rightPanel.recentPages" : address ? "rightPanel.openPage" : "rightPanel.projectFiles")}</h3>
          <ul id={`${fieldId}-results`} role="listbox" aria-label={t("rightPanel.search")}
            aria-busy={canSearch && !currentSearch}>
            {suggestions.map((item, index) => <li key={item.kind === "page" ? item.url : item.entry.path} role="option"
              id={`${fieldId}-${index}`} aria-selected={index === highlight} className={styles.row}
              onMouseDown={(event) => event.preventDefault()} onClick={() => void choose(item)}>
              {item.kind === "page" ? <><GlobeIcon size={15} aria-hidden="true" /><LabelTooltip content={item.title}><span className={styles.rowLabel}>{item.title}</span></LabelTooltip>{showHistory && <small className={styles.rowDetail}>{new URL(item.url).hostname}</small>}</>
                : <>{item.entry.isDir ? <FolderIcon /> : getFileIcon(item.entry.path)}<LabelTooltip content={item.entry.path}><span className={styles.rowLabel}>{item.entry.path}</span></LabelTooltip></>}
            </li>)}
          </ul>
          {suggestions.length === 0 && <p className={styles.status} role="status">{status}</p>}
        </div>
      </div>
      {opening && <p className={styles.status} role="status">{t("rightPanel.openingPage")}</p>}
      {pageError && <p className={styles.error} role="alert">{pageError}</p>}
      {artifacts.length > 0 && <section className={styles.group} aria-label={t("rightPanel.artifacts")}>
        <div className={styles.groupHeader}>
          <h3>{t("rightPanel.artifacts")}</h3>
          {artifacts.length > RIGHT_PANEL_FILE_LIMIT && <LabelTooltip content={t("rightPanel.artifactCount", { shown: RIGHT_PANEL_FILE_LIMIT, total: artifacts.length })}>
            <span className={styles.groupCount}>
              {RIGHT_PANEL_FILE_LIMIT} / {artifacts.length}
            </span>
          </LabelTooltip>}
          {onViewChanges && <button type="button" className={styles.groupAction} onClick={onViewChanges}>{t("rightPanel.changes")}</button>}
        </div>
        {artifacts.slice(0, RIGHT_PANEL_FILE_LIMIT).map((item) => <button type="button" className={styles.row} key={item.id} onClick={item.open}>
          {item.icon ?? getFileIcon(item.label)}<LabelTooltip content={item.label}><span className={styles.rowLabel}>{item.label}</span></LabelTooltip>
          {item.detail && <LabelTooltip content={item.detail}><small className={styles.rowDetail}>{item.detail}</small></LabelTooltip>}
        </button>)}
      </section>}
      {recents.files.length > 0 && <section className={styles.group} aria-label={t("rightPanel.recentFiles")}>
        <h3>{t("rightPanel.recentFiles")}</h3>
        {recents.files.map((file) => <LabelTooltip key={file.path} content={file.path}>
          <button type="button" className={styles.row}
            onClick={() => onOpenFile(file.path, file.label)}>{getFileIcon(file.label)}<span className={styles.rowLabel}>{file.label}</span></button>
        </LabelTooltip>)}
      </section>}
    </div>
  </section>;
}
