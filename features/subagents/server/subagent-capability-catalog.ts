import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync, lstatSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DefaultPackageManager, loadSkillsFromDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { isPathWithinRoots } from "@/lib/path-security";
import { readHazeRegistry } from "@/server/extensions/haze-registry";
import { validatedPluginRoot } from "@/server/extensions/haze-plugin-resources";
import type { SubagentCapabilityGrant, SubagentCapabilityOption } from "../shared/subagent-capabilities";
import type { SubagentDefinition } from "../shared/subagent";
import { capabilityDigest, capabilityFile } from "./subagent-capability-files";
import { currentSubagentIdentity } from "./subagent-capability-identity";
import { hazePluginId, hazePluginRevision } from "./subagent-mcp-sources";
import { discoverSubagentSkills } from "./subagent-resources";
import { findScriptInterpreter, scriptRuntime } from "./subagent-script";

export interface CapabilityResource extends SubagentCapabilityOption {
  root?: string;
  relative?: string;
  pluginRevision?: string;
  legacySkill?: boolean;
}

function scriptFiles(root: string) {
  const results: string[] = [];
  let remaining = 500;
  function walk(relative: string, depth: number) {
    const directory = join(root, relative);
    if (depth > 5 || !remaining || !existsSync(directory) || lstatSync(directory).isSymbolicLink() || !lstatSync(directory).isDirectory()) return;
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (!remaining) break;
      remaining--;
      const child = relative + "/" + item.name;
      if (item.isDirectory()) walk(child, depth + 1);
      if (item.isFile() && scriptRuntime(item.name)) results.push(child);
    }
  }
  walk("scripts", 0);
  return results;
}

export async function listCapabilityResources(agentDir: string): Promise<CapabilityResource[]> {
  const identity = currentSubagentIdentity();
  const output: CapabilityResource[] = [];
  const settings = SettingsManager.create(agentDir, agentDir, { projectTrusted: false });
  const packages = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager: settings });
  const disabled = new Set((settings.getGlobalSettings().packages ?? []).flatMap(item =>
    typeof item !== "string" && [item.extensions, item.skills, item.prompts, item.themes].every(list => list?.length === 0) ? [item.source] : []));
  const plugins = new Map<string, CapabilityResource>();
  for (const pkg of packages.listConfiguredPackages()) {
    if (pkg.scope !== "user") continue;
    const id = capabilityDigest("pi-plugin", pkg.source);
    let label = pkg.source.startsWith("npm:") ? pkg.source.slice(4) : basename(pkg.source);
    let root: string | undefined, version = "", description: string | undefined;
    try {
      if (pkg.installedPath) {
        const path = realpathSync(pkg.installedPath);
        root = lstatSync(path).isDirectory() ? path : dirname(path);
        if (existsSync(join(root, "package.json"))) {
          const manifest = JSON.parse(capabilityFile(root, "package.json").data.toString("utf8"));
          if (typeof manifest.name === "string") label = manifest.name;
          if (typeof manifest.version === "string") version = manifest.version;
          if (typeof manifest.description === "string") description = manifest.description.trim().slice(0, 2_000);
        }
      }
    } catch { root = undefined; }
    const option: CapabilityResource = {
      kind: "plugin", id, revision: capabilityDigest(root, version, pkg.source), label: label.slice(0, 320), version, description, root,
      status: disabled.has(pkg.source) ? "disabled" : !root ? "unavailable" : undefined,
    };
    output.push(option);
    plugins.set(pkg.source, option);
  }

  const interpreters = new Map<string, boolean>();
  function addSkill(file: string, id: string, label: string, description: string, plugin?: CapabilityResource, legacySkill = false) {
    try {
      const root = dirname(file);
      const relative = basename(file);
      const scriptRevision = capabilityFile(root, relative, 128 * 1024).digest;
      const revision = capabilityDigest(scriptRevision, plugin?.revision);
      const owner = plugin ? { pluginId: plugin.id, pluginRevision: plugin.revision } : {};
      if (plugin) output.push({ kind: "skill", id, revision, label, description, root, relative, legacySkill, ...owner });
      for (const script of scriptFiles(root)) {
        try {
          const runtime = scriptRuntime(script);
          if (!runtime) continue;
          const executable = capabilityFile(root, script);
          if (!interpreters.has(runtime)) interpreters.set(runtime, Boolean(findScriptInterpreter(runtime)));
          output.push({
            kind: "script", id: capabilityDigest(id, script), revision: capabilityDigest(executable.digest, revision),
            label: (label + " · " + script).slice(0, 320), root, relative: script, skillId: id, runtime, ...owner,
            status: interpreters.get(runtime) ? undefined : "missingRuntime",
          });
        } catch { /* Skip files that are oversized, linked or no longer available. */ }
      }
    } catch { /* A missing or invalid Skill cannot grant script access. */ }
  }
  for (const skill of await discoverSubagentSkills(agentDir)) {
    const plugin = skill.packageSource ? plugins.get(skill.packageSource) : undefined;
    if (!plugin?.status) addSkill(skill.path, skill.id, skill.name, skill.description, plugin, true);
  }
  for (const install of readHazeRegistry(agentDir, "global").installs) {
    const plugin = install.plugin;
    if (install.scope !== "global" || install.type !== "Plugin" || !plugin || plugin.manifest.automation) continue;
    const owned = identity?.source === plugin.source && identity.subject === plugin.subject;
    const option: CapabilityResource = {
      kind: "plugin", id: hazePluginId(install), revision: hazePluginRevision(install), label: install.name.slice(0, 320), version: install.version,
      ...(owned ? { organizationCapability: { capabilityId: install.capabilityId, source: plugin.source } } : {}),
      status: install.disabled ? "disabled" : !owned ? "needsAuth" : undefined,
    };
    output.push(option);
    if (option.status) continue;
    try {
      const root = validatedPluginRoot(agentDir, install);
      for (const directory of plugin.manifest.skillDirectories) {
        const dir = realpathSync(resolve(root, directory));
        if (!isPathWithinRoots(dir, new Set([root]))) continue;
        for (const skill of loadSkillsFromDir({ dir, source: "global" }).skills) {
          if (skill.disableModelInvocation) continue;
          const path = realpathSync(skill.filePath);
          if (!isPathWithinRoots(path, new Set([root]))) continue;
          const id = createHash("sha256").update(process.platform === "win32" ? path.toLowerCase() : path).digest("hex");
          addSkill(path, id, skill.name, skill.description, option);
        }
      }
    } catch { option.status = "unavailable"; }
  }
  return [...new Map(output.map(option => [option.kind + ":" + option.id, option])).values()];
}

export function toCapabilityOption(resource: CapabilityResource): SubagentCapabilityOption {
  const { kind, id, revision, label, description, version, organizationCapability, pluginId, skillId, runtime, status } = resource;
  return { kind, id, revision, label, description, version, organizationCapability, pluginId, skillId, runtime, status };
}

export function selectedCapability(profile: Pick<SubagentDefinition, "capabilities">, kind: SubagentCapabilityGrant["kind"], id: string, revision: string) {
  return profile.capabilities?.some(item => item.kind === kind && item.id === id && item.revision === revision) ?? false;
}

export function hasCapabilityPrerequisites(profile: Pick<SubagentDefinition, "capabilities" | "skills">, resource: CapabilityResource, resources: CapabilityResource[]) {
  if (resource.pluginId && !selectedCapability(profile, "plugin", resource.pluginId, resource.pluginRevision!)) return false;
  if (resource.kind !== "script") return true;
  if (profile.skills.some(skill => skill.id === resource.skillId)) return true;
  if (!resource.pluginId) return false;
  const skill = resources.find(item => item.kind === "skill" && item.id === resource.skillId);
  return Boolean(skill && selectedCapability(profile, "skill", skill.id, skill.revision));
}
