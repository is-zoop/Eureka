import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getAuthConfig } from "@/lib/auth/config";
import { readAuthSession } from "@/lib/auth/session";
import { knowledgeAccount } from "@/features/knowledge/server/forward";
import {
  FolderSyncError,
  syncStorageKey,
  unbindSyncPlan,
  updateSyncPlan,
} from "@/features/knowledge/server/folder-sync";
import { createHazeFolderSyncTransport } from "@/features/knowledge/server/folder-sync-haze";

const headers = { "Cache-Control": "private, no-store" };
const planIdPattern = /^[a-f0-9-]{8,64}$/i;

async function requireSyncContext(request: Request, planId: string) {
  if (!planIdPattern.test(planId)) throw new FolderSyncError("missing", 404);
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

export async function POST(request: Request, context: { params: Promise<{ planId: string }> }) {
  try {
    const { planId } = await context.params;
    const ctx = await requireSyncContext(request, planId);
    const body = await request.json().catch(() => null) as { action?: unknown } | null;
    if (!body || (body.action !== "scan" && body.action !== "pause" && body.action !== "resume")) {
      return Response.json({ error: "invalid" }, { status: 400, headers });
    }
    const transportFactory = () => createHazeFolderSyncTransport(ctx.binding);
    const plan = await updateSyncPlan(ctx.agentDir, ctx.storageKey, planId, body.action, transportFactory(), {
      signal: request.signal,
      transportFactory,
    });
    return Response.json({ account: ctx.account, data: plan }, { headers });
  } catch (error) {
    return handleError(error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ planId: string }> }) {
  try {
    const { planId } = await context.params;
    const ctx = await requireSyncContext(request, planId);
    if (!unbindSyncPlan(ctx.agentDir, ctx.storageKey, planId)) {
      return Response.json({ error: "missing" }, { status: 404, headers });
    }
    return Response.json({ account: ctx.account, data: null }, { headers });
  } catch (error) {
    return handleError(error);
  }
}
