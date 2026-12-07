export const MAX_SKILL_CONTENT_BYTES = 256 * 1024;

export type LocalSkillContent = {
  source: string;
  revision: string;
  documents: { quickStart: string; readme: string };
  changelog: string;
};
