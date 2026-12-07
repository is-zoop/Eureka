import type { OrganizationCapabilityRef } from "@/features/extensions/shared/organization-capability";

export type SubagentCapabilityKind = "plugin" | "skill" | "script" | "mcp";
export type ScriptRuntime = "node" | "python" | "powershell" | "bash";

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
