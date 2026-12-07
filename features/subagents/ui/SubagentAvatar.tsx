"use client";

import { useState } from "react";
import { BotIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function SubagentAvatar({ src, className, iconSize = 17 }: { src?: string; className?: string; iconSize?: number }) {
  const [failed, setFailed] = useState<string>();
  return <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-control)] text-[var(--text-muted)]", className)}>
    {src && src !== failed ? <img src={src} alt="" draggable={false} className="size-full object-cover" onError={() => setFailed(src)} />
      : <BotIcon size={iconSize} strokeWidth={1.75} />}
  </span>;
}
