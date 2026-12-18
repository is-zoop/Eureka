import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { fixtureZip, pluginFiles } from "../extensions/fixtures/haze-plugin-fixture.mjs";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true,
  alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") } });

test("opening schedules starts an uninitialized timer and records an overdue occurrence", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-partner-schedule-start-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    clearInterval(globalThis.__eurekaPartnerScheduleTimer);
    delete globalThis.__eurekaPartnerScheduleTimer;
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const { writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
  const { openSubagentChat } = await jiti.import("../../features/subagents/server/subagent-chat.ts");
  const { currentScheduleOwner } = await jiti.import("../../features/subagents/server/subagent-schedule-owner.ts");
  const { createScheduleDraft, confirmSubagentSchedule, listSubagentSchedules } = await jiti.import("../../features/subagents/server/subagent-schedule-store.ts");
  const { GET } = await jiti.import("../../app/api/subagents/[id]/schedules/route.ts");
  const bot = writeSubagent(root, { name: "Schedule startup fixture", description: "Timer test", systemPrompt: "Help.", model: null, skills: [] });
  const { session } = await openSubagentChat(root, bot, true);
  const owner = currentScheduleOwner();
  const overdue = new Date(Date.now() - 120_000);
  const earlier = overdue.getTime() - 60_000;
  const input = { name: "Daily reminder", instructions: "Review the report.", mode: "reminder", repeat: "daily",
    time: overdue.toTimeString().slice(0, 5) };
  const draft = await createScheduleDraft(root, bot.id, session.id, owner, input, earlier);
  await confirmSubagentSchedule(root, bot.id, session.id, owner, draft.id, input, earlier);
  assert.equal(globalThis.__eurekaPartnerScheduleTimer, undefined);
  const open = () => GET(new Request("http://localhost/api/subagents/" + bot.id + "/schedules", {
    headers: { host: "localhost", cookie: "eureka_guest_session=1" },
  }), { params: Promise.resolve({ id: bot.id }) });
  assert.equal((await open()).status, 200);
  const timer = globalThis.__eurekaPartnerScheduleTimer;
  assert.ok(timer);
  assert.equal((await open()).status, 200);
  assert.equal(globalThis.__eurekaPartnerScheduleTimer, timer);

  let task;
  const deadline = Date.now() + 5_000;
  do {
    [task] = listSubagentSchedules(root, bot.id, owner).tasks;
    if (task.runs.length) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < deadline);
  assert.deepEqual(task.runs.map(run => [run.at, run.status, run.reason]), [[draft.nextAt, "missed", "offline"]]);
  assert.ok(Date.parse(task.nextAt) > Date.now());
});

test("a chat draft requires confirmation, executes an isolated run, and supports a follow-up on the same report", { timeout: 120_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-partner-schedule-"));
  const agentDir = join(root, "agent");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    clearInterval(globalThis.__eurekaPartnerScheduleTimer);
    delete globalThis.__eurekaPartnerScheduleTimer;
    delete globalThis.__partnerScheduleFixture;
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const scheduled = new Date(Date.now() + 180_000).toLocaleString("sv-SE").split(" ");
  const input = { name: "Daily report", instructions: "Read the fixture summary.", mode: "task", repeat: "once",
    date: scheduled[0], time: scheduled[1].slice(0, 5) };
  globalThis.__partnerScheduleFixture = { input };
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(join(agentDir, "extensions", "fixture.ts"), fixtureProvider);

  const { writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
  const { openSubagentChat } = await jiti.import("../../features/subagents/server/subagent-chat.ts");
  const { startRpcSession } = await jiti.import("../../server/agent/rpc-manager.ts");
  const { claimDuePartnerSchedules, createScheduleDraft, confirmSubagentSchedule, scheduledChatRuns } = await jiti.import("../../features/subagents/server/subagent-schedule-store.ts");
  const { currentScheduleOwner } = await jiti.import("../../features/subagents/server/subagent-schedule-owner.ts");
  const { dispatchPartnerSchedule } = await jiti.import("../../features/subagents/server/subagent-schedule-runtime.ts");
  const { GET, POST } = await jiti.import("../../app/api/subagents/[id]/schedules/route.ts");
  const bot = writeSubagent(agentDir, {
    name: "Schedule fixture", description: "Test scheduling", systemPrompt: "Read fixture data.",
    model: { provider: "partner-schedule-fixture", modelId: "fixture" }, skills: [], connectorIds: [],
  });
  const { session: info } = await openSubagentChat(agentDir, bot, true);
  const { session } = await startRpcSession(info.id, info.path, undefined);
  const endpoint = "http://localhost/api/subagents/" + bot.id + "/schedules";
  const route = { params: Promise.resolve({ id: bot.id }) };
  const headers = { host: "localhost", origin: "http://localhost", cookie: "eureka_guest_session=1" };
  const view = async () => {
    const response = await GET(new Request(endpoint, { headers }), route);
    assert.equal(response.status, 200);
    return response.json();
  };
  const events = [];
  const unsubscribe = session.onEvent(event => events.push(event));
  const prompt = async message => {
    const settled = Promise.withResolvers();
    const stop = session.onEvent(event => { if (event.type === "prompt_done") settled.resolve(); });
    const deadline = setTimeout(() => settled.reject(new Error("Fixture prompt did not settle")), 20_000);
    try { await Promise.all([session.send({ type: "prompt", message }), settled.promise]); }
    finally { clearTimeout(deadline); stop(); }
  };
  try {
    await prompt("Schedule fixture");
    const draftEvent = events.find(event => event.type === "message_end" && event.message.customType === "eureka_subagent_schedule_draft");
    assert.ok(draftEvent, JSON.stringify(events.map(event => event.type)));
    const draft = draftEvent.message.details;
    assert.equal(draft.input.name, input.name);
    assert.deepEqual((await view()).tasks, []);
    assert.deepEqual(await claimDuePartnerSchedules(agentDir, Date.parse(draft.nextAt), false), []);
    const body = { action: "confirm", draftId: draft.id, sessionId: info.id, input };
    const confirm = () => POST(new Request(endpoint, { method: "POST",
      headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) }), route);
    const confirmation = await confirm();
    assert.equal(confirmation.status, 200, await confirmation.clone().text());
    assert.equal((await confirm()).status, 200);
    assert.equal((await view()).tasks.length, 1);
    const due = Date.parse(draft.nextAt);
    const claims = (await Promise.all([claimDuePartnerSchedules(agentDir, due, false), claimDuePartnerSchedules(agentDir, due, false)])).flat();
    assert.equal(claims.length, 1);
    await dispatchPartnerSchedule(agentDir, claims[0]);
    const [task] = (await view()).tasks;
    const [run] = task.runs;
    assert.equal(run.status, "completed", JSON.stringify(run));
    assert.equal(run.hasFullText, true);
    assert.match(run.summary, /Headline fixture result/);
    assert.doesNotMatch(run.summary, /HIDDEN_EXCERPT/);
    assert.deepEqual(globalThis.__partnerScheduleFixture.backgroundTools, ["eureka_subagent_knowledge", "find", "grep", "ls", "read"]);
    const textQuery = new URLSearchParams({ sessionId: info.id, runId: run.id });
    const report = await GET(new Request(endpoint + "?" + textQuery, { headers }), route);
    assert.match((await report.json()).text, /HIDDEN_EXCERPT/);
    const forbidden = await GET(new Request(endpoint + "?" + textQuery), route);
    assert.equal(forbidden.status, 403);
    globalThis.__partnerScheduleFixture.runId = run.id;
    await prompt("Follow-up fixture");
    assert.equal(globalThis.__partnerScheduleFixture.sawSummary, true);
    assert.equal(globalThis.__partnerScheduleFixture.sawExcerpt, true);

    const reminder = { ...input, mode: "reminder", instructions: "Remember the fixture.", name: "Reminder" };
    const now = Date.now();
    const owner = currentScheduleOwner();
    const missed = await createScheduleDraft(agentDir, bot.id, info.id, owner, reminder, now);
    await confirmSubagentSchedule(agentDir, bot.id, info.id, owner, missed.id, reminder, now);
    assert.deepEqual(await claimDuePartnerSchedules(agentDir, Date.parse(missed.nextAt) + 1000, true), []);
    assert.equal(scheduledChatRuns(agentDir, bot.id, info.id, owner).find(item => item.taskId === missed.id).status, "missed");

    const env = {
      EUREKA_AUTH_HAZE_ISSUER: "http://127.0.0.1:1", EUREKA_AUTH_CLIENT_ID: "fixture-client",
      EUREKA_AUTH_REDIRECT_URI: "http://localhost/callback", EUREKA_AUTH_SESSION_SECRET: "fixture-session-secret-for-isolation-test",
    };
    const priorEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    try {
      const { writeRuntimeHazeSession } = await jiti.import("../../lib/auth/runtime-session.ts");
      const { withSubagentIdentity } = await jiti.import("../../features/subagents/server/subagent-capability-identity.ts");
      const login = subject => writeRuntimeHazeSession({ providerId: "haze-oidc", principal: { subject, permissions: [] },
        accessToken: "fixture", refreshToken: "fixture", expiresAt: Date.now() + 60_000 });
      const authA = await login("account-a");
      const account = await withSubagentIdentity(authA, async () => {
        const accountOwner = currentScheduleOwner();
        const accountChat = await openSubagentChat(agentDir, bot, true, accountOwner);
        assert.notEqual(accountChat.session.id, info.id);
        const draftA = await createScheduleDraft(agentDir, bot.id, accountChat.session.id, accountOwner, reminder, now);
        await confirmSubagentSchedule(agentDir, bot.id, accountChat.session.id, accountOwner, draftA.id, reminder, now);
        return { owner: accountOwner, sessionId: accountChat.session.id, draft: draftA };
      });
      const authB = await login("account-b");
      await withSubagentIdentity(authB, async () => {
        const ownerB = currentScheduleOwner();
        assert.notEqual(ownerB, account.owner);
        const chatB = await openSubagentChat(agentDir, bot, true, ownerB);
        assert.notEqual(chatB.session.id, account.sessionId);
        assert.throws(() => scheduledChatRuns(agentDir, bot.id, account.sessionId, account.owner), /scheduleIdentity/);
      });
      const [claimedAfterSwitch] = await claimDuePartnerSchedules(agentDir, Date.parse(account.draft.nextAt), false);
      assert.ok(claimedAfterSwitch);
      await dispatchPartnerSchedule(agentDir, claimedAfterSwitch);
      const newAuthA = await login("account-a");
      await withSubagentIdentity(newAuthA, async () => {
        const [blocked] = scheduledChatRuns(agentDir, bot.id, account.sessionId, account.owner);
        assert.equal(blocked.status, "blocked");
        assert.equal(blocked.reason, "identity");
        assert.equal(blocked.summary, undefined);
      });
    } finally {
      for (const [key, value] of Object.entries(priorEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  } finally { unsubscribe(); session.destroy(); }
});

test("manual and due scheduled runs use granted Atlas tools and require verified metric values", { timeout: 120_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-atlas-schedule-"));
  const calls = [];
  const names = ["create_query_session", "query_data", "get_query_result"];
  let resultRows = [["2026-12-08", "0"]];
  const server = createServer(async (request, response) => {
    const json = value => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(value)); };
    if (request.url === "/api/auth/me/mcp-credential") return json({ data: { key: "atlas-fixture-key" } });
    if (request.method !== "POST" || request.headers.authorization !== "Bearer atlas-fixture-key") { response.writeHead(405).end(); return; }
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) { response.writeHead(202).end(); return; }
    let result;
    if (method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "atlas", version: "1" } };
    if (method === "tools/list") result = { tools: names.map(name => ({ name, inputSchema: { type: "object" } })) };
    if (method === "tools/call") {
      calls.push(params.name);
      const data = params.name === "create_query_session" ? { session_id: "fixture-session" }
        : params.name === "query_data" ? { id: "fixture-query", status: "RUNNING" }
          : { id: "fixture-query", status: "SUCCEEDED", result: { columns: [{ id: "day", type: "DATE" }, { id: "sales", type: "DECIMAL" }], rows: resultRows } };
      const payload = { data };
      result = { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload };
    }
    json({ jsonrpc: "2.0", id, result });
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const issuer = `http://127.0.0.1:${server.address().port}`;
  const env = { PI_CODING_AGENT_DIR: root, EUREKA_AUTH_HAZE_ISSUER: issuer, EUREKA_AUTH_CLIENT_ID: "fixture",
    EUREKA_AUTH_REDIRECT_URI: "http://localhost/callback", EUREKA_AUTH_SESSION_SECRET: "atlas-schedule-fixture-session-secret" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  globalThis.__partnerScheduleFixture = {};
  t.after(async () => {
    delete globalThis.__partnerScheduleFixture;
    globalThis.__eurekaProviderModelRuntime = undefined;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(join(root, "extensions"), { recursive: true });
  await writeFile(join(root, "extensions", "fixture.ts"), fixtureProvider);
  const { writeRuntimeHazeSession } = await jiti.import("../../lib/auth/runtime-session.ts");
  const { withSubagentIdentity } = await jiti.import("../../features/subagents/server/subagent-capability-identity.ts");
  const { writeHazeRegistry } = await jiti.import("../../server/extensions/haze-registry.ts");
  const { parsePluginArchive } = await jiti.import("../../server/extensions/haze-plugin-package.ts");
  const { getSubagent, writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
  const { subagentCapabilityCatalog, validateSubagentCapabilities } = await jiti.import("../../features/subagents/server/subagent-capability-service.ts");
  const { listSubagentConnectors } = await jiti.import("../../features/subagents/server/subagent-mcp-sources.ts");
  const { discoverSubagentMcpTools } = await jiti.import("../../features/subagents/server/subagent-mcp.ts");
  const { openSubagentChat } = await jiti.import("../../features/subagents/server/subagent-chat.ts");
  const { currentScheduleOwner } = await jiti.import("../../features/subagents/server/subagent-schedule-owner.ts");
  const { claimDuePartnerSchedules, claimManualPartnerSchedule, createScheduleDraft, confirmSubagentSchedule, listSubagentSchedules } = await jiti.import("../../features/subagents/server/subagent-schedule-store.ts");
  const { dispatchPartnerSchedule } = await jiti.import("../../features/subagents/server/subagent-schedule-runtime.ts");
  const auth = await writeRuntimeHazeSession({ providerId: "haze-oidc", principal: { subject: "atlas-user", permissions: [] },
    accessToken: "atlas-fixture-login", refreshToken: "atlas-fixture-refresh", expiresAt: Date.now() + 3_600_000 });
  const url = issuer + "/atlas";
  const parsed = parsePluginArchive(fixtureZip(pluginFiles({ url })), "2.1.0");
  const pluginRoot = join(root, "plugins", "atlas-fixture");
  for (const [name, bytes] of parsed.files) {
    const file = join(pluginRoot, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  await writeHazeRegistry(root, "global", { version: 1, installs: [{ capabilityId: "66", name: "Atlas", type: "Plugin", version: "2.1.0", scope: "global",
    plugin: { source: issuer, subject: "atlas-user", digest: "atlas-fixture", root: pluginRoot, manifest: parsed.manifest, approvedUrls: [url] } }] });

  await withSubagentIdentity(auth, async () => {
    const [source] = listSubagentConnectors(root).filter(item => item.atlas);
    assert.ok(source);
    const tools = await discoverSubagentMcpTools(root, source);
    const plugin = (await subagentCapabilityCatalog(root)).options.find(item => item.id === source.pluginId);
    const grants = await validateSubagentCapabilities(root, { skills: [], capabilities: [plugin, ...tools] });
    const bot = writeSubagent(root, { name: "Dumi", description: "Atlas fixture", systemPrompt: "Use the authorized Atlas tools.",
      model: { provider: "partner-schedule-fixture", modelId: "fixture" }, skills: [], capabilities: grants });
    const owner = currentScheduleOwner();
    const { session } = await openSubagentChat(root, bot, true, owner);
    globalThis.__partnerScheduleFixture.atlasTools = Object.fromEntries(tools.map(tool => [tool.label, tool.id]));
    const time = new Date(Date.now() + 600_000).toTimeString().slice(0, 5);
    const input = { name: "工作日经营日报", instructions: "查询昨日销售指标并写日报", mode: "task", repeat: "daily", time };
    const draft = await createScheduleDraft(root, bot.id, session.id, owner, input);
    const task = await confirmSubagentSchedule(root, bot.id, session.id, owner, draft.id, input);
    const registryPath = join(root, "eureka-subagent-schedules", "registry.json");
    const registry = JSON.parse(await readFile(registryPath, "utf8"));
    registry.plans[0].authorization = { profileRevision: "old revision", connectors: {} };
    await writeFile(registryPath, JSON.stringify(registry));
    const view = () => listSubagentSchedules(root, bot.id, owner).tasks[0];
    const manual = await claimManualPartnerSchedule(root, bot.id, owner, task.id, task.revision);
    await claimDuePartnerSchedules(root, Date.parse(manual.run.at) + 180_001, false);
    assert.equal(view().runs[0].status, "running");
    await dispatchPartnerSchedule(root, manual);
    assert.equal(view().runs[0].status, "completed", JSON.stringify(view().runs[0]));
    assert.deepEqual(calls, names);

    resultRows = [["2026-12-08", null]];
    const [due] = await claimDuePartnerSchedules(root, Date.parse(task.nextAt), false);
    assert.ok(due);
    await dispatchPartnerSchedule(root, due);
    assert.deepEqual([view().runs[0].trigger, view().runs[0].status, view().runs[0].reason], ["scheduled", "failed", "atlasEmpty"]);
    assert.equal(view().runs[0].summary, undefined);
    assert.equal(view().enabled, true);
    assert.deepEqual(calls, [...names, ...names]);

    const { SUBAGENT_TOOL_PRESETS } = await jiti.import("../../features/subagents/shared/subagent-capabilities.ts");
    writeSubagent(root, { ...bot, toolPermissions: SUBAGENT_TOOL_PRESETS["read-only"] }, getSubagent(root, bot.id));
    await dispatchPartnerSchedule(root, await claimManualPartnerSchedule(root, bot.id, owner, task.id, view().revision));
    assert.equal(view().runs[0].reason, "atlasUnavailable");
    assert.equal(view().enabled, true);
    assert.deepEqual(calls, [...names, ...names]);

    writeSubagent(root, { ...bot, toolPermissions: SUBAGENT_TOOL_PRESETS.default }, getSubagent(root, bot.id));
    globalThis.__partnerScheduleFixture.skipAtlas = true;
    await dispatchPartnerSchedule(root, await claimManualPartnerSchedule(root, bot.id, owner, task.id, view().revision));
    assert.deepEqual([view().runs[0].status, view().runs[0].reason], ["failed", "atlasNotQueried"]);
    assert.deepEqual(calls, [...names, ...names]);
  });
});

const fixtureProvider = [
  'import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai";',
  'export default function(pi) {',
  '  pi.registerProvider("partner-schedule-fixture", { name: "Fixture", baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "fixture-key",',
  '    models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false, contextWindow: 16000, maxTokens: 4000,',
  '      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],',
  '    streamSimple(model, context) {',
  '      const fixture = globalThis.__partnerScheduleFixture;',
  '      const tools = getCurrentTools(context.messages).map(tool => tool.name).sort();',
  '      const last = context.messages.at(-1);',
  '      const text = JSON.stringify(context.messages.map(message => message.content));',
  '      let content;',
  '      if (text.includes("Run this approved local scheduled task")) {',
  '        fixture.backgroundTools = tools;',
  '        const atlasStep = fixture.atlasTools && !fixture.skipAtlas ? context.messages.filter(message => message.role === "toolResult" && message.toolName === "eureka_subagent_mcp").length : 3;',
  '        if (atlasStep < 3) {',
  '          const name = ["create_query_session", "query_data", "get_query_result"][atlasStep];',
  '          const args = [{}, { session_id: "fixture-session", metric_ids: ["sales"] }, { session_id: "fixture-session", query_id: "fixture-query" }][atlasStep];',
  '          content = [{ type: "toolCall", id: "atlas-" + atlasStep, name: "eureka_subagent_mcp", arguments: { action: "call", id: fixture.atlasTools[name], arguments: args } }];',
  '        } else content = [{ type: "text", text: "Headline fixture result.\\n\\n" + "Detail paragraph. ".repeat(150) + "\\n\\nHIDDEN_EXCERPT: 11 orders" }];',
  '      } else if (last?.role === "toolResult" && last.toolName === "eureka_subagent_schedule_results") {',
  '        fixture.sawExcerpt = JSON.stringify(last.content).includes("HIDDEN_EXCERPT: 11 orders");',
  '        content = [{ type: "text", text: "The report shows 11 orders." }];',
  '      } else if (last?.role === "toolResult") {',
  '        content = [{ type: "text", text: "Confirm the schedule in the card." }];',
  '      } else if (tools.includes("eureka_subagent_schedule_results") && text.includes("Follow-up fixture")) {',
  '        fixture.sawSummary = text.includes("Headline fixture result.") && !text.includes("HIDDEN_EXCERPT");',
  '        content = [{ type: "toolCall", id: "fixture-read", name: "eureka_subagent_schedule_results", arguments: { action: "read", runId: fixture.runId, query: "HIDDEN_EXCERPT" } }];',
  '      } else if (tools.includes("eureka_subagent_schedule") && text.includes("Schedule fixture")) {',
  '        content = [{ type: "toolCall", id: "fixture-draft", name: "eureka_subagent_schedule", arguments: fixture.input }];',
  '      } else { content = [{ type: "text", text: "Checking the requested task." }]; }',
  '      const stopReason = content[0].type === "toolCall" ? "toolUse" : "stop";',
  '      const message = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),',
  '        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };',
  '      const stream = createAssistantMessageEventStream();',
  '      stream.push({ type: "done", reason: stopReason, message }); stream.end(); return stream;',
  '    },',
  '  });',
  '}',
].join("\n");
