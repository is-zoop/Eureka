"use client";

import { useState, type ComponentProps } from "react";
import { MorphIcon } from "morphicons/react";
import { svgToIcon } from "morphicons/adapters";
import styles from "./AppNavigation.module.css";

type IconData = NonNullable<ComponentProps<typeof MorphIcon>["icon"]>;
type PartnerPhase = "sleeping" | "waking" | "awake" | "settling";

// Grounded flat-bottom dome with peaceful closed sleeping eyes (˘ ˘).
const SLEEPING: IconData = [
  ["path", { d: "M3.8 13.3C3.8 7.9 7.3 4 12 4s8.2 3.9 8.2 9.3v5.7a2 2 0 0 1-2 2H5.8a2 2 0 0 1-2-2v-5.7Z" }],
  ["path", { d: "M6.35 12.5Q8.15 14.5 9.95 12.5" }],
  ["path", { d: "M14.05 12.5Q15.85 14.5 17.65 12.5" }],
];

// Solid floating 3-wave spirit with pronounced smiling crescent eyes (◠ ◠), no mouth.
const AWAKE = svgToIcon(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<path fill-rule="evenodd" clip-rule="evenodd" d="' +
      "M2.9 11.9C2.9 6 6.8 2.2 12 2.2C17.2 2.2 21.1 6 21.1 11.9" +
      "C21.1 15.9 20.75 19.3 19.65 20.35" +
      "C18.55 21.4 17.05 19.3 15.7 20.15" +
      "C14.35 21 13.45 21.8 12 21.8" +
      "C10.55 21.8 9.65 21 8.3 20.15" +
      "C6.95 19.3 5.45 21.4 4.35 20.35" +
      "C3.25 19.3 2.9 15.9 2.9 11.9Z " +
      "M5.49 12.13Q8.15 7.47 10.81 12.13A0.8 0.8 0 0 1 9.39 12.87Q8.15 9.93 6.91 12.87A0.8 0.8 0 0 1 5.49 12.13Z " +
      "M13.19 12.13Q15.85 7.47 18.51 12.13A0.8 0.8 0 0 1 17.09 12.87Q15.85 9.93 14.61 12.87A0.8 0.8 0 0 1 13.19 12.13Z" +
    '"/>' +
  "</svg>",
);

export function NavigationSubagentsIcon({ selected, replayOnMount, className }: {
  selected: boolean;
  replayOnMount: boolean;
  className?: string;
}) {
  const [prevSelected, setPrevSelected] = useState(selected);
  const [phase, setPhase] = useState<PartnerPhase>(() => {
    if (!selected) return "sleeping";
    return replayOnMount ? "waking" : "awake";
  });

  if (prevSelected !== selected) {
    setPrevSelected(selected);
    setPhase(selected ? "waking" : "settling");
  }

  return (
    <span
      className={styles.partnerIcon}
      data-phase={phase}
      onAnimationEnd={() => {
        if (phase === "waking") setPhase("awake");
        else if (phase === "settling") setPhase("sleeping");
      }}
    >
      <MorphIcon
        icon={selected ? AWAKE : SLEEPING}
        size={20}
        strokeWidth={1.75}
        spring="bouncy"
        className={className}
        aria-hidden="true"
      />
    </span>
  );
}
