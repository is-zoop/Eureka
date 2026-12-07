import { CommandRequestCache } from "@/features/chat/shared/command-request-cache";
import type { SubagentSummary } from "../shared/subagent";

export const subagentDirectory = new CommandRequestCache<{ subagents: SubagentSummary[] }>();
