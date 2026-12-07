import type { SubagentDefinition } from "./subagent";

export interface SubagentGreeting {
  greeting: string;
  sourceHash: string;
  locale: string;
  generated: boolean;
}

export function normalizeGreetingLocale(locale?: unknown): "zh-CN" | "en" {
  return typeof locale === "string" && locale.toLowerCase().startsWith("en") ? "en" : "zh-CN";
}

export function buildFallbackSubagentGreeting(
  profile: Pick<SubagentDefinition, "name" | "description">,
  localeInput?: string,
  sourceHash = "",
): SubagentGreeting {
  const locale = normalizeGreetingLocale(localeInput);
  const name = profile.name.trim() || (locale === "en" ? "your partner" : "你的搭子");
  const description = profile.description.replace(/\s+/g, " ").trim();

  if (locale === "en") {
    const greeting = description
      ? `Hi! I'm ${name}. I focus on ${description.replace(/[.!?]+$/, "")}. Tell me what you're working on and we'll jump right in.`
      : `Hi! I'm ${name}, ready to help whenever you need. Tell me what you'd like to tackle first.`;
    return { greeting, sourceHash, locale, generated: false };
  }

  const greeting = description
    ? `你好，我是「${name}」，主要负责${description.replace(/[。！？.!?]+$/, "")}。直接告诉我你现在想处理什么，我们马上开始。`
    : `你好，我是「${name}」，已经准备好配合你了。直接说说你现在想做什么吧。`;
  return { greeting, sourceHash, locale, generated: false };
}
