"use client";

import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils";

function ScrollArea({ className, children, orientation = "vertical", viewportProps, ...props }: ScrollAreaPrimitive.Root.Props & {
  orientation?: ScrollAreaPrimitive.Scrollbar.Props["orientation"];
  viewportProps?: ComponentPropsWithRef<typeof ScrollAreaPrimitive.Viewport>;
}) {
  const { className: viewportClassName, ...viewport } = viewportProps ?? {};
  return (
    <ScrollAreaPrimitive.Root data-slot="scroll-area" className={cn("relative min-w-0", className)} {...props}>
      <ScrollAreaPrimitive.Viewport
        {...viewport}
        data-slot="scroll-area-viewport"
        className={cn(
          "w-full rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]",
          orientation === "horizontal" ? "data-[has-overflow-x]:pb-2.5" : "h-full",
          viewportClassName,
        )}
      >
        <ScrollAreaPrimitive.Content>{children}</ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar orientation={orientation} />
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({ className, orientation = "vertical", ...props }: ScrollAreaPrimitive.Scrollbar.Props) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn("flex touch-none select-none p-0.5", orientation === "horizontal" ? "h-2.5 flex-col" : "w-2.5", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-[color-mix(in_srgb,var(--text)_25%,transparent)] hover:bg-[color-mix(in_srgb,var(--text)_40%,transparent)]"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export { ScrollArea, ScrollBar };
