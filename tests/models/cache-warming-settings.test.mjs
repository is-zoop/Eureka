import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createJiti } from "jiti";
import { SessionManager } from "@earendil-works/pi-coding-agent";
test("cache settings preserve defaults, persist modes, update live sessions and reject foreign origins", async () => {
  const dir = mkdtempSync(join(tmpdir(), "eureka-cache-settings-"));
  const previous = process.env.PI_CODING_AGENT_DIR, sessions = globalThis.__piSessions;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
    const { GET, PUT } = await jiti.import("../../app/api/settings/cache-warming/route.ts");
    const request = (mode, origin = "http://localhost") => new Request("http://localhost/api/settings/cache-warming", { method: "PUT", headers: { host: "localhost", origin, "content-type": "application/json" }, body: JSON.stringify({ mode }) });
    assert.equal((await GET(new Request("http://localhost/api/settings/cache-warming", { headers: { host: "localhost" } }))).status, 200);
    assert.equal((await PUT(request("invalid"))).status, 400);
    assert.equal((await PUT(request("idle", "https://foreign.example"))).status, 403);
    const seen = [];
    globalThis.__piSessions = new Map([["live", { inner: { setCacheWarmingMode: mode => seen.push(mode), settingsManager: { flush: async () => {} } } }]]);
    for (const mode of ["off", "streaming", "idle"]) {
      assert.equal((await PUT(request(mode))).status, 200);
      assert.equal(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).cacheWarming, mode);
    }
    assert.deepEqual(seen, ["off", "streaming", "idle"]);
  } finally {
    globalThis.__piSessions = sessions;
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cache warming snapshots follow the current model and retention tier", async (t) => {
  const oldRetention = process.env.PI_CACHE_RETENTION;
  t.after(() => {
    if (oldRetention === undefined) delete process.env.PI_CACHE_RETENTION;
    else process.env.PI_CACHE_RETENTION = oldRetention;
  });
  process.env.PI_CACHE_RETENTION = "short";

  const jiti = createJiti(import.meta.url, {
    tsconfigPaths: true,
    alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") },
  });
  const { AgentSessionWrapper } = await jiti.import("../../server/agent/rpc-manager.ts");
  const status = { state: "inactive", reason: "waiting for first request" };
  const supported = { provider: "anthropic", id: "claude-fixture", api: "anthropic-messages", promptCache: { short: 300 } };
  const inner = {
    model: supported,
    cacheWarmingStatus: status,
    sessionManager: SessionManager.inMemory(process.cwd()),
    settingsManager: { getCacheWarmingMode: () => "streaming" },
    agent: {},
    getActiveToolNames: () => [],
    setActiveToolsByName() {},
    dispose() {},
  };
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  assert.deepEqual(wrapper.getObservationSnapshot().cacheWarming, {
    mode: "streaming", status, usage: { count: 0, total: 0 },
  });
  inner.model = { provider: "workbuddy-global", id: "gpt-fixture" };
  assert.equal(wrapper.getObservationSnapshot().cacheWarming, undefined);
  inner.model = { ...supported, provider: "openai-codex", api: "openai-codex-responses" };
  assert.equal(wrapper.getObservationSnapshot().cacheWarming, undefined);

  inner.model = supported;
  assert.equal(wrapper.getObservationSnapshot().cacheWarming.status, status);
  process.env.PI_CACHE_RETENTION = "long";
  assert.equal(wrapper.getObservationSnapshot().cacheWarming, undefined);
  inner.model = { ...supported, promptCache: { short: 300, long: 3600 } };
  assert.equal(wrapper.getObservationSnapshot().cacheWarming.status, status);
});
