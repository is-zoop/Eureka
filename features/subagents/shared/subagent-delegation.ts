import type { CustomMessage, ToolResultMessage } from "@/lib/types";
import type { SubagentAvatar } from "./subagent-avatar";

export const SUBAGENT_DELEGATION_MESSAGE = "eureka-subagent-delegation";
export const SUBAGENT_DELEGATE_TOOL = "eureka_delegate_subagent";
export const MAX_DELEGATED_SUBAGENTS = 8;

export type SubagentDelegationActivity =
  | { kind: "thinking" }
  | { kind: "synthesizing" }
  | { kind: "tool"; toolName: string; action?: string; target?: string }
  | { kind: "text"; text: string };

export interface SubagentDelegationModel {
  provider: string;
  modelId: string;
  name?: string;
}

export interface SubagentDelegationCard {
  id: string;
  botId: string;
  name: string;
  avatar?: SubagentAvatar;
  model?: SubagentDelegationModel;
  request: string;
  /** Optional sub-task assigned by the main model during multi-subagent delegation. */
  task?: string;
  status: "queued" | "running" | "completed" | "stopped" | "failed";
  text: string;
  activity?: SubagentDelegationActivity;
  revision: number;
}

function readSubagentDelegationModel(value: unknown): SubagentDelegationModel | undefined {
  if (!value || typeof value !== "object") return;
  const model = value as Partial<SubagentDelegationModel>;
  if (typeof model.provider !== "string" || !model.provider.trim()
    || typeof model.modelId !== "string" || !model.modelId.trim()) return;
  return {
    provider: model.provider.trim(),
    modelId: model.modelId.trim(),
    ...(typeof model.name === "string" && model.name.trim() ? { name: model.name.trim() } : {}),
  };
}

function readSubagentDelegationActivity(value: unknown): SubagentDelegationActivity | undefined {
  if (!value || typeof value !== "object") return;
  const activity = value as Partial<SubagentDelegationActivity & { toolName: unknown; action: unknown; target: unknown; text: unknown }>;
  if (activity.kind === "thinking" || activity.kind === "synthesizing") return { kind: activity.kind };
  if (activity.kind === "tool" && typeof activity.toolName === "string" && activity.toolName) {
    return {
      kind: "tool",
      toolName: activity.toolName,
      ...(typeof activity.action === "string" && activity.action ? { action: activity.action } : {}),
      ...(typeof activity.target === "string" && activity.target ? { target: activity.target } : {}),
    };
  }
  if (activity.kind === "text" && typeof activity.text === "string" && activity.text.trim()) {
    return { kind: "text", text: activity.text };
  }
}

export function readSubagentDelegation(card: unknown): SubagentDelegationCard | undefined {
  if (!card || typeof card !== "object") return;
  const data = card as Partial<SubagentDelegationCard>;
  if (typeof data.id !== "string" || typeof data.botId !== "string" || typeof data.name !== "string"
    || typeof data.request !== "string" || typeof data.text !== "string" || typeof data.revision !== "number"
    || data.status !== "queued" && data.status !== "running" && data.status !== "completed" && data.status !== "stopped" && data.status !== "failed") return;
  const activity = readSubagentDelegationActivity(data.activity);
  const model = readSubagentDelegationModel(data.model);
  const task = typeof data.task === "string" && data.task.trim() ? data.task.trim() : undefined;
  return {
    ...(data as SubagentDelegationCard),
    ...(task ? { task } : { task: undefined }),
    ...(model ? { model } : { model: undefined }),
    ...(activity ? { activity } : { activity: undefined }),
  };
}

export function readSubagentDelegations(value: unknown): SubagentDelegationCard[] {
  if (Array.isArray(value)) {
    return value.flatMap(item => {
      const card = readSubagentDelegation(item);
      return card ? [card] : [];
    });
  }
  const single = readSubagentDelegation(value);
  return single ? [single] : [];
}

export function subagentDelegationFromMessage(message: { role: string }): SubagentDelegationCard | undefined {
  if (message.role === "custom") {
    const custom = message as CustomMessage;
    return custom.customType === SUBAGENT_DELEGATION_MESSAGE ? readSubagentDelegation(custom.details) : undefined;
  }
  if (message.role === "toolResult") {
    const result = message as ToolResultMessage;
    if (result.toolName !== SUBAGENT_DELEGATE_TOOL) return;
    const details = result.details as { subagentDelegation?: unknown } | undefined;
    return readSubagentDelegation(details?.subagentDelegation);
  }
}
