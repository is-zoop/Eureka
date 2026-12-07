import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { listSubagentSkills } from "@/features/subagents/server/subagent-resources";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return respondToSubagentRequest(request, async () => ({ skills: await listSubagentSkills(getAgentDir()) }));
}
