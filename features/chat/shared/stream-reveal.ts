import type { Element, Root, RootContent, Text } from "hast";

export const STREAM_REVEAL_DURATION = 140;
export const STREAM_REVEAL_MAX_DELAY = 112;
const STANDARD_REVEAL = { maxDelay: STREAM_REVEAL_MAX_DELAY, interval: 16, batchSize: 4, perUpdate: 8, retained: 24 };
const PACED_REVEAL = { maxDelay: 840, interval: 42, batchSize: 3, perUpdate: 21, retained: 64 };
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface RevealBatch {
  start: number;
  end: number;
  bornAt: number;
  delay: number;
}

export interface StreamRevealState {
  source: string;
  streaming: boolean;
  batches: RevealBatch[];
  paced?: boolean;
}

export function streamRevealDeadline(state: StreamRevealState): number | undefined {
  const last = state.batches.at(-1);
  if (!last) return;
  // Structured rows may start later than the text batch they belong to.
  const profile = state.paced ? PACED_REVEAL : STANDARD_REVEAL;
  return last.bornAt + profile.maxDelay + STREAM_REVEAL_DURATION;
}

/** Pace the visible suffix while leaving the canonical Markdown intact. */
export function advanceStreamReveal(
  previous: StreamRevealState | null,
  source: string,
  streaming: boolean,
  now: number = Date.now(),
  animateArrival = false,
  paced = false,
): StreamRevealState {
  const state = { source, streaming, ...(paced ? { paced } : {}) };
  if (previous && !source.startsWith(previous.source)) {
    return { ...state, batches: [] };
  }
  const batches = (previous?.batches ?? []).filter((batch) => (
    now < batch.bornAt + batch.delay + STREAM_REVEAL_DURATION
  ));
  const start = previous?.source.length ?? 0;
  if (start === source.length || !(animateArrival || (previous && (streaming || previous.streaming)))) {
    return { ...state, batches };
  }

  const bornAt = now;
  const profile = paced ? PACED_REVEAL : STANDARD_REVEAL;
  const last = batches.at(-1);
  const lead = last ? Math.min(profile.maxDelay, Math.max(0, last.bornAt + last.delay - bornAt)) : 0;
  const length = source.length - start;
  const count = Math.min(profile.perUpdate, Math.ceil(length / profile.batchSize));
  const interval = count > 1 ? Math.min(profile.interval, (profile.maxDelay - lead) / (count - 1)) : 0;
  const segments = segmenter.segment(source);
  // An appended joiner or combining mark can extend the previous grapheme.
  const initial = segments.containing(start);
  let cursor = initial && initial.index < start ? initial.index + initial.segment.length : start;
  for (let i = 0; i < count && cursor < source.length; i++) {
    const boundary = start + Math.ceil(length * (i + 1) / count);
    if (boundary <= cursor) continue;
    const segment = segments.containing(boundary - 1);
    const end = segment ? segment.index + segment.segment.length : boundary;
    batches.push({ start: cursor, end, bornAt, delay: lead + i * interval });
    cursor = end;
  }
  return { ...state, batches: batches.slice(-profile.retained) };
}

interface LiveReveal {
  animateOnMount: boolean;
  parts: Map<number, StreamRevealState>;
}

/** Presentation state only, scoped to the mounted conversation. */
export class ChatTextReveals {
  private readonly records = new Map<string, LiveReveal>();

  private store(key: string, record: LiveReveal): void {
    this.records.set(key, record);
    if (this.records.size > 48) this.records.delete(this.records.keys().next().value!);
  }

  observe(key: string | undefined, animateOnMount = true): void {
    if (key && !this.records.has(key)) this.store(key, { animateOnMount, parts: new Map() });
  }

  alias(from: string | undefined, to: string | undefined): void {
    const record = from ? this.records.get(from) : undefined;
    if (record && to && from !== to) this.store(to, record);
  }

  get(key: string | undefined): LiveReveal | undefined {
    return key ? this.records.get(key) : undefined;
  }

  clear(): void {
    this.records.clear();
  }
}

export function assistantRevealKey(timestamp: number | undefined): string | undefined {
  return timestamp === undefined ? undefined : `assistant:${timestamp}`;
}

export function recordingRevealKey(recordingId: unknown, entryId?: string): string | undefined {
  return typeof recordingId === "string" ? `recording:${recordingId}`
    : entryId ? `recording-entry:${entryId}` : undefined;
}

const excludedTags = new Set(["code", "pre", "svg", "math", "script", "style", "textarea"]);

export function streamRevealParts(state: StreamRevealState, start = 0, end = state.source.length) {
  const parts: { text: string; offset: number; batch?: RevealBatch }[] = [];
  let offset = start;
  for (const batch of state.batches) {
    const left = Math.max(offset, batch.start);
    const right = Math.min(end, batch.end);
    if (left >= right) continue;
    if (offset < left) parts.push({ text: state.source.slice(offset, left), offset });
    parts.push({ text: state.source.slice(left, right), offset: left, batch });
    offset = right;
  }
  if (offset < end) parts.push({ text: state.source.slice(offset, end), offset });
  return parts;
}

function batchProperties(batch: RevealBatch, offset: number, delay = batch.delay) {
  return { dataStreamBornAt: batch.bornAt, dataStreamDelay: delay, dataStreamOffset: offset };
}

/** Runs after sanitization/KaTeX, so animation never changes Markdown syntax. */
export function rehypeStreamReveal(state: StreamRevealState, revealStructured = false) {
  const firstOffset = state.batches[0]?.start ?? Infinity;
  const lastOffset = state.batches.at(-1)?.end ?? -Infinity;
  const profile = state.paced ? PACED_REVEAL : STANDARD_REVEAL;
  return (tree: Root) => {
    if (!state.batches.length) return;

    function decorateTable(table: Element) {
      let previousStart = -Infinity;
      for (const section of table.children) {
        if (section.type !== "element" || (section.tagName !== "thead" && section.tagName !== "tbody")) continue;
        for (const row of section.children) {
          if (row.type !== "element" || row.tagName !== "tr") continue;
          const start = row.position?.start.offset;
          const end = row.position?.end.offset;
          if (start === undefined || end === undefined) continue;
          const batch = state.batches.find((item) => item.start < end && item.end > start);
          if (!batch) continue;
          const delay = Math.min(profile.maxDelay, Math.max(batch.delay, previousStart + profile.interval - batch.bornAt));
          Object.assign(row.properties, batchProperties(batch, start, delay));
          previousStart = batch.bornAt + delay;
        }
      }
    }

    function decorateText(node: Text): RootContent[] {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined || end <= firstOffset || start >= lastOffset) return [node];
      // Escaped recording labels may not have a 1:1 source map. Fade the
      // decoded label as a unit, leaving its content and link target intact.
      if (state.source.slice(start, end) !== node.value) {
        const batch = revealStructured && node.value.trim()
          ? state.batches.find((item) => item.start < end && item.end > start)
          : undefined;
        return batch ? [{ type: "element", tagName: "span", properties: batchProperties(batch, start), children: [node] }] : [node];
      }
      return streamRevealParts(state, start, end).map(({ text, offset, batch }): RootContent => (
        batch && text.trim() ? {
          type: "element", tagName: "span",
          properties: batchProperties(batch, offset),
          children: [{ type: "text", value: text }],
        } : { type: "text", value: text }
      ));
    }
    function visit(parent: Root | Element) {
      if (parent.type === "element") {
        if (parent.tagName === "table") {
          if (revealStructured) decorateTable(parent);
          return;
        }
        const classes = parent.properties.className;
        if (excludedTags.has(parent.tagName) || (Array.isArray(classes) && classes.some((name) => /katex|math/.test(String(name))))) return;
      }
      parent.children = parent.children.flatMap((node): RootContent[] => {
        if (node.type === "text") return decorateText(node);
        if (node.type === "element") visit(node);
        return [node];
      }) as typeof parent.children;
    }
    visit(tree);
  };
}
