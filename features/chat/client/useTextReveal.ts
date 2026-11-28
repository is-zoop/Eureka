"use client";

import { createContext, useContext, useLayoutEffect, useState } from "react";
import { advanceStreamReveal, type ChatTextReveals } from "@/features/chat/shared/stream-reveal";

export const ChatTextRevealContext = createContext<ChatTextReveals | null>(null);

export function useTextReveal(source: string, streaming: boolean, revealKey?: string, part = 0) {
  const live = useContext(ChatTextRevealContext)?.get(revealKey);
  // Live results may be mounted only when their tool details become visible.
  const [current, setCurrent] = useState(() => ({
    live, part, reveal: advanceStreamReveal(live?.parts.get(part) ?? null, source, streaming, undefined, live?.animateOnMount),
  }));
  let next = current;
  if (current.live !== live || current.part !== part || current.reveal.source !== source || current.reveal.streaming !== streaming) {
    const previous = current.live === live && current.part === part ? current.reveal : live?.parts.get(part);
    next = { live, part, reveal: advanceStreamReveal(previous ?? null, source, streaming, undefined, live?.animateOnMount) };
    setCurrent(next);
  }
  useLayoutEffect(() => {
    live?.parts.set(part, next.reveal);
  }, [live, part, next.reveal]);
  return next.reveal;
}
