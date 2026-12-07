"use client";

import { CommandRequestCache } from "@/features/chat/shared/command-request-cache";
import { fetchLocalRead } from "@/features/files/server/local-read";

export type SelectedModel = { provider: string; modelId: string };
export type ModelCatalog = {
  models: Record<string, string>;
  modelList?: { id: string; name: string; provider: string }[];
  defaultModel?: SelectedModel | null;
  thinkingLevels?: Record<string, string[]>;
  thinkingLevelMaps?: Record<string, Record<string, string | null>>;
  thinkingLevelPins?: Record<string, string>;
  modelError?: string;
  modelScopeWarnings?: string[];
};

// This cache survives composer remounts. Each mount still revalidates.
const catalogCache = new CommandRequestCache<ModelCatalog>(0, 32);
type GlobalModelCatalog = ModelCatalog & { modelList: NonNullable<ModelCatalog["modelList"]> };
const globalCatalogKey = "/api/models?scope=global";
const globalCatalogCache = new CommandRequestCache<GlobalModelCatalog>(60_000, 1);
export const MODEL_CATALOG_UPDATED_EVENT = "eureka-models-updated";

async function fetchModelCatalog(url: string): Promise<ModelCatalog> {
  const response = await fetchLocalRead(url, { timeoutMs: 15_000 });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const catalog = await response.json() as ModelCatalog;
  if (catalog.modelError && !catalog.modelList?.length) throw new Error(catalog.modelError);
  return catalog;
}

export function getCachedModelCatalog(cwd: string): ModelCatalog | undefined {
  return catalogCache.peek(cwd);
}

export function loadModelCatalog(cwd: string, force = false): Promise<ModelCatalog> {
  const url = cwd ? `/api/models?cwd=${encodeURIComponent(cwd)}` : "/api/models";
  return catalogCache.load(cwd, () => fetchModelCatalog(url), force);
}

export function getCachedGlobalModelCatalog(): GlobalModelCatalog | undefined {
  return globalCatalogCache.peek(globalCatalogKey);
}

export function loadGlobalModelCatalog(force = false): Promise<GlobalModelCatalog> {
  return globalCatalogCache.load(globalCatalogKey, async () => {
    const catalog = await fetchModelCatalog(globalCatalogKey);
    if (!Array.isArray(catalog.modelList)) throw new Error("Invalid model catalog");
    return { ...catalog, modelList: catalog.modelList };
  }, force);
}

export function notifyModelCatalogUpdated() {
  globalCatalogCache.expire(globalCatalogKey);
  window.dispatchEvent(new Event(MODEL_CATALOG_UPDATED_EVENT));
}

export function getCatalogDefaultModel(catalog: ModelCatalog | undefined): SelectedModel | null {
  const configured = catalog?.defaultModel;
  const model = (configured && catalog?.modelList?.find((item) => (
    item.id === configured.modelId && item.provider === configured.provider
  ))) || catalog?.modelList?.[0];
  return model ? { provider: model.provider, modelId: model.id } : null;
}

export function getCatalogThinkingPin(catalog: ModelCatalog | undefined, model: SelectedModel | null): string | undefined {
  return model ? catalog?.thinkingLevelPins?.[`${model.provider}/${model.modelId}`] : undefined;
}
