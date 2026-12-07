import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { removeSubagentKnowledge } from "@/features/subagents/server/subagent-knowledge";

export function DELETE(request: Request, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  return respondToSubagentRequest(request, async () => {
    const { id, documentId } = await params;
    return { document: removeSubagentKnowledge(getAgentDir(), id, documentId) };
  });
}
