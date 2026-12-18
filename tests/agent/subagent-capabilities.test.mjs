import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { fixtureZip, pluginFiles } from "../extensions/fixtures/haze-plugin-fixture.mjs";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") },
});
const resources = await jiti.import("../../features/subagents/server/subagent-resources.ts");
const catalog = await jiti.import("../../features/subagents/server/subagent-capability-service.ts");
const { getSubagent, writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
const { createSubagentCapabilities } = await jiti.import("../../features/subagents/server/subagent-capability-runtime.ts");
const { discoverSubagentMcpTools } = await jiti.import("../../features/subagents/server/subagent-mcp.ts");
const { listSubagentConnectors } = await jiti.import("../../features/subagents/server/subagent-mcp-sources.ts");
const { withSubagentIdentity } = await jiti.import("../../features/subagents/server/subagent-capability-identity.ts");
const { findScriptInterpreter, runApprovedSubagentScript } = await jiti.import("../../features/subagents/server/subagent-script.ts");
const { writeRuntimeHazeSession } = await jiti.import("../../lib/auth/runtime-session.ts");
const { writeHazeRegistry } = await jiti.import("../../server/extensions/haze-registry.ts");
const { parsePluginArchive } = await jiti.import("../../server/extensions/haze-plugin-package.ts");

const fields = { name: "Fixture", description: "Fixture capabilities", systemPrompt: "Use granted tools", model: null, skills: [] };
const toolPermissions = { knowledge: true, skills: true, mcpRead: true, mcpOther: true, scripts: false };
const context = confirm => ({ hasUI: true, ui: { confirm }, sessionManager: {} });
const invoke = (tool, params, confirm = () => { throw new Error("Unexpected confirmation"); }, signal) =>
  tool.execute("fixture-call", params, signal, () => {}, context(confirm));
const output = invocation => JSON.parse(invocation.content[0].text);
const inputSchema = { type: "object", properties: { count: { type: "integer" } }, required: ["count"], additionalProperties: false };
const tools = [{ name: "read", inputSchema, annotations: { readOnlyHint: true } }, { name: "write", inputSchema }, { name: "hidden", inputSchema }];

test("subagent chat directly calls enabled connectors and individually granted plugin tools", { timeout: 90_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-subagent-capabilities-"));
  const state = { calls: [], redirect: false, privateResult: false, wait: null };
  const server = createServer(async (req, res) => {
    const json = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url === "/api/auth/me/mcp-credential") {
      return json(req.headers.authorization === "Bearer test-access" ? 200 : 401, { data: { key: "test-personal" } });
    }
    if (req.url === "/redirected") { state.redirected = true; return json(200, {}); }
    if (!["/mcp", "/organization"].includes(req.url)) return json(404, {});
    if (req.url === "/organization" && req.headers.authorization !== "Bearer test-personal") return json(401, {});
    if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
    if (state.redirect) { res.writeHead(302, { Location: "/redirected" }); res.end(); return; }
    let body = "";
    for await (const bytes of req) body += bytes;
    const message = JSON.parse(body);
    if (message.id === undefined) { res.writeHead(202); res.end(); return; }
    let result = {};
    if (message.method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } };
    if (message.method === "tools/list") result = { tools };
    if (message.method === "tools/call") {
      state.calls.push({ method: message.params.name, args: message.params.arguments, authorization: req.headers.authorization });
      state.entered?.();
      if (state.wait) await state.wait;
      result = { content: [{ type: "text", text: "test result" }], structuredContent: state.privateResult ? { browser_url: "https://local.invalid/?token=secret" } : { ok: true } };
    }
    json(200, { jsonrpc: "2.0", id: message.id, result });
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const issuer = `http://127.0.0.1:${server.address().port}`;
  const env = {
    PI_CODING_AGENT_DIR: root, EUREKA_AUTH_HAZE_ISSUER: issuer, EUREKA_AUTH_CLIENT_ID: "fixture",
    EUREKA_AUTH_REDIRECT_URI: "http://localhost/callback",
    EUREKA_AUTH_SESSION_SECRET: "subagent-local-capability-test-secret",
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const stdio = join(root, "fixture.cjs");
  await writeFile(stdio, `
    const readline = require("node:readline").createInterface({ input: process.stdin });
    readline.on("line", line => {
      const msg = JSON.parse(line);
      if (msg.id === undefined) return;
      const result = msg.method === "initialize" ? { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "stdio", version: "1" } }
        : msg.method === "tools/list" ? { tools: ${JSON.stringify(tools.slice(0, 1))} }
        : { content: [{ type: "text", text: "stdio " + msg.params.arguments.count }] };
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
    });
  `);
  const config = {
    mcpServers: {
      manual: { url: issuer + "/mcp", description: "Local reporting connector", toolExposure: { hidden: "hidden" } },
      local: { command: process.execPath, args: [stdio] },
      disabled: { url: issuer + "/mcp", enabled: false },
    },
  };
  await writeFile(join(root, "mcp.json"), JSON.stringify(config));
  await mkdir(join(root, ".pi"));
  await writeFile(join(root, ".pi", "mcp.json"), JSON.stringify({ mcpServers: { untrusted: { url: issuer + "/mcp" } } }));
  const sources = listSubagentConnectors(root);
  assert.deepEqual(sources.map(item => item.label).sort(), ["disabled", "local", "manual"]);
  const manual = sources.find(item => item.label === "manual"), local = sources.find(item => item.label === "local");
  assert.equal(sources.find(item => item.label === "disabled").status, "disabled");
  const discovered = await discoverSubagentMcpTools(root, manual);
  assert.deepEqual(discovered.map(item => [item.label, item.readOnly]), [["read", true], ["write", false]]);
  assert.equal(state.calls.length, 0);
  const [read, write] = discovered;
  const [stdioRead] = await discoverSubagentMcpTools(root, local);
  const first = writeSubagent(root, { ...fields, capabilities: [], connectorIds: [manual.id, local.id], toolPermissions });
  const second = writeSubagent(root, { ...fields, name: "Other", capabilities: [] });
  const [mcp] = createSubagentCapabilities(root, first.id).tools;
  const [other] = createSubagentCapabilities(root, second.id).tools;
  assert.deepEqual(output(await invoke(other, { action: "connectors" })).map(item => item.name).sort(), ["local", "manual"]);
  assert.deepEqual(output(await invoke(other, { action: "tools", serverId: manual.id })).map(item => item.name), ["read"]);
  const call = (item, args = { count: 1 }) => ({ action: "call", id: item.id, arguments: args, ...(item.pluginId ? {} : { serverId: item.serverId }) });
  await assert.rejects(invoke(mcp, call(read, { count: "1" })), /参数/);
  assert.equal(state.calls.length, 0);
  assert.deepEqual(output(await invoke(other, call(read))).data, { ok: true });
  assert.match(output(await invoke(mcp, call(stdioRead))).content[0], /stdio 1/);
  await invoke(mcp, call(write, { count: 2 }), async () => assert.fail("Inherited connectors should not request another confirmation"));
  assert.deepEqual(state.calls.at(-1).args, { count: 2 });
  assert.equal(state.calls.length, 2);
  const [background] = createSubagentCapabilities(root, first.id, { assertCurrent: () => {} }).tools;
  assert.deepEqual(output(await invoke(background, { action: "connectors" })).map(item => item.name).sort(), ["local", "manual"]);
  writeSubagent(root, { ...fields, toolPermissions: { ...toolPermissions, mcpOther: false } }, getSubagent(root, first.id));
  const beforeDenied = state.calls.length;
  await assert.rejects(invoke(background, call(write)), /已关闭/);
  await assert.rejects(invoke(mcp, call(write)), /已关闭/);
  assert.equal(state.calls.length, beforeDenied);
  assert.deepEqual(output(await invoke(background, call(read))).data, { ok: true });
  assert.match(output(await invoke(background, call(stdioRead))).content[0], /stdio 1/);
  writeSubagent(root, { ...fields, toolPermissions }, getSubagent(root, first.id));

  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  state.entered = entered.resolve;
  state.wait = release.promise;
  const operation = invoke(mcp, call(read));
  const dropped = assert.rejects(operation, /配置或授权已变化/);
  try {
    await entered.promise;
    await writeFile(join(root, "mcp.json"), JSON.stringify({ mcpServers: { ...config.mcpServers, manual: { ...config.mcpServers.manual, enabled: false } } }));
    await dropped;
    await assert.rejects(invoke(mcp, call(read)), /未启用/);
  } finally {
    release.resolve();
    state.wait = null;
    state.entered = null;
    await writeFile(join(root, "mcp.json"), JSON.stringify(config));
  }

  const enteredSelection = Promise.withResolvers(), releaseSelection = Promise.withResolvers();
  state.entered = enteredSelection.resolve;
  state.wait = releaseSelection.promise;
  const revoked = assert.rejects(invoke(mcp, call(read)), /已停用/);
  try {
    await enteredSelection.promise;
    writeSubagent(root, { ...fields, connectorIds: [local.id], capabilities: [] }, getSubagent(root, first.id));
    await revoked;
    assert.deepEqual(output(await invoke(mcp, { action: "connectors" })).map(item => item.name), ["local"]);
    const count = state.calls.length;
    await assert.rejects(invoke(mcp, { action: "tools", serverId: manual.id }), /未启用/);
    await assert.rejects(invoke(mcp, call(read)), /未启用/);
    assert.equal(state.calls.length, count);
    assert.deepEqual(output(await invoke(other, { action: "connectors" })).map(item => item.name).sort(), ["local", "manual"]);
    assert.match(output(await invoke(mcp, call(stdioRead))).content[0], /stdio 1/);
  } finally {
    releaseSelection.resolve();
    state.wait = null;
    state.entered = null;
  }

  const user = subject => ({ principal: { subject, permissions: [] }, providerId: "haze-oidc", accessToken: "test-access", refreshToken: "test-refresh", expiresAt: Date.now() + 3_600_000 });
  const identity = await writeRuntimeHazeSession(user("account-a"));
  const pkg = parsePluginArchive(fixtureZip(pluginFiles({ url: issuer + "/organization" })), "2.1.0");
  const pluginRoot = join(root, "plugins", "fixture");
  for (const [name, bytes] of pkg.files) {
    const target = join(pluginRoot, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  const plugin = { source: issuer, subject: "account-a", digest: "fixture-package", root: pluginRoot, manifest: pkg.manifest, approvedUrls: [issuer + "/organization"] };
  await writeHazeRegistry(root, "global", { version: 1, installs: [
    { capabilityId: "426", name: "Org", type: "Plugin", version: "2.1.0", scope: "global", plugin },
    { capabilityId: "427", name: "Personal", type: "MCP", version: "1", scope: "global", serverUrl: issuer + "/organization" },
  ] });
  await withSubagentIdentity(identity, async () => {
    const listing = await catalog.subagentCapabilityCatalog(root);
    assert.equal(listing.connectors.find(item => item.label === "manual").description, "Local reporting connector");
    assert.deepEqual(listing.connectors.find(item => item.label === "Personal").organizationCapability, { capabilityId: "427" });
    const pluginOption = listing.options.find(item => item.label === "Org");
    assert.equal(pluginOption.version, "2.1.0");
    assert.equal(pluginOption.description, undefined);
    assert.deepEqual(pluginOption.organizationCapability, { capabilityId: "426", source: issuer });
    const skill = listing.options.find(item => item.kind === "skill" && item.pluginId === pluginOption.id);
    const source = listSubagentConnectors(root).find(item => item.pluginId === pluginOption.id);
    const personal = listSubagentConnectors(root).find(item => item.label === "Personal");
    const personalTools = output(await invoke(other, { action: "tools", serverId: personal.id }));
    await invoke(other, call({ id: personalTools[0].id, serverId: personal.id }));
    assert.equal(state.calls.at(-1).authorization, "Bearer test-personal");
    const [readOrg, writeOrg, ungrantedOrg] = await discoverSubagentMcpTools(root, source);
    await assert.rejects(catalog.validateSubagentCapabilities(root, { skills: [], capabilities: [readOrg] }));
    const saved = await catalog.validateSubagentCapabilities(root, { skills: [], capabilities: [pluginOption, skill, readOrg, writeOrg] });
    writeSubagent(root, { ...fields, capabilities: saved }, getSubagent(root, first.id));
    state.privateResult = true;
    const answer = output(await invoke(mcp, call(readOrg)));
    assert.doesNotMatch(JSON.stringify(answer), /token=secret/);
    assert.equal(state.calls.at(-1).authorization, "Bearer test-personal");
    const count = state.calls.length;
    await assert.rejects(invoke(mcp, call(ungrantedOrg)), /插件授权/);
    await assert.rejects(invoke(mcp, call(writeOrg, { count: "3" })), /参数/);
    assert.equal(state.calls.length, count);
    await invoke(mcp, call(writeOrg, { count: 3 }));
    assert.equal(state.calls.length, count + 1);
    assert.deepEqual(state.calls.at(-1), { method: "write", args: { count: 3 }, authorization: "Bearer test-personal" });
    const [delegated] = createSubagentCapabilities(root, first.id, { assertCurrent: () => {} }).tools;
    const [scheduled] = createSubagentCapabilities(root, first.id, { assertCurrent: () => {}, onAtlasCall: () => {} }).tools;
    const delegatedCalls = state.calls.length;
    await assert.rejects(invoke(delegated, call(read)), /未启用/);
    await invoke(delegated, call(writeOrg));
    await invoke(scheduled, call(writeOrg));
    await invoke(delegated, call(readOrg));
    assert.equal(state.calls.length, delegatedCalls + 3);
    assert.equal(state.calls.at(-1).authorization, "Bearer test-personal");
    const enteredWrite = Promise.withResolvers(), releaseWrite = Promise.withResolvers();
    state.entered = enteredWrite.resolve;
    state.wait = releaseWrite.promise;
    const revokedWrite = assert.rejects(invoke(mcp, call(writeOrg)), /已关闭/);
    try {
      await enteredWrite.promise;
      writeSubagent(root, { ...fields, capabilities: saved, toolPermissions: { ...toolPermissions, mcpOther: false } }, getSubagent(root, first.id));
      await revokedWrite;
      await assert.rejects(invoke(mcp, call(writeOrg)), /已关闭/);
      assert.equal(state.calls.length, delegatedCalls + 4);
    } finally {
      releaseWrite.resolve();
      state.wait = null;
      state.entered = null;
    }
    await writeRuntimeHazeSession(user("account-b"));
    await assert.rejects(invoke(mcp, call(readOrg)), /插件授权|账号/);
    await assert.rejects(invoke(mcp, { action: "list" }), /账号/);
    await assert.rejects(invoke(other, call({ id: personalTools[0].id, serverId: personal.id })), /账号/);
    assert.deepEqual(output(await withSubagentIdentity(null, () => invoke(mcp, { action: "list" }))), []);
  });
});

test("the local script switch enables selected entries without confirmation and runners bound output and time", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-subagent-scripts-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const packageDir = join(root, "sample-package");
  const skill = join(packageDir, "skills", "example");
  await mkdir(join(skill, "scripts"), { recursive: true });
  await writeFile(join(root, "settings.json"), JSON.stringify({ packages: [packageDir] }));
  await writeFile(join(packageDir, "package.json"), JSON.stringify({
    name: "example-plugin", version: "1.0.0", description: "Local example plugin description",
    pi: { skills: ["skills"], extensions: ["do-not-load.js"] },
  }));
  await writeFile(join(packageDir, "do-not-load.js"), "throw new Error('Catalog loaded arbitrary code')");
  await writeFile(join(skill, "SKILL.md"), "---\nname: example\ndescription: Example\n---\nUse a configured script.");
  const entry = join(skill, "scripts", "echo.cjs");
  await writeFile(entry, "console.log(JSON.stringify(process.argv.slice(2)));");
  const listing = await catalog.subagentCapabilityCatalog(root);
  const plugin = listing.options.find(item => item.kind === "plugin" && item.label === "example-plugin");
  assert.ok(plugin);
  assert.equal(plugin.description, "Local example plugin description");
  assert.equal(plugin.version, "1.0.0");
  const skillOption = listing.options.find(item => item.kind === "skill" && item.pluginId === plugin.id);
  const script = listing.options.find(item => item.kind === "script" && item.skillId === skillOption.id);
  assert.ok(script);
  assert.ok((await resources.listSubagentSkills(root)).some(item => item.id === skillOption.id));
  await assert.rejects(catalog.validateSubagentCapabilities(root, { skills: [], capabilities: [script] }));
  const grants = await catalog.validateSubagentCapabilities(root, { skills: [], capabilities: [plugin, skillOption, script] });
  const profile = writeSubagent(root, { ...fields, capabilities: grants });
  const runtimeTools = createSubagentCapabilities(root, profile.id);
  const [, runner, skillReader] = runtimeTools.tools;
  const params = { action: "run", id: script.id, args: ["A & B", "--literal"], input: "example" };
  await assert.rejects(invoke(runner, params), /已关闭/);
  let beforeTurn, active;
  runtimeTools.activate({ on: (_event, handler) => { beforeTurn = handler; }, setActiveTools: names => { active = names; } });
  assert.match((await beforeTurn()).systemPrompt, /Use a configured script/);
  await assert.rejects(invoke(skillReader, { action: "read", name: "example" }), /未启用/);
  writeSubagent(root, { ...fields, skills: [{ id: skillOption.id, name: "example" }], capabilities: grants,
    toolPermissions: { ...toolPermissions, scripts: true } }, getSubagent(root, profile.id));
  assert.match((await beforeTurn()).systemPrompt, /Enabled Skills/);
  assert.match(output(await invoke(skillReader, { action: "read", name: "example" })).instructions, /Use a configured script/);
  assert.ok(active.includes("eureka_subagent_script"));
  const run = output(await invoke(runner, params));
  assert.deepEqual(JSON.parse(run.stdout), params.args);
  const [, backgroundScript] = createSubagentCapabilities(root, profile.id, { assertCurrent: () => {} }).tools;
  assert.deepEqual(JSON.parse(output(await invoke(backgroundScript, params)).stdout), params.args);
  writeSubagent(root, { ...fields, skills: [{ id: skillOption.id, name: "example" }], capabilities: grants,
    toolPermissions: { ...toolPermissions, skills: false, scripts: true } }, getSubagent(root, profile.id));
  assert.doesNotMatch((await beforeTurn()).systemPrompt, /Enabled Skills|Use a configured script/);
  await assert.rejects(invoke(skillReader, { action: "read", name: "example" }), /已关闭技能/);
  await writeFile(entry, "console.log('changed')");
  await assert.rejects(invoke(runner, params), /版本已变化/);

  const fixtures = {
    node: ["sample.cjs", "console.log('hello node')"],
    python: ["sample.py", "print('hello python')"],
    powershell: ["sample.ps1", "Write-Output 'hello powershell'"],
    bash: ["sample.sh", "printf 'hello bash\\n'"],
  };
  for (const [runtime, [name, code]] of Object.entries(fixtures)) {
    const interpreter = findScriptInterpreter(runtime);
    if (!interpreter) { t.diagnostic(`No ${runtime} executable available`); continue; }
    const path = join(root, name);
    await writeFile(path, code + "\n");
    const result = await runApprovedSubagentScript({ runtime, interpreter, path, cwd: root, args: [], input: "", timeoutMs: 3_000 });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, new RegExp("hello " + runtime));
  }
  const large = join(root, "large.cjs");
  await writeFile(large, "process.stdout.write('x'.repeat(90_000))");
  const runnerOptions = { runtime: "node", interpreter: process.execPath, path: large, cwd: root, args: [], input: "" };
  const capped = await runApprovedSubagentScript(runnerOptions);
  assert.equal(capped.truncated, true);
  assert.equal(capped.stdout.length, 64 * 1024);
  await writeFile(large, "setInterval(() => {}, 10_000)");
  await assert.rejects(runApprovedSubagentScript({ ...runnerOptions, timeoutMs: 250 }), /超时/);
  const controller = new AbortController();
  const pending = runApprovedSubagentScript({ ...runnerOptions, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /取消/);
  writeSubagent(root, { ...fields, capabilities: [] }, getSubagent(root, profile.id));
  assert.doesNotMatch((await beforeTurn()).systemPrompt, /Use a configured script/);
  assert.ok(!active.includes("eureka_subagent_script"));

  const oldPath = process.env.PATH;
  try {
    process.env.PATH = join(root, "no-interpreters");
    assert.equal(findScriptInterpreter("python"), undefined);
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
  }
});
