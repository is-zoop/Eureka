"use client";

import type { CSSProperties, ReactNode, Ref } from "react";
import { XIcon } from "lucide-react";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import type { ComposerPlugin } from "@/features/extensions/shared/plugin-selection";
import { OrganizationCapabilityIcon } from "../../extensions/ui/OrganizationCapabilityIcon";
import { AutomationIcon } from "../../automation/ui/AutomationIcon";
import { AutomationAppIcon } from "../../automation/ui/AutomationAppIcon";
import type { SlashCommandInfo } from "@/features/chat/client/useAgentSession";
import { composerCommandLabel } from "@/features/chat/shared/composer-command";
import { RECORD_REPLAY_COMMAND } from "@/features/browser-recording/shared/recording-command";
import { RecordingCommandIcon } from "@/features/browser-recording/ui/RecordingCommandIcon";

export type SlashCommandPaletteItem = SlashCommandInfo | {
  name: string;
  labelKey: string;
  description: string;
  source: "builtin";
} | {
  name: string; description: string; source: "plugin"; plugin: ComposerPlugin;
};

export type SlashCommandSource = SlashCommandPaletteItem["source"];

export const BUILTIN_SLASH_COMMANDS: SlashCommandPaletteItem[] = [
  { name: RECORD_REPLAY_COMMAND, labelKey: "browserRecording.command", description: "browserRecording.description", source: "builtin" },
  { name: "automation", labelKey: "automation.command.label", description: "automation.command.description", source: "builtin" },
  { name: "compact", labelKey: "chat.commandCompactLabel", description: "chat.commandCompact", source: "builtin" },
  { name: "reload", labelKey: "chat.commandReloadLabel", description: "chat.commandReload", source: "builtin" },
  { name: "name", labelKey: "chat.commandNameLabel", description: "chat.commandName", source: "builtin" },
  { name: "session", labelKey: "chat.commandSessionLabel", description: "chat.commandSession", source: "builtin" },
  { name: "copy", labelKey: "chat.commandCopyLabel", description: "chat.commandCopy", source: "builtin" },
];

type CommandPaletteSource = "builtin" | "plugin" | "extension" | "skill";

export function getSlashLabel(command: SlashCommandPaletteItem, t: (key: string) => string): string {
  if (command.source === "builtin") return t(command.labelKey);
  return command.source === "plugin" ? command.name : composerCommandLabel(command.name);
}

export function CommandPaletteIcon({ kind, commandName }: { kind: "add" | "plan" | CommandPaletteSource; commandName?: string }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };

  if (kind === "builtin") {
    switch (commandName) {
      case "automation":
        return <AutomationIcon size={16} />;
      case RECORD_REPLAY_COMMAND:
        return <RecordingCommandIcon />;
      case "compact":
        return <svg {...common}><path d="m4 4 5 5M4 9h5V4m11 16-5-5m5 0h-5v5" /></svg>;
      case "copy":
        return <svg {...common}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>;
      case "name":
        return <svg {...common}><path d="m16 3 5 5L8 21H3v-5L16 3ZM13 6l5 5" /></svg>;
      case "reload":
        return <svg {...common}><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 6.1a8 8 0 0 1 13.2 3.2L20 12M4 12l.7 2.7a8 8 0 0 0 13.2 3.2" /></svg>;
      case "session":
        return <svg {...common}><path d="M4 3v17h17M9 16v-4M14 16V8M19 16V5" /></svg>;
    }
  }

  if (kind === "add") {
    return <svg {...common}><path d="m21.4 11.6-9.2 9.2a6 6 0 0 1-8.5-8.5l10-10a4 4 0 0 1 5.7 5.7l-10 10a2 2 0 0 1-2.8-2.8l9.2-9.2" /></svg>;
  }
  if (kind === "plan") {
    return <svg {...common}><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" /><path d="M9 18h6" /><path d="M10 22h4" /></svg>;
  }
  if (kind === "extension") {
    return <svg {...common}><path d="M17 19a1 1 0 0 1-1-1v-2a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2a1 1 0 0 1-1 1z" /><path d="M17 21v-2" /><path d="M19 14V6.5a1 1 0 0 0-7 0v11a1 1 0 0 1-7 0V10" /><path d="M21 21v-2" /><path d="M3 5V3" /><path d="M4 10a2 2 0 0 1-2-2V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2a2 2 0 0 1-2 2z" /><path d="M7 5V3" /></svg>;
  }
  if (kind === "skill") {
    return <svg {...common}><path d="M12 5v16" /><path d="M16 13h2" /><path d="M16 9h2" /><path d="M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z" /><path d="M6 13h2" /><path d="M6 9h2" /></svg>;
  }
  return <svg {...common}><path d="M10 22v-8" /><path d="M2.336 8.89 10 14l11.715-7.029" /><path d="M22 14a2 2 0 0 1-.971 1.715l-10 6a2 2 0 0 1-2.138-.05l-6-4A2 2 0 0 1 2 16v-6a2 2 0 0 1 .971-1.715l10-6a2 2 0 0 1 2.138.05l6 4A2 2 0 0 1 22 8z" /></svg>;
}

export function SlashCommandPaletteIcon({ command, source }: { command: SlashCommandPaletteItem; source: CommandPaletteSource }) {
  if (command.source === "plugin") {
    const { automation, automationIcon } = command.plugin;
    if (automation && automationIcon) return <AutomationAppIcon app={{ id: automation.id, managedPlugin: automationIcon.managedPlugin, presentation: automationIcon.presentation }} identity={automationIcon.identity} size={16} />;
    return command.plugin.capabilityId.startsWith("automation:") ? <AutomationIcon size={16} /> : <OrganizationCapabilityIcon capability={command.plugin} size={16} />;
  }
  if ("organizationCapability" in command && command.organizationCapability)
    return <OrganizationCapabilityIcon capability={command.organizationCapability} size={16} type={command.source === "skill" ? "Skill" : "MCP"} />;
  return <CommandPaletteIcon kind={source} commandName={command.source === "builtin" ? command.name : undefined} />;
}

type CommandChipProps = {
  command: SlashCommandPaletteItem;
  label: string;
  icon?: ReactNode;
  editorRef?: Ref<HTMLSpanElement>;
  remove?: { label: string; disabled: boolean; action: () => void };
  disclosure?: { expanded: boolean; action: () => void };
};

const inlineChipStyle: CSSProperties = {
  display: "inline-flex", alignItems: "center", gap: 6,
  height: "max(28px, var(--message-line-height))", boxSizing: "border-box", padding: "2px 6px 2px 8px",
  border: "1px solid color-mix(in srgb, var(--accent) 12%, var(--border))", borderRadius: "var(--radius-card)",
  background: "color-mix(in srgb, var(--accent) 7%, var(--bg-panel))", color: "var(--accent)",
  fontWeight: 600, fontSize: "var(--message-font-size)", lineHeight: "20px",
};

export function CommandChip({ command, label, icon, editorRef, remove, disclosure }: CommandChipProps) {
  const builtIn = command.source === "builtin";
  const source = command.source === "prompt" ? "builtin" : command.source;
  const className = builtIn ? "composer-command-chip" : "composer-command-chip message-resource-tag message-resource-capability";
  const contents = <>
    {icon ?? <SlashCommandPaletteIcon command={command} source={source} />}
    <span className="message-resource-label" style={builtIn ? undefined : { fontWeight: 500 }}>{label}</span>
  </>;
  if (disclosure) {
    const invocation = `/${command.name}`;
    return <LabelTooltip content={invocation}>
      <button type="button" className={className} style={inlineChipStyle} aria-label={invocation} aria-expanded={disclosure.expanded} onClick={disclosure.action}>{contents}</button>
    </LabelTooltip>;
  }
  return <LabelTooltip content={label}>
    <span
      ref={editorRef}
      className={className}
      data-builtin={builtIn || undefined}
      style={editorRef ? { ...inlineChipStyle, position: "absolute", top: 0, left: 0, zIndex: 1, pointerEvents: "auto", maxWidth: "calc(100% - 48px)" }
        : builtIn ? undefined : inlineChipStyle}
    >
      {contents}
      {remove && <button type="button" disabled={remove.disabled} onClick={remove.action} aria-label={remove.label}
        style={editorRef ? { display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0, width: 20, height: 20, border: 0, borderRadius: 4, background: "transparent", color: "inherit", cursor: remove.disabled ? "default" : "pointer" } : undefined}>
        {editorRef ? "×" : <XIcon size={12} aria-hidden="true" />}
      </button>}
    </span>
  </LabelTooltip>;
}
