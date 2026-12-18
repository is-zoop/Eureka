import { browserPreferenceStorage } from "../../settings/client/browser-preference-storage";
export type SessionTimeGroupKey =
  | "pinned"
  | "today"
  | "yesterday"
  | "last7Days"
  | "last30Days"
  | "older";

export interface SessionGroupNodeLike {
  session: {
    id: string;
    modified: string;
    transient?: boolean;
  };
  children: SessionGroupNodeLike[];
}

export interface SessionListGroup<T extends SessionGroupNodeLike> {
  key: SessionTimeGroupKey;
  nodes: T[];
  collapsible: boolean;
}

const PINNED_STORAGE_KEY = "pi-pinned-sessions";
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function classifySessionTimeGroup(modified: string, now: Date = new Date()): Exclude<SessionTimeGroupKey, "pinned"> {
  const timestamp = Date.parse(modified);
  if (!Number.isFinite(timestamp)) return "older";

  const todayStart = startOfLocalDay(now);
  if (timestamp >= todayStart) return "today";

  const yesterdayStart = todayStart - DAY_MS;
  if (timestamp >= yesterdayStart) return "yesterday";

  const last7DaysStart = todayStart - 6 * DAY_MS;
  if (timestamp >= last7DaysStart) return "last7Days";

  const last30DaysStart = todayStart - 29 * DAY_MS;
  if (timestamp >= last30DaysStart) return "last30Days";

  return "older";
}

export function groupSessionTreeNodes<T extends SessionGroupNodeLike>(
  nodes: readonly T[],
  pinnedIds: ReadonlySet<string>,
  now: Date = new Date(),
): SessionListGroup<T>[] {
  const buckets: Record<SessionTimeGroupKey, T[]> = {
    pinned: [],
    today: [],
    yesterday: [],
    last7Days: [],
    last30Days: [],
    older: [],
  };

  for (const node of nodes) {
    if (pinnedIds.has(node.session.id)) {
      buckets.pinned.push(node);
      continue;
    }
    const bucket = classifySessionTimeGroup(node.session.modified, now);
    buckets[bucket].push(node);
  }

  const order: SessionTimeGroupKey[] = ["pinned", "today", "yesterday", "last7Days", "last30Days", "older"];
  const result: SessionListGroup<T>[] = [];
  for (const key of order) {
    if (buckets[key].length === 0) continue;
    result.push({
      key,
      nodes: buckets[key],
      collapsible: key === "older",
    });
  }
  return result;
}

export function treeContainsSessionId<T extends SessionGroupNodeLike>(
  nodes: readonly T[],
  sessionId: string | null | undefined,
): boolean {
  if (!sessionId) return false;
  for (const node of nodes) {
    if (node.session.id === sessionId) return true;
    if (treeContainsSessionId(node.children, sessionId)) return true;
  }
  return false;
}

export function collectArchivableSessionIds<T extends SessionGroupNodeLike>(
  nodes: readonly T[],
  runningSessionIds: ReadonlySet<string>,
): string[] {
  const ids: string[] = [];
  const visit = (list: readonly SessionGroupNodeLike[]) => {
    for (const node of list) {
      if (!node.session.transient && !runningSessionIds.has(node.session.id)) {
        ids.push(node.session.id);
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(nodes);
  return ids;
}

export function readPinnedSessionIds(storage?: Pick<Storage, "getItem"> | null): Set<string> {
  const target = storage ?? (typeof window !== "undefined" ? browserPreferenceStorage : null);
  if (!target) return new Set();
  try {
    const raw = target.getItem(PINNED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0));
  } catch {
    return new Set();
  }
}

export function writePinnedSessionIds(
  ids: ReadonlySet<string>,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): void {
  const target = storage ?? (typeof window !== "undefined" ? browserPreferenceStorage : null);
  if (!target) return;
  try {
    if (ids.size === 0) {
      target.removeItem(PINNED_STORAGE_KEY);
    } else {
      target.setItem(PINNED_STORAGE_KEY, JSON.stringify([...ids]));
    }
  } catch {
    // ignore storage errors (private mode, quota, etc.)
  }
}

export function togglePinnedSessionId(current: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
