"use client";

import { useEffect, useRef, useState } from "react";
import { FileTextIcon, SearchIcon, Share2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/hooks/useI18n";
import { haze, type KnowledgeDocument, type Library } from "../client/haze";
import { basePath, knowledgeError, memberAccess, revokeMembers, shareExpiry, type Member, type ShareUser, type ShareView } from "../client/management";
import { PillBadge, StatusBadge } from "./KnowledgeBadges";

type Edit = { kind: "scope" | "expiry"; member: Member } | { kind: "revokeShare"; members: Member[] };

function Recipients({ path, account, members, chosen, onChange }: {
  path: string; account: string; members: Member[]; chosen: ShareUser[]; onChange: (next: ShareUser[]) => void;
}) {
  const { t } = useI18n();
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<ShareUser[]>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!term.trim()) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      haze<ShareUser[]>(path + "/users?q=" + encodeURIComponent(term.trim()), account, { signal })
        .then(({ data }) => { if (!signal.aborted) setResults(data); })
        .catch(cause => { if (!signal.aborted) setError(knowledgeError(cause)); });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [account, path, term]);

  const active = new Set(members.filter(m => m.status === "active").map(m => m.recipient_id));
  const showDropdown = open && Boolean(term.trim()) && !error;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-xs font-semibold text-[var(--text)]">{t("kb.recipients")}</label>
        <span className="tabular-nums text-xs text-[var(--text-muted)]">{chosen.length}/100</span>
      </div>
      <div ref={containerRef} className="relative">
        <SearchIcon size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
        <Input
          type="search"
          placeholder={t("kb.searchPeople")}
          maxLength={100}
          value={term}
          className="h-9 bg-[var(--bg-panel)] pl-9 text-xs"
          onFocus={() => { if (term.trim()) setOpen(true); }}
          onKeyDown={e => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); } }}
          onChange={e => {
            const next = e.target.value;
            setTerm(next);
            setResults(undefined);
            setError("");
            setOpen(Boolean(next.trim()));
          }}
        />
        {showDropdown && (
          <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 divide-y divide-[var(--border)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] shadow-[var(--shadow-overlay)]">
            {!results?.length && <p className="p-3 text-center text-xs text-[var(--text-muted)]">{t(results ? "extensions.noMatches" : "kb.loading")}</p>}
            {results?.map(user => {
              const already = active.has(user.id);
              const picked = chosen.some(row => row.id === user.id);
              return (
                <button
                  key={user.id}
                  type="button"
                  disabled={already || picked || chosen.length >= 100}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  onClick={() => onChange([...chosen, user])}
                >
                  <span className="truncate font-medium text-[var(--text)]">
                    {user.name}{" "}
                    <span className="font-mono text-[var(--text-muted)]">{user.member_no}</span>
                  </span>
                  {already && <PillBadge>{t("kb.alreadyShared")}</PillBadge>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {chosen.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {chosen.map(user => (
            <button
              key={user.id}
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-hover)] px-2 py-1 text-xs font-medium text-[var(--text)] hover:bg-[var(--bg-selected)]"
              onClick={() => onChange(chosen.filter(row => row.id !== user.id))}
            >
              <span>{user.name} {user.member_no}</span>
              <XIcon size={12} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-[var(--danger)]">{t("kb." + error)}</p>}
    </div>
  );
}

function MemberList({ members, documentId, onEdit }: { members: Member[]; documentId?: number; onEdit: (edit: Edit) => void }) {
  const { t } = useI18n();
  const [filter, setFilter] = useState("");
  const [checked, setChecked] = useState<number[]>([]);
  const visible = members.filter(m => (!documentId || memberAccess(m, documentId)) &&
    (m.name + " " + m.member_no).toLowerCase().includes(filter.trim().toLowerCase()));
  const eligible = visible.filter(m => !documentId || m.scope !== "all");
  const selected = eligible.filter(m => checked.includes(m.id));

  return (
    <div className="space-y-3">
      <div className="relative">
        <SearchIcon size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
        <Input
          type="search"
          value={filter}
          placeholder={t("kb.searchPeople")}
          aria-label={t("kb.searchPeople")}
          className="h-9 pl-9 text-xs"
          onChange={e => { setFilter(e.target.value); setChecked([]); }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={!eligible.length}
          onClick={() => setChecked(selected.length === Math.min(eligible.length, 500) ? [] : eligible.slice(0, 500).map(m => m.id))}
        >
          {t(selected.length && selected.length === Math.min(eligible.length, 500) ? "kb.clearChecked" : "kb.selectVisible")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
          disabled={!selected.length}
          onClick={() => onEdit({ kind: "revokeShare", members: selected })}
        >
          {t("kb.revokeShare")} ({selected.length})
        </Button>
      </div>

      {!visible.length ? (
        <p className="rounded-xl border border-dashed border-[var(--border)] py-8 text-center text-xs text-[var(--text-muted)]">
          {t(filter ? "extensions.noMatches" : "kb.noMembers")}
        </p>
      ) : (
        <div className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
          {visible.map(m => {
            const inherited = Boolean(documentId && m.scope === "all");
            return (
              <div key={m.id} className="space-y-2 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex min-w-0 items-center gap-2.5">
                    {!inherited && (
                      <Checkbox
                        checked={checked.includes(m.id)}
                        disabled={checked.length >= 500 && !checked.includes(m.id)}
                        onCheckedChange={checkedState => setChecked(checkedState ? [...checked, m.id] : checked.filter(id => id !== m.id))}
                      />
                    )}
                    <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text)]">
                      {(m.name || "?").slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-[var(--text)]">{m.name}</p>
                      <p className="truncate font-mono text-[11px] text-[var(--text-muted)]">{m.member_no}</p>
                    </div>
                  </label>
                  <StatusBadge status={m.status === "active" ? "active" : m.status === "expired" ? "warning" : "offline"} label={t("kb." + m.status)} />
                </div>
                <p className="tabular-nums text-xs text-[var(--text-muted)]">
                  {m.scope === "all" ? t("kb.whole") : t("kb.docCount", { count: m.document_ids.length })} · {m.expires_at
                    ? `${t("kb.expires")} ${new Date(m.expires_at).toLocaleString()}` : t("kb.forever")}
                </p>
                {inherited ? (
                  <p className="text-xs text-[var(--text-muted)]">{t("kb.inherited")}</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {!documentId && m.status !== "disabled" && (
                      <>
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onEdit({ kind: "scope", member: m })}>{t("kb.scope")}</Button>
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onEdit({ kind: "expiry", member: m })}>{t("kb.expiry")}</Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
                      onClick={() => onEdit({ kind: "revokeShare", members: [m] })}
                    >
                      {t("kb.revokeShare")}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ShareDialog({ account, library, documents, members, view, onClose, onChanged }: {
  account: string; library: Library; documents: KnowledgeDocument[]; members: Member[]; view: ShareView;
  onClose: () => void; onChanged: (saved: boolean) => void;
}) {
  const { t } = useI18n();
  const path = basePath(library.id) + "/shares";
  const [edit, setEdit] = useState<Edit>();
  const [users, setUsers] = useState<ShareUser[]>([]);
  const [ids, setIds] = useState(view.mode === "create" ? view.ids : []);
  const [whole, setWhole] = useState(!ids.length);
  const [period, setPeriod] = useState(view.mode === "create" ? "forever" : "");
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const docId = view.mode === "members" ? view.documentId : undefined;
  const ready = documents.filter(d => d.status === "success");
  const doc = ready.find(row => row.id === docId);
  const creating = view.mode === "create";
  const showScope = creating || edit?.kind === "scope";
  const showScopeEditor = edit?.kind === "scope";
  const showExpiry = creating || edit?.kind === "expiry";
  const invalidScope = showScope && !whole && (!ids.length || ids.length > 5000 || ready.filter(row => ids.includes(row.id)).length !== ids.length);
  const blocked = busy || invalidScope || (creating && (!users.length || users.some(u => members.some(m => m.status === "active" && m.recipient_id === u.id))))
    || (showExpiry && !shareExpiry(period, date)) || (docId && !doc);

  function change(next?: Edit) {
    setEdit(next);
    setPeriod("");
    setDate("");
    setError("");
    if (next?.kind === "scope") {
      setWhole(next.member.scope === "all");
      setIds(next.member.document_ids);
    }
  }

  async function submit() {
    if (blocked || (!creating && !edit)) return;
    const expiry = showExpiry ? shareExpiry(period, date) : undefined;
    if (showExpiry && !expiry) return setError("invalidExpiry");
    const revoke = edit?.kind === "revokeShare";
    const body = revoke ? revokeMembers(edit.members, docId) : {
      ...(creating ? { recipient_ids: users.map(u => u.id) } : {}),
      ...(showScope ? { access: whole ? { scope: "all" } : { scope: "selected", document_ids: ids } } : {}),
      expiry,
    };
    if (!body) return setError("conflict");
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const suffix = revoke ? "/revoke" : edit ? "/" + edit.member.id : "";
      await haze(path + suffix, account, { method: !edit || revoke ? "POST" : "PATCH", body: JSON.stringify(body), signal: controller.signal });
      if (controller.signal.aborted) return;
      onChanged(true);
      if (creating) onClose();
      else change();
    } catch (cause) {
      const code = knowledgeError(cause);
      if (code === "conflict" || code === "missing") { change(); onChanged(false); }
      setError(code === "conflict" ? "shareConflict" : code === "invalid" ? "invalidShare" : code);
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className={creating ? "max-w-lg overflow-visible" : "max-w-lg"}>
        <DialogHeader className="border-b border-[var(--border)] px-6 py-4">
          <DialogTitle className="text-base font-bold text-[var(--text)]">
            {creating
              ? t(whole ? "kb.shareLibrary" : "kb.shareSelectedDocs")
              : t("kb." + (edit?.kind ?? "members"))}
          </DialogTitle>
          {doc && (
            <p className="mt-1 flex items-center gap-1.5 truncate text-xs text-[var(--text-muted)]">
              <FileTextIcon size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{doc.title}</span>
            </p>
          )}
        </DialogHeader>

        <DialogBody className={creating ? "space-y-4 overflow-visible px-6 py-4 text-xs" : "space-y-4 px-6 py-4 text-xs"}>
          {!creating && !edit && <MemberList members={members} documentId={docId} onEdit={change} />}

          {edit && (
            <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-3.5">
              {edit.kind === "revokeShare" ? (
                <>
                  <p className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[var(--danger)]">
                    {t(docId ? "kb.confirmRevokeDoc" : "kb.confirmRevokeShare", { count: edit.members.length })}
                  </p>
                  <p className="break-all text-[var(--text)]">{edit.members.map(m => `${m.name} (${m.member_no})`).join(" · ")}</p>
                </>
              ) : (
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text)]">
                    {(edit.member.name || "?").slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-[var(--text)]">{edit.member.name}</p>
                    <p className="truncate font-mono text-[11px] text-[var(--text-muted)]">{edit.member.member_no}</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {(creating || showScopeEditor || showExpiry) && (
            <fieldset disabled={busy} className="min-w-0 space-y-4 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-4">
              {creating && <Recipients path={path} account={account} members={members} chosen={users} onChange={setUsers} />}

              {creating && !whole && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text)]">{t("kb.selectedDocs")}</span>
                    <PillBadge className="tabular-nums">{t("kb.docCount", { count: ids.length })}</PillBadge>
                  </div>
                  <div className="max-h-44 divide-y divide-[var(--border)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                    {ready.map(d => (
                      <label key={d.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 hover:bg-[var(--bg-hover)]">
                        <Checkbox
                          checked={ids.includes(d.id)}
                          onCheckedChange={checkedState => setIds(checkedState ? [...ids, d.id] : ids.filter(n => n !== d.id))}
                        />
                        <FileTextIcon size={13} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                        <span className="truncate text-[var(--text)]">{d.title}</span>
                      </label>
                    ))}
                    {!ready.length && <p className="py-4 text-center text-[var(--text-muted)]">{t("kb.noDocuments")}</p>}
                  </div>
                  {invalidScope && <p role="alert" className="text-[var(--danger)]">{t("kb.invalidScope")}</p>}
                </div>
              )}

              {showScopeEditor && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text)]">{t("kb.shareScope")}</span>
                    <PillBadge className="tabular-nums">{whole ? t("kb.whole") : `${t("kb.someDocs")} (${ids.length})`}</PillBadge>
                  </div>
                  <div className="flex gap-2">
                    <Button type="button" size="sm" variant={whole ? "default" : "outline"} onClick={() => setWhole(true)}>
                      {t("kb.whole")}
                    </Button>
                    <Button type="button" size="sm" variant={!whole ? "default" : "outline"} onClick={() => setWhole(false)}>
                      {t("kb.someDocs")} ({ids.length})
                    </Button>
                  </div>
                  <p className="text-[var(--text-muted)]">{t(whole ? "kb.shareWholeHint" : "kb.shareSomeHint")}</p>
                  {!whole && (
                    <div className="max-h-44 divide-y divide-[var(--border)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                      {ready.map(d => (
                        <label key={d.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 hover:bg-[var(--bg-hover)]">
                          <Checkbox
                            checked={ids.includes(d.id)}
                            onCheckedChange={checkedState => setIds(checkedState ? [...ids, d.id] : ids.filter(n => n !== d.id))}
                          />
                          <FileTextIcon size={13} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                          <span className="truncate text-[var(--text)]">{d.title}</span>
                        </label>
                      ))}
                      {!ready.length && <p className="py-4 text-center text-[var(--text-muted)]">{t("kb.noDocuments")}</p>}
                    </div>
                  )}
                  {invalidScope && <p role="alert" className="text-[var(--danger)]">{t("kb.invalidScope")}</p>}
                </div>
              )}

              {showExpiry && (
                <div className="space-y-2">
                  <span className="block font-semibold text-[var(--text)]">{t("kb.duration")}</span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(["forever", "7d", "30d", "custom"] as const).map(key => (
                      <Button
                        key={key}
                        type="button"
                        size="sm"
                        variant={period === key ? "default" : "outline"}
                        aria-pressed={period === key}
                        className="w-full"
                        onClick={() => setPeriod(key)}
                      >
                        {t("kb." + key)}
                      </Button>
                    ))}
                  </div>
                  {period === "custom" && (
                    <div className="space-y-1.5 pt-1">
                      <Input type="date" aria-label={t("kb.expires")} value={date} onChange={e => setDate(e.target.value)} className="h-9 bg-[var(--bg-panel)] text-xs" />
                      <p className={date && !shareExpiry(period, date) ? "text-[var(--danger)]" : "text-[var(--text-muted)]"}>
                        {t(date && !shareExpiry(period, date) ? "kb.invalidExpiry" : "kb.endOfDay")}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </fieldset>
          )}

          {error && (
            <p role="alert" className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-[var(--danger)]">
              {t("kb." + error)}
            </p>
          )}
        </DialogBody>

        {(creating || edit) && (
          <DialogFooter className="rounded-b-[var(--radius-card)] border-t border-[var(--border)] px-6 py-3.5">
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => creating ? onClose() : change()}>
              {t("kb.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              className="gap-1.5"
              variant={edit?.kind === "revokeShare" ? "destructive" : "default"}
              disabled={Boolean(blocked)}
              onClick={() => void submit()}
            >
              {creating && <Share2Icon size={13} aria-hidden="true" />}
              <span>{t(edit?.kind === "revokeShare" ? "kb.revokeShare" : "kb.save")}</span>
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
