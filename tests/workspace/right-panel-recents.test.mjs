import assert from "node:assert/strict";
import test from "node:test";
import {
  readRightPanelRecents,
  recentBrowserPage,
  recentPage,
  recentsKey,
  rememberFile,
  rememberPage,
  RIGHT_PANEL_FILE_LIMIT,
} from "../../features/workspace/shared/right-panel-recents.ts";

test("browser history accepts only loaded pages and drops launch parameters", () => {
  const snapshot = { url: "https://example.com/report?ticket=temporary#section", title: "Report" };
  assert.equal(recentBrowserPage({ ...snapshot, loading: true }), null);
  assert.equal(recentBrowserPage({ ...snapshot, url: "about:blank", loading: false }), null);
  assert.equal(recentBrowserPage({ ...snapshot, url: "https://user:password@example.com/", loading: false }), null);
  assert.deepEqual(recentBrowserPage({ ...snapshot, loading: false }), { url: "https://example.com/report", title: "Report" });
});

test("manual and conversation visits share a bounded project history", (t) => {
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, "localStorage", previous) : delete globalThis.localStorage);
  const key = recentsKey("E:\\Project", "account");
  for (let index = 0; index < 8; index++) {
    rememberFile(key, { path: `/project/${index}.md`, label: `${index}.md` });
    rememberPage(key, recentPage(`https://example.com/${index}`, `Page ${index}`));
  }
  rememberPage(key, recentBrowserPage({ url: "https://example.com/4?ticket=temporary", title: "Model opened this page", loading: false }));

  const { pages, files } = readRightPanelRecents(key);
  assert.equal(files.length, RIGHT_PANEL_FILE_LIMIT);
  assert.equal(pages.length, 5);
  assert.deepEqual(pages[0], { url: "https://example.com/4", title: "Model opened this page" });
  assert.equal(pages.filter((page) => page.url === pages[0].url).length, 1);
  assert.deepEqual(readRightPanelRecents(recentsKey("E:\\Other", "account")), { pages: [], files: [] });
});
