export const SUBAGENT_AVATAR_PRESETS = [
  "01-vermeer-girl", "02-leonardo", "03-mona-lisa", "04-venus", "05-rembrandt", "06-beethoven",
  "07-ada", "08-socrates", "09-frida", "10-van-gogh", "11-mozart", "12-newton", "13-shakespeare",
  "14-napoleon", "15-cleopatra", "16-athena", "17-the-scream", "18-american-gothic", "19-the-fifer",
  "20-son-of-man", "21-the-milkmaid", "22-lady-with-an-ermine", "23-girl-with-peaches", "24-the-blue-boy",
  "25-infanta", "26-the-swing", "27-the-astronomer", "28-the-sleeping-gypsy", "29-amelia-earhart",
] as const;

type PresetId = typeof SUBAGENT_AVATAR_PRESETS[number];
type PresetAvatar = { kind: "preset"; id: PresetId };
export type SubagentAvatar = PresetAvatar | { kind: "upload"; revision: string };
export type SubagentAvatarInput = PresetAvatar | { kind: "upload"; data: string } | null;

export const SUBAGENT_AVATAR_SIZE = 144;
export const SUBAGENT_AVATAR_BYTES = 96 * 1024;
export const SUBAGENT_AVATAR_SOURCE_BYTES = 8 * 1024 * 1024;
export const SUBAGENT_AVATAR_MIME_TYPES = ["image/png", "image/jpeg", "image/svg+xml", "image/webp"] as const;

export function isSubagentAvatarPreset(value: unknown): value is PresetId {
  return SUBAGENT_AVATAR_PRESETS.some(id => id === value);
}

export function subagentPresetAvatarUrl(id: PresetId): string {
  return `/icons/bot-avatars/${id}.svg`;
}

export function subagentAvatarUrl({ id, avatar }: { id: string; avatar?: SubagentAvatar }): string | undefined {
  if (avatar?.kind === "preset" && isSubagentAvatarPreset(avatar.id)) return subagentPresetAvatarUrl(avatar.id);
  if (avatar?.kind === "upload") return `/api/subagents/${encodeURIComponent(id)}/avatar?v=${encodeURIComponent(avatar.revision)}`;
}
