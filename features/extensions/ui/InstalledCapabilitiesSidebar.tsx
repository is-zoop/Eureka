"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDownIcon, CpuIcon, FolderIcon, GlobeIcon, LayersIcon, PlugIcon, SearchIcon, XIcon } from "lucide-react";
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

export function InstalledCapabilitiesSidebar({ cwd, directory, selectedKey, onSelect, source, section, guest = false, onSourceChange, onSectionChange, browsing = true, scope, onScopeChange, automationPlugins }: {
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
  const listLoading = loading || Boolean(automationPlugins?.loading);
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
        {categories.filter(category => source !== "local" || category.section !== "mcp").map(({ section: value, Icon, label }) => <button type="button" key={value} className={styles.category} aria-pressed={browsing && section === value} onClick={() => onSectionChange(value)}><Icon size={18} aria-hidden="true" />{label}</button>)}
      </nav>
      <div className={styles.installedHeading}>
        {searchOpen ? <>
          <SearchIcon size={14} className={styles.searchIcon} aria-hidden="true" />
          <input ref={searchRef} className={styles.searchInput} aria-label={t("extensions.searchInstalled")} placeholder={t("extensions.searchInstalled")} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); closeSearch(); } }} />
          <LabelTooltip content={t("chat.close")}><button type="button" className={styles.iconButton} aria-label={t("chat.close")} onClick={closeSearch}><XIcon size={14} aria-hidden="true" /></button></LabelTooltip>
        </> : <>
          <h2>{t("extensions.installed")}<span className={styles.count}>{visible.length}</span></h2>
          <LabelTooltip content={t("extensions.searchInstalled")}><button type="button" className={styles.iconButton} aria-label={t("extensions.searchInstalled")} aria-expanded={false} onClick={() => setSearchOpen(true)}><SearchIcon size={15} aria-hidden="true" /></button></LabelTooltip>
        </>}
      </div>
      <div className={styles.list} aria-busy={listLoading}>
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
      </div>
    </div>
  </aside>;
}
