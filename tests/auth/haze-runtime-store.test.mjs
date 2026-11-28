import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { clearHazeRuntimeSession, readHazeRuntimeState, refreshHazeRuntimeSession, startHazeRuntimeSession } from "../../lib/auth/haze-runtime-store.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "eureka-haze-auth-"));
  const state = { rotations: 0, rejectedRefreshes: 0, credentials: 0, key: "test-personal-key-one", refresh: "test-refresh-seed", access: null, failProfile: false, failRefresh: false };
  const server = createServer(async (request, response) => {
    const send = (status, value) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(value)); };
    if (request.url === "/api/oauth/token") {
      let body = ""; for await (const chunk of request) body += chunk;
      if (state.failRefresh) return send(503, { error: "temporarily_unavailable" });
      if (new URLSearchParams(body).get("refresh_token") !== state.refresh) {
        state.rejectedRefreshes++; return send(400, { error: "invalid_grant" });
      }
      state.rotations++;
      state.refresh = `test-rotated-${state.rotations}`;
      state.access = `test-access-${state.rotations}`;
      await new Promise((done) => setTimeout(done, 30));
      return send(200, { access_token: state.access, refresh_token: state.refresh, expires_in: 3600 });
    }
    if (!state.access || request.headers.authorization !== `Bearer ${state.access}`) return send(401, {});
    if (request.url === "/api/oauth/userinfo") return send(state.failProfile ? 503 : 200, { sub: "user-a", name: "Test", permissions: ["page.marketplace"] });
    if (request.url === "/api/auth/me/mcp-credential") {
      state.credentials++;
      if (state.waitForCredential) { state.credentialStarted(); await state.waitForCredential; }
      return send(200, { data: { key: state.key } });
    }
    send(404, {});
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const issuer = `http://127.0.0.1:${server.address().port}`;
  const config = { path: join(root, "eureka-haze-runtime-session.json"), issuer, clientId: "test-client", sessionSecret: "test-only-secret-with-at-least-32-characters" };
  const session = { providerId: "haze-oidc", refreshToken: state.refresh, expiresAt: 0, principal: { subject: "user-a", name: "Test", permissions: ["page.marketplace"] } };
  const login = await startHazeRuntimeSession(config, session);
  const env = { NODE_ENV: "production", PI_CODING_AGENT_DIR: root, EUREKA_AUTH_HAZE_ISSUER: issuer, EUREKA_AUTH_CLIENT_ID: config.clientId,
    EUREKA_AUTH_SESSION_SECRET: config.sessionSecret, EUREKA_AUTH_REDIRECT_URI: "http://localhost/callback" };
  t.after(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)); await rm(root, { recursive: true, force: true }); });
  const refresh = async (token) => {
    const response = await fetch(`${issuer}/api/oauth/token`, { method: "POST", body: new URLSearchParams({ refresh_token: token }) });
    const data = await response.json();
    if (!response.ok) throw new Error("Refresh rejected");
    return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresIn: data.expires_in };
  };
  const hook = (overrides = {}, envOverrides = {}) => new Promise((done, reject) => {
    const guard = { source: issuer, subject: "user-a", url: "http://localhost:3000/api/mcp", ...overrides };
    const child = spawn(process.execPath, [resolve("lib/haze-mcp-request-headers.mjs"), "--plugin-guard", Buffer.from(JSON.stringify(guard)).toString("base64url")],
      { cwd: process.cwd(), env: { ...process.env, ...env, ...envOverrides }, windowsHide: true, timeout: 15000, stdio: ["pipe", "pipe", "pipe"] });
    let output = "", error = "";
    child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { error += chunk; });
    child.on("error", reject); child.on("close", (code) => done({ code, output, error }));
    child.stdin.end(JSON.stringify({ url: "http://localhost:3000/api/mcp" }));
  });
  return { root, config, state, login, session, env, refresh, hook };
}

function withEnvironment(t, env) {
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

const authCookieName = "eureka_marketplace_session";

async function webAuthFixture(t, f) {
  withEnvironment(t, f.env);
  const cookieStub = join(f.root, "cookie.cjs");
  await writeFile(cookieStub, "exports.cookies = async () => ({ get: (name) => name === 'eureka_marketplace_session' ? { value: globalThis.__hazeAuthCookieTest } : undefined });");
  t.after(() => { delete globalThis.__hazeAuthCookieTest; });
  const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: {
    "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js"),
    "next/headers": cookieStub,
  } });
  const { seal } = await jiti.import("../../lib/auth/crypto.ts");
  const setCookie = (session) => { globalThis.__hazeAuthCookieTest = seal(session, f.config.sessionSecret); };
  setCookie(f.login);
  return { jiti, setCookie };
}

test("Next and independent MCP processes share single-use token rotation", async (t) => {
  const f = await fixture(t);
  const binding = { runtimeId: f.login.runtimeId, subject: "user-a" };
  const results = await Promise.all([refreshHazeRuntimeSession(f.config, binding, f.refresh), f.hook(), f.hook(), f.hook()]);
  assert.equal(results[0].accessToken, "test-access-1");
  for (const result of results.slice(1)) { assert.equal(result.code, 0, result.error); assert.equal(JSON.parse(result.output).Authorization, `Bearer ${f.state.key}`); }
  assert.equal(f.state.rotations, 1); assert.equal(f.state.rejectedRefreshes, 0);
  assert.equal(readHazeRuntimeState(f.config).session.refreshToken, f.state.refresh);
  const disk = await readFile(f.config.path, "utf8");
  for (const secret of [f.state.refresh, f.state.access, f.state.key]) assert.ok(!disk.includes(secret));
  f.state.key = "test-personal-key-reset";
  assert.equal(JSON.parse((await f.hook()).output).Authorization, "Bearer test-personal-key-reset");
  assert.equal(f.state.rotations, 1, "valid access token should be reused, personal credential must be fetched again");
});

test("old cookie resolves current rotation without rewriting it or recovering another login", async (t) => {
  const f = await fixture(t);
  await refreshHazeRuntimeSession(f.config, { runtimeId: f.login.runtimeId }, f.refresh);
  const old = await refreshHazeRuntimeSession(f.config, { runtimeId: f.login.runtimeId }, f.refresh);
  assert.notEqual(old.refreshToken, f.login.refreshToken);
  const next = await startHazeRuntimeSession(f.config, { ...f.session, principal: { ...f.session.principal, subject: "user-b" } });
  await assert.rejects(refreshHazeRuntimeSession(f.config, { runtimeId: f.login.runtimeId }, f.refresh), /login changed/);
  assert.equal(await clearHazeRuntimeSession(f.config, { runtimeId: f.login.runtimeId }), false);
  assert.equal(readHazeRuntimeState(f.config).session.runtimeId, next.runtimeId);
  assert.equal(readHazeRuntimeState({ ...f.config, issuer: "http://another-issuer" }), null);
  assert.equal(readHazeRuntimeState({ ...f.config, clientId: "another-client" }), null);
  for (const overrides of [{ subject: "user-a" }, { source: "http://another-issuer" }, { url: "http://unapproved" }]) {
    const failed = await f.hook(overrides); assert.notEqual(failed.code, 0); assert.equal(failed.output, "");
  }
  assert.equal(f.state.credentials, 0);
});

test("logout while a personal credential is fetched rejects the result and does not resurrect login", async (t) => {
  const f = await fixture(t);
  let release;
  f.state.waitForCredential = new Promise((done) => { release = done; });
  const started = new Promise((done) => { f.state.credentialStarted = done; });
  const pending = f.hook(); await started;
  await clearHazeRuntimeSession(f.config);
  release(); const result = await pending;
  assert.notEqual(result.code, 0); assert.equal(result.output, "");
  assert.equal(readHazeRuntimeState(f.config), null);
  assert.ok(!result.error.includes(f.state.key)); assert.ok(!result.error.includes(f.state.access));
});

test("failed refresh preserves the encrypted login and cannot emit credentials; a new login recovers", async (t) => {
  const f = await fixture(t);
  f.state.refresh = "test-replacement-login";
  const before = await readFile(f.config.path, "utf8");
  const failed = await f.hook();
  assert.notEqual(failed.code, 0); assert.equal(failed.output, "");
  assert.match(failed.error, /Unable to refresh Haze access token \(400\)/);
  assert.equal(await readFile(f.config.path, "utf8"), before);
  assert.equal(f.state.credentials, 0);
  for (const secret of [f.login.refreshToken, f.state.refresh, f.state.key]) assert.ok(!failed.error.includes(secret));
  const login = await startHazeRuntimeSession(f.config, { ...f.session, refreshToken: f.state.refresh });
  assert.notEqual(login.runtimeId, f.login.runtimeId);
  assert.equal((await f.hook()).code, 0);
});

test("cookie and marketplace paths use shared rotation and preserve it when user-info fails", async (t) => {
  const f = await fixture(t);
  const { jiti, setCookie } = await webAuthFixture(t, f);
  const { refreshMarketplaceSession } = await jiti.import("../../lib/auth/marketplace.ts");
  f.state.failProfile = true;
  assert.equal(await refreshMarketplaceSession(true), null);
  assert.equal(f.state.rotations, 1);
  f.state.failProfile = false;
  const result = await refreshMarketplaceSession(true);
  assert.equal(result.session.runtimeId, f.login.runtimeId);
  assert.equal(result.session.accessToken, f.state.access);
  assert.equal(f.state.rotations, 1);
  assert.equal(f.state.rejectedRefreshes, 0);
  setCookie({ ...f.login, runtimeId: "old-login" });
  assert.equal(await refreshMarketplaceSession(true), null);
  setCookie(f.session); // Cookies predating login binding must reauthenticate.
  assert.equal(await refreshMarketplaceSession(true), null);
});

test("profile keeps cookies and the current login through Haze outages, then revalidates access", async (t) => {
  const f = await fixture(t);
  const { jiti } = await webAuthFixture(t, f);
  const { GET: profile } = await jiti.import("../../app/api/marketplace-auth/session/route.ts");

  async function assertUnavailable() {
    const response = await profile();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Set-Cookie"), null);
    const body = await response.json();
    assert.equal(body.authenticated, true);
    assert.equal(body.guest, false);
    assert.equal(body.marketplace, false);
    assert.equal(body.cloudUnavailable, true);
    assert.equal(body.user.name, f.login.principal.name);
    assert.deepEqual(body.user.permissions, []);
    assert.equal(readHazeRuntimeState(f.config).session.runtimeId, f.login.runtimeId);
  }

  const beforeRefresh = await readFile(f.config.path, "utf8");
  f.state.failRefresh = true;
  await assertUnavailable();
  assert.equal(await readFile(f.config.path, "utf8"), beforeRefresh);

  f.state.failRefresh = false;
  f.state.failProfile = true;
  await assertUnavailable();
  assert.equal(f.state.rotations, 1);
  assert.equal(readHazeRuntimeState(f.config).session.refreshToken, f.state.refresh);

  const fetch = globalThis.fetch;
  globalThis.fetch = (url, ...args) => String(url).endsWith("/api/oauth/userinfo")
    ? Promise.reject(new DOMException("Timed out", "TimeoutError"))
    : fetch(url, ...args);
  try {
    await assertUnavailable();
  } finally {
    globalThis.fetch = fetch;
  }

  f.state.failProfile = false;
  const recovered = await profile();
  const body = await recovered.json();
  assert.equal(body.guest, false);
  assert.equal(body.marketplace, true);
  assert.equal(body.cloudUnavailable, false);
  assert.ok(recovered.cookies.get(authCookieName).maxAge > 0);
  assert.equal(f.state.rotations, 1);
  assert.equal(f.state.rejectedRefreshes, 0);

  // An explicit upstream rejection still ends the login.
  f.state.access = "test-revoked";
  const rejected = await profile();
  assert.equal((await rejected.json()).guest, true);
  assert.equal(rejected.cookies.get(authCookieName).maxAge, 0);
  assert.equal(readHazeRuntimeState(f.config), null);
});

test("development Next and MCP share an isolated login while the installed login survives", async (t) => {
  const f = await fixture(t);
  const devEnv = { NODE_ENV: "development", EUREKA_AUTH_SESSION_SECRET: "test-development-key-long-enough" };
  withEnvironment(t, { ...f.env, ...devEnv });
  const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: {
    "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js"),
  } });
  const { clearRuntimeHazeSession, getRuntimeHazeConfig, readRuntimeHazeSession, writeRuntimeHazeSession } = await jiti.import("../../lib/auth/runtime-session.ts");
  const { resolveHazeNativeMcpHeaders } = await jiti.import("../../server/mcp/haze-native-mcp-auth.ts");
  const installed = await readFile(f.config.path, "utf8");
  assert.equal(readRuntimeHazeSession(), null);

  f.state.access = "test-dev-access";
  const devLogin = await writeRuntimeHazeSession({ ...f.session, accessToken: f.state.access, expiresAt: Date.now() + 600_000 });
  assert.equal(getRuntimeHazeConfig().path, join(f.root, "eureka-haze-runtime-session.dev.json"));
  assert.equal(readRuntimeHazeSession().runtimeId, devLogin.runtimeId);
  const binding = { source: f.config.issuer, subject: devLogin.principal.subject, providerId: devLogin.providerId, runtimeId: devLogin.runtimeId };
  const expectedHeaders = { Authorization: `Bearer ${f.state.key}` };
  assert.deepEqual(await resolveHazeNativeMcpHeaders(binding), expectedHeaders);
  const hook = await f.hook({}, devEnv);
  assert.equal(hook.code, 0, hook.error);
  assert.deepEqual(JSON.parse(hook.output), expectedHeaders);

  assert.equal(await clearRuntimeHazeSession(devLogin), true);
  assert.equal(readRuntimeHazeSession(), null);
  assert.equal(await readFile(f.config.path, "utf8"), installed);
  Object.assign(process.env, f.env);
  assert.equal(readRuntimeHazeSession().runtimeId, f.login.runtimeId);
});
