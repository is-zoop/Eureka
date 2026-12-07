import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { openSubagentChat } from "@/features/subagents/server/subagent-chat";
import { readSubagentRequest, respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { getSubagent, SubagentError } from "@/features/subagents/server/subagent-store";
import { subagentWorkspacePath } from "@/features/subagents/server/subagent-workspace";

export function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondToSubagentRequest(request, async () => {
    const { create = true } = await readSubagentRequest(request);
    if (typeof create !== "boolean") throw new SubagentError("invalidInput", 400);
    const agentDir = getAgentDir();
    const subagent = getSubagent(agentDir, (await params).id);
    const { session, created } = await openSubagentChat(agentDir, subagent, create);
    return Response.json({ session, cwd: subagentWorkspacePath(agentDir) }, { status: created ? 201 : 200 });
  });
}
