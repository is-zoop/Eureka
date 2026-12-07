import type { ThinkingLevel } from "@earendil-works/pi-agent-core";


export const REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly ThinkingLevel[];
export const REASONING_OPTIONS = ["auto", ...REASONING_LEVELS] as const;
export type ReasoningOption = typeof REASONING_OPTIONS[number];

export function isReasoningLevel(value: unknown): value is ThinkingLevel {
  return REASONING_LEVELS.some(level => level === value);
}
