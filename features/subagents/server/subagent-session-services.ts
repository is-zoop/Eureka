import { createAgentSessionServices, SettingsManager, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { PLAN_MODE_QUESTION_TOOL } from "@/features/chat/shared/plan-mode";
import { EUREKA_WRITE_DIFF_EXTENSION } from "@/features/files/server/write-diff";
import { EUREKA_SUBAGENT_BROWSER_OPEN_EXTENSION } from "@/server/agent/browser-open-extension";
import { BROWSER_OPEN_TOOLS } from "@/server/agent/browser-open-tools";
import { EUREKA_IMAGE_GENERATION_EXTENSION, IMAGE_GENERATION_TOOL } from "@/server/agent/image-generation-extension";
import { EUREKA_SUBAGENT_CLARIFICATION_EXTENSION } from "@/server/agent/subagent-clarification-extension";
import { getProviderModelRuntime } from "@/server/models/provider-model-runtime";
import type { SubagentDefinition } from "../shared/subagent";
import { SUBAGENT_PROGRESS_INSTRUCTIONS } from "../shared/subagent";
import { SUBAGENT_LOCAL_ALLOWED_TOOLS, subagentToolPermissions } from "../shared/subagent-capabilities";
import { SUBAGENT_SCHEDULE_RESULT_TOOL, SUBAGENT_SCHEDULE_TOOL } from "../shared/subagent-schedule";
import { createSubagentCapabilities, SUBAGENT_MCP_TOOL, SUBAGENT_SCRIPT_TOOL, SUBAGENT_SKILL_TOOL } from "./subagent-capability-runtime";
import { SUBAGENT_KNOWLEDGE_INSTRUCTIONS, SUBAGENT_KNOWLEDGE_TOOL } from "./subagent-knowledge-tool";

export const SUBAGENT_SCHEDULE_ALLOWED_TOOLS: readonly string[] = [
  SUBAGENT_KNOWLEDGE_TOOL,
  SUBAGENT_MCP_TOOL,
  SUBAGENT_SCRIPT_TOOL,
  SUBAGENT_SKILL_TOOL,
  ...SUBAGENT_LOCAL_ALLOWED_TOOLS,
];

export const SUBAGENT_CHAT_ALLOWED_TOOLS: readonly string[] = [
  ...SUBAGENT_SCHEDULE_ALLOWED_TOOLS,
  SUBAGENT_SCHEDULE_TOOL,
  SUBAGENT_SCHEDULE_RESULT_TOOL,
  ...BROWSER_OPEN_TOOLS,
  IMAGE_GENERATION_TOOL,
  PLAN_MODE_QUESTION_TOOL,
];

export function createSubagentSessionServices(agentDir: string, cwd: string, bot: SubagentDefinition,
  capabilities: ReturnType<typeof createSubagentCapabilities>, chatExtension?: InlineExtension) {
  return getProviderModelRuntime(agentDir).then(modelRuntime => createAgentSessionServices({
    cwd, agentDir, modelRuntime,
    settingsManager: SettingsManager.inMemory({
      ...SettingsManager.create(agentDir, agentDir, { projectTrusted: false }).getGlobalSettings(),
      packages: [],
    }),
    resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, noThemes: true,
      extensionFactories: [
        capabilities.activate,
        ...(chatExtension ? [
          EUREKA_WRITE_DIFF_EXTENSION,
          chatExtension,
          EUREKA_SUBAGENT_BROWSER_OPEN_EXTENSION,
          EUREKA_IMAGE_GENERATION_EXTENSION,
          EUREKA_SUBAGENT_CLARIFICATION_EXTENSION,
        ] : []),
      ],
      systemPrompt: [bot.systemPrompt, ...(subagentToolPermissions(bot).knowledge ? [SUBAGENT_KNOWLEDGE_INSTRUCTIONS] : []), SUBAGENT_PROGRESS_INSTRUCTIONS].join("\n\n"),
    },
    resourceLoaderReloadOptions: { resolveProjectTrust: async () => false },
  }));
}
