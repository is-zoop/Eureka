import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFileAtomicSync } from "../../../lib/atomic-file";
import { isReasoningLevel } from "../../../lib/reasoning-levels";
import { SUBAGENT_LIMITS, summarizeSubagent, type SubagentDefinition, type SubagentInput } from "../shared/subagent";
import { SUBAGENT_TOOL_PERMISSION_KEYS, type SubagentCapabilityGrant, type SubagentToolPermissions } from "../shared/subagent-capabilities";
import { isSubagentAvatarPreset, type SubagentAvatar, type SubagentAvatarInput } from "../shared/subagent-avatar";
import { decodeSubagentAvatar } from "./subagent-avatar";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const skillId = /^[a-f0-9]{64}$/;
const subagentError = Symbol.for("eureka.subagent.error");

export class SubagentError extends Error {
  readonly [subagentError] = true;
  constructor(readonly code: string, readonly status: number) { super(code); }
  static is(value: unknown): value is SubagentError {
    return Boolean(value && typeof value === "object" && subagentError in value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length <= maxLength && Boolean(value.trim());
}

function parseCapabilities(value: unknown): SubagentCapabilityGrant[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 200) throw new SubagentError("invalidCapability", 400);
  const grants = new Map<string, SubagentCapabilityGrant>();
  for (const ref of value) {
    if (!isRecord(ref) || !["plugin", "skill", "script", "mcp"].some(kind => kind === ref.kind)
      || typeof ref.id !== "string" || !skillId.test(ref.id)
      || typeof ref.revision !== "string" || !skillId.test(ref.revision) || !validText(ref.label, 320)
      || (ref.kind === "mcp" ? typeof ref.serverId !== "string" || !skillId.test(ref.serverId) : ref.serverId !== undefined)) {
      throw new SubagentError("invalidCapability", 400);
    }
    grants.set(ref.id, {
      kind: ref.kind as SubagentCapabilityGrant["kind"], id: ref.id, revision: ref.revision, label: ref.label,
      ...(typeof ref.serverId === "string" ? { serverId: ref.serverId } : {}),
    });
  }
  return [...grants.values()];
}

function parseAvatar(value: unknown): SubagentAvatarInput | undefined {
  if (value === undefined || value === null) return value;
  if (isRecord(value) && value.kind === "preset" && isSubagentAvatarPreset(value.id)) return { kind: "preset", id: value.id };
  if (isRecord(value) && value.kind === "upload" && typeof value.data === "string") {
    const image = decodeSubagentAvatar(value.data);
    if (image) return { kind: "upload", data: image.toString("base64") };
  }
  throw new SubagentError("invalidAvatar", 400);
}

function summarizeAvatar(avatar: NonNullable<SubagentAvatarInput>): SubagentAvatar {
  if (avatar.kind === "preset") return avatar;
  return { kind: "upload", revision: createHash("sha256").update(avatar.data, "ascii").digest("hex") };
}

export function parseSubagentInput(value: unknown): SubagentInput {
  if (!isRecord(value)) throw new SubagentError("invalidInput", 400);
  const { name, description, systemPrompt, model, thinkingLevel, skillIds, connectorIds, toolPermissions } = value;
  if (!validText(name, SUBAGENT_LIMITS.name) || !validText(description, SUBAGENT_LIMITS.description)
    || !validText(systemPrompt, SUBAGENT_LIMITS.systemPrompt)) throw new SubagentError("invalidInput", 400);
  if (model !== null && (!isRecord(model) || !validText(model.provider, 256) || !validText(model.modelId, 512))) {
    throw new SubagentError("invalidInput", 400);
  }
  if (thinkingLevel !== undefined && thinkingLevel !== null && !isReasoningLevel(thinkingLevel)) {
    throw new SubagentError("invalidThinkingLevel", 400);
  }
  if (!Array.isArray(skillIds) || skillIds.length > SUBAGENT_LIMITS.skills
    || !skillIds.every((id: unknown): id is string => typeof id === "string" && skillId.test(id))) {
    throw new SubagentError("invalidInput", 400);
  }
  if (connectorIds !== undefined && (!Array.isArray(connectorIds) || connectorIds.length > SUBAGENT_LIMITS.connectors
    || !connectorIds.every((id: unknown) => typeof id === "string" && skillId.test(id)))) {
    throw new SubagentError("invalidConnector", 400);
  }
  const avatar = parseAvatar(value.avatar);
  if (toolPermissions !== undefined && (!isRecord(toolPermissions)
    || Object.keys(toolPermissions).length !== SUBAGENT_TOOL_PERMISSION_KEYS.length
    || SUBAGENT_TOOL_PERMISSION_KEYS.some(key => typeof toolPermissions[key] !== "boolean"))) {
    throw new SubagentError("invalidInput", 400);
  }
  return {
    name: name.trim(), description: description.trim(), systemPrompt,
    model: model === null ? null : { provider: model.provider as string, modelId: model.modelId as string },
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    skillIds: [...new Set(skillIds)],
    ...(connectorIds !== undefined ? { connectorIds: [...new Set(connectorIds)].sort() } : {}),
    ...(value.capabilities !== undefined ? { capabilities: parseCapabilities(value.capabilities) } : {}),
    ...(toolPermissions !== undefined ? { toolPermissions: toolPermissions as SubagentToolPermissions } : {}),
    ...(avatar !== undefined ? { avatar } : {}),
  };
}

function directoryExists(directory: string) {
  try {
    if (!lstatSync(directory).isDirectory()) throw new SubagentError("storageError", 500);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function readSubagentFile(directory: string, id: string): { profile: SubagentDefinition; avatar?: NonNullable<SubagentAvatarInput> } {
  const path = join(directory, `${id}.json`);
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 512 * 1024) throw new SubagentError("storageError", 500);
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(value) || value.schemaVersion !== 1 || value.id !== id
      || typeof value.createdAt !== "string" || typeof value.updatedAt !== "string"
      || !Number.isFinite(Date.parse(value.createdAt)) || !Number.isFinite(Date.parse(value.updatedAt))
      || !Array.isArray(value.skills)) throw new SubagentError("storageError", 500);
    const skills = value.skills.map((ref: unknown) => {
      if (!isRecord(ref) || typeof ref.id !== "string" || !skillId.test(ref.id) || typeof ref.name !== "string") {
        throw new SubagentError("storageError", 500);
      }
      return { id: ref.id, name: ref.name };
    });
    const { name, description, systemPrompt, model, thinkingLevel, connectorIds, capabilities, toolPermissions, avatar } = parseSubagentInput({ ...value, skillIds: skills.map(skill => skill.id) });
    const profile: SubagentDefinition = {
      schemaVersion: 1, id, name, description, systemPrompt, model, skills, ...(capabilities ? { capabilities } : {}),
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      ...(connectorIds !== undefined ? { connectorIds } : {}),
      ...(toolPermissions ? { toolPermissions } : {}),
      ...(avatar ? { avatar: summarizeAvatar(avatar) } : {}), createdAt: value.createdAt, updatedAt: value.updatedAt,
    };
    return { profile, avatar: avatar ?? undefined };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new SubagentError("notFound", 404);
    throw new SubagentError("storageError", 500);
  }
}

export function listSubagents(agentDir: string) {
  const directory = join(agentDir, "eureka-subagents");
  if (!directoryExists(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith(".json") && uuid.test(file.name.slice(0, -5)))
    .map(file => summarizeSubagent(readSubagentFile(directory, file.name.slice(0, -5)).profile))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

function getSubagentRecord(agentDir: string, id: string) {
  const directory = join(agentDir, "eureka-subagents");
  if (!uuid.test(id) || !directoryExists(directory)) throw new SubagentError("notFound", 404);
  return readSubagentFile(directory, id);
}

export function getSubagent(agentDir: string, id: string): SubagentDefinition {
  return getSubagentRecord(agentDir, id).profile;
}

export function getSubagentAvatar(agentDir: string, id: string, revision: string | null): Buffer {
  const { profile, avatar } = getSubagentRecord(agentDir, id);
  if (avatar?.kind !== "upload" || profile.avatar?.kind !== "upload" || profile.avatar.revision !== revision) {
    throw new SubagentError("notFound", 404);
  }
  return Buffer.from(avatar.data, "base64");
}

type SavedFields = Pick<SubagentDefinition, "name" | "description" | "systemPrompt" | "model" | "thinkingLevel" | "skills" | "connectorIds" | "capabilities" | "toolPermissions">;

export function writeSubagent(agentDir: string, fields: SavedFields, previous?: SubagentDefinition, avatar?: SubagentAvatarInput,
  commitBindings?: (id: string) => () => void) {
  const directory = join(agentDir, "eureka-subagents");
  if (!directoryExists(directory)) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const record = previous ? getSubagentRecord(agentDir, previous.id) : undefined;
  if (previous && record?.profile.updatedAt !== previous.updatedAt) {
    throw new SubagentError("editConflict", 409);
  }
  const time = previous ? Math.max(Date.now(), Date.parse(previous.updatedAt) + 1) : Date.now();
  const updatedAt = new Date(time).toISOString();
  const storedAvatar = avatar === undefined ? record?.avatar : avatar;
  const thinkingLevel = fields.thinkingLevel === undefined ? record?.profile.thinkingLevel : fields.thinkingLevel;
  const connectorIds = fields.connectorIds ?? record?.profile.connectorIds;
  const toolPermissions = fields.toolPermissions ?? record?.profile.toolPermissions;
  const subagent: SubagentDefinition = {
    ...fields, schemaVersion: 1, id: previous?.id ?? randomUUID(),
    createdAt: previous?.createdAt ?? updatedAt, updatedAt,
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    ...(connectorIds !== undefined ? { connectorIds } : {}),
    ...(toolPermissions ? { toolPermissions } : {}),
    ...(storedAvatar ? { avatar: summarizeAvatar(storedAvatar) } : {}),
  };
  // Keep the image and its profile in the same atomic write.
  const rollback = commitBindings?.(subagent.id);
  try {
    writePrivateFileAtomicSync(join(directory, `${subagent.id}.json`), `${JSON.stringify({ ...subagent, avatar: storedAvatar ?? undefined }, null, 2)}\n`);
  } catch (error) {
    rollback?.();
    throw error;
  }
  return subagent;
}
