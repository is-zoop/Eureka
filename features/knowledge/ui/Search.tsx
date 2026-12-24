"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/hooks/useI18n";
import { haze, KnowledgeError, type Library } from "../client/haze";

type Hit = {
  title: string;
  heading?: string;
  content: string;
  reference?: string;
  version?: number;
  revision?: number;
  line_start: number;
  line_end: number;
};

export function Search({ library, account, onClose }: { library: Pick<Library, "id" | "name">; account: string; onClose: () => void }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [keywordsText, setKeywordsText] = useState("");
  const [keywordError, setKeywordError] = useState(false);
  const [result, setResult] = useState<{ hits: Hit[]; ms: number }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function load(reference?: string) {
    if (busy) return;
    const keywords = keywordsText.split(/[\s,，、]+/).filter(Boolean);
    if (!reference && (keywords.length > 12 || keywords.some(word => Array.from(word).length > 64))) {
      setKeywordError(true);
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setKeywordError(false);
    setResult(undefined);
    const start = performance.now();
    try {
      const payload = reference
        ? { reference }
        : { knowledge_base_ids: [library.id], query: query.trim(), ...(keywords.length ? { keywords } : {}) };
      const { data } = await haze<{ results: Hit[] }>(reference ? "knowledge/context" : "knowledge/search", account, {
        method: "POST",
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setResult({ hits: data.results, ms: Math.round(performance.now() - start) });
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof KnowledgeError ? cause.code : "unavailable");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (query.trim()) void load();
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) { request.current?.abort(); onClose(); } }}>
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden">
        <DialogHeader className="shrink-0 border-b border-[var(--border)] px-6 py-4 pr-10">
          <DialogTitle className="text-base font-bold text-[var(--text)]">{t("kb.search")}</DialogTitle>
          <p className="mt-1 break-words text-xs text-[var(--text-muted)]">{library.name}</p>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-1 flex-col gap-4 px-6 py-4 text-sm">
          <form className="shrink-0 space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-4" onSubmit={handleSubmit}>
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_200px_auto]">
              <div className="space-y-1.5">
                <label htmlFor="kb-search-query" className="block text-xs font-semibold text-[var(--text)]">{t("kb.queryLabel")}</label>
                <Input
                  id="kb-search-query"
                  value={query}
                  onChange={event => { setQuery(event.target.value); setKeywordError(false); }}
                  maxLength={240}
                  disabled={busy}
                  placeholder={t("kb.query")}
                  className="bg-[var(--bg-panel)] text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="kb-search-kw" className="block text-xs font-semibold text-[var(--text)]">{t("kb.keywordsLabel")}</label>
                <Input
                  id="kb-search-kw"
                  value={keywordsText}
                  onChange={event => { setKeywordsText(event.target.value); setKeywordError(false); }}
                  disabled={busy}
                  placeholder={t("kb.keywordsPlaceholder")}
                  className="bg-[var(--bg-panel)] text-xs"
                />
              </div>
              <Button disabled={!query.trim() || busy} className="h-9 gap-1.5 px-4 text-xs" type="submit">
                <SearchIcon size={14} aria-hidden="true" />
                <span>{busy ? t("kb.loading") : t("kb.find")}</span>
              </Button>
            </div>
            {keywordError && <p role="alert" className="text-xs text-[var(--danger)]">{t("kb.keywordLimit")}</p>}
          </form>

          {error && (
            <p role="alert" className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-2.5 text-xs text-[var(--danger)]">
              {t("kb." + error)}
            </p>
          )}

          {result && (
            <div aria-live="polite" className="flex min-h-0 flex-1 flex-col gap-2.5 text-xs">
              <div className="flex shrink-0 flex-wrap items-center gap-3 px-1 tabular-nums text-[var(--text-muted)]">
                <span className="font-semibold text-[var(--text)]">{t("kb.matches")} {result.hits.length}</span>
                <span>{t("kb.chars")} {result.hits.reduce((sum, hit) => sum + Array.from(hit.content).length, 0)}</span>
                <span>{t("kb.elapsed")} {result.ms} ms</span>
              </div>
              {!result.hits.length ? (
                <div className="rounded-xl border border-dashed border-[var(--border)] py-10 text-center text-xs text-[var(--text-muted)]">
                  {t("extensions.noMatches")}
                </div>
              ) : (
                <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-3">
                  {result.hits.map((hit, index) => (
                    <article
                      key={hit.reference ?? index}
                      className="space-y-2 break-words rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-4 transition-colors hover:border-[var(--input-focus-border)]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-[var(--bg-hover)] text-xs font-bold text-[var(--text)]">
                            #{index + 1}
                          </span>
                          <h3 className="truncate text-xs font-bold text-[var(--text)]">
                            {[hit.title, hit.heading].filter(Boolean).join(" / ")}
                          </h3>
                        </div>
                        <span className="shrink-0 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                          L{hit.line_start}–{hit.line_end}
                          {hit.version != null ? ` · v${hit.version}` : ""}
                          {hit.revision != null ? ` / r${hit.revision}` : ""}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap rounded-lg border border-[var(--border)] bg-[var(--bg-subtle)] p-3 text-xs leading-relaxed text-[var(--text)]">
                        {hit.content}
                      </p>
                      {hit.reference && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => void load(hit.reference)}>
                          {t("kb.context")}
                        </Button>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}
        </DialogBody>
        <DialogFooter className="shrink-0 border-t border-[var(--border)] px-6 py-3.5">
          <Button type="button" variant="outline" size="sm" onClick={() => { request.current?.abort(); onClose(); }}>
            {t("kb.cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
