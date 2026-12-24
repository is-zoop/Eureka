import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getAuthConfig } from "@/lib/auth/config";
import { readAuthSession } from "@/lib/auth/session";
import { knowledgeAccount } from "@/features/knowledge/server/forward";
import {
  bindSyncFolder,
  FolderSyncError,
  listSyncPlans,
  syncStorageKey,
} from "@/features/knowledge/server/folder-sync";
import { createHazeFolderSyncTransport } from "@/features/knowledge/server/folder-sync-haze";

const headers = { "Cache-Control": "private, no-store" };

async function requireSyncContext(request: Request) {
  const binding = await readAuthSession();
  const config = getAuthConfig();
  if (!binding?.runtimeId || !config) throw new FolderSyncError("login", 401);
  const account = knowledgeAccount(config.issuer, binding);
  if (request.headers.get("x-knowledge-account") !== account) {
    throw new FolderSyncError("changed", 401);
  }
  return {
    binding,
    account,
    storageKey: syncStorageKey(config.issuer, binding.principal.subject),
    agentDir: getAgentDir(),
  };
}

function handleError(error: unknown) {
  if (error instanceof FolderSyncError) {
    return Response.json({ error: error.code }, { status: error.status, headers });
  }
  return Response.json({ error: "unavailable" }, { status: 503, headers });
}

export async function GET(request: Request) {
  try {
    const ctx = await requireSyncContext(request);
    const params = new URL(request.url).searchParams;
    const rawBaseId = params.get("baseId");
    const baseId = rawBaseId !== null ? Number(rawBaseId) : undefined;
    if (rawBaseId !== null && (!Number.isInteger(baseId) || (baseId ?? 0) <= 0)) {
      return Response.json({ error: "invalid" }, { status: 400, headers });
    }
    const triggerCatchUp = params.get("catchUp") === "1";
    const plans = listSyncPlans(ctx.agentDir, ctx.storageKey, baseId, {
      transportFactory: () => createHazeFolderSyncTransport(ctx.binding),
      triggerCatchUp,
    });
    return Response.json({ account: ctx.account, data: plans }, { headers });
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireSyncContext(request);
    const body = await request.json().catch(() => null) as { baseId?: unknown; folderPath?: unknown } | null;
    if (!body || typeof body.baseId !== "number" || typeof body.folderPath !== "string") {
      return Response.json({ error: "invalid" }, { status: 400, headers });
    }
    const transportFactory = () => createHazeFolderSyncTransport(ctx.binding);
    const plan = await bindSyncFolder(ctx.agentDir, ctx.storageKey, body.baseId, body.folderPath, transportFactory(), {
      signal: request.signal,
      transportFactory,
    });
    return Response.json({ account: ctx.account, data: plan }, { headers });
  } catch (error) {
    return handleError(error);
  }
}
