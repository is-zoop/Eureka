import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readSubagentRequest, respondToSubagentRequest, SUBAGENT_PROFILE_REQUEST_BYTES } from "@/features/subagents/server/subagent-http";
import { listSubagents, parseSubagentInput } from "@/features/subagents/server/subagent-store";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return respondToSubagentRequest(request, () => ({ subagents: listSubagents(getAgentDir()) }));
}

export function POST(request: Request) {
  return respondToSubagentRequest(request, async () => {
    const body = await readSubagentRequest(request, SUBAGENT_PROFILE_REQUEST_BYTES);
    const input = parseSubagentInput(body);
    const { saveSubagent } = await import("@/features/subagents/server/subagent-resources");
    const save = () => saveSubagent(getAgentDir(), input, undefined,
      body.knowledge === undefined ? undefined : { request, change: body.knowledge });
    if (!input.capabilities?.length) return { subagent: await save() };
    const { withSubagentIdentity } = await import("@/features/subagents/server/subagent-capability-identity");
    return { subagent: await withSubagentIdentity(await (await import("@/lib/auth/session")).readAuthSession(), save) };
  }, 201);
}
