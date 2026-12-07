"use client";

import type { ComponentProps } from "react";
import { MorphIcon } from "morphicons/react";

type IconData = NonNullable<ComponentProps<typeof MorphIcon>["icon"]>;
// Rounded 24px squares-2x2 outline aligned to Heroicons squares-plus solid (MIT).
const OUTLINE: IconData = [
  ["rect", { width: "6.75", height: "6.75", x: "3.75", y: "3.75", rx: "2.25" }],
  ["rect", { width: "6.75", height: "6.75", x: "13.5", y: "3.75", rx: "2.25" }],
  ["rect", { width: "6.75", height: "6.75", x: "13.5", y: "13.5", rx: "2.25" }],
  ["rect", { width: "6.75", height: "6.75", x: "3.75", y: "13.5", rx: "2.25" }],
];
const SOLID: IconData = [["path", { fill: "currentColor", d: "M6 3a3 3 0 0 0-3 3v2.25a3 3 0 0 0 3 3h2.25a3 3 0 0 0 3-3V6a3 3 0 0 0-3-3H6ZM15.75 3a3 3 0 0 0-3 3v2.25a3 3 0 0 0 3 3H18a3 3 0 0 0 3-3V6a3 3 0 0 0-3-3h-2.25ZM6 12.75a3 3 0 0 0-3 3V18a3 3 0 0 0 3 3h2.25a3 3 0 0 0 3-3v-2.25a3 3 0 0 0-3-3H6ZM17.625 13.5a.75.75 0 0 0-1.5 0v2.625H13.5a.75.75 0 0 0 0 1.5h2.625v2.625a.75.75 0 0 0 1.5 0v-2.625h2.625a.75.75 0 0 0 0-1.5h-2.625V13.5Z" }]];

export function NavigationExtensionsIcon({ selected, className }: { selected: boolean; className?: string }) {
  return <MorphIcon icon={selected ? SOLID : OUTLINE} size={20} strokeWidth={1.75} spring="snappy" className={className} aria-hidden="true" />;
}
