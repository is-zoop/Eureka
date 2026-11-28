"use client";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { useEffect, useState } from "react";
import type { SelectedPlugin } from "@/features/extensions/shared/plugin-selection";
import type { SkillInfo } from "@/lib/api-types";
import type { AutomationAppIndex } from "@/features/automation/shared/automation-app";
import { exactSkillCapability, type DisplayReference } from "@/features/chat/shared/message-resources";
import { OrganizationCapabilityIcon } from "../../extensions/ui/OrganizationCapabilityIcon";
import { AutomationIcon } from "../../automation/ui/AutomationIcon";
import { FolderIcon, getFileIcon } from "../../files/ui/FileIcons";
import { useI18n } from "@/hooks/useI18n";
import { CommandChip, CommandPaletteIcon, getSlashLabel, type SlashCommandPaletteItem } from "./CommandChip";
const styles = {"row":"message-resource-tags","tag":"message-resource-tag","capability":"message-resource-capability","label":"message-resource-label","icon":"message-resource-icon"};

// Share in-flight metadata reads across history items. No AgentSession is started.
const pending = new Map<string, Promise<unknown>>();
function metadata<T>(url: string): Promise<T> {
  let request = pending.get(url);
  if (!request) {
    request = fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) }).then(async response => {
      if (!response.ok) throw new Error(); return response.json();
    });
    pending.set(url, request);
    const release = () => { if (pending.get(url) === request) pending.delete(url); };
    request.then(() => setTimeout(release, 15000), release);
  }
  return request as Promise<T>;
}
export function MessageCapabilityIcon({ plugin, skill, cwd }: { plugin?: SelectedPlugin; skill?: { name: string; location?: string }; cwd?: string }) {
  const [catalog, setCatalog] = useState<{ key: string; capability?: { capabilityId: string; source?: string } } | null>(null);
  const key = JSON.stringify([cwd, plugin?.source, plugin?.capabilityId, plugin?.digest, plugin?.subject, skill?.name, skill?.location]);
  const automation = plugin?.capabilityId.startsWith("automation:");
  useEffect(() => {
    if (!automation && !skill || skill && !cwd) return;
    let current = true;
    const load = automation
      ? metadata<AutomationAppIndex>(`/api/automation/apps${cwd ? `?${new URLSearchParams({ cwd })}` : ""}`).then(index => index.apps.find(app => `automation:${app.id}` === plugin?.capabilityId)?.managedPlugin)
      : metadata<{ skills: SkillInfo[] }>(`/api/skills?${new URLSearchParams({ cwd: cwd!, metadataOnly: "1" })}`).then(data => exactSkillCapability(data.skills ?? [], skill!.name, skill!.location));
    void load.then(capability => { if (current) setCatalog({ key, capability }); }).catch(() => { if (current) setCatalog({ key }); });
    return () => { current = false; };
  }, [key, automation, cwd, plugin?.capabilityId, skill]);
  if (plugin && !automation) return <OrganizationCapabilityIcon capability={plugin} size={16} />;
  const capability = catalog?.key === key ? catalog.capability : undefined;
  if (capability) return <OrganizationCapabilityIcon capability={capability} size={16} type={skill ? "Skill" : "Plugin"} />;
  return automation ? <AutomationIcon size={16} /> : <CommandPaletteIcon kind="skill" />;
}

export function MessageResourceTags({ plugins, references, command, skillLocation, cwd, expanded, onToggleSkill, onOpenReference }: {
  plugins: SelectedPlugin[]; references: DisplayReference[]; command?: SlashCommandPaletteItem;
  skillLocation?: string; cwd?: string; expanded: boolean; onToggleSkill: () => void; onOpenReference?: (reference: DisplayReference) => void;
}) {
  const { t } = useI18n();
  if (!plugins.length && !references.length && !command) return null;
  const commandLabel = command ? getSlashLabel(command, t) : "";
  const skill = command?.source === "skill";
  return <div className={styles.row}>
    {command && <CommandChip command={command} label={commandLabel}
      icon={skill && !command.organizationCapability ? <MessageCapabilityIcon skill={{ name: commandLabel, location: skillLocation }} cwd={cwd} /> : undefined}
      disclosure={skill ? { expanded, action: onToggleSkill } : undefined} />}
    {plugins.map(plugin => <span className={`${styles.tag} ${styles.capability}`} key={`${plugin.source}:${plugin.capabilityId}`}><MessageCapabilityIcon plugin={plugin} cwd={cwd} /><span className={styles.label}>{plugin.name}</span></span>)}
    {references.map(reference => {
      const name = reference.path.replace(/\\/g, "/").split("/").at(-1) || reference.path;
      return <LabelTooltip key={`${reference.isDir}:${reference.path}`} content={reference.path}><button type="button" className={styles.tag} aria-label={t("chat.openReference", { path: reference.path })} onClick={() => onOpenReference?.(reference)}><span className={styles.icon}>{reference.isDir ? <FolderIcon size={16} /> : getFileIcon(name, 16)}</span><span className={styles.label}>{name}{reference.isDir ? "/" : ""}</span></button></LabelTooltip>;
    })}
  </div>;
}
