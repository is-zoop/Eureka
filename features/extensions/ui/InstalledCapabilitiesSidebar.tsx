"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, CpuIcon, FolderIcon, FolderOpenIcon, GlobeIcon, LayersIcon, LibraryIcon, PlugIcon, SearchIcon, XIcon } from "lucide-react";
import type { KnowledgeCatalogState } from "@/features/knowledge/client/use-knowledge-catalog";
import type { KnowledgeMarketState } from "@/features/knowledge/client/use-knowledge-market";
import { useI18n } from "@/hooks/useI18n";
import { AutomationAppIcon } from "@/features/automation/ui/AutomationAppIcon";
import type { LocalAutomationPlugins } from "@/features/extensions/client/use-local-automation-plugins";
import type { InstalledCapabilitiesDirectory } from "@/features/extensions/client/use-installed-capabilities";
import { extensionGroupLabels, getInstalledExtensionGroup, type ExtensionGroup, type InstalledCapability } from "@/features/extensions/shared/installed-capabilities";
import { getFileName } from "@/features/files/shared/file-paths";
import { Skeleton } from "../../../components/ui/skeleton";
import { LabelTooltip } from "../../workspace/ui/LabelTooltip";
import { OrganizationCapabilityIcon } from "./OrganizationCapabilityIcon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import styles from "./InstalledCapabilitiesSidebar.module.css";

export type ExtensionSection = "skills" | "plugins" | "mcp";

export function InstalledCapabilitiesSidebar({ cwd, directory, selectedKey, onSelect, source, section, guest = false, onSourceChange, onSectionChange, browsing = true, scope, onScopeChange, automationPlugins, knowledgeOpen, onKnowledge, subscriptions, libraries }: {
  subscriptions?: KnowledgeMarketState;
  libraries?: KnowledgeCatalogState;
  knowledgeOpen?: boolean;
  onKnowledge?: () => void;
  cwd: string; directory: Pick<InstalledCapabilitiesDirectory, "items" | "loading" | "failed">;
  selectedKey?: string; onSelect: (item: InstalledCapability) => void;
  source: ExtensionGroup; section: ExtensionSection; guest?: boolean; browsing?: boolean;
  onSourceChange: (source: ExtensionGroup) => void; onSectionChange: (section: ExtensionSection) => void;
  scope: "global" | "project"; onScopeChange: (scope: "global" | "project") => void;
  automationPlugins?: LocalAutomationPlugins;
}) {
  const { t } = useI18n();
  const { items, loading, failed } = directory;
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<{ owned?: boolean; shared?: boolean }>({});
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  useEffect(() => { if (searchOpen) searchRef.current?.focus(); }, [searchOpen, expanded]);
  const closeSearch = () => { setSearchOpen(false); setQuery(""); };
  const originLabel = (item: InstalledCapability) => t(item.origin === "organization" ? "extensions.installedSourceOrganization" : item.origin === "market" ? "extensions.installedSourceMarket" : "extensions.installedSourceLocal");
  const scopeLabel = (item: InstalledCapability) => t(item.scope === "project" ? "extensions.project" : item.scope === "global" ? "extensions.global" : "extensions.installedSourcePath");
  const categories = [
    { section: "plugins", kind: "Plugin", Icon: PlugIcon, label: t("extensions.plugins") },
    { section: "skills", kind: "Skill", Icon: LayersIcon, label: t("extensions.skills") },
    { section: "mcp", kind: "MCP", Icon: CpuIcon, label: t("extensions.mcp") },
  ] as const;
  const current = categories.find(category => category.section === section)!;
  const candidates = automationPlugins ? [...items, ...automationPlugins.items] : items;
  const visible = candidates.filter(item => getInstalledExtensionGroup(item) === source && item.scope === scope && item.kind === current.kind && `${item.name} ${originLabel(item)} ${scopeLabel(item)}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  if (automationPlugins) visible.sort((first, second) => first.name.localeCompare(second.name));
  const subscribed = subscriptions?.items.filter(item => item.subscribed) ?? [];
  const matching = subscribed.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()));
  const ownedLibraries = libraries ? (libraries.ownedItems ?? (libraries.group === "owned" ? libraries.items : [])) : [];
  const sharedLibraries = libraries ? (libraries.sharedItems ?? (libraries.group === "shared" ? libraries.items : [])) : [];
  const filterLibrary = (item: { name: string; description: string | null; owner_name: string }) =>
    `${item.name} ${item.description ?? ""} ${item.owner_name}`.toLowerCase().includes(query.trim().toLowerCase());
  const matchingOwned = ownedLibraries.filter(filterLibrary);
  const matchingShared = sharedLibraries.filter(filterLibrary);
  const totalMatchingLibraries = matchingOwned.length + matchingShared.length;
  const searchLabel = t(subscriptions ? "kb.searchSubscribed" : libraries ? "kb.searchSynced" : "extensions.searchInstalled");
  const listLoading = subscriptions ? subscriptions.loading : libraries ? libraries.loading : loading || Boolean(automationPlugins?.loading);
  const headingLabel = t(subscriptions ? "kb.subscriptions" : libraries ? "kb.synced" : "extensions.installed");
  const headingCount = subscriptions ? subscribed.length : libraries ? ownedLibraries.length + sharedLibraries.length : visible.length;
  return <aside className={styles.sidebar} data-expanded={expanded} aria-label={t("extensions.installedCapabilities")} data-installed-capabilities>
    <header className={styles.header}>
      <DropdownMenu>
        <DropdownMenuTrigger render={<button type="button" className={styles.source} aria-label={t("extensions.source")} />}>
          <span className={styles.sourceLabel}>{t(extensionGroupLabels[source])}</span><ChevronDownIcon size={16} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="min-w-48">
          {(["organization", "market", "local"] as const).map(value => {
            const loginRequired = value === "organization" && guest;
            return (
              <LabelTooltip key={value} content={loginRequired ? t("extensions.loginRequired") : undefined}>
                <DropdownMenuItem disabled={loginRequired} onClick={() => { if (value !== source) closeSearch(); onSourceChange(value); }}
                  className={`data-disabled:pointer-events-auto ${source === value ? "bg-[var(--bg-selected)]" : ""}`}>
                  {t(extensionGroupLabels[value])}
                </DropdownMenuItem>
              </LabelTooltip>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      {scope === "project" && <LabelTooltip content={cwd}><span className={styles.projectName}>{getFileName(cwd) || cwd}</span></LabelTooltip>}
      <button type="button" className={styles.toggle} aria-label={t("extensions.toggleNavigation")} aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(value => !value)}><ChevronDownIcon size={16} aria-hidden="true" /></button>
    </header>
    <div id={listId} className={styles.body}>
      <Tabs value={scope} onValueChange={value => onScopeChange(value as "global" | "project")} className={styles.scopes}>
        <TabsList className="grid h-[38px] w-full grid-cols-2" aria-label={t("extensions.installScope")}>
          <TabsTrigger value="global" className={styles.scopeTab}><GlobeIcon size={14} aria-hidden="true" />{t("extensions.global")}</TabsTrigger>
          <TabsTrigger value="project" className={styles.scopeTab}><FolderIcon size={14} aria-hidden="true" />{t("extensions.project")}</TabsTrigger>
        </TabsList>
      </Tabs>
      <nav className={styles.categories} aria-label={t("extensions.category")}>
        {categories.filter(category => source !== "local" || category.section !== "mcp").map(({ section: value, Icon, label }) => <button type="button" key={value} className={styles.category} aria-pressed={browsing && section === value} onClick={() => { if (knowledgeOpen) closeSearch(); onSectionChange(value); }}><Icon size={18} aria-hidden="true" />{label}</button>)}
        {(source === "local" || source === "organization") && <button type="button" className={styles.category} disabled={!onKnowledge} aria-pressed={!!knowledgeOpen}
          onClick={() => { closeSearch(); setExpanded(false); onKnowledge?.(); }}>
          <LibraryIcon size={18} aria-hidden="true" />{t("extensions.knowledge")}
        </button>}
      </nav>
      {(!knowledgeOpen || subscriptions || libraries) && <><div className={styles.installedHeading}>
        {searchOpen ? <>
          <SearchIcon size={14} className={styles.searchIcon} aria-hidden="true" />
          <input ref={searchRef} className={styles.searchInput} aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); closeSearch(); } }} />
          <LabelTooltip content={t("chat.close")}><button type="button" className={styles.iconButton} aria-label={t("chat.close")} onClick={closeSearch}><XIcon size={14} aria-hidden="true" /></button></LabelTooltip>
        </> : <>
          <h2>{headingLabel}<span className={styles.count}>{headingCount}</span></h2>
          <LabelTooltip content={searchLabel}><button type="button" className={styles.iconButton} aria-label={searchLabel} aria-expanded={false} onClick={() => setSearchOpen(true)}><SearchIcon size={15} aria-hidden="true" /></button></LabelTooltip>
        </>}
      </div>
      <div className={styles.list} aria-busy={listLoading}>
        {subscriptions ? (
          matching.length ? <ul className={styles.items}>{matching.map(item => {
            const activeSubId = subscriptions.opened?.id ?? subscriptions.selected?.id;
            const isSelected = activeSubId === item.id;
            return <li key={item.id}><LabelTooltip content={item.name} side="right">
              <button type="button" className={styles.item} aria-pressed={isSelected}
                onClick={() => { (subscriptions.openSubscribed ?? subscriptions.select)(item.id); setExpanded(false); }}>
                {isSelected
                  ? <FolderOpenIcon size={17} aria-hidden className="shrink-0 text-[var(--text)]" />
                  : <LibraryIcon size={17} aria-hidden className="shrink-0 text-[var(--text-muted)]" />}
                <span className={styles.name}>{item.name}</span>
              </button>
            </LabelTooltip></li>;
          })}</ul>
            : <p role="status" className={styles.empty}>{t(listLoading ? "kb.loading" : subscriptions.error ? "kb." + subscriptions.error : query ? "extensions.noMatches" : "kb.noneSubscribed")}</p>
        ) : libraries ? (
          listLoading && !totalMatchingLibraries
            ? <div className="space-y-3 p-2" aria-label={t("kb.loading")}>{Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-9 w-full rounded-[var(--radius-control)]" />)}</div>
            : totalMatchingLibraries ? (
              <div className="space-y-2.5 pt-0.5">
                {([
                  { key: "owned" as const, label: t("kb.owned"), items: matchingOwned },
                  { key: "shared" as const, label: t("kb.shared"), items: matchingShared },
                ]).filter(groupSection => groupSection.items.length > 0).map(groupSection => {
                  const isOpen = !collapsedGroups[groupSection.key];
                  return (
                    <div key={groupSection.key} className="space-y-1">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setCollapsedGroups(prev => ({ ...prev, [groupSection.key]: isOpen }))}
                        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                      >
                        <ChevronRightIcon
                          size={13}
                          aria-hidden="true"
                          className={`shrink-0 transition-transform duration-150 motion-reduce:transition-none ${isOpen ? "rotate-90" : ""}`}
                        />
                        <span className="truncate">{groupSection.label}</span>
                        <span className="ml-auto tabular-nums text-[11px] opacity-75">{groupSection.items.length}</span>
                      </button>
                      {isOpen && (
                        <ul className={`${styles.items} pl-2`}>
                          {groupSection.items.map(item => {
                            const isSelected = libraries.group === groupSection.key && libraries.selected?.id === item.id;
                            const tooltipText = item.description ? `${item.name} · ${item.description}` : item.name;
                            return (
                              <li key={`${groupSection.key}:${item.id}`}>
                                <LabelTooltip content={tooltipText} side="right">
                                  <button
                                    type="button"
                                    className={styles.item}
                                    aria-pressed={isSelected}
                                    onClick={() => { libraries.selectGroup(groupSection.key, item.id); setExpanded(false); }}
                                  >
                                    {isSelected
                                      ? <FolderOpenIcon size={17} aria-hidden className="shrink-0 text-[var(--text)]" />
                                      : <FolderIcon size={17} aria-hidden className="shrink-0 text-[var(--text-muted)]" />}
                                    <span className="min-w-0 flex-1">
                                      <span className={styles.name}>{item.name}</span>
                                      {groupSection.key === "shared" && (
                                        <span className="block truncate text-[11px] text-[var(--text-muted)]">{item.owner_name}</span>
                                      )}
                                    </span>
                                  </button>
                                </LabelTooltip>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : <p role="status" className={styles.empty}>{t(libraries.error ? "kb." + libraries.error : query ? "extensions.noMatches" : "kb.empty")}</p>
        ) : <>
        {(failed || automationPlugins?.failed) && <p role="status" className={styles.empty}>{t("extensions.installedPartialFailure")}</p>}
        {listLoading && !visible.length ? <div className="space-y-3 p-2" aria-label={t("extensions.installedLoading")}>{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-9 w-full rounded-[var(--radius-control)]" />)}</div> : !visible.length ? <p className={styles.empty}>{t(query ? "extensions.noMatches" : "extensions.noInstalledCapabilities")}</p> : <ul className={styles.items}>{visible.map(item => {
          const target = item.target;
          return <li key={item.key}><LabelTooltip content={item.name} side="right"><button type="button" className={styles.item} aria-label={item.name} aria-pressed={item.key === selectedKey} onClick={() => { onSelect(item); setExpanded(false); }}>
            {target.type === "automation" ? <AutomationAppIcon app={target.app} identity={target.identity} size={17} className="text-[var(--text-muted)]" />
              : target.type === "organization" ? <OrganizationCapabilityIcon capability={{ capabilityId: target.install.capabilityId }} type={item.kind} size={17} className="text-[var(--text-muted)]" />
              : <current.Icon size={17} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />}
            <span className="min-w-0 flex-1"><span className={styles.name}>{item.name}</span></span>
          </button></LabelTooltip></li>;
        })}</ul>}
        </>}
      </div></>}
    </div>
  </aside>;
}
