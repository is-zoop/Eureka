import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { respondToSubagentRequest } from "@/features/subagents/server/subagent-http";
import { getSubagentAvatar } from "@/features/subagents/server/subagent-store";

export function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return respondToSubagentRequest(request, async () => {
    const revision = new URL(request.url).searchParams.get("v");
    const bytes = getSubagentAvatar(getAgentDir(), (await params).id, revision);
    return new Response(new Uint8Array(bytes), {
      headers: { "Content-Type": "image/png", "X-Content-Type-Options": "nosniff" },
    });
  });
}
