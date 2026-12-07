"use client";

import type { ComponentProps } from "react";
import { MorphIcon } from "morphicons/react";
import { svgToIcon } from "morphicons/adapters";

type IconData = NonNullable<ComponentProps<typeof MorphIcon>["icon"]>;

// 24px stroked vertical rocket matched to the Heroicons navigation stroke weight,
// morphing into Heroicons rocket-launch solid (MIT).
const IDLE: IconData = [
  ["path", { d: "M12 3.25c2.45 2.05 3.75 5.45 3.75 9.75 0 1.65-.45 2.75-1.25 3.5h-5c-.8-.75-1.25-1.85-1.25-3.5 0-4.3 1.3-7.7 3.75-9.75Z" }],
  ["path", { d: "M8.3 12.25 5.25 14.75a1.5 1.5 0 0 0-.5 1.12V18.5l3.75-2" }],
  ["path", { d: "M15.7 12.25 18.75 14.75a1.5 1.5 0 0 1 .5 1.12V18.5l-3.75-2" }],
  ["circle", { cx: "12", cy: "10", r: "1.5" }],
  ["path", { d: "M10.25 19.5c.45.85 1.05 1.25 1.75 1.25s1.3-.4 1.75-1.25" }],
];
const SELECTED = svgToIcon("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"currentColor\" aria-hidden=\"true\" data-slot=\"icon\">\n  <path fill-rule=\"evenodd\" d=\"M9.315 7.584C12.195 3.883 16.695 1.5 21.75 1.5a.75.75 0 0 1 .75.75c0 5.056-2.383 9.555-6.084 12.436A6.75 6.75 0 0 1 9.75 22.5a.75.75 0 0 1-.75-.75v-4.131A15.838 15.838 0 0 1 6.382 15H2.25a.75.75 0 0 1-.75-.75 6.75 6.75 0 0 1 7.815-6.666ZM15 6.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5Z\" clip-rule=\"evenodd\"/>\n  <path d=\"M5.26 17.242a.75.75 0 1 0-.897-1.203 5.243 5.243 0 0 0-2.05 5.022.75.75 0 0 0 .625.627 5.243 5.243 0 0 0 5.022-2.051.75.75 0 1 0-1.202-.897 3.744 3.744 0 0 1-3.008 1.51c0-1.23.592-2.323 1.51-3.008Z\"/>\n</svg>\n");

export function NavigationAutomationIcon({ selected, className }: { selected: boolean; className?: string }) {
  return <MorphIcon icon={selected ? SELECTED : IDLE} size={20} strokeWidth={1.75} spring="snappy" className={className} aria-hidden="true" />;
}
