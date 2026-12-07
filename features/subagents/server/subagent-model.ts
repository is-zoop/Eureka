import { clampThinkingLevel } from "@earendil-works/pi-ai";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import { selectInitialModelScope, type ModelScopeResult } from "@/server/models/model-scope";
import type { SubagentDefinition } from "../shared/subagent";

export function selectSubagentModel(
  profile: Pick<SubagentDefinition, "model" | "thinkingLevel">,
  scope: ModelScopeResult,
  settings: SettingsManager,
) {
  const defaultProvider = settings.getDefaultProvider();
  const defaultModelId = settings.getDefaultModel();
  const selection = selectInitialModelScope(scope, {
    requestedModel: profile.model ?? undefined,
    defaultModel: defaultProvider && defaultModelId ? { provider: defaultProvider, modelId: defaultModelId } : undefined,
    thinkingLevel: profile.thinkingLevel ?? undefined,
    fallbackToAvailable: true,
  });
  const { model } = selection;
  if (!model) return selection;
  const level = selection.thinkingLevel ?? settings.getModelThinkingLevel(model.provider, model.id)
    ?? settings.getDefaultThinkingLevel() ?? "medium"; // Pi's default when no preference is set.
  return { ...selection, thinkingLevel: clampThinkingLevel(model, level) };
}
