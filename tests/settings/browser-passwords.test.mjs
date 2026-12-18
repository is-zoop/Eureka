import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("browserPasswords i18n keys used by BrowserPasswordVault exist in both zh-CN and en", () => {
  const uiSource = readFileSync(new URL("../../features/settings/ui/BrowserPasswordVault.tsx", import.meta.url), "utf8");
  const zhSource = readFileSync(new URL("../../lib/i18n/messages/zh-CN.ts", import.meta.url), "utf8");
  const enSource = readFileSync(new URL("../../lib/i18n/messages/en.ts", import.meta.url), "utf8");

  const usedKeys = new Set();
  for (const match of uiSource.matchAll(/["'](browserPasswords\.[a-zA-Z0-9.]+)["']/g)) {
    usedKeys.add(match[1]);
  }
  assert.ok(usedKeys.size > 30, "Expected browserPasswords.* keys in BrowserPasswordVault.tsx");

  for (const key of usedKeys) {
    assert.ok(zhSource.includes(`"${key}":`), `Missing zh-CN key: ${key}`);
    assert.ok(enSource.includes(`"${key}":`), `Missing en key: ${key}`);
  }
});

test("Rust browser_passwords vault protects list responses from exposing plaintext passwords", () => {
  const rustSource = readFileSync(new URL("../../desktop/src-tauri/src/browser_passwords.rs", import.meta.url), "utf8");
  const mainSource = readFileSync(new URL("../../desktop/src-tauri/src/main.rs", import.meta.url), "utf8");
  const permSource = readFileSync(new URL("../../desktop/src-tauri/permissions/default.toml", import.meta.url), "utf8");
  assert.match(rustSource, /trusted_caller\(&webview\)/);
  assert.match(rustSource, /CryptProtectData/);
  assert.match(rustSource, /CryptUnprotectData/);
  assert.match(rustSource, /struct PublicEntry \{[^}]+\}/s);
  const publicStruct = rustSource.match(/struct PublicEntry \{([^}]+)\}/s)?.[1] ?? "";
  assert.doesNotMatch(publicStruct, /\bpassword\b/);
  assert.match(mainSource, /browser_passwords::desktop_browser_passwords/);
  assert.match(permSource, /"desktop_browser_passwords"/);
});
