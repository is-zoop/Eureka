"use client";

import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { advanceStreamReveal, streamRevealDeadline, type ChatTextReveals } from "@/features/chat/shared/stream-reveal";

export const ChatTextRevealContext = createContext<ChatTextReveals | null>(null);
export const ChatTextRevealVisibilityContext = createContext(true);

function subscribeDocumentVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

export function useChatTextRevealVisibility(paneVisible: boolean) {
  const documentVisible = useSyncExternalStore(subscribeDocumentVisibility, () => !document.hidden, () => true);
  return paneVisible && documentVisible;
}

export function useTextReveal(source: string, streaming: boolean, revealKey?: string, part = 0, paced = false) {
  const live = useContext(ChatTextRevealContext)?.get(revealKey);
  const visible = useContext(ChatTextRevealVisibilityContext);
  const animateArrival = visible && (live?.animateOnMount ?? (paced && streaming));
  // Live results may be mounted only when their tool details become visible.
  const [current, setCurrent] = useState(() => ({
    live, part, visible,
    reveal: advanceStreamReveal(visible ? live?.parts.get(part) ?? null : null, source, streaming, undefined, animateArrival, paced),
  }));
  let next = current;
  if (current.live !== live || current.part !== part || current.visible !== visible || current.reveal.source !== source
    || current.reveal.streaming !== streaming || Boolean(current.reveal.paced) !== paced) {
    const previous = current.live === live && current.part === part ? current.reveal : live?.parts.get(part);
    // Materialize hidden text immediately so showing the pane cannot restart it.
    next = {
      live, part, visible,
      reveal: advanceStreamReveal(visible ? previous ?? null : null, source, streaming, undefined, animateArrival, paced),
    };
    setCurrent(next);
  }
  const reveal = next.reveal;
  useLayoutEffect(() => {
    live?.parts.set(part, reveal);
    const deadline = streamRevealDeadline(reveal);
    if (deadline === undefined) return;
    const timer = window.setTimeout(() => {
      setCurrent(current => current.reveal === reveal
        ? { ...current, reveal: { ...reveal, batches: [] } }
        : current);
    }, Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [live, part, reveal]);
  return reveal;
}
