import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { bindingClient } from "@/features/subagents/server/subagent-haze";
import { libraryBindings } from "@/features/subagents/server/subagent-knowledge";
import { getSubagent } from "@/features/subagents/server/subagent-store";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, async () => {
    const agentDir = getAgentDir();
    const { id } = await params;
    getSubagent(agentDir, id);
    const client = await bindingClient(request);
    return { account: client.account, scopes: libraryBindings(agentDir, id, client.issuer, client.subject).scopes() };
  });
}
