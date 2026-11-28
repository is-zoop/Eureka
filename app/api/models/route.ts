import { stat } from "fs/promises";
import { resolve } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  loadModelsWithCache,
  withSafeModelLoadFailure,
  type ModelsData,
} from "@/server/models/models-cache";
import { loadModels } from "@/server/models/available-models";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/features/files/server/file-access";
import { refreshDueModelDiscoveries } from "@/server/models/model-discovery-refresh";
import { schedulePiCatalogSync } from "@/server/models/pi-catalog-sync";
import { isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const EMPTY_MODELS: ModelsData = {
  models: {},
  modelList: [],
  defaultModel: null,
  thinkingLevels: {},
  thinkingLevelMaps: {},
  thinkingLevelPins: {},
};

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  if (params.get("scope") === "global") {
    if (!isApiRequestAllowed(req)) return Response.json({ error: "Access denied" }, { status: 403 });
    if (params.has("cwd")) return Response.json({ error: "Global models do not accept a project directory" }, { status: 400 });
    // Settings belong to the installed user profile, not the packaged server's
    // working directory. Do not add installation paths to the file allow-list.
    const agentDir = getAgentDir();
    try {
      schedulePiCatalogSync();
      return Response.json(await loadModelsWithCache(`global:${agentDir}`, () => loadModels(agentDir, true)));
    } catch { return Response.json(withSafeModelLoadFailure(EMPTY_MODELS)); }
  }
  // Request-driven background refresh: never delays opening a chat, and only
  // contacts providers the user explicitly enabled in discovery state.
  void refreshDueModelDiscoveries().catch(() => {
    // Background discovery must never make the model selector unavailable.
  });
  const requestedCwd = new URL(req.url).searchParams.get("cwd") || process.cwd();
  const cwd = resolve(requestedCwd);

  let cwdStat;
  try {
    cwdStat = await stat(cwd);
  } catch {
    return Response.json({ error: `Directory does not exist: ${cwd}` }, { status: 400 });
  }
  if (!cwdStat.isDirectory()) {
    return Response.json({ error: `Not a directory: ${cwd}` }, { status: 400 });
  }
  const allowedRoots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    return Response.json({ error: "Access denied" }, { status: 403 });
  }

  try {
    schedulePiCatalogSync();
    return Response.json(await loadModelsWithCache(cwd, () => loadModels(cwd)));
  } catch {
    return Response.json(withSafeModelLoadFailure(EMPTY_MODELS));
  }
}
