"use client";

import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { ProviderIcon } from "@/components/ProviderIcon";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/hooks/useI18n";
import { cn } from "@/lib/utils";
import { REASONING_OPTIONS, type ReasoningOption } from "@/lib/reasoning-levels";
import styles from "./ModelPickers.module.css";

export interface ModelOption {
  provider: string;
  modelId: string;
  name: string;
}

export type ModelRef = Pick<ModelOption, "provider" | "modelId">;
type CatalogModel = { provider: string; id: string; name: string };
export type ModelPickerCatalog = {
  modelList: CatalogModel[];
  defaultModel?: ModelRef | null;
  thinkingLevels?: Record<string, string[]>;
  thinkingLevelMaps?: Record<string, Record<string, string | null>>;
};

const settingsPickerLayer = 1400;
const modelCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareModelOptions(a: ModelOption, b: ModelOption) {
  return modelCollator.compare(a.name || a.modelId, b.name || b.modelId)
    || modelCollator.compare(a.provider, b.provider)
    || modelCollator.compare(a.modelId, b.modelId);
}

export function filterModelOptions(options: ModelOption[], query: string): ModelOption[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return options;
  return options.filter(option => `${option.name} ${option.modelId}`.toLocaleLowerCase().includes(normalizedQuery));
}

export function ModelPicker({ id, options, value, label, defaultLabel, open, onOpenChange, onSelect, loading, switching, disabled, variant }: {
  id?: string;
  options: ModelOption[];
  value?: ModelRef | null;
  label?: string | null;
  defaultLabel?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSelect: (option: ModelOption | null) => void;
  loading?: boolean;
  switching?: boolean;
  disabled?: boolean;
  variant?: "settings";
}) {
  const { t } = useI18n();
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = open ?? internalOpen;
  const [modelFilter, setModelFilter] = useState("");
  const [collapsedProviders, setCollapsedProviders] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedSearchProviders, setCollapsedSearchProviders] = useState<ReadonlySet<string>>(() => new Set());
  const searching = Boolean(modelFilter.trim());
  const groups = new Map<string, { provider: string; options: ModelOption[] }>();
  for (const option of filterModelOptions(options, modelFilter)) {
    const group = groups.get(option.provider);
    if (group) group.options.push(option);
    else groups.set(option.provider, { provider: option.provider, options: [option] });
  }
  const showDefault = defaultLabel && !searching;
  const changeFilter = (query: string) => {
    setModelFilter(query);
    setCollapsedSearchProviders(new Set());
  };
  const setProviderExpanded = (provider: string, expanded: boolean) => {
    const update = searching ? setCollapsedSearchProviders : setCollapsedProviders;
    update(previous => {
      const next = new Set(previous);
      if (expanded) next.delete(provider);
      else next.add(provider);
      return next;
    });
  };
  const changeOpen = (next: boolean) => {
    changeFilter("");
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const select = (option: ModelOption | null) => {
    changeOpen(false);
    onSelect(option);
  };
  const status = loading ? "chat.loadingModels" : switching ? "chat.switchingModel" : options.length || defaultLabel ? "chat.changeModel" : "chat.noAvailableModels";
  return (
    <Popover.Root open={isOpen} onOpenChange={changeOpen}>
      <Tooltip>
        <Popover.Trigger render={<TooltipTrigger render={<button
          id={id}
          type="button"
          disabled={disabled || switching || loading}
          aria-busy={switching || loading || undefined}
          aria-label={loading ? t("chat.loadingModels") : label ? t("chat.changeModelTo", { model: label }) : t("chat.changeModel")}
          className={cn(styles.trigger, styles.modelTrigger, variant === "settings" && styles.settingsTrigger)}
          onKeyDown={event => {
            if (event.key === "ArrowDown" && !isOpen) {
              event.preventDefault();
              changeOpen(true);
            }
          }}
        >
          <span className={styles.modelLabel}>
            {switching || loading
              ? <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" className="motion-safe:animate-spin" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36" /></svg>
              : value?.provider && <span aria-hidden="true" className={styles.providerIcon}><ProviderIcon id={value.provider} size={14} /></span>}
            <span className={styles.name}>{label ?? t(loading ? "chat.loadingModels" : options.length ? "chat.selectModel" : "chat.noModels")}</span>
          </span>
          <ChevronDownIcon size={13} aria-hidden="true" />
        </button>} />} />
        <TooltipContent>{t(status)}</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side={variant === "settings" ? "bottom" : "top"} align="start" sideOffset={6} collisionPadding={8}
          style={{ zIndex: variant === "settings" ? settingsPickerLayer : 1200 }}>
          <Popover.Popup className={styles.modelPopup} aria-label={t("chat.filterModels")}>
            <Command shouldFilter={false} className="min-h-0 flex-1 rounded-none bg-transparent text-[var(--text)]">
              <CommandInput value={modelFilter} onValueChange={changeFilter} placeholder={t("chat.filterModels")}
                aria-label={t("chat.filterModels")} autoComplete="off" spellCheck={false} className="text-xs text-[var(--text)]" />
              <CommandList className="min-h-0 max-h-none flex-1">
                {showDefault && <CommandGroup className={styles.modelGroup}>
                  <CommandItem value="default" data-current={!value} className={styles.modelItem} onSelect={() => select(null)}>
                    <span className={styles.name}>{defaultLabel}</span>
                  </CommandItem>
                </CommandGroup>}
                {!showDefault && groups.size === 0 && <CommandEmpty className="block text-xs text-[var(--text-muted)]">
                  {searching ? t("chat.noMatchingModels") : t("chat.noAvailableModels")}
                </CommandEmpty>}
                {[...groups.values()].map(group => {
                  const expanded = !(searching ? collapsedSearchProviders : collapsedProviders).has(group.provider);
                  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
                  return <Collapsible key={group.provider} open={expanded} className={cn(styles.modelGroup, "p-1")}
                    onOpenChange={next => setProviderExpanded(group.provider, next)}>
                    <CollapsibleTrigger className={styles.modelProviderTrigger} onKeyDown={event => {
                      // Let Enter activate the disclosure instead of selecting the active command.
                      if (event.key === "Enter") event.stopPropagation();
                    }}>
                      <span aria-hidden="true" className={styles.providerIcon}><ProviderIcon id={group.provider} size={14} /></span>
                      <span className={styles.name}>{group.provider}</span>
                      <Chevron size={13} strokeWidth={1.75} className={styles.providerChevron} aria-hidden="true" />
                    </CollapsibleTrigger>
                    <CollapsibleContent className={styles.modelProviderPanel}>
                      <CommandGroup value={group.provider} heading={group.provider} className="p-0">
                        {expanded && group.options.map(option => {
                          const key = JSON.stringify([option.provider, option.modelId]);
                          return <Tooltip key={key}>
                            <TooltipTrigger render={<CommandItem value={key} className={styles.modelItem}
                              data-current={option.modelId === value?.modelId && option.provider === value?.provider}
                              onSelect={() => select(option)}>
                              <span className={styles.name}>{option.name}</span>
                            </CommandItem>} />
                            <TooltipContent side="right" className="break-words">{option.name}</TooltipContent>
                          </Tooltip>;
                        })}
                      </CommandGroup>
                    </CollapsibleContent>
                  </Collapsible>;
                })}
              </CommandList>
            </Command>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const reasoningDescriptions: Record<ReasoningOption, string> = {
  auto: "chat.thinkingUseDefault", off: "chat.thinkingOff", minimal: "chat.thinkingMinimal", low: "chat.thinkingLow",
  medium: "chat.thinkingMedium", high: "chat.thinkingHigh", xhigh: "chat.thinkingXhigh", max: "chat.thinkingMax",
};

export function ReasoningPicker({ id, value = "auto", availableLevels, levelMap, open, onOpenChange, onSelect, isMobile, disabled, unavailable, variant }: {
  id?: string;
  value?: string;
  availableLevels?: readonly string[] | null;
  levelMap?: Record<string, string | null> | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSelect: (value: ReasoningOption) => void;
  isMobile?: boolean;
  disabled?: boolean;
  unavailable?: boolean;
  variant?: "settings";
}) {
  const { t } = useI18n();
  const settings = variant === "settings";
  const label = (level: string) => REASONING_OPTIONS.some(option => option === level)
    ? t(`chat.reasoningLevel.${level}`) : level.charAt(0).toUpperCase() + level.slice(1);
  const displayLabel = label(value === "auto" ? value : levelMap?.[value] ?? value);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <DropdownMenuTrigger render={<TooltipTrigger render={<button id={id} type="button" disabled={disabled}
          aria-label={settings ? t("chat.changeReasoning", { level: displayLabel }) : t("chat.changeReasoningLabel")}
          className={cn(styles.trigger, settings && styles.settingsTrigger)}>
          {!settings && <span className={styles.effortLabel}>{t("chat.reasoningEffort")}</span>}
          <span className={styles.name}>{displayLabel}{unavailable && ` · ${t("chat.modelOptionUnavailable")}`}</span>
          <ChevronDownIcon size={13} aria-hidden="true" />
        </button>} />} />
        <TooltipContent>{t("chat.changeReasoning", { level: displayLabel })}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align={settings || isMobile ? "start" : "end"} side={settings ? "bottom" : "top"} sideOffset={6}
        positionerZIndex={settings ? settingsPickerLayer : undefined} className={styles.reasoningPopup}>
        <DropdownMenuRadioGroup value={value} onValueChange={(option: ReasoningOption) => {
          if (option !== value) onSelect(option);
          onOpenChange?.(false);
        }}>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="px-2 py-1.5 font-normal text-[var(--text-muted)]">{t("chat.reasoningEffort")}</DropdownMenuLabel>
            {REASONING_OPTIONS.filter(option => !availableLevels || option === "auto" || availableLevels.includes(option)).map(option => {
              const mapped = option === "auto" ? option : levelMap?.[option] ?? option;
              const optionLabel = label(mapped);
              return <Tooltip key={option}>
                <TooltipTrigger render={<DropdownMenuRadioItem value={option} closeOnClick label={optionLabel} className={styles.reasoningItem}>
                  <span className={styles.level}>{optionLabel}{mapped !== option && <span className={styles.originalLevel}>({label(option)})</span>}</span>
                </DropdownMenuRadioItem>} />
                <TooltipContent side="right">{t(reasoningDescriptions[option])}</TooltipContent>
              </Tooltip>;
            })}
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SettingsModelPicker({ id, models, value, defaultLabel, disabled, onChange }: {
  id: string;
  models?: CatalogModel[];
  value: ModelRef | null;
  defaultLabel: string;
  disabled?: boolean;
  onChange: (model: ModelRef | null) => void;
}) {
  const { t } = useI18n();
  const selected = models?.find(item => item.provider === value?.provider && item.id === value?.modelId);
  const label = selected?.name ?? (value
    ? `${value.provider} / ${value.modelId}${models ? ` · ${t("chat.modelOptionUnavailable")}` : ""}`
    : defaultLabel);
  const options = models?.map(({ id: modelId, provider, name }) => ({ modelId, provider, name })) ?? [];

  return <ModelPicker id={id} variant="settings" options={options} value={value} label={label}
    defaultLabel={defaultLabel} disabled={disabled} onSelect={option => {
      if (option?.provider === value?.provider && option?.modelId === value?.modelId) return;
      onChange(option ? { provider: option.provider, modelId: option.modelId } : null);
    }} />;
}

export function getModelReasoning(catalog: ModelPickerCatalog | null | undefined, model: ModelRef | null) {
  const effective = model ?? catalog?.defaultModel;
  const key = effective ? `${effective.provider}:${effective.modelId}` : "";
  return { levels: catalog?.thinkingLevels?.[key] ?? [], levelMap: catalog?.thinkingLevelMaps?.[key] };
}

export function SettingsReasoningPicker({ id, catalog, model, value, disabled, onChange }: {
  id: string;
  catalog?: ModelPickerCatalog | null;
  model: ModelRef | null;
  value?: Exclude<ReasoningOption, "auto"> | null;
  disabled?: boolean;
  onChange: (level: Exclude<ReasoningOption, "auto"> | null) => void;
}) {
  const { levels, levelMap } = getModelReasoning(catalog, model);
  return <ReasoningPicker id={id} variant="settings" value={value ?? "auto"} availableLevels={levels} levelMap={levelMap}
    disabled={disabled} unavailable={Boolean(catalog && value && !levels.includes(value))}
    onSelect={level => onChange(level === "auto" ? null : level)} />;
}
