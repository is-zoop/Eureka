"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { LabelTooltip } from "@/components/ui/tooltip";
import { notify } from "@/features/workspace/shared/notification-store";
import { DEFAULT_BROWSER_ID, type WebsiteAccount } from "@/features/automation/runtime/automation-accounts";
import {
  deleteBrowserPassword,
  listBrowserPasswords,
  revealBrowserPassword,
  saveBrowserPassword,
  type BrowserPasswordEntry,
} from "@/features/automation/runtime/browser-passwords";
import { SettingsCard, SettingsSection } from "../../../components/SettingsLayout";
import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select";

export interface BrowserPasswordVaultProps {
  owner: string;
  accounts: WebsiteAccount[];
  selectedEnvId: string;
  refreshToken: number;
}

const REVEAL_SECONDS = 15;

interface RevealedSecret {
  password: string;
  secondsLeft: number;
}

interface OriginGroup {
  key: string;
  domain: string;
  title: string;
  showDomain: boolean;
  hasMultipleHosts: boolean;
  entries: BrowserPasswordEntry[];
}

const MULTI_PART_SUFFIXES = new Set([
  "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
  "com.hk", "com.tw", "com.mo", "com.sg", "com.au", "com.br", "com.mx", "com.tr",
  "co.uk", "org.uk", "ac.uk", "co.jp", "ne.jp", "or.jp", "co.kr", "co.in", "co.nz",
]);

function displayOriginHost(origin: string): string {
  return origin.replace(/^https?:\/\//i, "");
}

function registrableDomain(origin: string): string {
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    const isIp = /^\d+(?:\.\d+){3}$/.test(host) || host.includes(":");
    if (isIp || !host.includes(".")) {
      return url.port ? `${host}:${url.port}` : host;
    }
    const parts = host.split(".").filter(Boolean);
    if (parts.length <= 2) return host;
    const lastTwo = parts.slice(-2).join(".");
    if (MULTI_PART_SUFFIXES.has(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join(".");
    }
    return lastTwo;
  } catch {
    return displayOriginHost(origin).toLowerCase();
  }
}

function siteInitial(siteName: string, domain: string): string {
  const source = (siteName || domain || "?").trim();
  return source.slice(0, 1).toUpperCase();
}

export function BrowserPasswordVault({
  owner,
  accounts,
  selectedEnvId,
  refreshToken,
}: BrowserPasswordVaultProps) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<BrowserPasswordEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [onlyCurrentEnv, setOnlyCurrentEnv] = useState(true);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  // Per-row temporary plaintext reveal state
  const [revealed, setRevealed] = useState<Record<string, RevealedSecret>>({});
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const timersRef = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());

  // Add / Edit modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<BrowserPasswordEntry | null>(null);
  const [formEnvId, setFormEnvId] = useState(selectedEnvId);
  const [formSite, setFormSite] = useState("");
  const [formOrigin, setFormOrigin] = useState("");
  const [formUsername, setFormUsername] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formShowPassword, setFormShowPassword] = useState(false);
  const [formNote, setFormNote] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  // Delete confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<BrowserPasswordEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  const accountNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const acc of accounts) {
      map.set(acc.id, acc.id === DEFAULT_BROWSER_ID ? t("browserSettings.default") : acc.name);
    }
    return map;
  }, [accounts, t]);

  const errorMessage = useCallback((cause: unknown) => {
    const code = cause instanceof Error ? cause.message : "vaultStorageFailed";
    if (cause instanceof Error && cause.name === "TimeoutError") return t("browserSettings.timeout");
    if (code === "desktopUpdateRequired") return t("browserPasswords.error.desktopUpdateRequired");
    if (code === "vaultInvalidOrigin") return t("browserPasswords.error.invalidOrigin");
    if (code === "vaultInvalidSite") return t("browserPasswords.error.invalidSite");
    if (code === "vaultInvalidUsername") return t("browserPasswords.error.invalidUsername");
    if (code === "vaultInvalidPassword") return t("browserPasswords.error.invalidPassword");
    if (code === "vaultInvalidNote") return t("browserPasswords.error.invalidNote");
    if (code === "vaultFull") return t("browserPasswords.error.vaultFull");
    if (code === "vaultNotFound") return t("browserPasswords.error.notFound");
    if (code === "vaultDuplicate") return t("browserPasswords.error.duplicate");
    if (code === "vaultCryptoFailed") return t("browserPasswords.error.cryptoFailed");
    if (code === "vaultBrowserBusy") return t("browserPasswords.error.browserBusy");
    if (code === "vaultForbidden") return t("browserPasswords.error.forbidden");
    return t("browserPasswords.error.storageFailed");
  }, [t]);

  const clearAllRevealed = useCallback(() => {
    for (const timer of timersRef.current.values()) clearInterval(timer);
    timersRef.current.clear();
    setRevealed({});
  }, []);

  const hidePassword = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearInterval(timer);
      timersRef.current.delete(id);
    }
    setRevealed((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearInterval(timer);
      timers.clear();
    };
  }, []);

  const loadEntries = useCallback(async (skipVerify = false) => {
    setLoading(true);
    setLoadError("");
    try {
      const list = await listBrowserPasswords(owner, skipVerify);
      setEntries(list);
    } catch (cause) {
      setEntries([]);
      setLoadError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [owner, errorMessage]);

  useEffect(() => {
    clearAllRevealed();
    void loadEntries(true);
  }, [owner, refreshToken, loadEntries, clearAllRevealed]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((item) => {
      if (onlyCurrentEnv && item.envId !== selectedEnvId) return false;
      if (!q) return true;
      return (
        item.siteName.toLowerCase().includes(q)
        || item.origin.toLowerCase().includes(q)
        || item.username.toLowerCase().includes(q)
        || item.note.toLowerCase().includes(q)
      );
    });
  }, [entries, onlyCurrentEnv, selectedEnvId, search]);

  const originGroups = useMemo<OriginGroup[]>(() => {
    const map = new Map<string, BrowserPasswordEntry[]>();
    for (const entry of filteredEntries) {
      const key = registrableDomain(entry.origin);
      const bucket = map.get(key);
      if (bucket) bucket.push(entry);
      else map.set(key, [entry]);
    }
    const groups: OriginGroup[] = [];
    for (const [domain, list] of map.entries()) {
      const hosts = new Set(list.map((item) => displayOriginHost(item.origin).toLowerCase()));
      const custom = list.find((item) => {
        const name = item.siteName.trim().toLowerCase();
        const host = displayOriginHost(item.origin).toLowerCase();
        return name && name !== host && name !== domain;
      })?.siteName.trim();
      const title = custom || domain;
      groups.push({
        key: domain,
        domain,
        title,
        showDomain: Boolean(custom && custom.toLowerCase() !== domain),
        hasMultipleHosts: hosts.size > 1,
        entries: list,
      });
    }
    return groups;
  }, [filteredEntries]);

  function toggleGroup(key: string) {
    setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function handleToggleReveal(entry: BrowserPasswordEntry) {
    if (entry.id in revealed) {
      hidePassword(entry.id);
      return;
    }
    setRevealingId(entry.id);
    try {
      const password = await revealBrowserPassword(owner, entry.id);
      const existing = timersRef.current.get(entry.id);
      if (existing) clearInterval(existing);
      setRevealed((prev) => ({ ...prev, [entry.id]: { password, secondsLeft: REVEAL_SECONDS } }));
      const timer = setInterval(() => {
        setRevealed((prev) => {
          const current = prev[entry.id];
          if (!current || current.secondsLeft <= 1) {
            const activeTimer = timersRef.current.get(entry.id);
            if (activeTimer) {
              clearInterval(activeTimer);
              timersRef.current.delete(entry.id);
            }
            if (!current) return prev;
            const next = { ...prev };
            delete next[entry.id];
            return next;
          }
          return { ...prev, [entry.id]: { ...current, secondsLeft: current.secondsLeft - 1 } };
        });
      }, 1000);
      timersRef.current.set(entry.id, timer);
    } catch (cause) {
      notify({ type: "error", message: errorMessage(cause) });
    } finally {
      setRevealingId(null);
    }
  }

  async function handleCopyUsername(username: string) {
    try {
      await navigator.clipboard.writeText(username);
      notify({ type: "success", message: t("browserPasswords.copiedUsername") });
    } catch {
      notify({ type: "error", message: t("browserPasswords.copyFailed") });
    }
  }

  function openCreateModal() {
    const activeEnv = accounts.find((acc) => acc.id === selectedEnvId) ?? accounts[0];
    setEditingEntry(null);
    setFormEnvId(activeEnv?.id ?? DEFAULT_BROWSER_ID);
    setFormSite(activeEnv && activeEnv.id !== DEFAULT_BROWSER_ID ? activeEnv.name : "");
    setFormOrigin(activeEnv && activeEnv.id !== DEFAULT_BROWSER_ID ? activeEnv.origin : "");
    setFormUsername("");
    setFormPassword("");
    setFormShowPassword(false);
    setFormNote("");
    setFormError("");
    setEditorOpen(true);
  }

  function openEditModal(entry: BrowserPasswordEntry) {
    setEditingEntry(entry);
    setFormEnvId(entry.envId);
    setFormSite(entry.siteName);
    setFormOrigin(entry.origin);
    setFormUsername(entry.username);
    setFormPassword("");
    setFormShowPassword(false);
    setFormNote(entry.note);
    setFormError("");
    setEditorOpen(true);
  }

  async function handleSave() {
    setFormError("");
    const siteName = formSite.trim();
    const rawOrigin = formOrigin.trim();
    const username = formUsername.trim();
    const note = formNote.trim();
    if (!siteName) {
      setFormError(t("browserPasswords.error.invalidSite"));
      return;
    }
    let normalizedOrigin: string;
    try {
      const parsed = new URL(rawOrigin);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || !parsed.hostname) {
        throw new Error();
      }
      normalizedOrigin = parsed.origin;
    } catch {
      setFormError(t("browserPasswords.error.invalidOrigin"));
      return;
    }
    if (!username) {
      setFormError(t("browserPasswords.error.invalidUsername"));
      return;
    }
    if (!editingEntry && !formPassword) {
      setFormError(t("browserPasswords.error.invalidPassword"));
      return;
    }

    setSaving(true);
    try {
      const res = await saveBrowserPassword(
        owner,
        {
          envId: formEnvId,
          siteName,
          origin: normalizedOrigin,
          username,
          ...(formPassword ? { password: formPassword } : {}),
          note,
        },
        editingEntry?.id,
      );
      setEntries(res.entries);
      if (editingEntry) hidePassword(editingEntry.id);
      setExpandedGroups((prev) => ({ ...prev, [registrableDomain(normalizedOrigin)]: true }));
      setEditorOpen(false);
      setFormPassword("");
      notify({
        type: "success",
        message: editingEntry ? t("browserPasswords.updated") : t("browserPasswords.created"),
      });
    } catch (cause) {
      setFormError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const next = await deleteBrowserPassword(owner, deleteTarget.id);
      hidePassword(deleteTarget.id);
      setEntries(next);
      setDeleteTarget(null);
      notify({ type: "success", message: t("browserPasswords.deleted") });
    } catch (cause) {
      notify({ type: "error", message: errorMessage(cause) });
    } finally {
      setDeleting(false);
    }
  }

  const envOptions = accounts.map((acc) => ({
    value: acc.id,
    label: accountNameById.get(acc.id) ?? acc.name,
  }));
  const isSearching = search.trim().length > 0;
  const editingBrowserEntry = editingEntry?.source === "browser";

  return (
    <>
      <SettingsSection
        title={t("browserPasswords.title")}
        description={t("browserPasswords.description")}
        meta={filteredEntries.length}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex items-center">
              <SearchIcon
                size={14}
                strokeWidth={1.75}
                className="pointer-events-none absolute left-2.5 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <Input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t("browserPasswords.searchPlaceholder")}
                className="h-8 w-[190px] pl-8 text-xs"
                aria-label={t("browserPasswords.searchPlaceholder")}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setOnlyCurrentEnv((prev) => !prev)}
            >
              {onlyCurrentEnv ? t("browserPasswords.scopeCurrent") : t("browserPasswords.scopeAll")}
            </Button>
            <Button
              type="button"
              size="sm"
              className="gap-1.5"
              disabled={Boolean(loadError)}
              onClick={openCreateModal}
            >
              <PlusIcon size={13} strokeWidth={1.75} aria-hidden="true" />
              {t("browserPasswords.add")}
            </Button>
          </div>
        }
      >
        <SettingsCard>
          {loading ? (
            <p role="status" className="px-4 py-5 text-sm text-[var(--text-muted)]">
              {t("browserPasswords.loading")}
            </p>
          ) : loadError ? (
            <p role="alert" className="px-4 py-5 text-sm text-[var(--danger,#b42318)]">
              {loadError}
            </p>
          ) : originGroups.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">
              {isSearching ? t("browserPasswords.noMatches") : t("browserPasswords.empty")}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {originGroups.map((group) => {
                const expanded = isSearching || Boolean(expandedGroups[group.key]);
                return (
                  <div key={group.key}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => toggleGroup(group.key)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-4 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]/45"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div
                          className="flex size-7 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text)]"
                          aria-hidden="true"
                        >
                          {siteInitial(group.title, group.domain)}
                        </div>
                        <div className="flex min-w-0 flex-1 items-baseline gap-2">
                          <span className="truncate text-sm font-medium text-[var(--text)]">
                            {group.title}
                          </span>
                          {group.showDomain && (
                            <span className="truncate font-mono text-xs text-[var(--text-muted)]">
                              {group.domain}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-xs text-[var(--text-muted)]">
                        {group.entries.length > 1 ? (
                          <span className="rounded-full bg-[var(--bg-hover)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                            {t("browserPasswords.accountCount", { count: group.entries.length })}
                          </span>
                        ) : (
                          <span className="max-w-[200px] truncate font-mono text-xs text-[var(--text-muted)]">
                            {group.entries[0].username}
                          </span>
                        )}
                        {expanded ? (
                          <ChevronDownIcon size={15} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <ChevronRightIcon size={15} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </div>
                    </button>

                    {expanded && (
                      <div className="divide-y divide-[var(--border)]/60 border-t border-[var(--border)]/60 bg-[var(--sidebar-bg)]/45">
                        {group.entries.map((entry) => {
                          const secret = revealed[entry.id];
                          const isRevealing = revealingId === entry.id;
                          const envLabel = accountNameById.get(entry.envId) ?? t("browserSettings.default");
                          return (
                            <div
                              key={entry.id}
                              className="flex flex-col gap-2 py-2.5 pr-4 pl-14 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <LabelTooltip content={entry.username}>
                                    <span className="truncate font-mono text-xs text-[var(--text)]">
                                      {entry.username}
                                    </span>
                                  </LabelTooltip>
                                  <LabelTooltip content={t("browserPasswords.copyUsername")}>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      className="size-6 shrink-0"
                                      aria-label={t("browserPasswords.copyUsername")}
                                      onClick={() => void handleCopyUsername(entry.username)}
                                    >
                                      <CopyIcon size={12} strokeWidth={1.75} aria-hidden="true" />
                                    </Button>
                                  </LabelTooltip>
                                  {group.hasMultipleHosts && (
                                    <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                      {displayOriginHost(entry.origin)}
                                    </span>
                                  )}
                                  {!onlyCurrentEnv && (
                                    <span className="shrink-0 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                                      {envLabel}
                                    </span>
                                  )}
                                </div>
                                {entry.note && (
                                  <p className="mt-0.5 mb-0 truncate text-[11px] text-[var(--text-muted)]">
                                    {t("browserPasswords.notePrefix")}
                                    {entry.note}
                                  </p>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                <span
                                  onCopy={(event) => event.preventDefault()}
                                  className={
                                    secret
                                      ? "mr-1 max-w-[180px] truncate select-none font-mono text-xs text-[var(--text)]"
                                      : "mr-1 select-none font-mono text-xs tracking-[0.12em] text-[var(--text-muted)]"
                                  }
                                >
                                  {secret ? secret.password : "••••••••"}
                                </span>
                                {secret && (
                                  <span className="mr-1 shrink-0 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-muted)]">
                                    {t("browserPasswords.autoHideCountdown", { seconds: secret.secondsLeft })}
                                  </span>
                                )}
                                <LabelTooltip content={secret ? t("browserPasswords.hidePassword") : t("browserPasswords.revealPassword")}>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="size-7"
                                    disabled={isRevealing}
                                    aria-label={secret ? t("browserPasswords.hidePassword") : t("browserPasswords.revealPassword")}
                                    onClick={() => void handleToggleReveal(entry)}
                                  >
                                    {secret ? (
                                      <EyeOffIcon size={13} strokeWidth={1.75} aria-hidden="true" />
                                    ) : (
                                      <EyeIcon size={13} strokeWidth={1.75} aria-hidden="true" />
                                    )}
                                  </Button>
                                </LabelTooltip>
                                <LabelTooltip content={t("browserPasswords.edit")}>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="size-7"
                                    aria-label={t("browserPasswords.edit")}
                                    onClick={() => openEditModal(entry)}
                                  >
                                    <PencilIcon size={13} strokeWidth={1.75} aria-hidden="true" />
                                  </Button>
                                </LabelTooltip>
                                <LabelTooltip content={t("browserPasswords.delete")}>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="size-7 text-[var(--danger)] hover:text-[var(--danger)]"
                                    aria-label={t("browserPasswords.delete")}
                                    onClick={() => setDeleteTarget(entry)}
                                  >
                                    <Trash2Icon size={13} strokeWidth={1.75} aria-hidden="true" />
                                  </Button>
                                </LabelTooltip>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* Create / Edit Modal */}
      <Dialog
        open={editorOpen}
        onOpenChange={(open) => {
          if (!saving) {
            setEditorOpen(open);
            if (!open) setFormPassword("");
          }
        }}
      >
        <DialogContent className="w-[min(480px,calc(100vw-32px))]">
          <DialogHeader>
            <DialogTitle>
              {editingEntry ? t("browserPasswords.editTitle") : t("browserPasswords.addTitle")}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <form
              id="browser-password-form"
              onSubmit={(event) => {
                event.preventDefault();
                void handleSave();
              }}
              className="flex flex-col gap-4"
            >
              {formError && (
                <p role="alert" className="m-0 text-sm text-[var(--danger,#b42318)]">
                  {formError}
                </p>
              )}

              <div className="flex flex-col gap-1.5">
                <label htmlFor="vault-env" className="text-[13px] font-medium">
                  {t("browserPasswords.fieldEnv")}
                </label>
                <Select
                  items={envOptions}
                  value={formEnvId}
                  disabled={saving || editingBrowserEntry}
                  onValueChange={(value) => {
                    if (value) setFormEnvId(value);
                  }}
                >
                  <SelectTrigger id="vault-env" className="h-9 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {envOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="vault-site" className="text-[13px] font-medium">
                  {t("browserPasswords.fieldSite")}
                </label>
                <Input
                  id="vault-site"
                  value={formSite}
                  maxLength={80}
                  required
                  disabled={saving}
                  autoComplete="off"
                  placeholder={t("browserPasswords.fieldSitePlaceholder")}
                  onChange={(event) => setFormSite(event.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="vault-origin" className="text-[13px] font-medium">
                  {t("browserPasswords.fieldOrigin")}
                </label>
                <Input
                  id="vault-origin"
                  type="url"
                  value={formOrigin}
                  maxLength={512}
                  required
                  disabled={saving}
                  autoComplete="off"
                  placeholder="https://example.com"
                  onChange={(event) => setFormOrigin(event.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="vault-username" className="text-[13px] font-medium">
                  {t("browserPasswords.fieldUsername")}
                </label>
                <Input
                  id="vault-username"
                  value={formUsername}
                  maxLength={256}
                  required
                  disabled={saving}
                  autoComplete="off"
                  placeholder={t("browserPasswords.fieldUsernamePlaceholder")}
                  onChange={(event) => setFormUsername(event.target.value)}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="vault-password" className="text-[13px] font-medium">
                  {t("browserPasswords.fieldPassword")}
                </label>
                <div className="relative flex items-center">
                  <Input
                    id="vault-password"
                    type={formShowPassword ? "text" : "password"}
                    value={formPassword}
                    maxLength={4096}
                    required={!editingEntry}
                    disabled={saving}
                    autoComplete="new-password"
                    className="pr-9"
                    placeholder={
                      editingEntry
                        ? t("browserPasswords.fieldPasswordKeepPlaceholder")
                        : t("browserPasswords.fieldPasswordPlaceholder")
                    }
                    onChange={(event) => setFormPassword(event.target.value)}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute right-1 size-7"
                    aria-label={formShowPassword ? t("browserPasswords.hidePassword") : t("browserPasswords.revealPassword")}
                    onClick={() => setFormShowPassword((prev) => !prev)}
                  >
                    {formShowPassword ? (
                      <EyeOffIcon size={14} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <EyeIcon size={14} strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </Button>
                </div>
              </div>

              {!editingBrowserEntry && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="vault-note" className="text-[13px] font-medium">
                    {t("browserPasswords.fieldNote")}
                  </label>
                  <Input
                    id="vault-note"
                    value={formNote}
                    maxLength={240}
                    disabled={saving}
                    autoComplete="off"
                    placeholder={t("browserPasswords.fieldNotePlaceholder")}
                    onChange={(event) => setFormNote(event.target.value)}
                  />
                </div>
              )}
            </form>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setEditorOpen(false);
                setFormPassword("");
              }}
            >
              {t("browserSettings.cancel")}
            </Button>
            <Button type="submit" form="browser-password-form" disabled={saving}>
              {saving ? t("browserPasswords.saving") : t("browserSettings.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Modal */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <DialogContent className="w-[min(440px,calc(100vw-32px))]">
          <DialogHeader>
            <DialogTitle>{t("browserPasswords.deleteTitle")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-2">
            {deleteTarget && (
              <>
                <p className="m-0 text-sm leading-6">
                  {t("browserPasswords.confirmDelete", {
                    site: deleteTarget.siteName,
                    username: deleteTarget.username,
                  })}
                </p>
                <p className="m-0 text-xs text-[var(--text-muted)]">
                  {t("browserPasswords.confirmDeleteHint")}
                </p>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              {t("browserSettings.cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? t("browserPasswords.deleting") : t("browserPasswords.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
