import { type Ref, useEffect, useImperativeHandle, useState } from "react";
import { AlertCircleIcon, ChevronRightIcon, FileTextIcon, FolderIcon, FolderOpenIcon, LibraryIcon, LoaderCircleIcon, LockIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { SettingsScroll } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "@/hooks/useI18n";
import { haze, KnowledgeError, type KnowledgeInfo, type Library } from "@/features/knowledge/client/haze";
import { SUBAGENT_KNOWLEDGE_LIMITS as limits, type BindingChange, type CatalogDocument, type LibraryScope } from "../shared/subagent-knowledge";

const sources = ["owned", "shared", "subscribed"] as const;
type Source = typeof sources[number];
type Catalog = {
  account: string;
  scopes: LibraryScope[];
  libraries: Library[];
  canCreate: boolean;
  documents: Map<number, CatalogDocument[]>;
};

async function loadCatalog(id: string | undefined, signal: AbortSignal): Promise<Catalog> {
  let saved: Pick<Catalog, "account" | "scopes"> | undefined;
  if (id) {
    const response = await fetch("/api/subagents/" + id + "/knowledge", { signal, cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new KnowledgeError(response.status === 500 ? "unavailable" : result.error);
    saved = result;
  }
  const { data, account } = await haze<Library[]>("knowledge-bases/available", saved?.account, { signal });
  const libraries = data.filter(row => row.can_search);
  const documents = new Map<number, CatalogDocument[]>(libraries.map(row => [row.id, []]));
  for (let i = 0; i < libraries.length; i += limits.hazeLibraries) {
    const ids = libraries.slice(i, i + limits.hazeLibraries).map(row => row.id);
    const result = await haze<CatalogDocument[]>("knowledge/catalog", account, {
      signal, method: "POST", body: JSON.stringify({ knowledge_base_ids: ids }),
    });
    for (const doc of result.data) documents.get(doc.knowledge_base_id)?.push(doc);
  }
  // An optional shortcut must not block browsing shared or subscribed libraries.
  const canCreate = !libraries.some(row => row.sources.includes("owned"))
    && await haze<KnowledgeInfo>("knowledge/context-info", account, { signal })
      .then(result => result.data.permissions.can_create).catch(() => false);
  return { account, libraries, documents, canCreate, scopes: saved?.scopes ?? [] };
}

function KnowledgeSignInIllustration() {
  return (
    <div className="relative mb-4 flex h-24 w-32 items-center justify-center" aria-hidden="true">
      <svg viewBox="0 0 128 96" className="h-full w-full" fill="none">
        <ellipse cx="64" cy="52" rx="48" ry="34" fill="var(--bg-hover)" fillOpacity="0.65" />
        <rect x="20" y="22" width="44" height="52" rx="8" transform="rotate(-8 20 22)" fill="var(--bg-panel)" stroke="var(--border)" strokeWidth="1.25" />
        <line x1="29" y1="36" x2="49" y2="33" stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
        <line x1="30" y1="45" x2="45" y2="43" stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
        <rect x="64" y="18" width="44" height="52" rx="8" transform="rotate(8 64 18)" fill="var(--bg-panel)" stroke="var(--border)" strokeWidth="1.25" />
        <line x1="75" y1="33" x2="94" y2="36" stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
        <line x1="74" y1="42" x2="89" y2="44" stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
        <rect x="38" y="14" width="52" height="64" rx="10" fill="var(--bg-panel)" stroke="var(--border)" strokeWidth="1.5" />
        <line x1="49" y1="58" x2="79" y2="58" stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
        <line x1="54" y1="66" x2="74" y2="66" stroke="var(--border)" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span className="absolute top-[22px] inline-flex size-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-hover)] text-[var(--text-muted)] shadow-xs">
        <LibraryIcon size={18} strokeWidth={1.75} />
      </span>
      <span className="absolute bottom-3 right-7 inline-flex size-6 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg-panel)] text-[var(--text-muted)] shadow-xs">
        <LockIcon size={12} strokeWidth={2} />
      </span>
    </div>
  );
}

export interface LibraryBindingsHandle {
  commit: (change: BindingChange) => void;
}

export function HazeLibraryBindings({ ref, id, disabled, draft, onChange, onCreate, onSubscribe }: {
  ref?: Ref<LibraryBindingsHandle>;
  onCreate?: (account: string) => void;
  onSubscribe?: () => void;
  id?: string; disabled: boolean; draft?: BindingChange; onChange: (value?: BindingChange) => void;
}) {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<Source>("owned");
  const [expanded, setExpanded] = useState<number[]>([]);
  const [revision, reload] = useState(0);
  function refresh() {
    setError("");
    setCatalog(undefined);
    reload(n => n + 1);
  }
  useImperativeHandle(ref, () => ({
    commit({ account, scopes }) {
      // A focus refresh may still be reading the pre-save bindings.
      if (!catalog) {
        refresh();
        return;
      }
      if (catalog.account === account) setCatalog({ ...catalog, scopes });
    },
  }), [catalog]);
  useEffect(() => {
    function reset() {
      onChange(undefined);
      setQuery("");
      setExpanded([]);
      refresh();
    }
    window.addEventListener("focus", refresh);
    window.addEventListener("eureka:cloud-session-changed", reset);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("eureka:cloud-session-changed", reset);
    };
  }, [onChange]);
  useEffect(() => {
    const controller = new AbortController();
    void loadCatalog(id, controller.signal).then(result => {
      if (!controller.signal.aborted) setCatalog(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof KnowledgeError ? cause.code : "unavailable");
    });
    return () => controller.abort();
  }, [id, revision]);

  const active = draft?.account === catalog?.account ? draft : undefined;
  const scopes = active?.scopes ?? catalog?.scopes ?? [];
  const term = query.trim().toLowerCase();
  const matches = (name: string) => name.toLowerCase().includes(term);
  const selected = new Map(scopes.map(row => [row.id, row]));
  function update(library: number, documents: number[] | null) {
    if (!catalog || disabled) return;
    const expected = active?.expected ?? catalog.scopes;
    const next = scopes.filter(s => s.id !== library);
    if (documents === null || documents.length) next.push({ id: library, documents });
    next.sort((a, b) => a.id - b.id);
    const unchanged = next.length === expected.length && expected.every(s =>
      JSON.stringify(next.find(row => row.id === s.id)?.documents) === JSON.stringify(s.documents));
    onChange(unchanged ? undefined : { account: catalog.account, scopes: next, expected });
  }
  const count = (docs: CatalogDocument[], scope?: LibraryScope) => {
    if (scope?.documents === null) return docs;
    const ids = new Set(scope?.documents);
    return docs.filter(doc => ids.has(doc.id));
  };
  const limit = scopes.length >= limits.hazeLibraries;
  const rows = catalog?.libraries.filter(row => row.sources.includes(source)).flatMap(row => {
    const docs = catalog.documents.get(row.id) ?? [];
    const fullMatch = matches(row.name) || matches(row.owner_name);
    const visible = fullMatch ? docs : docs.filter(d => matches(d.title));
    if (!fullMatch && !visible.length) return [];
    const scope = selected.get(row.id);
    const checked = new Set(count(docs, scope).map(d => d.id));
    const whole = scope?.documents === null;
    const open = !fullMatch || expanded.includes(row.id);
    const blocked = disabled || (!scope && limit);
    return <Collapsible key={row.id} open={open} onOpenChange={value => {
      if (!fullMatch) setQuery("");
      setExpanded(prev => value ? [...prev, row.id] : prev.filter(n => n !== row.id));
    }}>
      <div className="flex items-center gap-2 rounded-[var(--radius-control)] px-2 hover:bg-[var(--bg-hover)]">
        <Checkbox aria-label={row.name} disabled={blocked || (!docs.length && !scope)} checked={whole} indeterminate={!!scope && !whole}
          onCheckedChange={value => update(row.id, value && docs.length ? null : [])} />
        <CollapsibleTrigger type="button" disabled={!docs.length}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-2 py-2 text-left text-sm">
          {open
            ? <FolderOpenIcon size={17} aria-hidden className="shrink-0 text-[var(--text)]" />
            : <FolderIcon size={17} aria-hidden className="shrink-0 text-[var(--text-muted)]" />}
          <span className="min-w-0 break-words">{row.name}</span>
          {source !== "owned" && <span className="truncate text-xs text-[var(--text-muted)]">{row.owner_name}</span>}
          <span className="ml-auto shrink-0 text-xs tabular-nums text-[var(--text-muted)]">
            {t("subagents.documentRatio", { count: checked.size, total: docs.length })}
          </span>
          <ChevronRightIcon size={14} className={open ? "shrink-0 rotate-90" : "shrink-0"} />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="mb-2 ml-4 border-l border-[var(--border)] pl-3">
          {visible.map(doc => <label key={doc.id}
            className="flex min-h-9 items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 text-sm hover:bg-[var(--bg-hover)]">
            <Checkbox checked={checked.has(doc.id)} disabled={blocked} aria-label={doc.title}
              onCheckedChange={value => {
                const next = docs.filter(d => d.id === doc.id ? value : checked.has(d.id));
                update(row.id, next.length === docs.length ? null : next.map(d => d.id));
              }} />
            <FileTextIcon size={15} className="shrink-0 text-[var(--text-muted)]" />
            <span className="min-w-0 break-words">{doc.title}</span>
          </label>)}
        </div>
      </CollapsibleContent>
    </Collapsible>;
  }) ?? [];

  const isAuthError = error === "login" || error === "relogin";
  return <section className="flex min-h-0 flex-1 flex-col gap-3">
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
      <Tabs value={source} onValueChange={value => setSource(value as Source)}>
        <TabsList className="h-auto max-w-full flex-wrap" aria-label={t("subagents.configKnowledge")}>
          {sources.map(key => <TabsTrigger key={key} value={key} className="px-2">
            {t(key === "subscribed" ? "subagents.subscriptions" : "kb." + key)}
          </TabsTrigger>)}
        </TabsList>
      </Tabs>
      <Button type="button" size="sm" variant="ghost" aria-label={t("kb.refresh")}
        disabled={disabled || (!catalog && !error)} onClick={refresh}><RefreshCwIcon size={15} /></Button>
    </div>
    {catalog && (
      <div className="shrink-0 space-y-2">
        <Input type="search" aria-label={t("subagents.searchKnowledge")} placeholder={t("subagents.searchKnowledge")}
          value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
        {limit && <p role="status" className="text-xs text-[var(--text-muted)]">{t("subagents.bindingLimit")}</p>}
      </div>
    )}
    <SettingsScroll scrollKey={source}>
      {!catalog ? (
        <div className="flex min-h-full flex-col items-center justify-center px-6 py-10 text-center">
          {isAuthError ? (
            <KnowledgeSignInIllustration />
          ) : error ? (
            <span className="mb-3 inline-flex size-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--bg-hover)] text-[var(--text-muted)]" aria-hidden="true">
              <AlertCircleIcon size={20} strokeWidth={1.75} />
            </span>
          ) : (
            <LoaderCircleIcon size={20} aria-hidden="true" className="mb-3 text-[var(--text-muted)] motion-safe:animate-spin" />
          )}
          <p role="status" className={isAuthError ? "text-sm font-medium text-[var(--text)]" : "text-sm text-[var(--text-muted)]"}>
            {t("kb." + (error || "loading"))}
          </p>
        </div>
      ) : (
        <div className="flex min-h-full flex-col">
          {rows.length ? (
            <div className="divide-y divide-[var(--border)]">{rows}</div>
          ) : (
            <div className="flex min-h-full flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
              <span className="inline-flex size-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg-hover)] text-[var(--text-muted)]" aria-hidden="true">
                <LibraryIcon size={20} strokeWidth={1.65} />
              </span>
              <p className="text-sm text-[var(--text-muted)]">{t(term ? "extensions.noMatches" : "subagents.bindingNone")}</p>
              {!term && source === "owned" && catalog.canCreate && onCreate && (
                <Button type="button" size="sm" disabled={disabled} onClick={() => onCreate(catalog.account)}>
                  <PlusIcon size={15} aria-hidden="true" />{t("kb.create")}
                </Button>
              )}
              {!term && source === "subscribed" && onSubscribe && (
                <Button type="button" size="sm" disabled={disabled} onClick={() => onSubscribe()}>
                  <PlusIcon size={15} aria-hidden="true" />{t("kb.subscribeLibrary")}
                </Button>
              )}
            </div>
          )}
          {scopes.filter(s => !catalog.documents.has(s.id)).map(s => <label key={s.id} className="mt-2 flex items-center gap-2 text-sm">
            <Checkbox checked disabled={disabled} onCheckedChange={() => update(s.id, [])} />
            #{s.id} · {t("subagents.bindingMissing")}
          </label>)}
        </div>
      )}
    </SettingsScroll>
  </section>;
}
