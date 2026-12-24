export const SUBAGENT_KNOWLEDGE_DIRECTORY = "eureka-subagent-knowledge";

export const SUBAGENT_KNOWLEDGE_LIMITS = {
  results: 5,
  hazeLibraries: 100,
  totalCharacters: 1500,
  estimatedTokens: 1500,
  queryLength: 240,
} as const;

// null means the entire library, including future documents. Never infer this from a count.
export type LibraryScope = { id: number; documents: number[] | null };
export type BindingChange = { account: string; scopes: LibraryScope[]; expected: LibraryScope[] };
export type CatalogDocument = { knowledge_base_id: number; id: number; title: string };
