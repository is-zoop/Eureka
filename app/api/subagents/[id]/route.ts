import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readSubagentRequest, respondToSubagentRequest, SUBAGENT_PROFILE_REQUEST_BYTES } from "@/features/subagents/server/subagent-http";
import { saveSubagent } from "@/features/subagents/server/subagent-resources";
import { getSubagent, parseSubagentInput, SubagentError } from "@/features/subagents/server/subagent-store";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, async () => ({ subagent: getSubagent(getAgentDir(), (await params).id) }));
}

export function PATCH(request: Request, { params }: Context) {
  return respondToSubagentRequest(request, async () => {
    const body = await readSubagentRequest(request, SUBAGENT_PROFILE_REQUEST_BYTES);
    const input = parseSubagentInput(body);
    const agentDir = getAgentDir();
    const previous = getSubagent(agentDir, (await params).id);
    if (body.updatedAt !== previous.updatedAt) throw new SubagentError("editConflict", 409);
    const save = () => saveSubagent(agentDir, input, previous,
      body.knowledge === undefined ? undefined : { request, change: body.knowledge });
    if (!input.capabilities?.length) return { subagent: await save() };
    const { withSubagentIdentity } = await import("@/features/subagents/server/subagent-capability-identity");
    return { subagent: await withSubagentIdentity(await (await import("@/lib/auth/session")).readAuthSession(), save) };
  });
}
