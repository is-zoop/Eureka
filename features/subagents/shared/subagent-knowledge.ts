export const SUBAGENT_KNOWLEDGE_DIRECTORY = "eureka-subagent-knowledge";

export const SUBAGENT_KNOWLEDGE_LIMITS = {
  documents: 20,
  bytesPerDocument: 128 * 1024,
  results: 5,
  excerptLength: 800,
  queryLength: 240,
} as const;

export interface SubagentKnowledgeDocument {
  id: string;
  name: string;
  size: number;
  importedAt: string;
}
