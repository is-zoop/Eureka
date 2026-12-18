import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { OrganizationCapabilityRef } from "@/features/extensions/shared/organization-capability";
import type { SubagentCapabilityGrant, SubagentToolPermissions } from "./subagent-capabilities";
import type { SubagentAvatar, SubagentAvatarInput } from "./subagent-avatar";

export const SUBAGENT_LIMITS = { name: 80, description: 400, systemPrompt: 32_000, skills: 100, connectors: 512 } as const;
export const SUBAGENT_PROGRESS_INSTRUCTIONS = "Focus on the user's latest message first. Treat a topic change as a fresh request instead of continuing the previous topic; use recent conversation context only when the latest message clearly omits its subject or continues the prior task. Before the first tool call of a substantial task, send one short user-facing progress update when useful. In the user's language, name the specific next action for the current request. Use a normal text message for the update, keep private reasoning private, and answer straightforward questions directly.";
export type SubagentSkillOrigin = "local" | "organization" | "market";

export interface SubagentModel {
  provider: string;
  modelId: string;
}

export interface SubagentSkillRef {
  id: string;
  name: string;
}

export interface SubagentSkillOption extends SubagentSkillRef {
  description: string;
  origin: SubagentSkillOrigin;
  organizationCapability?: OrganizationCapabilityRef;
}

export interface SubagentDefinition {
  schemaVersion: 1;
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  model: SubagentModel | null;
  thinkingLevel?: ThinkingLevel | null;
  skills: SubagentSkillRef[];
  /** Missing in legacy profiles that inherit all enabled global connectors. */
  connectorIds?: string[];
  capabilities?: SubagentCapabilityGrant[];
  toolPermissions?: SubagentToolPermissions;
  avatar?: SubagentAvatar;
  createdAt: string;
  updatedAt: string;
}

export interface SubagentInput {
  name: string;
  description: string;
  systemPrompt: string;
  model: SubagentModel | null;
  thinkingLevel?: ThinkingLevel | null;
  skillIds: string[];
  connectorIds?: string[];
  capabilities?: SubagentCapabilityGrant[];
  toolPermissions?: SubagentToolPermissions;
  avatar?: SubagentAvatarInput;
}

export type SubagentSummary = Pick<SubagentDefinition, "id" | "name" | "description" | "updatedAt" | "avatar"> & {
  model?: SubagentModel | null;
};
export type SubagentChat = Pick<SubagentDefinition, "id" | "name">;

export function readSubagentChat(header: object | null): SubagentChat | undefined {
  if (!header || !("eurekaSubagent" in header)) return undefined;
  const value = header.eurekaSubagent as Partial<SubagentChat> | undefined;
  if (typeof value?.id === "string" && typeof value.name === "string") return { id: value.id, name: value.name };
}

export function summarizeSubagent({ id, name, description, updatedAt, avatar, model }: SubagentDefinition): SubagentSummary {
  return { id, name, description, updatedAt, ...(avatar ? { avatar } : {}), ...(model ? { model } : {}) };
}

export function matchesSubagentModel(a: SubagentModel | null, b: SubagentModel | null) {
  return a?.provider === b?.provider && a?.modelId === b?.modelId;
}
