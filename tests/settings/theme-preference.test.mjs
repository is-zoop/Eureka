import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const { THEME_BOOTSTRAP_SCRIPT } = await createJiti(import.meta.url).import("../../features/settings/shared/theme-preference.ts");

function openPage({ address, cookies, legacy, native, systemDark = false }) {
  const location = new URL(address);
  const dataset = {};
  const classes = new Set();
  const document = {
    get cookie() { return cookies.get(location.hostname) ?? ""; },
    set cookie(value) { cookies.set(location.hostname, value.split(";", 1)[0]); },
    documentElement: { dataset, classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) } },
  };
  const window = {
    location,
    localStorage: { getItem: (key) => key === "pi-theme" ? legacy ?? null : null },
    __EUREKA_DESKTOP_THEME__: native,
    matchMedia: () => ({ matches: systemDark }),
  };
  vm.runInNewContext(THEME_BOOTSTRAP_SCRIPT, { document, window });
  return { preference: dataset.eurekaTheme, dark: classes.has("dark") };
}

test("opening an existing loopback preference migrates it across ports on first paint", () => {
  const cookies = new Map();
  assert.deepEqual(openPage({ address: "http://127.0.0.1:8080", cookies, legacy: "dark" }), { preference: "dark", dark: true });
  assert.deepEqual(openPage({ address: "http://127.0.0.1:18080", cookies, legacy: "light" }), { preference: "dark", dark: true });
});

test("a fresh desktop port uses the native preference and remote pages keep their own preference", () => {
  const cookies = new Map();
  assert.deepEqual(openPage({ address: "http://127.0.0.1:18080", cookies, native: "light", systemDark: true }), { preference: "light", dark: false });
  cookies.set("example.com", "eureka-theme=light");
  assert.deepEqual(openPage({ address: "https://example.com", cookies, legacy: "dark" }), { preference: "dark", dark: true });
});

test("a fresh browser with no choice follows the system without overwriting an older preference", () => {
  const cookies = new Map();
  assert.deepEqual(openPage({ address: "http://127.0.0.1:18080", cookies, systemDark: true }), { preference: "auto", dark: true });
  assert.equal(cookies.size, 0);
  assert.deepEqual(openPage({ address: "http://127.0.0.1:8080", cookies, legacy: "light", systemDark: true }), { preference: "light", dark: false });
});
