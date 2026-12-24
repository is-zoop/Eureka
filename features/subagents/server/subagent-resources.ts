import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { DefaultPackageManager, loadSkills, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { OrganizationCapabilityRef } from "@/features/extensions/shared/organization-capability";
import type { SkillInfo } from "@/lib/api-types";
import { isPathWithinRoots } from "@/lib/path-security";
import { samePath } from "@/lib/paths";
import { SubagentError, writeSubagent } from "@/features/subagents/server/subagent-store";
import { pluginStorageRoot, readHazeRegistry } from "@/server/extensions/haze-registry";
import { annotateSkillsWithInstallInfo } from "@/server/extensions/skill-lock";
import { loadGlobalModels } from "@/server/models/available-models";
import { matchesSubagentModel, type SubagentDefinition, type SubagentInput, type SubagentSkillOption, type SubagentSkillOrigin } from "../shared/subagent";
import { subagentToolPermissions } from "../shared/subagent-capabilities";

export async function discoverSubagentSkills(agentDir: string) {
  const settingsManager = SettingsManager.create(agentDir, agentDir, { projectTrusted: false });
  const packageManager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager });
  // Cataloging abilities must not install packages or run their setup code.
  const resolved = await packageManager.resolve(async () => "skip");
  const paths = resolved.skills.flatMap(resource => {
    if (!resource.enabled || resource.metadata.scope !== "user") return [];
    try { return [{ path: realpathSync(resource.path), metadata: resource.metadata }]; }
    catch { return []; }
  });
  const { skills } = loadSkills({ cwd: agentDir, agentDir, includeDefaults: false, skillPaths: paths.map(item => item.path) });
  const annotatedSkills = annotateSkillsWithInstallInfo(skills as SkillInfo[], { cwd: agentDir, agentDir });
  const managedRoots = new Set([pluginStorageRoot(agentDir, "global")]);
  const orgSkillRoots: Array<{ root: string; capability: OrganizationCapabilityRef }> = [];
  const hazeSource = process.env.EUREKA_AUTH_HAZE_ISSUER?.replace(/\/$/, "");
  let globalSkillsBase: string | null = null;
  try { globalSkillsBase = realpathSync(resolve(agentDir, "skills")); } catch { /* No local skills directory yet. */ }
  for (const install of readHazeRegistry(agentDir, "global").installs) {
    // Enabled standalone organization skills already live in Pi's global skill paths.
    if (install.type === "Skill" && install.scope === "global" && !install.disabled) {
      if (install.skillPath && globalSkillsBase) {
        try {
          const root = realpathSync(install.skillPath);
          if (!samePath(root, globalSkillsBase) && isPathWithinRoots(root, new Set([globalSkillsBase]))) {
            orgSkillRoots.push({
              root,
              capability: { capabilityId: install.capabilityId, ...(hazeSource ? { source: hazeSource } : {}) },
            });
          }
        } catch { /* Missing or invalid registration cannot claim another skill's origin or icon. */ }
      }
      continue;
    }
    const root = install.type === "Skill" ? install.skillPath : install.plugin?.root;
    if (!root) continue;
    managedRoots.add(root);
    try { managedRoots.add(realpathSync(root)); } catch { /* A removed resource cannot be selected. */ }
  }
  orgSkillRoots.sort((a, b) => b.root.length - a.root.length);
  const options = new Map<string, SubagentSkillOption & { path: string; packageSource?: string }>();
  for (const skill of annotatedSkills) {
    if (skill.disableModelInvocation || isPathWithinRoots(skill.filePath, managedRoots)) continue;
    let path: string;
    try { path = realpathSync(skill.filePath); } catch { continue; }
    if (isPathWithinRoots(path, managedRoots)) continue;
    const id = createHash("sha256").update(process.platform === "win32" ? path.toLowerCase() : path).digest("hex");
    const owner = paths.find(item => isPathWithinRoots(path, new Set([item.path])))?.metadata;
    if (!owner) continue;
    const orgOwner = orgSkillRoots.find(({ root }) => isPathWithinRoots(path, new Set([root])));
    const isMarketPackage = owner.origin === "package" && /^(npm:|git:|https?:|github:)/i.test(owner.source);
    const origin: SubagentSkillOrigin = orgOwner ? "organization" : (skill.install || isMarketPackage) ? "market" : "local";
    options.set(id, {
      id, name: skill.name, description: skill.description, origin,
      ...(orgOwner ? { organizationCapability: orgOwner.capability } : {}),
      path, packageSource: owner.origin === "package" ? owner.source : undefined,
    });
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listSubagentSkills(agentDir: string): Promise<SubagentSkillOption[]> {
  return (await discoverSubagentSkills(agentDir)).map(({ id, name, description, origin, organizationCapability }) => ({
    id, name, description, origin, ...(organizationCapability ? { organizationCapability } : {}),
  }));
}

export async function saveSubagent(agentDir: string, input: SubagentInput, previous?: SubagentDefinition,
  bindings?: { request: Request; change: unknown }) {
  const { skillIds, model, thinkingLevel, connectorIds, capabilities, avatar, ...fields } = input;
  const addedConnectors = connectorIds?.filter(id => !previous?.connectorIds?.includes(id)) ?? [];
  if (addedConnectors.length) {
    const { listSubagentConnectors } = await import("./subagent-mcp-sources");
    const globalIds = new Set(listSubagentConnectors(agentDir).filter(connector => !connector.pluginId).map(connector => connector.id));
    if (addedConnectors.some(id => !globalIds.has(id))) throw new SubagentError("invalidConnector", 400);
  }
  const modelChanged = !matchesSubagentModel(model, previous?.model ?? null);
  const validateLevel = thinkingLevel != null && (modelChanged || thinkingLevel !== previous?.thinkingLevel);
  if ((model && modelChanged) || validateLevel) {
    const { modelList, modelError, defaultModel, thinkingLevels } = await loadGlobalModels(agentDir);
    if (model && modelChanged && !modelList.some(option => option.provider === model.provider && option.id === model.modelId)) {
      throw new SubagentError(modelError ? "modelsError" : "invalidModel", modelError ? 503 : 400);
    }
    const effectiveModel = model ?? defaultModel;
    if (validateLevel && (!effectiveModel || !thinkingLevels?.[`${effectiveModel.provider}:${effectiveModel.modelId}`]?.includes(thinkingLevel))) {
      throw new SubagentError(modelError ? "modelsError" : "invalidThinkingLevel", modelError ? 503 : 400);
    }
  }
  const availableSkills = new Map(previous?.skills.map(skill => [skill.id, skill]));
  if (skillIds.some(id => !availableSkills.has(id))) {
    for (const { id, name } of await listSubagentSkills(agentDir)) availableSkills.set(id, { id, name });
  }
  const skills = skillIds.map(id => {
    const skill = availableSkills.get(id);
    if (!skill) throw new SubagentError("invalidSkill", 400);
    return skill;
  });
  const approved = capabilities?.length
    ? await (await import("./subagent-capability-service")).validateSubagentCapabilities(agentDir, { capabilities, skills }, previous)
    : capabilities ?? previous?.capabilities;
  const commitBindings = bindings ? await (await import("./subagent-haze"))
    .prepareBindings(agentDir, bindings.request, bindings.change) : undefined;
  return writeSubagent(agentDir, { ...fields, model, skills, ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    ...(!previous && !fields.toolPermissions ? { toolPermissions: subagentToolPermissions() } : {}),
    ...(connectorIds !== undefined || !previous ? { connectorIds: connectorIds ?? [] } : {}),
    ...(approved ? { capabilities: approved } : {}) }, previous, avatar, commitBindings);
}
