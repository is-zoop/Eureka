import type { PublicationDraft, PublishContext, PublishedCapability } from "@/features/automation/publication/automation-publication";

export interface SkillPublicationDraft extends PublicationDraft {
  version: string;
}

export type SkillPublicationAction = "draft" | "generate" | "save" | "submit-review" | "publish" | "offline" | "retry";

export interface SkillPublicationView {
  cloudSessionId?: string;
  skillKey: string;
  filePath: string;
  context: PublishContext;
  draft: SkillPublicationDraft;
  remote: PublishedCapability | null;
  digest: string;
  fileCount: number;
  retryPending: boolean;
  saved: boolean;
  canSave: boolean;
  canSubmit: boolean;
  canPublish: boolean;
  canOffline: boolean;
}

export const SKILL_VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/;

export function isValidSkillVersion(version: string): boolean {
  return version.length > 0 && version.length < 80 && SKILL_VERSION_PATTERN.test(version);
}

export function suggestNextSkillVersion(version?: string | null): string {
  if (!version) return "1.0.0";
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return "1.0.0";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return "1.0.0";
  return `${major}.${minor}.${patch + 1}`;
}

export function slugifySkillCode(name: string, fallbackKey: string): string {
  const normalized = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");
  if (normalized.length >= 3 && /^[a-z0-9-]{3,50}$/.test(normalized)) return normalized;
  const suffix = fallbackKey.replace(/[^a-f0-9]/g, "").slice(0, 8) || "00000001";
  const prefix = normalized ? `${normalized}-` : "skill-";
  return `${prefix}${suffix}`.slice(0, 50);
}
