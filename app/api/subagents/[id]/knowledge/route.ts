import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readSubagentRequest, respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { importSubagentKnowledge, listSubagentKnowledge } from "@/features/subagents/server/subagent-knowledge";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, async () => ({
    documents: listSubagentKnowledge(getAgentDir(), (await params).id),
  }));
}

export function POST(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, async () => ({
    document: importSubagentKnowledge(getAgentDir(), (await params).id, await readSubagentRequest(request)),
  }), 201);
}
