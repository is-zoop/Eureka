import { respondToSubagentRequest } from "@/features/subagents/server/subagent-http";

// Older desktop clients may still send deletes. Never touch their saved files.
export function DELETE(request: Request) {
  return respondToSubagentRequest(request, () => ({ error: "gone" }), 410);
}
