export type VisualAction = {
  action: "observe" | "screenshot" | "click" | "move" | "drag" | "scroll" | "type" | "key";
  snapshot?: string;
  x?: number; y?: number; toX?: number; toY?: number; deltaY?: number;
  text?: string; key?: string;
  durationMs?: number;
  /** Supplied by the local chat host after validating the current user prompt. */
  chatDownload?: { directory: string; name?: string };
};

export const isObservation = (action: string) => action === "observe" || action === "screenshot";
