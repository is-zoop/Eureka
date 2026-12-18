import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";
import { unstable_doesMiddlewareMatch } from "next/dist/experimental/testing/server/middleware-testing-utils.js";

const jiti = createJiti(import.meta.url, { alias: {
  "@": resolve("."),
  "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js"),
} });
const { proxy, config } = await jiti.import("../../proxy.ts");

const token = "a".repeat(64);
const startupId = "b".repeat(32);
const origin = "http://127.0.0.1:18080";
const request = (path, { headers, ...options } = {}) => new NextRequest(origin + path, {
  ...options,
  headers: { host: "127.0.0.1:18080", ...headers },
});

test("a desktop-launched listener requires the desktop cookie even with an existing guest session", (t) => {
  const previous = { ...process.env };
  const environment = { EUREKA_DESKTOP_PORT: "18080", EUREKA_DESKTOP_ACCESS_TOKEN: token, EUREKA_DESKTOP_STARTUP_ID: startupId };
  Object.assign(process.env, environment);
  t.after(() => {
    for (const key of Object.keys(environment)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  const browser = { headers: { cookie: "eureka_guest_session=1", "user-agent": "Eureka" } };
  for (const path of ["/", "/login", "/api/sessions", "/api/files/project/notes.png", "/_next/image?url=%2Fapi%2Ffiles%2Fx.png&w=640&q=75", "/api/marketplace-auth/session"]) {
    assert.equal(unstable_doesMiddlewareMatch({ config, url: path, headers: { host: "127.0.0.1:18080" } }), true, path);
    const response = proxy(request(path, browser));
    assert.equal(response.status, 403, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  for (const path of ["/api/marketplace-auth/guest", "/api/marketplace-auth/desktop"]) {
    assert.equal(proxy(request(path, { ...browser, method: "POST" })).status, 403);
  }

  const desktop = { headers: { cookie: `eureka_desktop_access=${token}; eureka_guest_session=1` } };
  assert.equal(proxy(request("/api/sessions", desktop)).headers.get("x-middleware-next"), "1");
  assert.equal(proxy(request("/api/sessions", { headers: { ...desktop.headers, host: "127.0.0.1:8080" } })).status, 403);
  assert.equal(proxy(request("/api/desktop-startup")).status, 403);
  const proof = createHash("sha256").update(startupId).digest("hex");
  assert.equal(proxy(request("/api/desktop-startup", { headers: { "x-eureka-desktop-startup-proof": proof } })).headers.get("x-middleware-next"), "1");
  assert.equal(proxy(request("/api/marketplace-auth/start", browser)).status, 403);
  assert.equal(proxy(request("/api/marketplace-auth/start?desktopRequest=test", browser)).headers.get("x-middleware-next"), "1");
  assert.equal(proxy(request("/api/marketplace-auth/callback/haze", { headers: { "sec-fetch-site": "cross-site" } })).headers.get("x-middleware-next"), "1");
});
