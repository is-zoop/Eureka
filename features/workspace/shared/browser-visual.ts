export type VisualAction = {
  action: "observe" | "screenshot" | "click" | "move" | "drag" | "scroll" | "type" | "key";
  snapshot?: string;
  x?: number; y?: number; toX?: number; toY?: number; deltaY?: number;
  text?: string; key?: string;
  durationMs?: number;
};

export const isObservation = (action: string) => action === "observe" || action === "screenshot";
