"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronRightIcon, FileTextIcon, FolderIcon, Link2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useI18n } from "@/hooks/useI18n";
import { haze } from "../client/haze";
import { formatIntervalLabel, importScope, intervals, sourceError, sourcePath, type Listing, type Profile, type Source } from "../client/sources";
import { PillBadge } from "./KnowledgeBadges";
import { SourceProfiles, useProfiles } from "./SourceProfiles";

type Node = { id: string; name: string };

export function ExternalImport({ account, base, sources, onClose, onChanged }: {
  account: string; base: number; sources: Source[]; onClose: () => void; onChanged: () => void;
}) {
  const { t } = useI18n();
  const list = useProfiles(account);
  const [manage, setManage] = useState(false);
  const [profile, setProfile] = useState<Profile>();
  const [trail, setTrail] = useState<Node[]>([]);
  const [listing, setListing] = useState<Listing>();
  const [query, setQuery] = useState("");
  const [lookup, setLookup] = useState("");
  const [selected, setSelected] = useState(new Map<string, string>());
  const [queued, setQueued] = useState(new Set<string>());
  const [interval, setIntervalMinutes] = useState(60);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const bound = new Set(sources.filter(row => row.provider === profile?.provider && row.status !== "revoked").map(row => row.configured_scope));
  const available = listing?.items.filter(row => row.document && !bound.has(row.id) && !queued.has(row.id)) ?? [];
  const allVisibleSelected = available.length > 0 && available.every(item => selected.has(item.id));

  async function browse(config: Profile, path: Node[], search = "", cursor = "") {
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    if (!cursor) setListing(undefined);
    setQuery(search);
    setLookup(search);
    setTrail(path);
    const parent = path.at(-1)?.id;
    const load = async (term?: string) => (await haze<Listing>(sourcePath(base) + "/setup/browse", account, {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({
        provider: config.provider,
        profile_id: config.id,
        parent,
        lookup: term,
        cursor: cursor || undefined,
      }),
    })).data;
    try {
      let data = await load(search || undefined);
      if (!parent && !search && !cursor && config.provider === "dingtalk" && !data.items.length && !data.cursor) data = await load("");
      if (controller.signal.aborted) return;
      const rows = new Map((cursor ? listing?.items : [])?.map(row => [row.id, row]));
      for (const row of data.items) rows.set(row.id, row);
      setListing({ items: Array.from(rows.values()), cursor: data.cursor });
    } catch (cause) {
      if (!controller.signal.aborted) setError(sourceError(cause));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function choose(next?: Profile) {
    setProfile(next);
    setListing(undefined);
    setTrail([]);
    setSelected(new Map());
    setQueued(new Set());
    setError("");
    if (next) void browse(next, []);
  }

  // Auto-select first saved profile on load (matching Haze KnowledgeDocuments)
  useEffect(() => {
    if (!profile && list.profiles && list.profiles.length > 0) {
      choose(list.profiles[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.profiles]);

  async function submit() {
    if (!profile || busy) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    const remaining = new Map(selected);
    const done = new Set(queued);
    for (const [id] of selected) {
      if (bound.has(id) || done.has(id)) { remaining.delete(id); continue; }
      try {
        await importScope(account, base, profile, id, interval, controller.signal);
        done.add(id);
        remaining.delete(id);
        setQueued(new Set(done));
      } catch (cause) {
        if (controller.signal.aborted) return;
        const code = sourceError(cause);
        setError(code);
        if (!["sourceInvalid", "sourceAccess", "sourceBound"].includes(code)) break;
      }
    }
    if (controller.signal.aborted) return;
    setBusy(false);
    setSelected(remaining);
    onChanged();
    if (!remaining.size) onClose();
  }

  const intervalLabel = (n: number) => formatIntervalLabel(n, t);

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader className="border-b border-[var(--border)] px-6 py-4">
          <DialogTitle className="text-base font-bold text-[var(--text)]">{t("kb.extDocTitle")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4 px-6 py-4 text-xs">
          {list.profiles && list.profiles.length === 0 ? (
            <div className="space-y-3 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg-subtle)] p-6 text-center">
              <p className="text-xs text-[var(--text-muted)]">{t("kb.noProfiles")}</p>
              <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setManage(true)}>
                <Link2Icon size={14} aria-hidden="true" />
                <span>{t("kb.addExternalSource")}</span>
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-[var(--text)]">{t("kb.chooseProfile")}</label>
                  <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={() => setManage(true)}>
                    {t("kb.profiles")}
                  </Button>
                </div>
                <Select
                  value={profile?.id ?? ""}
                  disabled={busy || !list.profiles?.length}
                  onValueChange={val => choose(list.profiles?.find(p => p.id === val))}
                >
                  <SelectTrigger className="h-9 bg-[var(--bg-panel)] text-xs">
                    <SelectValue>
                      {profile
                        ? `${profile.name} (${t("kb." + profile.provider)})`
                        : t(list.profiles ? "kb.chooseProfile" : "kb.loading")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {list.profiles?.map(p => (
                      <SelectItem key={p.id} value={p.id}>{p.name} ({t("kb." + p.provider)})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {profile && (
                <>
                  <form
                    className="flex items-center gap-2"
                    onSubmit={event => {
                      event.preventDefault();
                      if (!busy) void browse(profile, profile.provider === "feishu" || !query.trim() ? trail : [], query.trim());
                    }}
                  >
                    <Input
                      className="h-9 min-w-0 flex-1 text-xs"
                      maxLength={2048}
                      disabled={busy}
                      value={query}
                      onChange={event => setQuery(event.target.value)}
                      aria-label={t("kb.findSource")}
                      placeholder={t(profile.provider === "dingtalk" ? "kb.dingSearch" : "kb.findSource")}
                    />
                    <Button type="submit" variant="outline" size="sm" className="h-9" disabled={busy}>
                      {busy ? t("kb.loading") : t("kb.find")}
                    </Button>
                  </form>

                  {/* Breadcrumb */}
                  {trail.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 text-xs text-[var(--text-muted)]">
                      <button type="button" disabled={busy} className="font-medium text-[var(--text)] hover:underline" onClick={() => void browse(profile, [])}>
                        {t("kb.root")}
                      </button>
                      {trail.map((node, idx) => (
                        <span key={node.id} className="inline-flex items-center gap-1">
                          <ChevronRightIcon size={12} aria-hidden="true" />
                          <button
                            type="button"
                            disabled={busy || idx === trail.length - 1}
                            className={idx === trail.length - 1 ? "max-w-40 truncate font-semibold text-[var(--text)]" : "max-w-40 truncate hover:underline"}
                            onClick={() => void browse(profile, trail.slice(0, idx + 1))}
                          >
                            {node.name}
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Select-all & Listing */}
                  <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                    {available.length > 0 && (
                      <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                        <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-[var(--text)]">
                          <Checkbox
                            checked={allVisibleSelected}
                            disabled={busy}
                            onCheckedChange={checkedState => {
                              const next = new Map(selected);
                              for (const item of available) {
                                if (checkedState) next.set(item.id, item.name);
                                else next.delete(item.id);
                              }
                              setSelected(next);
                            }}
                          />
                          <span>{t("kb.selectVisible")}</span>
                        </label>
                        {selected.size > 0 && (
                          <span className="tabular-nums text-[var(--text-muted)]">{selected.size}</span>
                        )}
                      </div>
                    )}

                    <div className="max-h-56 divide-y divide-[var(--border)] overflow-y-auto">
                      {busy && !listing ? (
                        <p className="py-8 text-center text-xs text-[var(--text-muted)]">{t("kb.loading")}</p>
                      ) : listing && !listing.items.length ? (
                        <p className="py-8 text-center text-xs text-[var(--text-muted)]">{t("extensions.noMatches")}</p>
                      ) : (
                        listing?.items.map(item => {
                          if (!item.document) {
                            return (
                              <button
                                key={item.id}
                                type="button"
                                disabled={busy}
                                onClick={() => void browse(profile, [...trail, { id: item.folder_id || item.id, name: item.name }])}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <FolderIcon size={15} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                  <span className="truncate font-medium text-[var(--text)]">{item.name}</span>
                                </span>
                                <ChevronRightIcon size={14} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                              </button>
                            );
                          }
                          const taken = bound.has(item.id) || queued.has(item.id);
                          const isChecked = taken || selected.has(item.id);
                          return (
                            <div
                              key={item.id}
                              className={`flex items-center justify-between gap-2 px-3 py-2 transition-colors ${taken ? "bg-[var(--bg-subtle)] text-[var(--text-muted)]" : "hover:bg-[var(--bg-hover)]"}`}
                            >
                              <label className={`flex min-w-0 flex-1 items-center gap-2.5 py-0.5 ${taken ? "cursor-default" : "cursor-pointer"}`}>
                                <Checkbox
                                  checked={isChecked}
                                  disabled={busy || taken}
                                  onCheckedChange={checkedState => {
                                    const next = new Map(selected);
                                    if (checkedState) next.set(item.id, item.name);
                                    else next.delete(item.id);
                                    setSelected(next);
                                  }}
                                />
                                <FileTextIcon size={14} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                <span className="truncate font-medium text-[var(--text)]">{item.name}</span>
                              </label>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {taken && <PillBadge>{t("kb.bound")}</PillBadge>}
                                {item.folder_id && (
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="h-7 w-7"
                                    disabled={busy}
                                    aria-label={item.name}
                                    onClick={() => void browse(profile, [...trail, { id: item.folder_id!, name: item.name }])}
                                  >
                                    <ChevronRightIcon size={14} aria-hidden="true" />
                                  </Button>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                      {listing?.cursor && (
                        <div className="p-2 text-center">
                          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void browse(profile, trail, lookup, listing.cursor)}>
                            {t("kb.more")}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Interval Select */}
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text)]">{t("kb.interval")}</label>
                    <Select value={String(interval)} disabled={busy} onValueChange={v => { if (v != null) setIntervalMinutes(Number(v)); }}>
                      <SelectTrigger className="h-9 bg-[var(--bg-panel)] text-xs">
                        <SelectValue>{intervalLabel(interval)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {intervals.map(n => (
                          <SelectItem key={n} value={String(n)}>{intervalLabel(n)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </>
              )}
            </>
          )}

          {(error || list.error) && (
            <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-[var(--danger)]">
              {t("kb." + (error || list.error))}
            </p>
          )}
        </DialogBody>
        <DialogFooter className="border-t border-[var(--border)] px-6 py-3.5">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>{t("kb.cancel")}</Button>
          <Button type="button" size="sm" disabled={busy || !selected.size} onClick={() => void submit()}>
            {t("kb.importCount", { count: selected.size })}
          </Button>
        </DialogFooter>
        {manage && <SourceProfiles account={account} onClose={() => setManage(false)} onChanged={() => { choose(); list.refresh(); onChanged(); }} />}
      </DialogContent>
    </Dialog>
  );
}
