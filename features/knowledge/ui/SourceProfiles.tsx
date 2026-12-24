"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  Unlink2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { cn } from "@/lib/utils";
import { haze } from "../client/haze";
import { profileChange, profilesPath, providers, sourceError, type Bindings, type Profile, type Provider } from "../client/sources";
import { PillBadge, RefreshButton } from "./KnowledgeBadges";
import { ProviderIcon } from "./KnowledgeIcons";

export const selectStyle = "min-w-0 max-w-full rounded-md border border-[var(--border)] bg-[var(--bg-panel)] p-2 text-sm";

export function useProfiles(account: string) {
  const [revision, reload] = useState(0);
  const [profiles, setProfiles] = useState<Profile[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    haze<Profile[]>(profilesPath, account, { signal }).then(({ data }) => {
      if (!signal.aborted) setProfiles(data);
    }).catch(cause => { if (!signal.aborted) setError(sourceError(cause)); });
    return () => controller.abort();
  }, [account, revision]);
  return { profiles, error, refresh() { setProfiles(undefined); setError(""); reload(n => n + 1); } };
}

type Mode = "editProfile" | "removeProfile" | "revoke";

export function SourceProfiles({ account, onClose, onChanged }: {
  account: string; onClose: () => void; onChanged: () => void;
}) {
  const { t } = useI18n();
  const list = useProfiles(account);
  const [mode, setMode] = useState<Mode>();
  const [provider, setProvider] = useState<Provider>("dingtalk");
  const [name, setName] = useState("");
  const [appId, setAppId] = useState("");
  const [secret, setSecret] = useState("");
  const [bindings, setBindings] = useState<Bindings>();
  const [adopt, setAdopt] = useState<number[]>([]);
  const [expandedBases, setExpandedBases] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const isDangerMode = mode === "removeProfile" || mode === "revoke";
  const editing = !mode || mode === "editProfile";

  function resetForm() {
    setMode(undefined);
    setBindings(undefined);
    setAdopt([]);
    setExpandedBases({});
    setProvider("dingtalk");
    setName("");
    setAppId("");
    setSecret("");
    setError("");
  }

  async function inspect(action: Mode, profile: Profile, conflict = false) {
    if (busy) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const { data } = await haze<Bindings>(profilesPath + "/" + profile.id + "/bindings", account, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setBindings(data);
      setProvider(data.profile.provider);
      setName(data.profile.name);
      setAppId(data.profile.app_id ?? "");
      setSecret("");
      setAdopt([]);
      setExpandedBases({});
      setMode(action);
      if (conflict) setError("conflictReview");
    } catch (cause) {
      if (!controller.signal.aborted) setError(sourceError(cause));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmedName = name.trim() || t("kb.provider_" + provider);
    const trimmedSecret = secret.trim();
    const trimmedAppId = appId.trim();
    if (!bindings && (!trimmedSecret || (provider === "feishu" && !trimmedAppId))) {
      setError("invalid");
      return;
    }
    const controller = request.current = new AbortController();
    setBusy(true);
    setError("");
    try {
      const path = bindings
        ? profilesPath + "/" + bindings.profile.id + (mode === "revoke" ? "/revoke" : "")
        : profilesPath;
      const payload = bindings
        ? {
            ...profileChange(bindings),
            ...(mode === "editProfile" ? {
              name: trimmedName,
              ...(trimmedSecret ? { replacement: trimmedSecret } : {}),
              adopt,
            } : {}),
          }
        : {
            provider,
            name: trimmedName,
            secret: trimmedSecret,
            ...(provider === "feishu" ? { app_id: trimmedAppId } : {}),
          };
      const method = mode === "removeProfile" ? "DELETE" : mode === "editProfile" ? "PATCH" : "POST";
      await haze(path, account, { method, body: JSON.stringify(payload), signal: controller.signal });
      if (controller.signal.aborted) return;
      resetForm();
      list.refresh();
      onChanged();
    } catch (cause) {
      if (controller.signal.aborted) return;
      const code = sourceError(cause);
      if (bindings && mode && ["conflict", "sourceConflict"].includes(code)) {
        await inspect(mode, bindings.profile, true);
      } else {
        setError(code);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const linkedItems = bindings ? bindings.items.filter(item => item.linked) : [];
  const legacyItems = bindings ? bindings.items.filter(item => !item.linked) : [];
  const baseGroups = (() => {
    const map = new Map<string, { key: string; base: string; docCount: number; docs: string[] }>();
    for (const link of linkedItems) {
      const key = link.base;
      let group = map.get(key);
      if (!group) {
        group = { key, base: link.base, docCount: 0, docs: [] };
        map.set(key, group);
      }
      group.docCount += link.documents;
      if (link.title) group.docs.push(link.title);
    }
    return Array.from(map.values());
  })();

  const providerHelp = [
    { name: t("kb.providerDingtalk"), help: t("kb.dingHelp"), portal: "https://mcp.dingtalk.com/", docs: "https://help.aliyun.com/zh/lingma/mcp" },
    { name: t("kb.providerFeishu"), help: t("kb.feishuHelp"), portal: "https://open.feishu.cn/app", docs: "https://open.feishu.cn/document/server-docs/docs/wiki-v2/wiki-overview" },
    { name: t("kb.providerNotion"), help: t("kb.notionHelp"), portal: "https://app.notion.com/developers/connections", docs: "https://developers.notion.com/guides/notion-api/quick-start" },
  ];

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-0 overflow-hidden">
        <DialogHeader className="shrink-0 border-b border-[var(--border)] px-6 py-4 pr-10">
          <div className="flex items-center gap-1.5">
            <DialogTitle className="text-base font-bold text-[var(--text)]">{t("kb.addExternalSource")}</DialogTitle>
            <Popover>
              <PopoverTrigger
                render={
                  <Button type="button" variant="ghost" size="icon" className="size-7 text-[var(--text-muted)]" aria-label={t("kb.sourceHelp")}>
                    <CircleHelpIcon size={15} aria-hidden="true" />
                  </Button>
                }
              />
              <PopoverContent side="bottom" align="start" className="w-96 space-y-3 text-xs leading-relaxed text-[var(--text-muted)]">
                {providerHelp.map(item => (
                  <div key={item.name} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-x-3">
                      <span className="font-semibold text-[var(--text)]">{item.name}</span>
                      <a href={item.portal} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline">
                        {t("kb.sourcePortal")}<ExternalLinkIcon size={11} aria-hidden="true" />
                      </a>
                      <a href={item.docs} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline">
                        {t("kb.sourceDocs")}<ExternalLinkIcon size={11} aria-hidden="true" />
                      </a>
                    </div>
                    <p>{item.help}</p>
                  </div>
                ))}
              </PopoverContent>
            </Popover>
          </div>
        </DialogHeader>

        <DialogBody className="space-y-5 px-6 py-5 text-xs">
          {/* Top Form Card (Add / Edit / Revoke / Delete) */}
          <form
            onSubmit={submit}
            className={cn(
              "space-y-3.5 rounded-xl border p-4 transition-colors",
              isDangerMode
                ? "border-rose-500/30 bg-rose-500/5"
                : "border-[var(--border)] bg-[var(--bg-subtle)]",
            )}
          >
            {bindings && mode && (
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
                <div className="flex min-w-0 items-center gap-2">
                  {isDangerMode ? (
                    <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-[var(--danger)]">
                      <AlertTriangleIcon size={14} aria-hidden="true" />
                    </span>
                  ) : (
                    <ProviderIcon provider={bindings.profile.provider} />
                  )}
                  <p className="truncate text-sm font-semibold text-[var(--text)]">
                    {t("kb." + mode)} · {bindings.profile.name}
                  </p>
                </div>
                <PillBadge>{t("kb.provider_" + bindings.profile.provider)}</PillBadge>
              </div>
            )}

            {editing && (
              <fieldset className="min-w-0 space-y-3.5" disabled={busy}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[var(--text)]">{t("kb.platform")}</label>
                    <Select
                      disabled={Boolean(bindings) || busy}
                      value={provider}
                      onValueChange={value => {
                        if (!value) return;
                        setProvider(value as Provider);
                        setSecret("");
                        setAppId("");
                        setError("");
                      }}
                    >
                      <SelectTrigger className="h-9 bg-[var(--bg-panel)] text-xs">
                        <SelectValue>{t("kb.provider_" + provider)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {providers.map(p => (
                          <SelectItem key={p} value={p}>{t("kb.provider_" + p)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="kb-profile-name" className="block text-xs font-semibold text-[var(--text)]">{t("kb.profileName")}</label>
                    <Input
                      id="kb-profile-name"
                      value={name}
                      maxLength={200}
                      placeholder={t("kb.profileNamePlaceholder")}
                      onChange={event => setName(event.target.value)}
                      className="h-9 bg-[var(--bg-panel)] text-xs"
                    />
                  </div>
                </div>

                {provider === "feishu" && (
                  <div className="space-y-1.5">
                    <label htmlFor="kb-profile-appid" className="block text-xs font-semibold text-[var(--text)]">App ID</label>
                    <Input
                      id="kb-profile-appid"
                      readOnly={Boolean(bindings)}
                      required
                      value={appId}
                      maxLength={100}
                      placeholder="cli_xxxxxxxxxx"
                      onChange={event => { setAppId(event.target.value); setError(""); }}
                      className="h-9 bg-[var(--bg-panel)] font-mono text-xs"
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label htmlFor="kb-profile-secret" className="block text-xs font-semibold text-[var(--text)]">
                    {t("kb.secret_" + provider)}
                  </label>
                  <Input
                    id="kb-profile-secret"
                    type={!bindings && provider === "dingtalk" ? "url" : "password"}
                    autoComplete="new-password"
                    required={!bindings}
                    value={secret}
                    maxLength={8192}
                    placeholder={bindings ? t("kb.keepSecret") : t("kb.secretPlaceholder_" + provider)}
                    onChange={event => { setSecret(event.target.value); setError(""); }}
                    className="h-9 bg-[var(--bg-panel)] font-mono text-xs"
                  />
                </div>
              </fieldset>
            )}

            {bindings && mode && (
              <div className="space-y-3">
                {(mode === "revoke" || mode === "removeProfile") && (
                  <p className="leading-relaxed text-[var(--text-muted)]">
                    {t(mode === "revoke" ? "kb.revokeWarning" : "kb.removeWarning")}
                  </p>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text)]">{t("kb.linkedTasks", { count: linkedItems.length })}</span>
                  </div>
                  {!baseGroups.length ? (
                    <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg-panel)] px-3.5 py-3 text-center text-[var(--text-muted)]">
                      {t("kb.sourceNoLinkedDocs")}
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                      {baseGroups.map(group => {
                        const isOpen = Boolean(expandedBases[group.key]);
                        return (
                          <div key={group.key}>
                            <button
                              type="button"
                              disabled={!group.docs.length}
                              onClick={() => setExpandedBases(prev => ({ ...prev, [group.key]: !prev[group.key] }))}
                              className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-default"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <FolderIcon size={14} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                <span className="truncate font-medium text-[var(--text)]">{group.base}</span>
                              </span>
                              <span className="flex shrink-0 items-center gap-2">
                                <PillBadge>{t("kb.docCount", { count: group.docCount })}</PillBadge>
                                {group.docs.length > 0 && (
                                  <ChevronDownIcon size={14} className={cn("text-[var(--text-muted)] transition-transform", isOpen && "rotate-180")} aria-hidden="true" />
                                )}
                              </span>
                            </button>
                            {isOpen && (
                              <ul className="max-h-36 space-y-1.5 overflow-y-auto border-t border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-2.5">
                                {group.docs.map((title, idx) => (
                                  <li key={`${group.key}-${idx}`} className="flex items-center gap-2 text-[var(--text)]">
                                    <FileTextIcon size={13} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
                                    <span className="truncate">{title}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {legacyItems.length > 0 && mode === "editProfile" && (
                  <div className="space-y-1.5">
                    <p className="text-[var(--text-muted)]">{t("kb.adopt")}</p>
                    <ul className="max-h-32 divide-y divide-[var(--border)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] px-3">
                      {legacyItems.map(link => (
                        <li key={link.id} className="py-2">
                          <label className="flex cursor-pointer items-center gap-2">
                            <Checkbox
                              disabled={busy}
                              checked={adopt.includes(link.id)}
                              onCheckedChange={checkedState => setAdopt(prev => checkedState ? [...prev, link.id] : prev.filter(id => id !== link.id))}
                            />
                            <span className="min-w-0 truncate text-[var(--text)]">{link.base} · {link.title || link.name}</span>
                            <PillBadge className="ml-auto shrink-0">{t("kb.docCount", { count: link.documents })}</PillBadge>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {error && <p role="alert" className="text-xs text-[var(--danger)]">{t("kb." + error)}</p>}

            <div className="flex justify-end gap-2 pt-1">
              {bindings && (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={resetForm}>
                  {t("kb.cancel")}
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                variant={isDangerMode ? "destructive" : "default"}
                className="gap-1.5"
                disabled={busy || (!bindings && (!secret.trim() || (provider === "feishu" && !appId.trim())))}
              >
                {!bindings && <PlusIcon size={14} aria-hidden="true" />}
                <span>{busy ? t("kb.loading") : mode === "revoke" ? t("kb.revoke") : mode === "removeProfile" ? t("kb.deleteDocument") : t("kb.save")}</span>
              </Button>
            </div>
          </form>

          {/* Saved Profiles List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--text)]">{t("kb.mcpSavedList")}</span>
              <PillBadge className="tabular-nums">{list.profiles?.length ?? 0}</PillBadge>
            </div>

            {list.error ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] px-3.5 py-3">
                <span role="alert" className="text-[var(--text-muted)]">{t("kb." + list.error)}</span>
                <RefreshButton size="sm" variant="outline" onClick={list.refresh} label={t("kb.retry")} />
              </div>
            ) : !list.profiles ? (
              <p className="py-6 text-center text-[var(--text-muted)]">{t("kb.loading")}</p>
            ) : !list.profiles.length ? (
              <p className="rounded-xl border border-dashed border-[var(--border)] py-6 text-center text-[var(--text-muted)]">
                {t("kb.noProfiles")}
              </p>
            ) : (
              <ul className="space-y-2">
                {list.profiles.map(item => {
                  const isSelected = bindings?.profile.id === item.id;
                  return (
                    <li
                      key={item.id}
                      className={cn(
                        "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors",
                        isSelected
                          ? isDangerMode
                            ? "border-rose-500/35 bg-rose-500/5"
                            : "border-[var(--input-focus-border)] bg-[var(--bg-hover)]"
                          : "border-[var(--border)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <ProviderIcon provider={item.provider} />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <p className="truncate font-semibold text-[var(--text)]">{item.name}</p>
                            <PillBadge>{t("kb.provider_" + item.provider)}</PillBadge>
                          </div>
                          <p className="flex items-center gap-1 truncate text-[var(--text-muted)]">
                            <LockIcon size={11} className="shrink-0" aria-hidden="true" />
                            <span className="truncate font-mono">
                              {item.app_id ? `${item.app_id} · ` : ""}{t("kb.sourceProtected")}
                            </span>
                          </p>
                        </div>
                      </div>
                      <ButtonGroup className="shrink-0">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                className="h-8 w-8"
                                disabled={busy || Boolean(bindings)}
                                aria-label={`${t("kb.editProfile")} ${item.name}`}
                                onClick={() => void inspect("editProfile", item)}
                              >
                                <PencilIcon size={13} aria-hidden="true" />
                              </Button>
                            }
                          />
                          <TooltipContent>{t("kb.editDocument")}</TooltipContent>
                        </Tooltip>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 gap-1.5 px-2.5 text-xs"
                          disabled={busy || Boolean(bindings)}
                          onClick={() => void inspect("revoke", item)}
                        >
                          <Unlink2Icon size={13} aria-hidden="true" />
                          <span>{t("kb.revoke")}</span>
                        </Button>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon"
                                variant="outline"
                                className="h-8 w-8 text-[var(--danger)] hover:bg-[var(--danger-hover)] hover:text-[var(--danger)]"
                                disabled={busy || Boolean(bindings)}
                                aria-label={`${t("kb.removeProfile")} ${item.name}`}
                                onClick={() => void inspect("removeProfile", item)}
                              >
                                <Trash2Icon size={13} aria-hidden="true" />
                              </Button>
                            }
                          />
                          <TooltipContent>{t("kb.deleteDocument")}</TooltipContent>
                        </Tooltip>
                      </ButtonGroup>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
