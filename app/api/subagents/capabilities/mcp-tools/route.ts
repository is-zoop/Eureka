import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readAuthSession } from "@/lib/auth/session";
import { withSubagentIdentity } from "@/features/subagents/server/subagent-capability-identity";
import { readSubagentRequest, respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { discoverSubagentMcpTools } from "@/features/subagents/server/subagent-mcp";
import { listSubagentConnectors } from "@/features/subagents/server/subagent-mcp-sources";
import { SubagentError } from "@/features/subagents/server/subagent-store";

export function POST(request: Request) {
  return respondToSubagentRequest(request, async () => {
    const { serverId } = await readSubagentRequest(request);
    return withSubagentIdentity(await readAuthSession(), async () => {
      const agentDir = getAgentDir();
      const source = listSubagentConnectors(agentDir).find(item => item.id === serverId);
      if (!source) throw new SubagentError("invalidCapability", 404);
      if (source.status) throw new SubagentError(source.status === "needsAuth" ? "capabilityNeedsAuth" : "capabilityUnavailable", 409);
      try {
        return { options: await discoverSubagentMcpTools(agentDir, source, request.signal) };
      } catch {
        throw new SubagentError("capabilityConnectionFailed", 502);
      }
    });
  });
}
