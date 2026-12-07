import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readAuthSession } from "@/lib/auth/session";
import { withSubagentIdentity } from "@/features/subagents/server/subagent-capability-identity";
import { subagentCapabilityCatalog } from "@/features/subagents/server/subagent-capability-service";
import { respondToSubagentRequest } from "@/features/subagents/server/subagent-http";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return respondToSubagentRequest(request, async () =>
    withSubagentIdentity(await readAuthSession(), () => subagentCapabilityCatalog(getAgentDir())));
}
