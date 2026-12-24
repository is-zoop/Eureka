import { forwardKnowledge } from "@/features/knowledge/server/forward";
import { readAuthSession } from "@/lib/auth/session";

async function forward(request: Request, context: { params: Promise<{ path: string[] }> }) {
  return forwardKnowledge(request, (await context.params).path, await readAuthSession());
}

export { forward as GET, forward as POST, forward as PATCH, forward as DELETE };
