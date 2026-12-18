import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";
import { unstable_doesMiddlewareMatch } from "next/dist/experimental/testing/server/middleware-testing-utils.js";

const root = await mkdtemp(path.join(tmpdir(), "eureka-remote-access-"));
const config = path.join(root, "remote-access.json");
const origin = "https://desktop.test-tailnet.ts.net";
const tailnetUser = "owner@tailnet.test";
const admin = "a".repeat(64);
process.env.EUREKA_REMOTE_ACCESS_ADMIN = admin;
process.env.EUREKA_REMOTE_ACCESS_FILE = config;
process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
after(async () => {
  delete globalThis.__piSessions;
  await rm(root, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: {
  "@": path.resolve("."),
  "server-only": path.resolve("node_modules/next/dist/compiled/server-only/empty.js"),
} });
const { proxy, config: proxyConfig } = await jiti.import("../../proxy.ts");
const { RemoteAccessStore, remoteOrigin } = await jiti.import("../../features/remote-access/server/store.ts");
const { DEVICE_COOKIE, PAIRING_COOKIE } = await jiti.import("../../features/remote-access/server/http.ts");
const desktop = await jiti.import("../../app/api/remote-access/desktop/route.ts");
const pair = await jiti.import("../../app/api/remote-access/pair/route.ts");
const sessions = await jiti.import("../../app/api/remote-access/sessions/route.ts");
const session = await jiti.import("../../app/api/remote-access/sessions/[id]/route.ts");
const events = await jiti.import("../../app/api/remote-access/sessions/[id]/events/route.ts");
const projects = await jiti.import("../../app/api/remote-access/projects/route.ts");
const account = await jiti.import("../../app/api/remote-access/account/route.ts");
const { writeRuntimeHazeSession } = await jiti.import("../../lib/auth/runtime-session.ts");
const files = await jiti.import("../../app/api/remote-access/projects/[id]/files/route.ts");
const { updateSessionArchive } = await jiti.import("../../features/sessions/server/session-archives.ts");
const { remoteCommandOptions } = await jiti.import("../../features/remote-access/server/command-options.ts");
const { assertRemoteActionAuthorized, isRemotePrompt, trackRemotePrompt, withRemoteAction, withoutRemoteAction } =
  await jiti.import("../../features/remote-access/server/action-scope.ts");

function desktopRequest(payload, token = admin) {
  return new NextRequest("http://127.0.0.1:8080/api/remote-access/desktop", {
    method: "POST",
    headers: { host: "127.0.0.1:8080", "x-eureka-remote-admin": token, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function phoneRequest(route, { token, name = DEVICE_COOKIE, body, headers = {} } = {}) {
  const host = new URL(origin).host;
  return new NextRequest(`https://127.0.0.1:8080${route}`, {
    headers: {
      host, "x-forwarded-host": host, "x-forwarded-proto": "https",
      "tailscale-user-login": tailnetUser, "user-agent": "iPhone Mobile Safari",
      ...(token ? { cookie: `${name}=${token}` } : {}),
      ...(body ? { origin, "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
}

test("remote pairing and live session access remain available with the local desktop gate enabled", async (t) => {
  const previous = process.env.EUREKA_DESKTOP_ACCESS_TOKEN;
  process.env.EUREKA_DESKTOP_ACCESS_TOKEN = "b".repeat(64);
  t.after(() => {
    if (previous === undefined) delete process.env.EUREKA_DESKTOP_ACCESS_TOKEN;
    else process.env.EUREKA_DESKTOP_ACCESS_TOKEN = previous;
  });
  const setup = { action: "configure", origin };
  assert.equal((await desktop.POST(desktopRequest(setup, "wrong"))).status, 403);
  assert.equal(proxy(phoneRequest("/remote")).status, 403);
  const ordinary = new NextRequest("http://127.0.0.1:8080/login", { headers: { host: "127.0.0.1:8080" } });
  assert.equal(proxy(ordinary).status, 403);
  assert.equal((await desktop.POST(desktopRequest(setup))).status, 200);
  assert.equal(proxy(phoneRequest("/")).headers.get("location"), origin + "/remote");
  assert.equal(proxy(phoneRequest("/login")).headers.get("location"), origin + "/remote");
  assert.equal(proxy(phoneRequest("/remote")).headers.get("x-middleware-next"), "1");
  assert.equal(proxy(phoneRequest("/remote", { headers: { "tailscale-user-login": "" } })).status, 403);
  assert.equal(proxy(phoneRequest("/remote", { headers: { "tailscale-funnel-request": "?1" } })).status, 403);
  assert.equal(proxy(phoneRequest("/remote", { headers: { "x-forwarded-host": "different.tailnet.ts.net" } })).status, 403);
  assert.equal(proxy(phoneRequest("/api/remote-access/desktop", {
    body: { action: "disable" }, headers: { "x-eureka-remote-admin": admin },
  })).status, 403);
  for (const route of ["/api/marketplace-auth/guest", "/api/files/project/secret.png", "/api/agent/example"]) {
    assert.equal(proxy(phoneRequest(route, { token: "1", name: "eureka_guest_session" })).status, 403);
  }
  const imageRoute = "/api/files/project/secret.png";
  assert.equal(unstable_doesMiddlewareMatch({ config: proxyConfig, url: imageRoute, headers: { host: new URL(origin).host } }), true);
  assert.equal(unstable_doesMiddlewareMatch({ config: proxyConfig, url: imageRoute, headers: { host: "127.0.0.1:8080" } }), true);
  assert.equal(proxy(new NextRequest(`http://127.0.0.1:8080${imageRoute}`, { headers: { host: "127.0.0.1:8080" } })).status, 403);
  assert.equal((await sessions.GET(phoneRequest("/api/remote-access/sessions"))).status, 401);

  const started = await desktop.POST(desktopRequest({ action: "start" })).then(response => response.json());
  const url = new URL(started.qr.url);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/remote");
  assert.equal(url.search, "");
  const code = new URLSearchParams(url.hash.slice(1)).get("pair");
  const pairPath = "/api/remote-access/pair";
  assert.deepEqual(await pair.GET(phoneRequest(pairPath)).json(), { connected: false, pending: false });
  const claim = { action: "claim", code };
  assert.equal((await pair.POST(phoneRequest(pairPath, { body: claim, headers: { origin: "https://other.test" } }))).status, 403);
  const claimed = await pair.POST(phoneRequest(pairPath, { body: claim }));
  assert.equal(claimed.status, 200);
  const claimCookie = claimed.cookies.get(PAIRING_COOKIE);
  assert.ok(claimCookie?.httpOnly && claimCookie.secure);
  assert.deepEqual(await pair.GET(phoneRequest(pairPath, { token: claimCookie.value, name: PAIRING_COOKIE })).json(), { connected: false, pending: true });
  assert.equal((await pair.POST(phoneRequest(pairPath, { body: claim }))).status, 410);
  const poll = (headers) => phoneRequest(pairPath, { token: claimCookie.value, name: PAIRING_COOKIE, body: { action: "poll" }, headers });
  assert.equal((await pair.POST(poll())).cookies.get(DEVICE_COOKIE), undefined);
  const status = (await desktop.POST(desktopRequest({ action: "status" })).then(response => response.json())).status;
  assert.equal(status.pairing.request.verification, (await claimed.json()).verification);
  assert.equal(JSON.stringify(status).includes(code), false);
  assert.equal(JSON.stringify(status).includes(claimCookie.value), false);
  assert.equal((await desktop.POST(desktopRequest({ action: "approve", id: status.pairing.id }))).status, 200);
  assert.equal((await pair.POST(poll({ "tailscale-user-login": "different@tailnet.test" }))).status, 410);
  const connected = await pair.POST(poll());
  const cookie = connected.cookies.get(DEVICE_COOKIE);
  assert.ok(cookie?.httpOnly && cookie.secure);
  assert.deepEqual(await pair.GET(phoneRequest(pairPath, { token: cookie.value })).json(), { connected: true, pending: false });
  assert.equal((await pair.POST(poll())).cookies.get(DEVICE_COOKIE).value, cookie.value);
  assert.equal((await readFile(config, "utf8")).includes(cookie.value.split(".")[1]), false);
  assert.ok(new RemoteAccessStore(config).authenticate(cookie.value, tailnetUser));

  const projectRoot = path.join(root, "project");
  await mkdir(projectRoot);
  await writeFile(path.join(projectRoot, "README.md"), "# Preview");
  await writeFile(path.join(projectRoot, ".env"), "PRIVATE");
  await symlink(root, path.join(projectRoot, "outside"), process.platform === "win32" ? "junction" : "dir");
  const sessionFile = path.join(root, "fixture.jsonl");
  await writeFile(sessionFile, "");
  let running = false;
  const timeline = [{ id: "first", type: "message", timestamp: "2026-11-23T12:00:00Z", message: { role: "user", content: "hello" } }];
  let liveMessage;
  const listeners = new Set();
  const emitted = [];
  const fake = {
    isAlive: () => true,
    isRunning: () => running,
    cwd: projectRoot,
    sessionId: "session-a",
    sessionFile,
    get streamingMessage() { return liveMessage; },
    async waitUntilReady() {},
    getCommandSnapshot() {
      return { commands: [
        { name: "review", source: "prompt" },
        { name: "skill:enterprise", source: "skill", organizationCapability: { capabilityId: "enterprise" } },
        { name: "reload", source: "extension" },
      ] };
    },
    inner: { agent: { state: { thinkingLevel: "low" } }, getAvailableThinkingLevels: () => ["off", "low", "high"], sessionManager: {
      getBranch: () => timeline,
      getEntries: () => timeline,
      getSessionId: () => "session-a",
      getHeader: () => ({ id: "session-a", cwd: projectRoot }),
      getSessionName: () => "Existing task",
      getSessionFile: () => sessionFile,
    } },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async send(command) {
      assertRemoteActionAuthorized();
      assert.equal(isRemotePrompt(this.inner.sessionManager), true);
      emitted.push(command);
      if (command.type === "set_thinking_level") {
        this.inner.agent.state.thinkingLevel = command.level;
        return;
      }
      running = command.type === "prompt";
      liveMessage = running ? { role: "assistant", content: [{ type: "text", text: "live output" }, { type: "thinking", thinking: "private thought" }] } : undefined;
      for (const listener of listeners) listener({ type: running ? "message_update" : "prompt_done" });
    },
  };
  globalThis.__piSessions = new Map([[fake.sessionId, fake]]);
  const options = { token: cookie.value };
  const projectRoute = "/api/remote-access/projects";
  const accountRoute = "/api/remote-access/account";
  assert.equal((await account.GET(phoneRequest(`${accountRoute}?view=quota`))).status, 401);
  assert.equal(account.POST, undefined);
  const identity = await account.GET(phoneRequest(accountRoute, options));
  assert.equal(identity.status, 200);
  assert.deepEqual(await identity.json(), { user: null });
  const authEnv = {
    EUREKA_AUTH_PROVIDER: "haze-oidc",
    EUREKA_AUTH_HAZE_ISSUER: "https://identity.fixture.invalid",
    EUREKA_AUTH_CLIENT_ID: "remote-profile-fixture",
    EUREKA_AUTH_REDIRECT_URI: "http://127.0.0.1:8080/callback",
    EUREKA_AUTH_SESSION_SECRET: "fixture-session-encryption-secret-00000000",
  };
  const priorEnv = Object.fromEntries(Object.keys(authEnv).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, authEnv);
    await writeRuntimeHazeSession({
      providerId: "haze-oidc",
      refreshToken: "fixture-refresh",
      accessToken: "fixture-access",
      expiresAt: Date.now() + 60_000,
      principal: {
        subject: "fixture-subject",
        name: "Paired account",
        email: "paired@example.invalid",
        avatarUrl: "https://identity.fixture.invalid/avatar.png",
        permissions: ["fixture-permission"],
      },
    });
    assert.deepEqual(await account.GET(phoneRequest(accountRoute, options)).then(result => result.json()), {
      user: {
        name: "Paired account", email: "paired@example.invalid", avatarUrl: "https://identity.fixture.invalid/avatar.png",
      },
    });
  } finally {
    for (const [key, previous] of Object.entries(priorEnv)) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }
  assert.equal((await projects.GET(phoneRequest(projectRoute))).status, 401);
  const catalog = await projects.GET(phoneRequest(projectRoute, options)).then(response => response.json());
  assert.equal(catalog.projects.length, 1);
  const [project] = catalog.projects;
  assert.deepEqual(Object.keys(project).sort(), ["id", "name", "path"]);
  assert.equal(project.name, "project");
  assert.equal(project.path, projectRoot);
  const filesRoute = `${projectRoute}/${project.id}/files`;
  const projectContext = { params: Promise.resolve({ id: project.id }) };
  assert.deepEqual(await files.GET(phoneRequest(filesRoute, options), projectContext).then(response => response.json()), {
    entries: [{ name: "README.md", directory: false }],
  });
  assert.deepEqual(await files.GET(phoneRequest(`${filesRoute}?view=1&path=README.md`, options), projectContext).then(response => response.json()), { text: "# Preview" });
  for (const file of [".env", "../remote-access.json", "outside/remote-access.json", "README.md:alternate"]) {
    assert.equal((await files.GET(phoneRequest(`${filesRoute}?view=1&path=${encodeURIComponent(file)}`, options), projectContext)).status, 404);
  }
  assert.equal((await sessions.POST(phoneRequest("/api/remote-access/sessions", { ...options,
    body: { action: "send", project: projectRoot, message: "hello" },
  }))).status, 404);
  const filtered = `/api/remote-access/sessions?project=${project.id}`;
  await updateSessionArchive(fake.sessionId, () => ({ archivedAt: new Date().toISOString(), turnCount: 1, lastConversationAt: null }));
  assert.deepEqual((await sessions.GET(phoneRequest(filtered, options)).then(response => response.json())).sessions, []);
  assert.equal((await sessions.GET(phoneRequest(`${filtered}&archived=1`, options)).then(response => response.json())).sessions[0].archived, true);
  await updateSessionArchive(fake.sessionId, () => null);
  const route = "/api/remote-access/sessions/session-a";
  const context = { params: Promise.resolve({ id: fake.sessionId }) };
  const detail = await session.GET(phoneRequest(route, options), context);
  assert.equal((await detail.json()).messages[0].text, "hello");
  const stream = await events.GET(phoneRequest(`${route}/events`, options), context);
  const reader = stream.body.getReader();
  const frame = async () => new TextDecoder().decode((await reader.read()).value);
  assert.match(await frame(), /"running":false/);
  for (const body of [{ action: "send", message: "/skill:enterprise" }, { action: "send", message: "hi", selectedPlugins: [] }, { action: "get_state" }]) {
    assert.equal((await session.POST(phoneRequest(route, { ...options, body }), context)).status, 400);
  }
  assert.equal((await session.POST(phoneRequest(route, { ...options, body: { action: "send", message: "hello again" } }), context)).status, 200);
  const output = await frame();
  assert.match(output, /"running":true/);
  assert.match(output, /live output/);
  assert.doesNotMatch(output, /private thought/);
  const list = await sessions.GET(phoneRequest("/api/remote-access/sessions", options)).then(response => response.json());
  assert.deepEqual(list.sessions.map(item => [item.id, item.running, item.cwd]), [["session-a", true, undefined]]);
  assert.equal((await session.POST(phoneRequest(route, { ...options, body: { action: "stop" } }), context)).status, 200);
  assert.match(await frame(), /"running":false/);
  assert.deepEqual(emitted, [{ type: "prompt", message: "hello again", selectedPlugins: [] }, { type: "abort" }]);
  const unsupported = { action: "thinking", level: "max" };
  assert.equal((await session.POST(phoneRequest(route, { ...options, body: unsupported }), context)).status, 409);
  const changed = await session.POST(phoneRequest(route, { ...options, body: { action: "thinking", level: "high" } }), context);
  assert.deepEqual(await changed.json(), { accepted: true, thinkingLevel: "high" });
  for (const command of ["skill:enterprise", "reload", "missing"]) {
    const body = { action: "command", command, message: "" };
    const response = await session.POST(phoneRequest(route, { ...options, body }), context);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "command_unavailable");
  }
  assert.equal((await session.POST(phoneRequest(route, { ...options, body: { action: "command", command: "review", message: "changes" } }), context)).status, 200);
  assert.deepEqual(emitted.at(-1), { type: "prompt", message: "/review changes", selectedPlugins: [] });
  assert.match(await frame(), /"running":true/);
  assert.equal((await session.POST(phoneRequest(route, { ...options, body: { action: "stop" } }), context)).status, 200);
  assert.match(await frame(), /"running":false/);
  assert.equal((await session.POST(phoneRequest(route, { ...options, body: { action: "send", message: "keep running" } }), context)).status, 200);
  assert.match(await frame(), /"running":true/);
  const deviceId = cookie.value.split(".")[0];
  assert.equal((await desktop.POST(desktopRequest({ action: "revoke", id: deviceId }))).status, 200);
  assert.equal((await reader.read()).done, true);
  assert.equal(listeners.size, 0);
  assert.equal(running, true);
  assert.equal((await events.GET(phoneRequest(`${route}/events`, options), context)).status, 401);
  assert.equal((await account.GET(phoneRequest(accountRoute, options))).status, 401);
  assert.equal((await files.GET(phoneRequest(filesRoute, options), projectContext)).status, 401);
  assert.equal(proxy(ordinary).status, 403);
});

test("remote command choices exclude enterprise skills and extension command collisions", () => {
  const available = remoteCommandOptions([
    { name: "review", source: "prompt" },
    { name: "skill:local", source: "skill" },
    { name: "skill:enterprise", source: "skill", organizationCapability: { capabilityId: "enterprise" } },
    { name: "collision", source: "prompt" },
    { name: "collision", source: "extension" },
    { name: "reload", source: "extension" },
  ]);
  assert.deepEqual(available.map(command => command.name), ["review", "skill:local"]);
});

test("pairing codes expire and disabled access does not reopen a legacy host", () => {
  let now = 100;
  const store = new RemoteAccessStore(path.join(root, "expiry.json"), () => now);
  assert.throws(() => store.begin(), { code: "disabled" });
  for (const invalid of ["https://127.0.0.1", "https://tailnet.ts.net", "http://device.tailnet.ts.net", "device.tailnet.ts.net:8443", "device.tailnet.ts.net/path", "device.tailnet.ts.net@other.test"]) {
    assert.equal(remoteOrigin(invalid), null);
  }
  store.configure(origin);
  const code = store.begin().url.split("#pair=")[1];
  now += 121_000;
  assert.throws(() => store.claim(code, tailnetUser, "iPhone"), { code: "pairing_unavailable" });
  store.disable();
  assert.equal(store.origin, origin);
  assert.equal(store.enabled, false);
});

test("a remote prompt scope ends before a separate desktop queue item is admitted", async () => {
  const manager = {};
  let authorized = true;
  await withRemoteAction(() => assert.ok(authorized), async () => {
    const release = trackRemotePrompt(manager);
    await Promise.resolve();
    assertRemoteActionAuthorized();
    assert.equal(withoutRemoteAction(() => isRemotePrompt(manager)), true);
    authorized = false;
    assert.throws(assertRemoteActionAuthorized);
    release();
    assert.equal(withoutRemoteAction(() => isRemotePrompt(manager)), false);
  });
  assert.doesNotThrow(assertRemoteActionAuthorized);
  assert.equal(isRemotePrompt(manager), false);
});
