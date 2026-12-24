"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDownIcon, LayersIcon, PackageIcon, PlugIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { ProviderIcon } from "@/components/ProviderIcon";
import { SettingsScroll } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { OrganizationCapabilityIcon } from "@/features/extensions/ui/OrganizationCapabilityIcon";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { useI18n } from "@/hooks/useI18n";
import type { OrganizationExtension } from "@/server/extensions/organization-extensions";
import type { SubagentCapabilityCatalog, SubagentCapabilityGrant, SubagentCapabilityOption, SubagentConnectorOption } from "../shared/subagent-capabilities";
import { SUBAGENT_LIMITS, type SubagentSkillOption, type SubagentSkillRef } from "../shared/subagent";

const sectionFilters = {
  skills: {
    label: "subagents.skillSource", search: "subagents.skillSearchPlaceholder",
    filters: [["local", "subagents.skillSourceLocal"], ["organization", "subagents.skillSourceOrganization"], ["market", "subagents.skillSourceMarket"]],
  },
  connectors: {
    label: "subagents.connectorTransport", search: "subagents.connectorSearchPlaceholder",
    filters: [["http", "HTTP"], ["stdio", "stdio"]],
  },
  plugins: {
    label: "subagents.pluginFilter", search: "subagents.pluginSearchPlaceholder",
    filters: [["selected", "subagents.pluginSelected"], ["unselected", "subagents.pluginUnselected"]],
  },
} as const;
type CapabilitySection = keyof typeof sectionFilters;
type CapabilityPresentation = Pick<OrganizationExtension, "id" | "description" | "iconUrl">;
type OrganizationCatalog = "mcp" | "plugin";

function CapabilityToolbar({ section, filter, query, onFilter, onQuery, onRefresh, refreshDisabled }: {
  section: CapabilitySection;
  filter: string;
  query: string;
  onFilter: (value: string) => void;
  onQuery: (value: string) => void;
  onRefresh: () => void;
  refreshDisabled: boolean;
}) {
  const { t } = useI18n();
  const config = sectionFilters[section];
  const items = [
    { value: "all", label: t("subagents.skillSourceAll") },
    ...config.filters.map(([value, label]) => ({ value, label: section === "connectors" ? label : t(label) })),
  ];
  const searchLabel = t(config.search);
  return <div className="flex shrink-0 items-center gap-2 pb-3">
    <Select items={items} value={filter} onValueChange={value => { if (value) onFilter(value); }}>
      <SelectTrigger className="h-9 w-28 shrink-0 text-xs sm:w-32" aria-label={t(config.label)}><SelectValue /></SelectTrigger>
      <SelectContent>{items.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
    <div className="relative min-w-0 flex-1">
      <SearchIcon size={14} aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
      <Input value={query} onChange={event => onQuery(event.target.value)} placeholder={searchLabel} aria-label={searchLabel}
        autoComplete="off" spellCheck={false} className="h-9 w-full pl-8 pr-8 text-sm" />
      {query && <button type="button" aria-label={t("subagents.clearCapabilitySearch")} onClick={() => onQuery("")}
        className="absolute right-2 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
        <XIcon size={13} aria-hidden="true" />
      </button>}
    </div>
    <LabelTooltip content={t("subagents.capabilityRefresh")}>
      <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0" aria-label={t("subagents.capabilityRefresh")}
        disabled={refreshDisabled} onClick={onRefresh}><RefreshCwIcon size={15} aria-hidden="true" /></Button>
    </LabelTooltip>
  </div>;
}

function CapabilityCard({ name, icon, meta, selection, action, expanded, onToggle, children, footer }: {
  name: string;
  icon: ReactNode;
  meta?: string;
  selection?: ReactNode;
  action?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  const detailId = useId();
  const heading = <>
    <span className="inline-flex size-[18px] shrink-0 items-center justify-center text-[var(--text-muted)]" aria-hidden="true">{icon}</span>
    <LabelTooltip content={name}><span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span></LabelTooltip>
    {meta && <LabelTooltip content={meta}><span className="min-w-0 max-w-[45%] truncate text-xs text-[var(--text-muted)]">{meta}</span></LabelTooltip>}
  </>;
  const headingClass = "flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-sm)] text-left";
  return <div className="rounded-[var(--radius-control)] border border-[var(--border)] px-3 py-2">
    <div className="flex items-center gap-2.5">
      {selection}
      {children ? <button type="button" className={`${headingClass} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]`}
        aria-expanded={expanded} aria-controls={detailId} onClick={onToggle}>
        {heading}
        <ChevronDownIcon size={15} aria-hidden="true" className={`shrink-0 text-[var(--text-muted)] motion-safe:transition-transform motion-safe:duration-150 ${expanded ? "rotate-180" : ""}`} />
      </button> : <div className={headingClass}>{heading}</div>}
      {action}
    </div>
    {children && <div id={detailId} hidden={!expanded} className="mt-2">{children}</div>}
    {footer}
  </div>;
}

async function loadCatalog<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error();
  return response.json();
}

export function SubagentCapabilities({ section, grants, skillIds, connectorIds, savedSkills = [], disabled, onChange, onSkillIdsChange, onConnectorIdsChange }: {
  section: string;
  grants: SubagentCapabilityGrant[];
  skillIds: string[];
  connectorIds?: string[];
  savedSkills?: SubagentSkillRef[];
  disabled: boolean;
  onChange: (grants: SubagentCapabilityGrant[]) => void;
  onSkillIdsChange: (skillIds: string[]) => void;
  onConnectorIdsChange: (connectorIds: string[]) => void;
}) {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<SubagentCapabilityCatalog>();
  const [skills, setSkills] = useState<SubagentSkillOption[]>([]);
  const [filters, setFilters] = useState<Partial<Record<CapabilitySection, string>>>({});
  const [queries, setQueries] = useState<Partial<Record<CapabilitySection, string>>>({});
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState<string>();
  const [discovered, setDiscovered] = useState<Set<string>>(new Set());
  const [connectionError, setConnectionError] = useState<{ id: string; key: string }>();
  const [organizationItems, setOrganizationItems] = useState<Partial<Record<OrganizationCatalog, ReadonlyMap<string, CapabilityPresentation>>>>({});
  const organizationCatalog = section === "connectors" && catalog?.connectors.some(item => item.organizationCapability) ? "mcp"
    : section === "plugins" && catalog?.options.some(item => item.kind === "plugin" && item.organizationCapability) ? "plugin" : undefined;

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      loadCatalog<SubagentCapabilityCatalog>("/api/subagents/capabilities", controller.signal),
      loadCatalog<{ skills: SubagentSkillOption[] }>("/api/subagents/skills", controller.signal),
    ])
      .then(([data, inventory]) => {
        if (!controller.signal.aborted) {
          setCatalog(data);
          setSkills(inventory.skills);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!organizationCatalog) return;
    const controller = new AbortController();
    void loadCatalog<{ items: CapabilityPresentation[] }>(`/api/organization-extensions?type=${organizationCatalog}`, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) setOrganizationItems(current => ({ ...current, [organizationCatalog]: new Map(items.map(item => [item.id, item])) }));
      })
      .catch(() => {
        if (!controller.signal.aborted) setOrganizationItems(current => ({ ...current, [organizationCatalog]: undefined }));
      });
    return () => controller.abort();
  }, [organizationCatalog, refresh]);

  const options = catalog?.options ?? [];
  const connectors = catalog?.connectors ?? [];
  const selected = (option: SubagentCapabilityGrant) => grants.some(grant => grant.id === option.id && grant.revision === option.revision);
  const records = new Map(grants.map(grant => [grant.id, grant]));
  const enabledSkill = (id?: string) => id && (skillIds.includes(id) || options.some(option => option.kind === "skill" && option.id === id && selected(option)));

  function refreshCatalog() {
    setError(false);
    setCatalog(undefined);
    setDiscovered(new Set());
    setConnectionError(undefined);
    setOrganizationItems({});
    setRefresh(value => value + 1);
  }

  function remove(ref: SubagentCapabilityGrant) {
    const children = new Set(options.filter(option => option.pluginId === ref.id || option.skillId === ref.id).map(option => option.id));
    const ownedConnectors = new Set(connectors.filter(item => item.pluginId === ref.id).map(item => item.id));
    onChange(grants.filter(grant => grant.id !== ref.id && !children.has(grant.id) && !(grant.serverId && ownedConnectors.has(grant.serverId))));
  }

  function toggle(option: SubagentCapabilityOption) {
    if (selected(option)) { remove(option); return; }
    const { kind, id, revision, label, serverId } = option;
    const remaining = grants.filter(grant => grant.id !== id);
    if (remaining.length < 200) onChange([...remaining, { kind, id, revision, label, ...(serverId ? { serverId } : {}) }]);
  }

  function toggleSkill(skillId: string) {
    if (skillIds.includes(skillId)) {
      onSkillIdsChange(skillIds.filter(id => id !== skillId));
      const ownedScriptIds = new Set(options.filter(option => option.kind === "script" && !option.pluginId && option.skillId === skillId).map(option => option.id));
      if (ownedScriptIds.size && grants.some(grant => ownedScriptIds.has(grant.id))) {
        onChange(grants.filter(grant => !ownedScriptIds.has(grant.id)));
      }
      return;
    }
    if (skillIds.length < SUBAGENT_LIMITS.skills) onSkillIdsChange([...skillIds, skillId]);
  }

  function setExpanded(id: string, expanded: boolean) {
    setExpandedItems(current => {
      const next = new Set(current);
      if (expanded) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function discover(connector: SubagentConnectorOption) {
    if (loading) return;
    setLoading(connector.id);
    setConnectionError(undefined);
    try {
      const response = await fetch("/api/subagents/capabilities/mcp-tools", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverId: connector.id }),
        signal: AbortSignal.timeout(25_000),
      });
      const data = await response.json();
      if (!response.ok) {
        const key = ["capabilityNeedsAuth", "capabilityUnavailable"].includes(data.error) ? data.error : "capabilityConnectionFailed";
        setConnectionError({ id: connector.id, key });
        return;
      }
      setCatalog(current => current && ({ ...current, options: [...current.options.filter(item => item.serverId !== connector.id), ...data.options] }));
      setDiscovered(previous => new Set(previous).add(connector.id));
    } catch {
      setConnectionError({ id: connector.id, key: "capabilityConnectionFailed" });
    } finally {
      setLoading(undefined);
    }
  }

  function row(option: SubagentCapabilityOption, label = option.label) {
    const stale = records.has(option.id) && !selected(option);
    const blocked = option.status && option.status !== "missingRuntime";
    return (
      <label key={option.id} className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-control)] py-1.5 text-sm">
        <Checkbox checked={selected(option)} disabled={disabled || Boolean(blocked && !selected(option))}
          onCheckedChange={() => toggle(option)} className="mt-0.5" />
        <span className="min-w-0 break-words">
          {label}
          {option.runtime && <span className="ml-2 text-xs text-[var(--text-muted)]">{option.runtime}</span>}
          {option.kind === "mcp" && <span className="ml-2 text-xs text-[var(--text-muted)]">
            {t(option.readOnly ? "subagents.capabilityReadOnly" : "subagents.toolPermission.mcpOther")}
          </span>}
          {(stale || option.status || option.description) && <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
            {stale ? t("subagents.capabilityChanged") : option.status ? t(`subagents.capabilityStatus.${option.status}`) : option.description}
          </span>}
        </span>
      </label>
    );
  }

  function renderConnector(connector: SubagentConnectorOption, plugin?: SubagentCapabilityOption) {
    const tools = plugin ? options.filter(item => item.serverId === connector.id) : [];
    const expanded = expandedItems.has(connector.id);
    const capability = connector.organizationCapability ?? plugin?.organizationCapability;
    const presentation = capability ? organizationItems[plugin ? "plugin" : "mcp"]?.get(capability.capabilityId) : undefined;
    const icon = capability
      ? <OrganizationCapabilityIcon capability={capability} iconUrl={presentation?.iconUrl} type={plugin ? "Plugin" : "MCP"} size={18} />
      : <PlugIcon size={16} strokeWidth={1.75} />;
    const transport = connector.transport === "http" ? "HTTP" : "stdio";
    const status = connector.status ? t(`subagents.capabilityStatus.${connector.status}`) : undefined;
    const checked = connectorIds?.includes(connector.id) ?? !connector.status;
    const reading = loading === connector.id;
    const discoveryDisabled = disabled || Boolean(connector.status || loading);
    const discoveryError = connectionError?.id === connector.id ? connectionError.key : undefined;
    const noTools = discovered.has(connector.id) && !tools.length;
    const canRefreshTools = tools.length > 0 || noTools;
    const accessLabel = tools.length ? t("subagents.capabilityToolSelection", {
      selected: tools.filter(selected).length, total: tools.length,
    }) : undefined;
    return (
      <CapabilityCard key={connector.id} name={connector.label} icon={icon}
        meta={[transport, status ?? accessLabel].filter(Boolean).join(" · ")} expanded={expanded}
        onToggle={() => {
          setExpanded(connector.id, !expanded);
          if (!expanded && plugin && connector.transport === "http" && !discoveryDisabled && !discoveryError && !canRefreshTools) {
            void discover(connector);
          }
        }}
        selection={!plugin && <Checkbox checked={checked} aria-label={connector.label}
          disabled={disabled || (!checked && Boolean(connector.status || (connectorIds?.length ?? 0) >= SUBAGENT_LIMITS.connectors))}
          onCheckedChange={next => {
            const ids = new Set(connectorIds ?? connectors.filter(item => !item.pluginId && !item.status).map(item => item.id));
            if (next) ids.add(connector.id);
            else ids.delete(connector.id);
            onConnectorIdsChange([...ids].sort());
          }} />}
        action={plugin && expanded && canRefreshTools && !discoveryError && <LabelTooltip content={t("subagents.capabilityDiscover")}>
          <Button type="button" variant="ghost" size="icon" className="size-6 shrink-0" disabled={discoveryDisabled}
            aria-label={`${t("subagents.capabilityDiscover")} · ${connector.label}`} onClick={() => void discover(connector)}>
            <RefreshCwIcon size={14} aria-hidden="true" />
          </Button>
        </LabelTooltip>}>
        <p className="whitespace-pre-wrap break-words pl-[26px] text-xs leading-relaxed text-[var(--text-muted)]">
          {connector.description?.trim() || presentation?.description?.trim() || plugin?.description || t("extensions.marketNoDescription")}
        </p>
        {plugin && expanded && <div className="mt-2 border-t border-[var(--border)] pl-[26px] pt-2">
          <p className="text-xs font-medium">{t("subagents.capabilityToolAccess")}</p>
          {tools.length > 0 && <p className="mt-1 text-xs text-[var(--text-muted)]">{t("subagents.capabilityMcpHelp")}</p>}
          {reading && <p role="status" className="mt-1 text-xs text-[var(--text-muted)]">{t("subagents.capabilityReading")}</p>}
          {discoveryError && <p role="alert" className="mt-1 text-xs text-[var(--danger)]">{t(`subagents.${discoveryError}`)}</p>}
          {status && <p className="mt-1 text-xs text-[var(--text-muted)]">{status}</p>}
          {!reading && !discoveryError && noTools && <p className="mt-1 text-xs text-[var(--text-muted)]">{t("subagents.capabilityNoTools")}</p>}
          {!reading && !status && (discoveryError || !canRefreshTools) && <Button type="button" variant="outline" size="sm"
            className="mt-2" disabled={discoveryDisabled} onClick={() => void discover(connector)}>
            {t(discoveryError ? "subagents.retry" : "subagents.capabilityDiscover")}
          </Button>}
          {tools.map(item => row({ ...item, status: connector.status ?? item.status }))}
        </div>}
      </CapabilityCard>
    );
  }

  if (section !== "skills" && section !== "connectors" && section !== "plugins") return null;
  const panel = { role: "tabpanel", id: `subagent-${section}-settings`, "aria-labelledby": `subagent-${section}-tab` };
  const filter = filters[section] ?? "all";
  const query = queries[section] ?? "";
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matchesQuery = (...fields: (string | undefined)[]) => fields.join(" ").toLocaleLowerCase().includes(normalizedQuery);
  const toolbar = <CapabilityToolbar section={section} filter={filter} query={query}
    onFilter={value => setFilters(current => ({ ...current, [section]: value }))}
    onQuery={value => setQueries(current => ({ ...current, [section]: value }))}
    onRefresh={refreshCatalog} refreshDisabled={disabled || Boolean(loading) || (!catalog && !error)} />;

  if (error || !catalog) return (
    <div {...panel} className="flex flex-col">
      {toolbar}
      <p role={error ? "alert" : "status"} className="text-sm text-[var(--text-muted)]">{t(error ? "subagents.capabilityListError" : "subagents.capabilityLoading")}</p>
    </div>
  );

  const plugins = options.filter(item => item.kind === "plugin");
  const global = connectors.filter(item => !item.pluginId);
  const scripts = options.filter(item => item.kind === "script"
    && (item.pluginId
      ? (enabledSkill(item.skillId) && plugins.some(plugin => plugin.id === item.pluginId && selected(plugin)))
      : Boolean(item.skillId && skillIds.includes(item.skillId))));
  const standaloneScripts = scripts.filter(item => !item.pluginId);
  const visible = new Set<string>();
  for (const script of scripts) visible.add(script.id);
  for (const plugin of plugins) {
    visible.add(plugin.id);
    if (!selected(plugin)) continue;
    for (const child of options) if (child.pluginId === plugin.id && child.kind !== "script" && !(child.kind === "skill" && skillIds.includes(child.id))) visible.add(child.id);
  }
  for (const item of options) if (item.kind === "mcp" && !item.pluginId) visible.add(item.id);
  const notListed = grants.filter(grant => !visible.has(grant.id) && (section === "skills" && grant.kind === "script"
    || section === "plugins" && (grant.kind === "skill" || grant.kind === "plugin" || (grant.kind === "mcp" && connectors.some(connector => connector.id === grant.serverId && connector.pluginId)))));
  const availableSkillIds = new Set(skills.map(skill => skill.id));
  const unavailableSkills = section === "skills"
    ? savedSkills.filter(skill => skillIds.includes(skill.id) && !availableSkillIds.has(skill.id))
    : [];
  const visibleSkills = skills.filter(skill => (filter === "all" || skill.origin === filter) && matchesQuery(skill.name, skill.description));
  const visibleConnectors = global.filter(connector => (filter === "all" || connector.transport === filter)
    && matchesQuery(connector.label, connector.transport, connector.description,
      organizationItems.mcp?.get(connector.organizationCapability?.capabilityId ?? "")?.description));
  const pluginPresentation = (plugin: SubagentCapabilityOption) => organizationItems.plugin?.get(plugin.organizationCapability?.capabilityId ?? "");
  const visiblePlugins = plugins.filter(plugin => (filter === "all" || selected(plugin) === (filter === "selected"))
    && matchesQuery(plugin.label, plugin.version, plugin.description, pluginPresentation(plugin)?.description));

  return (
    <div {...panel} className="flex min-h-0 flex-1 flex-col">
      {toolbar}
      <SettingsScroll scrollKey={JSON.stringify([section, filter, normalizedQuery])}>
        <div className="flex flex-col gap-3 px-0.5 py-0.5">
          {section === "connectors" && <>
            {visibleConnectors.length ? visibleConnectors.map(item => renderConnector(item))
              : <p className="text-sm text-[var(--text-muted)]">{t(global.length ? "subagents.connectorNoMatches" : "subagents.capabilityNoConnectors")}</p>}
          </>}
          {section === "skills" && <>
            {visibleSkills.length ? visibleSkills.map(skill => {
              const checked = skillIds.includes(skill.id);
              const expanded = expandedItems.has(skill.id);
              const entries = standaloneScripts.filter(script => script.skillId === skill.id);
              const icon = skill.organizationCapability
                ? <OrganizationCapabilityIcon capability={skill.organizationCapability} type="Skill" size={18} />
                : <LayersIcon size={16} strokeWidth={1.75} />;
              return <CapabilityCard key={skill.id} name={skill.name} icon={icon}
                expanded={expanded} onToggle={() => setExpanded(skill.id, !expanded)}
                selection={<Checkbox checked={checked} disabled={disabled || (!checked && skillIds.length >= SUBAGENT_LIMITS.skills)}
                  aria-label={skill.name} onCheckedChange={() => toggleSkill(skill.id)} />}
                footer={checked && entries.length > 0 && <details className="mt-2 border-t border-[var(--border)] pt-2">
                  <summary className="cursor-pointer text-xs text-[var(--text-muted)]">{t("subagents.skillScripts")}</summary>
                  <p className="mt-2 text-xs text-[var(--text-muted)]">{t("subagents.skillScriptConfirmation")}</p>
                  {entries.map(entry => row(entry, entry.label.slice(skill.name.length + 3) || entry.label))}
                </details>}>
                {skill.description && <p className="pl-[26px] text-xs leading-relaxed text-[var(--text-muted)]">{skill.description}</p>}
              </CapabilityCard>;
            }) : <p className="text-sm text-[var(--text-muted)]">{t(skills.length ? "subagents.skillNoMatches" : "subagents.noSkills")}</p>}
            {unavailableSkills.length > 0 && <div className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">{t("subagents.unavailable")}</h3>
              {unavailableSkills.map(skill => (
                <div key={skill.id} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 break-words">{skill.name} <span className="text-xs text-[var(--text-muted)]">{t("subagents.capabilityUnavailable")}</span></span>
                  <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => toggleSkill(skill.id)}>{t("subagents.knowledgeRemove")}</Button>
                </div>
              ))}
            </div>}
          </>}
          {section === "plugins" && (visiblePlugins.length ? visiblePlugins.map(plugin => {
            const checked = selected(plugin);
            const expanded = expandedItems.has(plugin.id);
            const pluginSkills = options.filter(item => item.kind === "skill" && item.pluginId === plugin.id);
            const pluginConnectors = connectors.filter(item => item.pluginId === plugin.id);
            const status = records.has(plugin.id) && !checked ? t("subagents.capabilityChanged")
              : plugin.status ? t("subagents.capabilityStatus." + plugin.status) : undefined;
            const presentation = pluginPresentation(plugin);
            const icon = plugin.organizationCapability
              ? <OrganizationCapabilityIcon capability={plugin.organizationCapability} iconUrl={presentation?.iconUrl} type="Plugin" size={18} />
              : plugin.label === "pi-provider-workbuddy" ? <ProviderIcon id="workbuddy" size={18} />
              : <PackageIcon size={16} strokeWidth={1.75} />;
            return <CapabilityCard key={plugin.id} name={plugin.label} icon={icon}
              meta={status ?? plugin.version} expanded={expanded} onToggle={() => setExpanded(plugin.id, !expanded)}
              selection={<Checkbox checked={checked} disabled={disabled || Boolean(plugin.status && !checked)} aria-label={plugin.label}
                onCheckedChange={() => {
                  toggle(plugin);
                  if (!checked) setExpanded(plugin.id, true);
                }} />}>
              <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-2 pl-5">
                <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--text-muted)]">
                  {presentation?.description?.trim() || plugin.description || t("extensions.marketNoDescription")}
                </p>
                {checked && !plugin.status && <>
                  {pluginSkills.filter(item => !skillIds.includes(item.id)).map(item => row(item))}
                  {scripts.filter(item => item.pluginId === plugin.id).map(item => row(item))}
                  {pluginConnectors.map(item => renderConnector(item, plugin))}
                  {!pluginSkills.length && !pluginConnectors.length && <p className="text-xs text-[var(--text-muted)]">{t("subagents.capabilityNoComponents")}</p>}
                </>}
              </div>
            </CapabilityCard>;
          }) : <p className="text-sm text-[var(--text-muted)]">{t(plugins.length ? "subagents.pluginNoMatches" : "subagents.capabilityNoPlugins")}</p>)}
          {notListed.length > 0 && <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{t("subagents.capabilityReview")}</h3>
            {notListed.map(grant => {
              const connector = connectors.find(item => item.id === grant.serverId);
              const pending = connector && !connector.status && !discovered.has(connector.id);
              return <div key={grant.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 break-words">{grant.label} <span className="text-xs text-[var(--text-muted)]">
                  {t(pending ? "subagents.capabilityPending" : "subagents.capabilityUnavailable")}
                </span></span>
                <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => remove(grant)}>{t("subagents.knowledgeRemove")}</Button>
              </div>;
            })}
          </div>}
        </div>
      </SettingsScroll>
    </div>
  );
}
