import { SubagentError } from "@/features/subagents/server/subagent-store";
import type { SubagentCapabilityCatalog, SubagentCapabilityGrant } from "../shared/subagent-capabilities";
import type { SubagentDefinition } from "../shared/subagent";
import { canonicalJson, capabilityFile } from "./subagent-capability-files";
import { hasCapabilityPrerequisites, listCapabilityResources, selectedCapability, toCapabilityOption } from "./subagent-capability-catalog";
import { discoveredMcpTools } from "./subagent-mcp";
import { listSubagentConnectors } from "./subagent-mcp-sources";

function sameConnector(declared: { url?: unknown; command?: unknown; args?: unknown }, config: ReturnType<typeof listSubagentConnectors>[number]["entry"]["config"]) {
  if ("url" in config && typeof declared.url === "string" && URL.canParse(declared.url)) {
    return new URL(declared.url).href === new URL(config.url).href;
  }
  return "command" in config && declared.command === config.command && canonicalJson(declared.args ?? []) === canonicalJson(config.args ?? []);
}

export async function subagentCapabilityCatalog(agentDir: string): Promise<SubagentCapabilityCatalog> {
  const resources = await listCapabilityResources(agentDir);
  const connectors = listSubagentConnectors(agentDir);
  const associations = new Map<string, Set<string>>();
  for (const plugin of resources) {
    if (plugin.kind !== "plugin" || !plugin.root || plugin.status) continue;
    for (const path of ["mcp.json", ".mcp.json"]) {
      try {
        const { mcpServers } = JSON.parse(capabilityFile(plugin.root, path, 256 * 1024).data.toString("utf8"));
        for (const connector of connectors) {
          const config = mcpServers?.[connector.entry.name];
          if (connector.organization || !config || !sameConnector(config, connector.entry.config)) continue;
          const aliases = associations.get(connector.id) ?? new Set<string>();
          aliases.add(plugin.id);
          associations.set(connector.id, aliases);
        }
      } catch { /* A local package's declaration does not install or authorize a server. */ }
    }
  }
  return {
    options: [...resources.map(toCapabilityOption), ...connectors.flatMap(discoveredMcpTools)],
    connectors: connectors.map(({ id, label, description, organizationCapability, transport, pluginId, status }) => ({
      id, label, description, organizationCapability, transport, pluginId, status,
      ...(associations.has(id) ? { associatedPluginIds: [...associations.get(id)!] } : {}),
    })),
  };
}

export async function validateSubagentCapabilities(
  agentDir: string,
  profile: Pick<SubagentDefinition, "capabilities" | "skills">,
  previous?: SubagentDefinition,
) {
  const grants = profile.capabilities ?? [];
  if (!grants.length) return [];
  const resources = await listCapabilityResources(agentDir);
  const connectors = listSubagentConnectors(agentDir);
  return grants.map(ref => {
    const retained = previous?.capabilities?.find(item =>
      item.kind === ref.kind && item.id === ref.id && item.revision === ref.revision && item.serverId === ref.serverId);
    if (retained) return retained;
    let current: SubagentCapabilityGrant | undefined;
    if (ref.kind === "mcp") {
      const connector = connectors.find(item => item.id === ref.serverId && !item.status);
      if (connector && (!connector.pluginId || selectedCapability(profile, "plugin", connector.pluginId, connector.pluginRevision!))) {
        current = discoveredMcpTools(connector).find(item => item.id === ref.id && item.revision === ref.revision);
      }
    } else {
      const resource = resources.find(item => item.kind === ref.kind && item.id === ref.id && item.revision === ref.revision);
      if (resource && (!resource.status || resource.status === "missingRuntime") && hasCapabilityPrerequisites(profile, resource, resources)) current = resource;
    }
    if (!current) throw new SubagentError("invalidCapability", 409);
    const { kind, id, revision, label, serverId } = current;
    return { kind, id, revision, label, ...(serverId ? { serverId } : {}) };
  });
}
