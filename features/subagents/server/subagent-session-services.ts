import { createAgentSessionServices, SettingsManager } from "@earendil-works/pi-coding-agent";
import { getProviderModelRuntime } from "@/server/models/provider-model-runtime";
import type { SubagentDefinition } from "../shared/subagent";
import { SUBAGENT_PROGRESS_INSTRUCTIONS } from "../shared/subagent";
import { createSubagentCapabilities } from "./subagent-capability-runtime";
import { SUBAGENT_KNOWLEDGE_INSTRUCTIONS } from "./subagent-knowledge-tool";

export function createSubagentSessionServices(agentDir: string, cwd: string, bot: SubagentDefinition, capabilities: ReturnType<typeof createSubagentCapabilities>) {
  return getProviderModelRuntime(agentDir).then(modelRuntime => createAgentSessionServices({
    cwd, agentDir, modelRuntime,
    settingsManager: SettingsManager.inMemory({
      ...SettingsManager.create(agentDir, agentDir, { projectTrusted: false }).getGlobalSettings(),
      packages: [],
    }),
    resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, noThemes: true,
      extensionFactories: [capabilities.activate],
      systemPrompt: [bot.systemPrompt, SUBAGENT_KNOWLEDGE_INSTRUCTIONS, SUBAGENT_PROGRESS_INSTRUCTIONS].join("\n\n"),
    },
    resourceLoaderReloadOptions: { resolveProjectTrust: async () => false },
  }));
}
