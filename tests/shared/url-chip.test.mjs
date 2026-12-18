import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { formatCompactUrl, isBareHttpUrlLink } from "../../components/content/url-chip.ts";

test("isBareHttpUrlLink detects bare and auto-linked URLs while preserving named links", () => {
  const taobao =
    "https://loginmyseller.taobao.com/?from=taobaoindex&f=top&style=&sub=true&redirect_url=https%3A%2F%2Fmyseller.taobao.com%2Fhome.htm%2FQnworkbenchHome%2F";
  assert.equal(isBareHttpUrlLink(taobao, taobao), true);
  assert.equal(isBareHttpUrlLink("https://example.com/", "https://example.com"), true);
  assert.equal(isBareHttpUrlLink("https://www.example.com/docs", "www.example.com/docs"), true);

  // Named links and formatted links must NOT be treated as bare URLs.
  assert.equal(isBareHttpUrlLink(taobao, "千牛商家后台"), false);
  assert.equal(isBareHttpUrlLink("https://github.com/org/repo", "GitHub Repo"), false);
  assert.equal(isBareHttpUrlLink("https://example.com", null), false);
  assert.equal(isBareHttpUrlLink("/api/files/readme.md", "/api/files/readme.md"), false);
  assert.equal(isBareHttpUrlLink("mailto:test@example.com", "mailto:test@example.com"), false);
});

test("formatCompactUrl compacts noisy query strings and deep paths cleanly", () => {
  assert.deepEqual(
    formatCompactUrl(
      "https://loginmyseller.taobao.com/?from=taobaoindex&f=top&style=&sub=true&redirect_url=https%3A%2F%2Fmyseller.taobao.com%2Fhome.htm%2FQnworkbenchHome%2F",
    ),
    { host: "loginmyseller.taobao.com", pathSummary: "/?…" },
  );

  assert.deepEqual(
    formatCompactUrl("https://myseller.taobao.com/home.htm/SellManage/on_sale?current=1&pageSize=20"),
    { host: "myseller.taobao.com", pathSummary: "/home.htm/…/on_sale?…" },
  );

  assert.deepEqual(formatCompactUrl("https://www.github.com/org/repo/pull/42"), {
    host: "github.com",
    pathSummary: "/org/repo/pull/42",
  });

  assert.deepEqual(formatCompactUrl("https://example.com/"), {
    host: "example.com",
    pathSummary: "",
  });

  assert.deepEqual(formatCompactUrl("http://localhost:8080/settings"), {
    host: "localhost:8080",
    pathSummary: "/settings",
  });

  assert.equal(formatCompactUrl("javascript:alert(1)"), null);
});

test("urlChip i18n keys exist in both zh-CN and en", () => {
  const zh = readFileSync(new URL("../../lib/i18n/messages/zh-CN.ts", import.meta.url), "utf8");
  const en = readFileSync(new URL("../../lib/i18n/messages/en.ts", import.meta.url), "utf8");
  for (const key of ["urlChip.copy", "urlChip.copied", "urlChip.open"]) {
    assert.ok(zh.includes(`"${key}":`), `Missing zh-CN key: ${key}`);
    assert.ok(en.includes(`"${key}":`), `Missing en key: ${key}`);
  }
});
