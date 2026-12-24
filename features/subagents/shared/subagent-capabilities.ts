import { getToolNamesForPreset, TOOL_PRESET_VALUES, type ToolPreset } from "../../chat/shared/tool-presets";
import type { OrganizationCapabilityRef } from "../../extensions/shared/organization-capability";
import { commandTools, type CommandEnvironment } from "../../settings/shared/command-environment";

export type SubagentCapabilityKind = "plugin" | "skill" | "script" | "mcp";
export type ScriptRuntime = "node" | "python" | "powershell" | "bash";

export const SUBAGENT_TOOL_PERMISSION_KEYS = ["knowledge", "skills", "mcpRead", "mcpOther", "scripts"] as const;
export type SubagentToolPermissions = Record<(typeof SUBAGENT_TOOL_PERMISSION_KEYS)[number], boolean>;

export const SUBAGENT_LOCAL_ALLOWED_TOOLS: readonly string[] = [
  "read",
  "write",
  "edit",
  "grep",
  "find",
  "ls",
  "bash",
  "powershell",
];

export const SUBAGENT_TOOL_PRESETS: Readonly<Record<ToolPreset, Readonly<SubagentToolPermissions>>> = {
  none: { knowledge: false, skills: false, mcpRead: false, mcpOther: false, scripts: false },
  "read-only": { knowledge: true, skills: true, mcpRead: true, mcpOther: false, scripts: false },
  default: { knowledge: true, skills: true, mcpRead: true, mcpOther: true, scripts: false },
  full: { knowledge: true, skills: true, mcpRead: true, mcpOther: true, scripts: true },
};

export function subagentToolPreset(permissions: SubagentToolPermissions): ToolPreset | undefined {
  return TOOL_PRESET_VALUES.find(preset => SUBAGENT_TOOL_PERMISSION_KEYS.every(key => permissions[key] === SUBAGENT_TOOL_PRESETS[preset][key]));
}

export function subagentLocalTools(permissions: SubagentToolPermissions, environment: CommandEnvironment): string[] {
  // Disabling only knowledge must not change the command/file preset.
  const preset = subagentToolPreset(permissions) ?? subagentToolPreset({ ...permissions, knowledge: true });
  if (preset === "none") return [];
  if (preset) return commandTools(getToolNamesForPreset(preset), environment);
  if (permissions.scripts || permissions.mcpOther) {
    return commandTools(getToolNamesForPreset("default"), environment);
  }
  if (permissions.knowledge || permissions.skills || permissions.mcpRead) {
    return getToolNamesForPreset("read-only");
  }
  return [];
}

export function subagentToolPermissions(profile?: {
  toolPermissions?: SubagentToolPermissions;
  capabilities?: readonly SubagentCapabilityGrant[];
  connectorIds?: readonly string[];
}): SubagentToolPermissions {
  if (!profile) return { ...SUBAGENT_TOOL_PRESETS.default };
  if (profile.toolPermissions) {
    const permissions = profile.toolPermissions;
    // Preserve the explicit no-tools preset, including for existing profiles.
    return Object.values(permissions).some(Boolean) ? { ...permissions, knowledge: true } : permissions;
  }
  const hasExplicitMcp = profile.connectorIds?.length || profile.capabilities?.some(grant => grant.kind === "mcp");
  return { ...SUBAGENT_TOOL_PRESETS[hasExplicitMcp ? "default" : "read-only"] };
}

export interface SubagentCapabilityGrant {
  kind: SubagentCapabilityKind;
  id: string;
  revision: string;
  label: string;
  /** Owning connector for MCP tools. Resolved by the server. */
  serverId?: string;
}

export interface SubagentCapabilityOption extends SubagentCapabilityGrant {
  description?: string;
  version?: string;
  organizationCapability?: OrganizationCapabilityRef;
  pluginId?: string;
  skillId?: string;
  runtime?: ScriptRuntime;
  status?: "disabled" | "needsAuth" | "missingRuntime" | "unavailable";
  readOnly?: boolean;
}

export interface SubagentConnectorOption {
  id: string;
  label: string;
  description?: string;
  organizationCapability?: OrganizationCapabilityRef;
  transport: "http" | "stdio";
  pluginId?: string;
  associatedPluginIds?: string[];
  status?: SubagentCapabilityOption["status"];
}

export interface SubagentCapabilityCatalog {
  options: SubagentCapabilityOption[];
  connectors: SubagentConnectorOption[];
}
