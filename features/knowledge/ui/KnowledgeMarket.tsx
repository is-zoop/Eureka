"use client";

import { useState } from "react";
import { EyeIcon, LibraryIcon, PlusIcon, RefreshCwIcon, SearchIcon, StarIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LabelTooltip } from "@/components/ui/tooltip";
import { FilterMenu, ViewToggle, type Filter, type ViewMode } from "@/features/extensions/ui/MarketControls";
import { browserPreferenceStorage } from "@/features/settings/client/browser-preference-storage";
import { useI18n } from "@/hooks/useI18n";
import type { KnowledgeMarketState, Listing } from "../client/use-knowledge-market";
import { PublishedDetails } from "./PublishedDetails";
import { SubscribedKnowledgeView } from "./SubscribedKnowledgeView";

const viewKey = "eureka-organization-extensions-view";
const attribution = (item: Listing) => [item.author, item.department].filter(Boolean).join(" · ");

function KnowledgeIcon({ size = 40 }: { size?: number }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden ${size >= 28 ? "rounded-[var(--radius-control)]" : "rounded"} bg-[var(--bg-hover)] text-[var(--text-muted)]`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <LibraryIcon width={Math.min(size, 20)} height={Math.min(size, 20)} />
    </span>
  );
}

function KnowledgeBadge({ label, className = "" }: { label: string; className?: string }) {
  return (
    <span
      data-capability-type="Knowledge"
      className={`capability-type-badge inline-flex rounded-md px-1.5 py-0.5 text-xs font-semibold ${className}`}
    >
      {label}
    </span>
  );
}

export function KnowledgeMarket({ market }: { market: KnowledgeMarketState }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>({ kind: "all" });
  const [view, setView] = useState<ViewMode>(() => browserPreferenceStorage.getItem(viewKey) === "table" ? "table" : "cards");
  const [removing, setRemoving] = useState<number>();
  const removal = market.items.find(row => row.id === removing && row.subscribed);
  const busy = market.pending || market.loading;
  const categories = new Map<number, string>();
  const options = market.items.map(item => {
    if (item.category_id && item.category) categories.set(item.category_id, item.category);
    return { categoryId: item.category_id, isFavorite: item.is_favorite };
  });
  const term = query.trim().toLowerCase();
  const rows = market.items.filter(item => {
    if (filter.kind === "favorites" && !item.is_favorite) return false;
    if (filter.kind === "category" && filter.categoryId !== item.category_id) return false;
    return !term || [item.name, item.description, item.category, item.author, item.department, ...(item.tags ?? [])]
      .some(text => text?.toLowerCase().includes(term));
  });

  const favorite = (item: Listing) => (
    <Button
      variant="ghost"
      size="icon"
      className="h-7 w-7 shrink-0"
      aria-label={t(item.is_favorite ? "kb.unfavorite" : "extensions.favorite") + " · " + item.name}
      aria-pressed={item.is_favorite}
      disabled={busy}
      onClick={() => void market.change(item, "favorite")}
    >
      <StarIcon size={15} className={item.is_favorite ? "fill-current text-[var(--accent)]" : "text-[var(--text-muted)]"} aria-hidden="true" />
    </Button>
  );

  const subscribe = (item: Listing, tableMode = false) => (
    <Button
      size="sm"
      className={tableMode ? "whitespace-nowrap" : undefined}
      variant={item.owned ? "outline" : item.subscribed ? "destructive" : "default"}
      disabled={busy || item.owned || (!item.subscribed && !market.canSubscribe)}
      onClick={() => item.subscribed ? setRemoving(item.id) : void market.change(item, "subscribe")}
    >
      {!item.owned && (item.subscribed
        ? <XIcon className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        : <PlusIcon className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />)}
      {t(item.owned ? "kb.mine" : item.subscribed ? "kb.unsubscribe" : "kb.subscribe")}
    </Button>
  );

  const actions = (item: Listing, tableMode = false) => (
    <div className="flex shrink-0 items-center justify-end gap-2">
      <Button
        variant="outline"
        size="sm"
        className={tableMode ? "whitespace-nowrap bg-[var(--bg-panel)]" : undefined}
        onClick={() => market.select(item.id)}
      >
        <EyeIcon className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        {t("extensions.viewDetails")}
      </Button>
      {subscribe(item, tableMode)}
    </div>
  );

  const itemTags = (item: Listing) => [...new Set([item.category, ...(item.tags ?? [])])].filter((tag): tag is string => Boolean(tag));
  const notice = market.error && <p role="alert" className="px-4 pt-3 text-sm text-[var(--danger)]">{t("kb." + market.error)}</p>;

  const removalDialog = removal && (
    <Dialog open onOpenChange={open => { if (!open) setRemoving(undefined); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{t("kb.unsubscribe")}</DialogTitle></DialogHeader>
        <DialogBody className="break-words text-sm">{t("kb.confirmUnsubscribe", { name: removal.name })}</DialogBody>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => setRemoving(undefined)}>{t("kb.cancel")}</Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => { setRemoving(undefined); void market.change(removal, "subscribe"); }}>
            {t("kb.unsubscribe")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  if (market.opened && market.account) {
    return (
      <>
        <SubscribedKnowledgeView
          key={`${market.account}:${market.opened.id}:${market.opened.version}`}
          item={market.opened}
          account={market.account}
          busy={busy}
          onFavorite={() => void market.change(market.opened!, "favorite")}
          onUnsubscribe={() => setRemoving(market.opened!.id)}
        />
        {removalDialog}
      </>
    );
  }

  return (
    <section className="flex h-full min-h-0 flex-1 flex-col bg-[var(--chat-bg)]">
      <div className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-panel)] px-4 py-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <FilterMenu
            knowledge
            items={options}
            categories={Array.from(categories, ([id, name]) => ({ id, name }))}
            filter={filter}
            onChange={setFilter}
          />
          <div className="relative min-w-0 flex-1 sm:max-w-md">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
            <Input
              type="search"
              className="h-8 bg-[var(--bg-panel)] pl-9 pr-3 text-[13px] text-[var(--text)] placeholder:text-[13px] focus-visible:border-[var(--border)]"
              value={query}
              onChange={e => setQuery(e.target.value)}
              aria-label={t("kb.marketSearch")}
              placeholder={t("kb.marketSearch")}
            />
          </div>
          <div className="flex items-center gap-2 sm:ml-auto">
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              aria-label={t("kb.refresh")}
              disabled={busy}
              onClick={() => void market.refresh()}
            >
              <RefreshCwIcon size={15} className={market.loading ? "motion-safe:animate-spin" : ""} aria-hidden="true" />
            </Button>
            <ViewToggle viewMode={view} onChange={next => { setView(next); browserPreferenceStorage.setItem(viewKey, next); }} />
          </div>
        </div>
      </div>

      {notice}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-4" aria-busy={market.loading}>
        {!rows.length ? (
          <div role="status" className="grid min-h-72 place-items-center text-center text-sm text-[var(--text-muted)]">
            {market.loading ? t("kb.loading") : market.error ? null : t(market.items.length ? "extensions.noMatches" : "kb.marketEmpty")}
          </div>
        ) : view === "cards" ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {rows.map(item => {
              const tags = itemTags(item).slice(0, 4);
              const authorText = attribution(item) || t("extensions.marketUnknownAuthor");
              return (
                <Card
                  key={item.id}
                  className="organization-extension-card flex min-h-52 flex-col rounded-[var(--radius-card)] bg-[var(--bg-panel)] p-4 shadow-none"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <KnowledgeIcon size={40} />
                    <div className="min-w-0 flex-1">
                      <LabelTooltip content={item.name}>
                        <h2 className="truncate text-sm font-semibold text-[var(--text)]">
                          {item.name}
                        </h2>
                      </LabelTooltip>
                      <KnowledgeBadge label={t("extensions.knowledge")} className="mt-1" />
                    </div>
                    {favorite(item)}
                  </div>

                  <CardContent className="mt-3 px-0">
                    <p className="line-clamp-2 min-h-10 text-xs leading-5 text-[var(--text-muted)]">
                      {item.description || t("extensions.marketNoDescription")}
                    </p>
                    <div className="mt-2 flex min-h-5 flex-wrap gap-1.5">
                      {tags.map(tag => (
                        <span
                          key={tag}
                          className="max-w-full truncate rounded-md bg-[var(--bg-hover)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </CardContent>

                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                    <LabelTooltip content={authorText}>
                      <span className="min-w-0 truncate text-xs text-[var(--text-muted)]">
                        {authorText}
                      </span>
                    </LabelTooltip>
                    {actions(item)}
                  </div>
                </Card>
              );
            })}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border)]">
            <table className="min-w-[1040px] w-full border-collapse text-left text-xs">
              <thead className="bg-[var(--bg-hover)] text-[var(--text-muted)]">
                <tr>
                  <th className="whitespace-nowrap px-4 py-2 font-medium">{t("session.name")}</th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium">{t("extensions.capabilityDescription")}</th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium">{t("extensions.capabilityTags")}</th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium">{t("kb.publisher")} / {t("extensions.department")}</th>
                  <th className="whitespace-nowrap px-3 py-2 text-right font-medium">{t("kb.subscriberCount")}</th>
                  <th className="sticky right-0 z-20 whitespace-nowrap border-l border-[var(--border)] bg-[var(--bg-hover)] px-4 py-2 text-right font-medium">
                    {t("kb.actions")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(item => {
                  const tags = itemTags(item).slice(0, 2);
                  const authorText = attribution(item) || t("extensions.marketUnknownAuthor");
                  return (
                    <tr key={item.id} className="group border-t border-[var(--border)] bg-[var(--bg-panel)] transition-colors hover:bg-[var(--bg-hover)]">
                      <td className="whitespace-nowrap px-4 py-2">
                        <div className="flex items-center gap-2">
                          <KnowledgeIcon size={40} />
                          <LabelTooltip content={item.name}>
                            <span className="max-w-56 truncate font-medium text-[var(--text)]">
                              {item.name}
                            </span>
                          </LabelTooltip>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[var(--text-muted)]">
                        <LabelTooltip content={item.description || null}>
                          <p className="max-w-80 truncate">
                            {item.description || t("extensions.marketNoDescription")}
                          </p>
                        </LabelTooltip>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <div className="flex max-w-48 flex-nowrap gap-1 overflow-hidden">
                          {tags.map(tag => (
                            <span
                              key={tag}
                              className="shrink-0 rounded bg-[var(--bg-hover)] px-1 py-0.5 text-[11px] text-[var(--text-muted)] transition-colors group-hover:bg-[var(--bg-panel)]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="max-w-44 whitespace-nowrap px-3 py-2 text-[var(--text-muted)]">
                        <LabelTooltip content={authorText}>
                          <span className="block truncate">{authorText}</span>
                        </LabelTooltip>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">
                        {item.subscription_count}
                      </td>
                      <td className="sticky right-0 z-10 whitespace-nowrap border-l border-[var(--border)] bg-[var(--bg-panel)] px-4 py-2 transition-colors group-hover:bg-[var(--bg-hover)]">
                        {actions(item, true)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {market.selected && market.account && (
        <PublishedDetails
          key={[market.account, market.selected.id, market.selected.version].join(":")}
          item={market.selected}
          account={market.account}
          onClose={() => market.select(undefined)}
        >
          {notice}
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void market.change(market.selected!, "favorite")}
          >
            <StarIcon
              className={`mr-1.5 h-3.5 w-3.5 ${market.selected.is_favorite ? "fill-yellow-400 text-yellow-400" : ""}`}
              aria-hidden="true"
            />
            {market.selected.is_favorite ? t("extensions.unfavorite") : t("extensions.favorite")}
          </Button>
          {subscribe(market.selected)}
        </PublishedDetails>
      )}

      {removalDialog}
    </section>
  );
}
