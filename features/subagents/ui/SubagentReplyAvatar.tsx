"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { subagentAvatarUrl, type SubagentAvatar as Avatar } from "../shared/subagent-avatar";
import { SubagentAvatar } from "./SubagentAvatar";

const DURATION = 1460;
const sources = new Map<string, Promise<string>>();

function loadPreset(src: string) {
  const cached = sources.get(src);
  if (cached) return cached;
  const request = fetch(src).then(response => {
    if (!response.ok) throw new Error("Unable to load avatar");
    return response.text();
  }).catch(error => {
    sources.delete(src);
    throw error;
  });
  sources.set(src, request);
  return request;
}

function animatePreset(svg: string, mode: "running" | "once" | "blink") {
  if (mode === "blink") {
    return svg.replace(/<svg\b[^>]*>/, tag => `${tag}<style>
      .bot-body, .bot-eye { transform-box: fill-box; }
      .bot-body { transform-origin: 50% 92%; animation: body-idle 4.2s ease-in-out infinite; }
      .bot-eye { transform-origin: center; animation: eye-blink 3.8s ease-in-out infinite; }
      @keyframes body-idle {
        0%, 100% { transform: none; }
        50% { transform: translateY(-3px) scale(1.015); }
      }
      @keyframes eye-blink {
        0%, 84%, 100% { transform: scaleY(1); }
        88% { transform: scaleY(0.1); }
        92% { transform: scaleY(1); }
        95% { transform: scaleY(0.12); }
        98% { transform: scaleY(1); }
      }
    </style>`);
  }
  const timing = `${DURATION}ms ease-in-out ${mode === "running" ? "infinite" : "1"}`;
  return svg.replace(/<svg\b[^>]*>/, tag => `${tag}<style>
    .bot-body, .bot-eye { transform-box: fill-box; }
    .bot-body { transform-origin: 50% 92%; animation: body-motion ${timing}; }
    .bot-eye { transform-origin: center; animation: eye-motion ${timing}; }
    @keyframes body-motion {
      0%, 100% { transform: none; }
      24% { transform: scale(1.035); }
      48% { transform: scale(1.075,.94); }
      68% { transform: translateY(-22px) rotate(-5deg); }
      88% { transform: scale(1.04,.965); }
    }
    @keyframes eye-motion {
      0%, 70%, 100% { transform: none; }
      25% { transform: translateX(6px); }
      37% { transform: translateX(6px) scaleY(.13); }
      47% { transform: translateX(3px); }
    }
  </style>`);
}

export function SubagentReplyAvatar({ id, avatar, running, blink = false, className, iconSize = 23 }: {
  id: string;
  avatar?: Avatar;
  running: boolean;
  blink?: boolean;
  className?: string;
  iconSize?: number;
}) {
  const src = subagentAvatarUrl({ id, avatar });
  const preset = avatar?.kind === "preset" ? src : undefined;
  const [hoverPlay, setHoverPlay] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(true);
  const [animated, setAnimated] = useState<{ src: string; mode: string; url: string }>();
  const mode: "running" | "once" | "blink" | undefined = !reducedMotion
    ? (running ? "running" : hoverPlay ? "once" : blink ? "blink" : undefined)
    : undefined;

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!hoverPlay) return;
    const timer = window.setTimeout(() => setHoverPlay(false), DURATION);
    return () => window.clearTimeout(timer);
  }, [hoverPlay]);

  useEffect(() => {
    if (!preset || !mode) return;
    let disposed = false;
    let url: string | undefined;
    void loadPreset(preset).then(svg => {
      if (disposed) return;
      url = URL.createObjectURL(new Blob([animatePreset(svg, mode)], { type: "image/svg+xml" }));
      setAnimated({ src: preset, mode, url });
    }).catch(() => { /* The static avatar remains available. */ });
    return () => {
      disposed = true;
      if (url) {
        URL.revokeObjectURL(url);
        setAnimated(current => current?.url === url ? undefined : current);
      }
    };
  }, [mode, preset]);

  const motionSrc = mode && animated?.mode === mode && animated.src === preset ? animated.url : undefined;
  return <div className={cn("subagent-reply-avatar", className)} data-motion={motionSrc ? undefined : mode || undefined}
    onPointerEnter={event => {
      if (!running && !reducedMotion && event.pointerType !== "touch") setHoverPlay(true);
    }}>
    <SubagentAvatar src={motionSrc ?? src} className="size-full" iconSize={iconSize} />
  </div>;
}
