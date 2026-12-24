"use client"

import * as React from "react"
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip"

import { cn } from "@/lib/utils"

function TooltipProvider({ delay = 450, ...props }: TooltipPrimitive.Provider.Props) {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delay={delay} {...props} />
}

function Tooltip({ trackCursorAxis = "both", ...props }: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root data-slot="tooltip" trackCursorAxis={trackCursorAxis} {...props} />
}

function TooltipTrigger({ ...props }: TooltipPrimitive.Trigger.Props) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  container,
  className,
  side = "top",
  align = "center",
  alignOffset = 0,
  sideOffset = 8,
  ...props
}: TooltipPrimitive.Popup.Props & Pick<TooltipPrimitive.Portal.Props, "container"> &
  Pick<TooltipPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  return (
    <TooltipPrimitive.Portal container={container}>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        // Alert dialogs use z-index 1301. Keep tooltips above dialogs so
        // truncated actions inside a confirmation dialog remain discoverable.
        style={{ zIndex: 1400 }}
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-content"
          className={cn(
            "max-w-72 origin-(--transform-origin) rounded-[var(--radius-sm)] border border-[var(--tooltip-bg)] bg-[var(--tooltip-bg)] px-2 py-1 text-xs leading-4 text-[var(--tooltip-text)] shadow-md outline-none transition-[opacity,transform] duration-150 ease-out data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 motion-reduce:transition-none",
            className,
          )}
          {...props}
        />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

function LabelTooltip({
  content,
  children,
  disabled = false,
  side = "top",
  contentClassName,
  container,
}: {
  content?: string | null
  children: React.ReactElement
  disabled?: boolean
  side?: "top" | "right" | "bottom" | "left"
  contentClassName?: string
  container?: React.ComponentProps<typeof TooltipContent>["container"]
}) {
  return (
    <Tooltip disabled={disabled || !content}>
      <TooltipTrigger render={children} />
      {content && (
        <TooltipContent container={container} side={side} className={cn("break-all", contentClassName)}>
          {content}
        </TooltipContent>
      )}
    </Tooltip>
  )
}

export { LabelTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
