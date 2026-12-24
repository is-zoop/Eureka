"use client";

import { useState } from "react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LabelTooltip } from "@/components/ui/tooltip";
import { FolderIcon } from "@/features/files/ui/FileIcons";
import { useI18n } from "@/hooks/useI18n";
import styles from "./RemoteWorkspace.module.css";

type Choice = { value: string; label: string; detail?: string; group?: string };

export function RemoteChoiceMenu({ label, value, choices, triggerText, disabled, above, searchable = false, grouped = false, sizing = "wide", onChange }: {
  label: string;
  value: string;
  choices: Choice[];
  triggerText?: string;
  disabled?: boolean;
  above?: boolean;
  searchable?: boolean;
  grouped?: boolean;
  sizing?: "anchor" | "compact" | "wide";
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const current = choices.find(choice => choice.value === value);
  const groups = new Map<string, Choice[]>();
  if (grouped) for (const choice of choices) {
    const group = choice.group ?? "";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)?.push(choice);
  }
  const widthClass = { anchor: styles.anchorMenu, compact: styles.compactMenu, wide: styles.wideMenu }[sizing];
  const changeOpen = (next: boolean) => { setOpen(next); if (!next) setQuery(""); };
  const renderChoice = (choice: Choice) => <CommandItem key={choice.value} value={`choice:${choice.value}`}
    keywords={[choice.label, choice.detail ?? "", choice.group ?? ""]}
    className={styles.menuRow} onSelect={() => { changeOpen(false); onChange(choice.value); }}>
    <span className="min-w-0 flex-1 truncate">{choice.label}</span>
    {choice.detail && <LabelTooltip content={choice.detail}><span className="min-w-0 max-w-[65%] truncate text-[11px] text-[var(--text-muted)]">{choice.detail}</span></LabelTooltip>}
    {choice.value === value && <span aria-hidden="true" className="text-[var(--text-muted)]">✓</span>}
  </CommandItem>;
  return <Popover open={open} onOpenChange={changeOpen} modal={false}>
    <PopoverTrigger type="button" disabled={disabled} aria-label={label} className={`${styles.control} ${above ? "" : styles.projectControl}`}>
      <span className="min-w-0 truncate">{triggerText ?? current?.label ?? label}</span>
      {!above && current?.detail && <span className="min-w-0 truncate text-[11px] font-normal text-[var(--text-muted)]">{current.detail}</span>}
      <Chevron />
    </PopoverTrigger>
    <PopoverContent aria-label={label} initialFocus={false} side={above ? "top" : "bottom"} align="start"
      className={`${styles.surface} ${widthClass} max-h-[var(--available-height)] overflow-hidden p-0`}>
      <Command aria-label={label}>
        {searchable && <CommandInput className={styles.search} placeholder={t("remote.filterOptions")} value={query} onValueChange={setQuery} />}
        <CommandList className={searchable ? "max-h-[min(280px,calc(var(--available-height)-42px))]" : "max-h-[min(280px,var(--available-height))]"}>
          {(!grouped || query.trim() || !choices.length) && <CommandEmpty className="text-[13px]">{t("remote.noOptions")}</CommandEmpty>}
          {grouped ? [...groups].map(([group, items]) => {
            const expanded = Boolean(query.trim()) || !collapsed.has(group);
            return <CommandGroup key={group} value={group} forceMount={!query.trim()} className={styles.modelGroup} heading={group}>
              <button type="button" className={styles.groupHeading} aria-expanded={expanded} disabled={Boolean(query.trim())}
                onClick={() => setCollapsed(previous => {
                  const next = new Set(previous);
                  if (next.has(group)) next.delete(group);
                  else next.add(group);
                  return next;
                })}>
                <Chevron />{group}
              </button>
              {expanded && items.map(renderChoice)}
            </CommandGroup>;
          }) : choices.map(renderChoice)}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}

export function RemoteAddMenu({ commands, disabled, onCommand, onFiles, onCopy }: {
  commands: Array<{ name: string; description?: string }>;
  disabled?: boolean;
  onCommand: (name: string) => void;
  onFiles?: () => void;
  onCopy?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const builtinDescriptions: Record<string, string> = { compact: "chat.commandCompact", name: "chat.commandName", copy: "chat.commandCopy" };
  const select = (callback: () => void) => { setOpen(false); callback(); };
  return <Popover open={open} onOpenChange={setOpen} modal={false}>
    <PopoverTrigger type="button" className={`${styles.control} ${styles.addControl}`} disabled={disabled} aria-label={t("chat.addCommandMenu")}>
      <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <path d="M5 12h14M12 5v14" />
      </svg>
    </PopoverTrigger>
    <PopoverContent aria-label={t("chat.addCommandMenu")} initialFocus={false} align="start" side="top" sideOffset={8}
      className={`${styles.surface} w-[min(440px,calc(100vw-24px))] max-h-[var(--available-height)] overflow-hidden p-0`}>
      <Command>
        <CommandInput className={styles.search} placeholder={t("remote.searchCommands")} />
        <CommandList className="max-h-[min(300px,calc(var(--available-height)-42px))]">
          <CommandEmpty className="text-[13px]">{t("chat.noMatchingCommands")}</CommandEmpty>
          {onFiles && <CommandGroup heading={t("chat.add")}>
            <CommandItem className={styles.menuRow} value="files" keywords={[t("chat.addFiles")]} onSelect={() => select(onFiles)}>
              <FolderIcon size={14} /><span>{t("chat.addFiles")}</span>
            </CommandItem>
          </CommandGroup>}
          {(commands.length > 0 || onCopy) && <CommandGroup heading={t("remote.commands")}>
            {[...(onCopy ? [{ name: "copy" }] : []), ...commands].map(command => {
              const description = command.description ?? (builtinDescriptions[command.name] ? t(builtinDescriptions[command.name]) : "");
              return <CommandItem key={command.name} value={command.name} keywords={[description]} className={styles.menuRow}
                onSelect={() => select(command.name === "copy" && onCopy ? onCopy : () => onCommand(command.name))}>
                <span className="shrink-0">/{command.name}</span>
                {description && <span className="min-w-0 truncate text-[11px] text-[var(--text-muted)]">{description}</span>}
              </CommandItem>;
            })}
          </CommandGroup>}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}

function Chevron() {
  return <svg className="shrink-0" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4 6 4 4 4-4" />
  </svg>;
}
