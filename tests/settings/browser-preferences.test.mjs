import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: {
  "@": fileURLToPath(new URL("../../", import.meta.url)),
  "server-only": fileURLToPath(new URL("../../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
} });
const { browserPreferencesBootstrap, localPreferenceOrigin, readBrowserPreferences, updateBrowserPreferences } = await jiti.import("../../features/settings/server/browser-preferences.ts");
const { BROWSER_PREFERENCE_PENDING } = await jiti.import("../../features/settings/shared/browser-preference-keys.ts");

const id = "f".repeat(64);
const recentKey = 'eureka:right-panel-recents:["guest","e:/test"]';

test("a new loopback port restores the same profile and seeds only missing preferences", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "eureka-browser-preferences-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await updateBrowserPreferences(id, { "pi-locale": "zh-CN", [recentKey]: '{"pages":[],"files":[]}', auth: "ignored" }, {}, root);
  await Promise.all([
    updateBrowserPreferences(id, {}, { "pi-font-size": "large" }, root),
    updateBrowserPreferences(id, { "pi-locale": "en" }, { "pi-sound-enabled": "true" }, root),
  ]);
  const snapshot = await readBrowserPreferences(id, root);
  assert.deepEqual(snapshot, {
    "pi-locale": "zh-CN", [recentKey]: '{"pages":[],"files":[]}', "pi-font-size": "large", "pi-sound-enabled": "true",
  });
  assert.deepEqual(await readBrowserPreferences("a".repeat(64), root), {});

  await updateBrowserPreferences(id, {}, { [recentKey]: null }, root);
  await updateBrowserPreferences(id, { [recentKey]: "stale" }, {}, root);
  assert.equal((await readBrowserPreferences(id, root))[recentKey], null);
});

test("first paint restores saved values while keeping pending local edits", () => {
  const map = new Map([["pi-locale", "en"], [recentKey, "old"], [BROWSER_PREFERENCE_PENDING, '{"pi-locale":"en"}']]);
  const localStorage = { getItem: (key) => map.get(key), setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) };
  const script = browserPreferencesBootstrap({ "pi-locale": "zh-CN", [recentKey]: null, "pi-font-size": "large", "eureka:git-message:test": "</script><script>" });
  assert.ok(!script.includes("</script>"));
  vm.runInNewContext(script, { window: {}, localStorage });
  assert.equal(map.get("pi-locale"), "en");
  assert.equal(map.get("pi-font-size"), "large");
  assert.equal(map.get("eureka:git-message:test"), "</script><script>");
  assert.ok(!map.has(recentKey));
});

test("preference sharing is limited to the active loopback listener", () => {
  const old = process.env.EUREKA_DESKTOP_PORT;
  process.env.EUREKA_DESKTOP_PORT = "18080";
  try {
    assert.equal(localPreferenceOrigin(new Headers({ host: "127.0.0.1:18080" })), "http://127.0.0.1:18080");
    assert.equal(localPreferenceOrigin(new Headers({ host: "localhost:18080" })), "http://localhost:18080");
    assert.equal(localPreferenceOrigin(new Headers({ host: "127.0.0.1:8080" })), null);
    assert.equal(localPreferenceOrigin(new Headers({ host: "eureka.example.ts.net" })), null);
    assert.equal(localPreferenceOrigin(new Headers({ host: "127.0.0.1:18080", "tailscale-user-login": "a@example.com" })), null);
  } finally {
    if (old === undefined) delete process.env.EUREKA_DESKTOP_PORT;
    else process.env.EUREKA_DESKTOP_PORT = old;
  }
});
