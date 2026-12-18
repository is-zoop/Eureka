import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const {
  classifySessionTimeGroup,
  collectArchivableSessionIds,
  groupSessionTreeNodes,
  readPinnedSessionIds,
  togglePinnedSessionId,
  treeContainsSessionId,
  writePinnedSessionIds,
} = await createJiti(import.meta.url).import("../../features/sessions/shared/session-list-groups.ts");

function makeNode(id, modified, opts = {}) {
  return {
    session: { id, modified, transient: opts.transient },
    children: opts.children ?? [],
  };
}

test("classifies timestamps into local calendar buckets", () => {
  const now = new Date(2026, 11, 4, 18, 0, 0); // Dec 4, 2026 18:00 local
  const iso = (y, m, d, h = 10) => new Date(y, m, d, h, 0, 0).toISOString();

  assert.equal(classifySessionTimeGroup(iso(2026, 11, 4, 9), now), "today");
  assert.equal(classifySessionTimeGroup(iso(2026, 11, 3, 23), now), "yesterday");
  assert.equal(classifySessionTimeGroup(iso(2026, 11, 1, 12), now), "last7Days");
  assert.equal(classifySessionTimeGroup(iso(2026, 10, 28, 0), now), "last7Days");
  assert.equal(classifySessionTimeGroup(iso(2026, 10, 27, 23), now), "last30Days");
  assert.equal(classifySessionTimeGroup(iso(2026, 10, 5, 12), now), "last30Days");
  assert.equal(classifySessionTimeGroup(iso(2026, 9, 10, 12), now), "older");
  assert.equal(classifySessionTimeGroup("not-a-date", now), "older");
});

test("groups pinned sessions first and marks only the older bucket collapsible", () => {
  const now = new Date(2026, 11, 4, 18, 0, 0);
  const iso = (y, m, d) => new Date(y, m, d, 10, 0, 0).toISOString();

  const nodes = [
    makeNode("today-1", iso(2026, 11, 4)),
    makeNode("yest-1", iso(2026, 11, 3)),
    makeNode("week-1", iso(2026, 11, 1)),
    makeNode("old-pinned", iso(2026, 8, 1)),
    makeNode("old-1", iso(2026, 8, 2)),
  ];

  const groups = groupSessionTreeNodes(nodes, new Set(["old-pinned"]), now);
  assert.deepEqual(
    groups.map((g) => ({ key: g.key, ids: g.nodes.map((n) => n.session.id), collapsible: g.collapsible })),
    [
      { key: "pinned", ids: ["old-pinned"], collapsible: false },
      { key: "today", ids: ["today-1"], collapsible: false },
      { key: "yesterday", ids: ["yest-1"], collapsible: false },
      { key: "last7Days", ids: ["week-1"], collapsible: false },
      { key: "older", ids: ["old-1"], collapsible: true },
    ],
  );
});

test("finds nested forked sessions inside a group tree and collects only archivable ids", () => {
  const nodes = [
    makeNode("parent-1", "2026-01-01T00:00:00Z", {
      children: [
        makeNode("child-running", "2026-01-02T00:00:00Z"),
        makeNode("child-ok", "2026-01-03T00:00:00Z"),
      ],
    }),
    makeNode("transient-1", "2026-01-01T00:00:00Z", { transient: true }),
  ];

  assert.equal(treeContainsSessionId(nodes, "child-ok"), true);
  assert.equal(treeContainsSessionId(nodes, "missing"), false);
  assert.deepEqual(
    collectArchivableSessionIds(nodes, new Set(["child-running"])),
    ["parent-1", "child-ok"],
  );
});

test("round-trips pinned session ids safely with storage fallbacks", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => { store.set(k, v); },
    removeItem: (k) => { store.delete(k); },
  };

  let pins = readPinnedSessionIds(storage);
  assert.equal(pins.size, 0);

  pins = togglePinnedSessionId(pins, "s1");
  pins = togglePinnedSessionId(pins, "s2");
  writePinnedSessionIds(pins, storage);
  assert.deepEqual([...readPinnedSessionIds(storage)], ["s1", "s2"]);

  pins = togglePinnedSessionId(pins, "s1");
  pins = togglePinnedSessionId(pins, "s2");
  writePinnedSessionIds(pins, storage);
  assert.equal(store.size, 0);

  // Corrupt storage value falls back cleanly to empty set.
  store.set("pi-pinned-sessions", "{bad-json");
  assert.equal(readPinnedSessionIds(storage).size, 0);
});
