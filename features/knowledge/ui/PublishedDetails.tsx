"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ClockIcon, EyeIcon, FileTextIcon, LibraryIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LabelTooltip } from "@/components/ui/tooltip";
import { ExtensionDetailField as DetailField } from "@/features/extensions/ui/ExtensionDetailsPanel";
import { browserPreferenceStorage } from "@/features/settings/client/browser-preference-storage";
import { useI18n } from "@/hooks/useI18n";
import { haze, KnowledgeError } from "../client/haze";
import type { Listing } from "../client/use-knowledge-market";
import { PillBadge } from "./KnowledgeBadges";
import { DocumentTypeIcon } from "./KnowledgeIcons";
import { KnowledgePreview } from "./KnowledgePreview";

type DocumentRow = { id: number; title: string };

const DETAILS_WIDTH_KEY = "pi-organization-extension-width";
const MIN_DRAWER_WIDTH = 300;
const MAX_DRAWER_WIDTH = 960;
const DEFAULT_DRAWER_WIDTH = 360;

function clampDrawerWidth(width: number): number {
  const viewportMax = typeof window === "undefined" ? MAX_DRAWER_WIDTH : Math.max(MIN_DRAWER_WIDTH, Math.min(MAX_DRAWER_WIDTH, window.innerWidth - 48));
  return Math.max(MIN_DRAWER_WIDTH, Math.min(viewportMax, Math.round(width)));
}

function readDetailsPanelWidth() {
  if (typeof window === "undefined") return DEFAULT_DRAWER_WIDTH;
  const raw = Number(browserPreferenceStorage.getItem(DETAILS_WIDTH_KEY));
  if (!Number.isFinite(raw) || raw < MIN_DRAWER_WIDTH) return DEFAULT_DRAWER_WIDTH;
  return clampDrawerWidth(raw);
}

function PublishedDocuments({ item, account }: { item: Listing; account: string }) {
  const { t } = useI18n();
  const [docs, setDocs] = useState<DocumentRow[]>();
  const [selected, setSelected] = useState<number>();
  const [cache, setCache] = useState<Record<number, string>>({});
  const [mode, setMode] = useState<"rendered" | "raw">("rendered");
  const [error, setError] = useState("");
  const endpoint = "marketplace/knowledge-bases/" + item.id + "/documents";
  const version = "?version=" + item.version;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setDocs(undefined);
    setSelected(undefined);
    setCache({});
    setError("");
    haze<DocumentRow[]>(endpoint + version, account, { signal })
      .then(({ data }) => {
        if (signal.aborted) return;
        setDocs(data);
        setSelected(data[0]?.id);
      })
      .catch(cause => {
        if (!signal.aborted) setError(cause instanceof KnowledgeError ? cause.code : "unavailable");
      });
    return () => controller.abort();
  }, [account, endpoint, version]);

  const cachedContent = selected !== undefined ? cache[selected] : undefined;

  useEffect(() => {
    if (selected === undefined || cachedContent !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    haze<string>(endpoint + "/" + selected + version, account, { signal })
      .then(({ data }) => {
        if (!signal.aborted) setCache(prev => ({ ...prev, [selected]: data }));
      })
      .catch(cause => {
        if (!signal.aborted) setError(cause instanceof KnowledgeError ? cause.code : "unavailable");
      });
    return () => controller.abort();
  }, [account, cachedContent, endpoint, selected, version]);

  const currentDoc = docs?.find(doc => doc.id === selected);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
        <span>{t("kb.publishedOnly")}</span>
        {docs && <PillBadge className="tabular-nums">{t("kb.docCount", { count: docs.length })}</PillBadge>}
      </div>

      {!docs && !error ? (
        <div className="space-y-3" aria-label={t("kb.loading")}>
          <Skeleton className="h-9 w-full rounded-[var(--radius-control)]" />
          <Skeleton className="h-48 w-full rounded-xl" />
        </div>
      ) : docs && !docs.length ? (
        <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg-panel)] py-12 text-center text-xs text-[var(--text-muted)]">
          {t("kb.noDocuments")}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={selected !== undefined ? String(selected) : ""}
              onValueChange={val => {
                if (!val) return;
                setError("");
                setSelected(Number(val));
              }}
            >
              <SelectTrigger aria-label={t("kb.viewDocuments")} className="h-9 min-w-0 flex-1 bg-[var(--bg-panel)] text-xs font-medium">
                <SelectValue>
                  <span className="flex min-w-0 items-center gap-2">
                    {currentDoc && <DocumentTypeIcon title={currentDoc.title} sourceId={null} />}
                    <span className="truncate">{currentDoc?.title ?? t("kb.loading")}</span>
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {docs?.map(doc => (
                  <SelectItem key={doc.id} value={String(doc.id)}>
                    <span className="flex min-w-0 items-center gap-2">
                      <DocumentTypeIcon title={doc.title} sourceId={null} />
                      <span className="truncate">{doc.title}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Tabs value={mode} onValueChange={value => setMode(value as "rendered" | "raw")}>
              <TabsList className="h-9">
                <TabsTrigger value="rendered" className="h-7 px-3 text-xs">{t("kb.renderedView")}</TabsTrigger>
                <TabsTrigger value="raw" className="h-7 px-3 text-xs">{t("kb.rawView")}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {error ? (
            <p role="alert" className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-[var(--danger)]">
              {t("kb." + error)}
            </p>
          ) : cachedContent === undefined ? (
            <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-5" aria-label={t("kb.loading")}>
              <Skeleton className="h-6 w-2/5" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : (
            <KnowledgePreview raw={mode === "raw"} content={cachedContent} blockImages />
          )}
        </>
      )}
    </div>
  );
}

export function PublishedDetails({ item, account, onClose, children }: {
  item: Listing; account: string; onClose: () => void; children: ReactNode;
}) {
  const { t, locale } = useI18n();
  const [tab, setTab] = useState<"details" | "documents">("details");
  const [panelWidth, setPanelWidth] = useState(readDetailsPanelWidth);
  const [resizing, setResizing] = useState(false);
  const widthRef = useRef(panelWidth);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  useEffect(() => { widthRef.current = panelWidth; }, [panelWidth]);

  useEffect(() => {
    const onWindowResize = () => {
      const clamped = clampDrawerWidth(widthRef.current);
      if (clamped !== widthRef.current) {
        widthRef.current = clamped;
        setPanelWidth(clamped);
      }
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);

  function commitWidth(next: number) {
    const clamped = clampDrawerWidth(next);
    widthRef.current = clamped;
    setPanelWidth(clamped);
    try {
      browserPreferenceStorage.setItem(DETAILS_WIDTH_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  }

  function handleResizeStart(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: widthRef.current };
    setResizing(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }

  function handleResizeMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const next = clampDrawerWidth(drag.startWidth + (drag.startX - event.clientX));
    widthRef.current = next;
    setPanelWidth(next);
  }

  function handleResizeEnd(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setResizing(false);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    commitWidth(widthRef.current);
  }

  function handleResizeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      commitWidth(widthRef.current + 24);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      commitWidth(widthRef.current - 24);
    } else if (event.key === "Home") {
      event.preventDefault();
      commitWidth(DEFAULT_DRAWER_WIDTH);
    }
  }

  const tags = (item.tags ?? []).filter(Boolean);
  const publishedDate = item.published_at ? new Date(item.published_at).toLocaleDateString(locale) : "-";

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        style={{ width: `min(${panelWidth}px, 100vw)` }}
        className={`right-0 left-auto h-dvh max-h-dvh w-full max-w-none translate-x-0 overflow-visible rounded-none border-l border-[var(--border)] bg-[var(--sidebar-bg)]${resizing ? " transition-none" : ""}`}
      >
        {/* Left-edge mouse-drag resize handle */}
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t("layout.resizeHint")}
          aria-valuemin={MIN_DRAWER_WIDTH}
          aria-valuemax={MAX_DRAWER_WIDTH}
          aria-valuenow={panelWidth}
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          onDoubleClick={() => commitWidth(DEFAULT_DRAWER_WIDTH)}
          onKeyDown={handleResizeKeyDown}
          className="group absolute inset-y-0 -left-1.5 z-30 hidden w-3 cursor-col-resize touch-none outline-none sm:block"
        >
          <span
            aria-hidden="true"
            className={`absolute inset-y-0 left-[6px] w-px transition-colors ${
              resizing
                ? "bg-[color:color-mix(in_srgb,var(--text-muted)_30%,var(--border))]"
                : "bg-transparent group-hover:bg-[color:color-mix(in_srgb,var(--text-muted)_30%,var(--border))] group-focus-visible:bg-[color:color-mix(in_srgb,var(--text-muted)_30%,var(--border))]"
            }`}
          />
        </div>

        <DialogHeader className="bg-[var(--sidebar-bg)] p-4 pr-14">
          <div className="flex items-center gap-3">
            <span
              className="inline-flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-[var(--bg-hover)] text-[var(--text-muted)]"
              aria-hidden="true"
            >
              <LibraryIcon size={20} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <LabelTooltip content={item.name}>
                  <DialogTitle className="truncate text-sm font-semibold text-[var(--text)]">
                    {item.name}
                  </DialogTitle>
                </LabelTooltip>
                <span
                  data-capability-type="Knowledge"
                  className="capability-type-badge inline-flex rounded-md px-1.5 py-0.5 text-xs font-semibold"
                >
                  {t("extensions.knowledge")}
                </span>
              </div>
            </div>
          </div>

          <Tabs value={tab} onValueChange={value => setTab(value as "details" | "documents")} className="mt-4">
            <TabsList className="grid h-8 w-full grid-cols-2" aria-label={item.name}>
              <TabsTrigger value="details" className="gap-1.5 text-xs">
                <EyeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                {t("extensions.details")}
              </TabsTrigger>
              <TabsTrigger value="documents" className="gap-1.5 text-xs">
                <FileTextIcon className="h-3.5 w-3.5" aria-hidden="true" />
                {t("kb.viewDocuments")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </DialogHeader>

        <DialogBody className={`bg-[var(--sidebar-bg)] p-4 text-xs${tab === "documents" ? " extension-document-content" : ""}`}>
          {tab === "documents" ? (
            <PublishedDocuments item={item} account={account} />
          ) : (
            <div className="space-y-3">
              <Card className="rounded-[var(--radius-card)] bg-[var(--bg-panel)] shadow-none">
                <CardHeader className="p-4 pb-3">
                  <CardTitle className="text-xs">{t("extensions.basicInformation")}</CardTitle>
                </CardHeader>
                <CardContent className="grid grid-cols-2 gap-x-4 gap-y-3.5 p-4 pt-0">
                  <DetailField label={t("extensions.version")} value={`v${item.version}`} />
                  <DetailField label={t("kb.subscriberCount")} value={String(item.subscription_count)} />
                  <DetailField label={t("kb.publisher")} value={item.author || "-"} />
                  <DetailField label={t("extensions.department")} value={item.department || "-"} />
                  <DetailField label={t("kb.published")} value={publishedDate} />
                </CardContent>
              </Card>

              <Card className="rounded-[var(--radius-card)] bg-[var(--bg-panel)] shadow-none">
                <CardContent className="grid gap-4 p-4 sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-semibold text-[var(--text)]">{t("extensions.businessCategory")}</p>
                    <div className="mt-2 text-xs text-[var(--text-muted)]">
                      {item.category
                        ? <span className="rounded-md bg-[var(--bg-hover)] px-1.5 py-0.5">{item.category}</span>
                        : "-"}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-[var(--text)]">{t("extensions.capabilityTags")}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {tags.length
                        ? tags.map(tag => (
                            <span key={tag} className="rounded-md bg-[var(--bg-hover)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]">
                              {tag}
                            </span>
                          ))
                        : <span className="text-xs text-[var(--text-muted)]">{t("extensions.noTags")}</span>}
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card className="rounded-[var(--radius-card)] bg-[var(--bg-panel)] shadow-none">
                <CardHeader className="p-4 pb-2">
                  <CardTitle className="text-xs">{t("extensions.capabilityDescription")}</CardTitle>
                </CardHeader>
                <CardContent className="p-4 pt-0">
                  <p className="whitespace-pre-wrap break-words text-xs leading-6 text-[var(--text-muted)]">
                    {item.description || t("extensions.noDescription")}
                  </p>
                </CardContent>
              </Card>

              <Card className="rounded-[var(--radius-card)] bg-[var(--bg-panel)] shadow-none">
                <CardHeader className="p-4 pb-2">
                  <CardTitle className="flex items-center gap-2 text-xs">
                    <ClockIcon className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
                    {t("extensions.versionHistory")}
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-4 pt-1">
                  <div className="relative py-1 pl-5">
                    <span className="absolute left-0 top-2.5 h-2 w-2 rounded-full bg-[var(--border)]" />
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold tabular-nums text-[var(--text)]">v{item.version}</span>
                      <span className="text-xs tabular-nums text-[var(--text-muted)]">{publishedDate}</span>
                    </div>
                    <p className="mt-1.5 text-xs leading-5 text-[var(--text-muted)]">{t("kb.publishedOnly")}</p>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </DialogBody>

        <DialogFooter className="flex-wrap bg-[var(--sidebar-bg)] p-4">
          {children}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
