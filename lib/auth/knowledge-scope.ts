// Both browser and desktop sign-in use the same consent request.
export const knowledgeScopes = [
  "knowledge.read", "knowledge.search", "knowledge.write", "knowledge.share", "knowledge.publish",
] as const;

export const hazeLoginScope = ["openid", "profile", "marketplace.read", ...knowledgeScopes].join(" ");
