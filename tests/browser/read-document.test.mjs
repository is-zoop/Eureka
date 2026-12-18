import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { parseBrowserRead } from "../../features/workspace/shared/browser-read.ts";

test("desktop document reads keep rows and link IDs together beyond the viewport", async t => {
  const script = await readFile(new URL("../../desktop/src-tauri/src/read-document.js", import.meta.url), "utf8");
  const browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 400, height: 220 } });
  const rows = Array.from({ length: 100 }, (_, index) =>
    `<tr><td><a href="/x?itemId=${10000 + index}&token=PRIVATE">商品${index}</a></td><td>价格${index}</td></tr>`);
  await page.route("https://example.test/**", route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<input value="PRIVATE"><div hidden>PRIVATE</div><table>${rows.join("")}</table><iframe src="data:text/html,PRIVATE"></iframe>`,
  }));
  await page.goto("https://example.test/list?token=PRIVATE");
  const result = parseBrowserRead(await page.evaluate(script));
  assert.equal(result.ok, true);
  assert.equal(result.text.split("\n").length, 100);
  assert.equal(result.text.split("\n").at(-1), "商品99 itemId=10099 价格99");
  assert.ok(!JSON.stringify(result).includes("PRIVATE"));
  assert.ok(result.limitations.includes("unread-frame"));
  await page.setContent("<p>" + "长".repeat(45000) + "</p>");
  const long = parseBrowserRead(await page.evaluate(script));
  assert.equal(long.text.length, 36000);
  assert.ok(long.limitations.includes("truncated"));
});
