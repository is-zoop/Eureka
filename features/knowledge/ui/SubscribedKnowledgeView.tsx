"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { LibraryIcon, SearchIcon, StarIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LabelTooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { haze, KnowledgeError } from "../client/haze";
import type { Listing } from "../client/use-knowledge-market";
import { StatusBadge } from "./KnowledgeBadges";
import { DocumentTypeIcon } from "./KnowledgeIcons";
import { KnowledgePreview } from "./KnowledgePreview";
import { Search } from "./Search";

type PublishedDocumentRow = { id: number; title: string };

export function SubscribedKnowledgeView({
  item,
  account,
  busy,
  onFavorite,
  onUnsubscribe,
}: {
  item: Listing;
  account: string;
  busy: boolean;
  onFavorite: () => void;
  onUnsubscribe: () => void;
}) {
  const { t, locale } = useI18n();
  const [docs, setDocs] = useState<PublishedDocumentRow[]>();
  const [listError, setListError] = useState("");
  const [filter, setFilter] = useState("");
  const [selectedDocId, setSelectedDocId] = useState<number>();
  const [previewMode, setPreviewMode] = useState<"rendered" | "raw">("rendered");
  const [contentCache, setContentCache] = useState<Record<number, string>>({});
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const docAbort = useRef<AbortController | null>(null);

  const endpoint = `marketplace/knowledge-bases/${item.id}/documents`;
  const versionQuery = `?version=${item.version}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setDocs(undefined);
    setListError("");
    setSelectedDocId(undefined);
    setContentCache({});
    setDocError("");
    haze<PublishedDocumentRow[]>(endpoint + versionQuery, account, { signal })
      .then(({ data }) => {
        if (signal.aborted) return;
        setDocs(data);
        setSelectedDocId(data[0]?.id);
      })
      .catch(cause => {
        if (!signal.aborted) {
          setDocs([]);
          setListError(cause instanceof KnowledgeError ? cause.code : "unavailable");
        }
      });
    return () => {
      controller.abort();
      docAbort.current?.abort();
    };
  }, [account, endpoint, versionQuery]);

  const visibleDocs = useMemo(() => {
    if (!docs) return undefined;
    const q = filter.trim().toLowerCase();
    return q ? docs.filter(doc => doc.title.toLowerCase().includes(q)) : docs;
  }, [docs, filter]);

  const activeDoc = useMemo(() => {
    if (!visibleDocs?.length) return undefined;
    return visibleDocs.find(doc => doc.id === selectedDocId) ?? visibleDocs[0];
  }, [visibleDocs, selectedDocId]);

  const activeDocId = activeDoc?.id;
  const cachedContent = activeDocId !== undefined ? contentCache[activeDocId] : undefined;

  useEffect(() => {
    if (activeDocId === undefined) return;
    if (cachedContent !== undefined) {
      setDocLoading(false);
      setDocError("");
      return;
    }
    docAbort.current?.abort();
    const controller = new AbortController();
    docAbort.current = controller;
    setDocLoading(true);
    setDocError("");
    haze<string>(`${endpoint}/${activeDocId}${versionQuery}`, account, { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setContentCache(prev => ({ ...prev, [activeDocId]: data }));
        setDocLoading(false);
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setDocError(cause instanceof KnowledgeError ? cause.code : "unavailable");
          setDocLoading(false);
        }
      });
    return () => controller.abort();
  }, [account, activeDocId, cachedContent, endpoint, versionQuery]);

  const tags = useMemo(
    () => (item.tags ?? []).filter(Boolean),
    [item.tags],
  );

  const attribution = [
    [t("kb.publisher"), item.author || "—"],
    [t("extensions.department"), item.department || "—"],
    [t("extensions.businessCategory"), item.category || "—"],
    ...(item.published_at ? [[t("kb.published"), new Date(item.published_at).toLocaleString(locale)]] : []),
  ];

  return (
    <article
      data-installed-management
      className="flex h-auto min-h-full w-full min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--chat-bg)] px-4 pb-5 pt-4 text-[var(--text)] sm:px-6 sm:pt-5 min-[960px]:h-full min-[960px]:min-h-0 min-[960px]:overflow-hidden"
    >
      {/* Capability-style Header (mirrors InstalledCapabilityHeader) */}
      <div className="shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="flex min-w-0 flex-1 items-start gap-4">
            <span
              className="inline-flex size-12 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-[var(--bg-hover)] text-[var(--text-muted)]"
              aria-hidden="true"
            >
              <LibraryIcon size={24} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="break-words text-xl font-semibold text-[var(--text)]">{item.name}</h2>
              <div data-capability-labels className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                <span
                  data-capability-type="Knowledge"
                  className="capability-type-badge inline-flex rounded-[var(--radius-control)] px-2 py-1 text-xs font-semibold"
                >
                  {t("extensions.knowledge")}
                </span>
                {tags.map(tag => (
                  <span
                    key={tag}
                    className="rounded-[var(--radius-control)] bg-[var(--bg-hover)] px-2 py-1 text-xs text-[var(--text-muted)]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <Button
            size="sm"
            variant="outline"
            className="shrink-0 gap-1.5"
            aria-pressed={item.is_favorite}
            disabled={busy}
            onClick={onFavorite}
          >
            <StarIcon
              size={14}
              className={item.is_favorite ? "fill-current text-[var(--accent)]" : "text-[var(--text-muted)]"}
              aria-hidden="true"
            />
            <span>{t(item.is_favorite ? "kb.favorited" : "extensions.favorite")}</span>
          </Button>
        </div>

        {/* Description & Attribution (mirrors InstalledCapabilityManagement) */}
        <p data-capability-description className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-[var(--text-muted)]">
          {item.description || t("extensions.marketNoDescription")}
        </p>

        <dl data-capability-attribution className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--text-muted)]">
          {attribution.map(([label, value]) => (
            <div key={label} className="inline-flex min-w-0 gap-1.5">
              <dt className="shrink-0">{label}</dt>
              <dd className="break-words tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        {/* Subscription Status & Actions Row (mirrors CapabilityInstallRuntime) */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-y border-[var(--border)] py-3.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium"
              style={{ color: "var(--capability-skill-text)", backgroundColor: "var(--capability-skill-bg)" }}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
              {t("kb.subscriptions")}
            </span>
            <span className="tabular-nums font-medium text-[var(--text)]">V{item.version}</span>
            {docs && (
              <span className="tabular-nums text-xs text-[var(--text-muted)]">
                {t("kb.docCount", { count: docs.length })}
              </span>
            )}
          </div>

          <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setSearchOpen(true)}>
              <SearchIcon size={14} aria-hidden="true" />
              <span>{t("kb.search")}</span>
            </Button>
            {!item.owned && (
              <Button size="sm" variant="destructive" className="gap-1.5" disabled={busy} onClick={onUnsubscribe}>
                <XIcon size={14} aria-hidden="true" />
                <span>{t("kb.unsubscribe")}</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Plan B: Left Document Tree/List + Right Inline Markdown Reader */}
      <div className="mt-4 flex min-h-[380px] flex-1 flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)] md:flex-row">
        {/* Left Document List Pane */}
        <div className="flex w-full shrink-0 flex-col border-b border-[var(--border)] bg-[var(--bg-subtle)]/40 md:w-64 md:border-b-0 md:border-r">
          <div className="shrink-0 border-b border-[var(--border)] p-2.5">
            <div className="relative">
              <SearchIcon size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
              <Input
                type="search"
                value={filter}
                onChange={event => setFilter(event.target.value)}
                placeholder={t("kb.searchDocs")}
                aria-label={t("kb.searchDocs")}
                className="h-8 bg-[var(--bg-panel)] pl-8 text-xs"
              />
            </div>
          </div>

          <div className="max-h-52 min-h-0 flex-1 overflow-y-auto p-2 md:max-h-none">
            {listError ? (
              <p role="alert" className="p-3 text-center text-xs text-[var(--danger)]">{t("kb." + listError)}</p>
            ) : !docs ? (
              <div className="space-y-2 p-1" aria-label={t("kb.loading")}>
                {Array.from({ length: 5 }, (_, idx) => (
                  <Skeleton key={idx} className="h-8 w-full rounded-[var(--radius-control)]" />
                ))}
              </div>
            ) : !visibleDocs?.length ? (
              <p className="py-8 text-center text-xs text-[var(--text-muted)]">
                {t(filter ? "extensions.noMatches" : "kb.noDocuments")}
              </p>
            ) : (
              <ul className="space-y-0.5">
                {visibleDocs.map(doc => {
                  const isActive = activeDoc?.id === doc.id;
                  return (
                    <li key={doc.id}>
                      <button
                        type="button"
                        aria-current={isActive ? "true" : undefined}
                        onClick={() => setSelectedDocId(doc.id)}
                        className={`flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-xs transition-colors ${
                          isActive
                            ? "bg-[var(--bg-selected)] font-semibold text-[var(--text)]"
                            : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                        }`}
                      >
                        <DocumentTypeIcon title={doc.title} sourceId={null} />
                        <LabelTooltip content={doc.title}>
                          <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                        </LabelTooltip>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* Right Inline Document Reader */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)]">
          {activeDoc ? (
            <>
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <DocumentTypeIcon title={activeDoc.title} sourceId={null} />
                  <LabelTooltip content={activeDoc.title}>
                    <h3 className="truncate text-sm font-semibold text-[var(--text)]">
                      {activeDoc.title}
                    </h3>
                  </LabelTooltip>
                  <StatusBadge status="live" label={t("kb.live")} />
                </div>
                <Tabs value={previewMode} onValueChange={value => setPreviewMode(value as "rendered" | "raw")}>
                  <TabsList className="h-7">
                    <TabsTrigger value="rendered" className="h-5 px-2.5 text-xs">{t("kb.renderedView")}</TabsTrigger>
                    <TabsTrigger value="raw" className="h-5 px-2.5 text-xs">{t("kb.rawView")}</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {docError ? (
                  <p role="alert" className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-[var(--danger)]">
                    {t("kb." + docError)}
                  </p>
                ) : docLoading && cachedContent === undefined ? (
                  <div className="space-y-3 p-2" aria-label={t("kb.loading")}>
                    <Skeleton className="h-6 w-2/5" />
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-5/6" />
                    <Skeleton className="h-24 w-full" />
                  </div>
                ) : cachedContent !== undefined ? (
                  <KnowledgePreview content={cachedContent} raw={previewMode === "raw"} blockImages />
                ) : null}
              </div>
            </>
          ) : (
            <div className="grid flex-1 place-items-center p-8 text-xs text-[var(--text-muted)]">
              {!docs ? t("kb.loading") : listError ? t("kb." + listError) : t(filter ? "extensions.noMatches" : "kb.noDocuments")}
            </div>
          )}
        </div>
      </div>

      {searchOpen && (
        <Search
          account={account}
          library={{ id: item.id, name: item.name }}
          onClose={() => setSearchOpen(false)}
        />
      )}
    </article>
  );
}
