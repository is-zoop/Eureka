import type { McpServerEntry } from "@earendil-works/pi-coding-agent";
import { readHazeRegistry, type HazeManagedInstall } from "@/server/extensions/haze-registry";
import { pluginMcpName, validatedPluginRoot } from "@/server/extensions/haze-plugin-resources";
import { loadNativeMcpConfig } from "@/server/mcp/session-mcp";
import type { HazeMcpIdentity } from "@/server/mcp/haze-native-mcp-auth";
import type { SubagentConnectorOption } from "../shared/subagent-capabilities";
import { canonicalJson, capabilityDigest } from "./subagent-capability-files";
import { currentSubagentIdentity } from "./subagent-capability-identity";

export interface SubagentMcpSource extends SubagentConnectorOption {
  entry: McpServerEntry;
  revision: string;
  pluginRevision?: string;
  organization: boolean;
  identity?: HazeMcpIdentity;
  authenticate?: boolean;
  atlas?: boolean;
}

export const hazePluginId = (install: HazeManagedInstall) =>
  capabilityDigest("haze-plugin", install.plugin!.source, install.capabilityId);
export const hazePluginRevision = (install: HazeManagedInstall) =>
  capabilityDigest(install.plugin!.digest, install.plugin!.subject, install.version);

export function listSubagentConnectors(agentDir: string): SubagentMcpSource[] {
  const identity = currentSubagentIdentity();
  const records: SubagentMcpSource[] = loadNativeMcpConfig(agentDir, false).servers
    .filter(entry => entry.scope === "global")
    .map(entry => ({
      id: capabilityDigest("global-mcp", entry.name), label: entry.name, entry,
      description: entry.config.description,
      revision: capabilityDigest(canonicalJson(entry.config)),
      transport: "url" in entry.config ? "http" : "stdio",
      organization: false,
      status: entry.config.enabled === false || entry.config.exposure === "hidden" && !Object.values(entry.config.toolExposure ?? {}).some(item => item !== "hidden")
        ? "disabled" : undefined,
    }));
  function addHaze(install: HazeManagedInstall, name: string, label: string, url: string, authenticate: boolean, pluginId?: string, available = true, atlas = false) {
    if (!URL.canParse(url)) return;
    const target = new URL(url);
    if (!["https:", "http:"].includes(target.protocol) || target.username || target.password) return;
    const plugin = install.plugin;
    const allowedAccount = identity && (!plugin || (plugin.subject === identity.subject && plugin.source === identity.source));
    records.push({
      id: capabilityDigest("haze-mcp", plugin?.source ?? "", install.capabilityId, name),
      label, entry: { name, config: { url }, source: "haze", scope: "global" }, transport: "http",
      ...(install.type === "MCP" ? { organizationCapability: { capabilityId: install.capabilityId } } : {}),
      organization: true, identity, authenticate, pluginId, pluginRevision: plugin ? hazePluginRevision(install) : undefined,
      ...(atlas ? { atlas } : {}),
      revision: capabilityDigest(url, install.version, plugin?.digest, identity?.source, identity?.subject, authenticate),
      status: install.disabled ? "disabled" : !allowedAccount ? "needsAuth"
        : !available || plugin && authenticate && !plugin.approvedUrls.includes(url) ? "unavailable" : undefined,
    });
  }
  for (const install of readHazeRegistry(agentDir, "global").installs) {
    if (install.scope !== "global") continue;
    if (install.type === "MCP" && install.serverUrl) {
      const name = /^[A-Za-z0-9_-]+$/.test(install.name) ? install.name : "haze_mcp_" + capabilityDigest(install.capabilityId).slice(0, 12);
      addHaze(install, name, install.name, install.serverUrl, true);
    }
    if (install.type === "Plugin" && install.plugin && !install.plugin.manifest.automation) {
      let available = true;
      try { validatedPluginRoot(agentDir, install); } catch { available = false; }
      for (const server of install.plugin.manifest.servers) {
        const atlas = install.plugin.manifest.name === "atlas-ask" && server.name === "atlas" && server.auth === "haze-personal-credential";
        addHaze(install, pluginMcpName(install, server.name), install.name + " · " + server.name,
          server.url, Boolean(server.auth), hazePluginId(install), available, atlas);
      }
    }
  }
  return records;
}
