import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

test("Chromium offers authenticated attachments and webpage-generated downloads", { timeout: 60_000 }, async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), "eureka-browser-download-"));
  const issuer = "https://haze.example";
  Object.assign(process.env, {
    PI_CODING_AGENT_DIR: agentDir, EUREKA_AUTH_HAZE_ISSUER: issuer, EUREKA_AUTH_CLIENT_ID: "test",
    EUREKA_AUTH_REDIRECT_URI: "http://localhost/callback", EUREKA_AUTH_SESSION_SECRET: "test-only-browser-session-secret-32",
  });
  const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") } });
  const runtime = await jiti.import("../../server/browser/browser-runtime.ts");
  const auth = await jiti.import("../../lib/auth/runtime-session.ts");
  await auth.writeRuntimeHazeSession({ principal: { subject: "user-a", permissions: [] }, refreshToken: "test-only", providerId: "haze-oidc", expiresAt: Date.now() + 120_000 });
  const owner = runtime.browserOwner(issuer, "user-a");
  const session = "download-test";
  const bytes = Buffer.from([0, 255, 10]);
  const server = createServer((request, response) => {
    if (request.url === "/export") {
      if (request.headers.cookie !== "test-session=logged-in") { response.writeHead(401).end(); return; }
      response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename*=UTF-8''%E6%8A%A5%E8%A1%A8.csv" });
      response.end(bytes);
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": "test-session=logged-in; HttpOnly; SameSite=Strict" });
    response.end(`<button onclick="const link = document.createElement('a'); link.download = '取消测试.csv'; link.href = window.URL.createObjectURL(new Blob(['csv'], {type:'text/csv'})); document.body.append(link); link.click(); link.remove()">导出</button>`);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => {
    await runtime.closeBrowser(owner, session);
    await auth.clearRuntimeHazeSession();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(agentDir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const state = () => runtime.browserState(owner, session);
  async function waitFor(predicate) {
    for (let tries = 0; tries < 100; tries++) { if (predicate()) return; await delay(50); }
    assert.fail(`Expected browser download state, received ${JSON.stringify(state())}`);
  }
  const { tabId } = await runtime.openBrowser(owner, session, url);
  await runtime.browserAction(owner, session, { action: "navigate", tabId, url: `${url}/export` });
  await waitFor(() => state().download?.filename === "报表.csv");
  const { id } = state().download;
  const signal = new AbortController().signal;
  const other = runtime.browserOwner(issuer, "other");
  assert.throws(() => runtime.takeBrowserDownload(other, session, id, signal), /身份/);
  const file = await runtime.takeBrowserDownload(owner, session, id, signal);
  assert.deepEqual(Buffer.from(await new Response(file.stream).arrayBuffer()), bytes);
  assert.equal(await runtime.takeBrowserDownload(owner, session, id, signal), null);
  assert.equal(state().tabs[0].url, `${url}/`);

  const entry = [...globalThis.__eurekaBrowserRuntime.entries.values()].find((entry) => entry.sessionId === session);
  await waitFor(() => !entry.downloads.transfer);
  const page = entry.tabs.get(tabId).page;
  page.on("pageerror", (error) => t.diagnostic(error.message));
  await page.locator("button").click();
  await waitFor(() => state().download?.filename === "取消测试.csv");
  const blobId = state().download.id;
  assert.equal(runtime.cancelBrowserDownload(owner, session, blobId), true);
  assert.equal(await runtime.takeBrowserDownload(owner, session, blobId, signal), null);
});
