import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readSubagentRequest, respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { getOrCreateSubagentGreeting, readCachedSubagentGreeting } from "@/features/subagents/server/subagent-greeting";
import { getSubagent } from "@/features/subagents/server/subagent-store";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, async () => {
    const agentDir = getAgentDir();
    const { id } = await params;
    getSubagent(agentDir, id);
    return { greeting: readCachedSubagentGreeting(agentDir, id) };
  });
}

export function POST(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, async () => {
    const agentDir = getAgentDir();
    const { id } = await params;
    let body: Record<string, unknown> = {};
    if (request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      body = await readSubagentRequest(request, 16 * 1024);
    }
    const greeting = await getOrCreateSubagentGreeting(agentDir, id, {
      locale: typeof body.locale === "string" ? body.locale : undefined,
      force: body.force === true,
      allowStale: body.allowStale === true,
    });
    return { greeting };
  });
}
