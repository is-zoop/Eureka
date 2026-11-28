import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash, webcrypto } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") } });
const { EUREKA_BROWSER_RECORDING_EXTENSION } = await jiti.import("../../features/browser-recording/server/recording-extension.ts");
const { bindRecordingReplayClient } = await jiti.import("../../features/browser-recording/server/recording-replay-client.ts");
const { consumeRecordingApiTicket } = await jiti.import("../../features/browser-recording/server/recording-api-replay.ts");
const { archiveBody, archiveDownload, archiveExchange, archiveToolText } = await jiti.import("../../features/browser-recording/server/recording-archive-store.ts");
const { prepareArchiveExchange } = await jiti.import("../../features/browser-recording/server/recording-archive-replay.ts");
const { BROWSER_RECORDING_MESSAGE } = await jiti.import("../../features/browser-recording/shared/recording-transcript.ts");

const names = { record: "eureka_record_webpage", read: "eureka_read_web_recording", query: "eureka_query_web_recording",
  page: "eureka_replay_web_recording", save: "eureka_save_recorded_query_skill", skill: "eureka_run_recorded_query_skill" };

test("recorded business paths, repeated parameters, forms and runtime fields keep their wire shape", () => {
  const template = { exchange: { index: 1, method: "POST", url: "https://catalog.example/search/old?tag=one&tag=two",
    kind: "XHR", offsetMs: 0, bodyExpected: true, headers: [["content-type", "application/x-www-form-urlencoded"], ["x-filter", "active"]] },
  body: { encoding: "text", content: new URLSearchParams([["data", '{"ids":["old"]}'], ["format", "wide"], ["format", "short"]]).toString() } };
  const prepared = prepareArchiveExchange(template, [
    { location: "path", path: [1], operation: "set", value: "new-123" },
    { location: "query", path: ["tag", 1], operation: "set", value: "three" },
    { location: "body", path: ["data", "ids"], operation: "set", value: ["new-123", "new-124"] },
    { location: "header", path: ["x-request-id"], operation: "runtime", generator: "uuid" },
  ]);
  assert.equal(prepared.exchange.url, "https://catalog.example/search/new-123?tag=one&tag=three");
  assert.match(Object.fromEntries(prepared.exchange.headers)["x-request-id"], /^[a-f0-9-]{36}$/);
  const form = new URLSearchParams(prepared.body.content);
  assert.deepEqual(form.getAll("format"), ["wide", "short"]);
  assert.deepEqual(JSON.parse(form.get("data")).ids, ["new-123", "new-124"]);
  assert.throws(() => prepareArchiveExchange(template, [{ location: "path", path: [1], operation: "set", value: "../settings" }]), /路径段/);
});

test("conversation tools keep capture data across reopening and run two generic read-only recipes", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "eureka-capture-v2-")));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const project = join(root, "project");
  await mkdir(project);
  new ProjectTrustStore(root).set(project, true);
  const calls = [];
  const sha256 = input => createHash("sha256").update(input).digest("hex");
  const browserScript = `async function lookup(id) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("fixture-browser:" + id));
    const sign = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return fetch("/browser-search?id=" + encodeURIComponent(id), { headers: { "x-signature": sign } });
  }
  document.querySelector("form")?.addEventListener("submit", event => {
    event.preventDefault();
    void lookup(document.querySelector("#sku").value);
  });`;
  const catalogScript = 'function signatureText(catalog, t, body) { return "catalog:" + catalog + ":" + t + ":" + body; }';
  let mode = "success";
  const fixture = createServer(async (request, response) => {
    const url = new URL(request.url, "http://local");
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = Buffer.concat(parts).toString("utf8");
    calls.push({ path: url.pathname, method: request.method, body, business: request.headers["x-catalog-name"] });
    if (url.pathname === "/page-a" || url.pathname === "/page-b") {
      response.setHeader("content-type", "text/html");
      return response.end(`<form><label>商品编号 <input id="sku"></label><button>查询</button></form><script src="${url.pathname}.js"></script>`);
    }
    if (url.pathname === "/page-a.js" || url.pathname === "/page-b.js") {
      response.setHeader("content-type", "application/javascript");
      return response.end(url.pathname === "/page-a.js" ? browserScript : catalogScript);
    }
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/inventory") return response.end(JSON.stringify({ result: { id: url.searchParams.get("id"), note: "库存数据" } }));
    if (url.pathname === "/browser-search") {
      const id = url.searchParams.get("id");
      if (request.headers["x-signature"] !== sha256(`fixture-browser:${id}`)) response.writeHead(422);
      return response.end(JSON.stringify({ result: { id } }));
    }
    if (url.pathname === "/bootstrap") {
      if (mode === "redirect") { response.writeHead(302, { location: "/login?token=must-not-leak" }); return response.end(); }
      if (mode === "no-field") return response.end(JSON.stringify({ result: {} }));
      return response.end(JSON.stringify({ result: { catalog: "fresh-catalog" } }));
    }
    if (url.pathname === "/catalog-search") {
      const time = url.searchParams.get("t");
      const recorded = JSON.parse(body).sku === "original";
      if ((!recorded && Math.abs(Date.now() - Number(time)) > 30_000) || request.headers["x-signature"] !== sha256(`catalog:fresh-catalog:${time}:${body}`)) response.writeHead(422);
      return response.end(JSON.stringify({ result: { ...JSON.parse(body), padding: "商品".repeat(30_000) } }));
    }
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const origin = `http://127.0.0.1:${fixture.address().port}`;
  const capture = new Map();
  const transcriptContent = [];
  const confirmationMessages = [];
  let allow = true;
  let startMode = "normal";
  let pageReplay;

  async function turn(manager, prompt, toolName, input) {
    const tools = new Map(), hooks = new Map();
    let active = ["read", "write"];
    EUREKA_BROWSER_RECORDING_EXTENSION.factory({ registerTool: tool => tools.set(tool.name, tool), on: (type, callback) => hooks.set(type, callback),
      getActiveTools: () => active, setActiveTools: next => { active = next; } });
    manager.appendMessage({ role: "user", content: prompt, timestamp: Date.now() });
    const unbind = bindRecordingReplayClient(manager, {
      prompt,
      confirmReadonly: async message => { confirmationMessages.push(message); return allow; },
      browser: async task => {
        if (task.browserAction === "page") {
          pageReplay = task;
          if (task.capture) {
            consumeRecordingApiTicket(task.capture.ticket, task.capture.payload);
            const command = JSON.parse(task.capture.payload);
            assert.equal(command.operation, "page-replay");
            assert.deepEqual(command.inputs, task.inputs);
            const context = { document: { querySelector: () => null }, crypto: webcrypto, TextEncoder,
              fetch: async (path, options) => fetch(new URL(path, task.page), options) };
            const script = await (await fetch(`${task.page}.js`)).text();
            const response = await runInNewContext(script + "\nlookup(id)", { ...context, id: task.inputs[0].value });
            await writeJson(command.directory, "request-1.json", { index: 1, method: "GET", url: response.url, kind: "Fetch", offsetMs: 100 });
            await writeJson(command.directory, "response-1.json", { status: response.status });
            await writeJson(command.directory, "response-1.body.json", { encoding: "text", content: await response.text() });
            await writeJson(command.directory, "request-2.json", { index: 2, method: "GET", url: origin + "/asset.png", kind: "Image", offsetMs: 110 });
            // A response from before the first action must not qualify, even if
            // it has the same URL and independently finished during replay.
            await writeJson(command.directory, "request-3.json", { index: 3, method: "GET", url: response.url, kind: "Fetch", offsetMs: 1 });
            await writeJson(command.directory, "response-3.json", { status: 200 });
            await writeJson(command.directory, "response-3.body.json", { encoding: "text", content: JSON.stringify({ result: { id: task.inputs[0].value, stale: true } }) });
            await writeJson(command.directory, "steps.json", task.steps.map(step => ({ ...step, offsetMs: 50 })));
            await writeJson(command.directory, "state.json", { status: "complete", count: 2 });
          }
          return { ok: true, stepCount: task.steps.length };
        }
        if (task.browserAction === "start") {
          if (startMode === "unacknowledged") return { error: "未收到桌面端接收录制任务的确认。" };
          consumeRecordingApiTicket(task.ticket, task.payload);
          const { directory, page, captureApi } = JSON.parse(task.payload);
          assert.equal(captureApi, true);
          if (startMode === "empty") {
            capture.set(task.browserId, { directory, requests: [] });
            return { ok: true };
          }
          await fetch(page);
          const requests = page.endsWith("/page-a") ? [
            { path: "/inventory?id=first", method: "GET", offsetMs: 9000 },
            { path: "/browser-search?id=original", method: "GET", offsetMs: 9100, sign: sha256("fixture-browser:original"), script: "/page-a.js" },
            { path: "/page-a.js", method: "GET", offsetMs: 1 },
          ] : [
            { path: "/bootstrap", method: "GET", offsetMs: 10 },
            { path: "/catalog-search?t=1", method: "POST", body: '{"store":"recorded-catalog","sku":"original","page":1}', offsetMs: 12000,
              sign: sha256('catalog:fresh-catalog:1:{"store":"recorded-catalog","sku":"original","page":1}'), script: "/page-b.js" },
            { path: "/asset.png", method: "GET", offsetMs: 13000 },
            { path: "/page-b.js", method: "GET", offsetMs: 2 },
          ];
          capture.set(task.browserId, { directory, requests });
          for (const [offset, request] of requests.entries()) {
            const index = offset + 1;
            const headers = [["x-catalog-name", "seasonal"], ["cookie", "<eureka:credential>"]];
            if (request.body) headers.push(["content-type", "application/json"]);
            if (request.sign) headers.push(["x-signature", "<eureka:credential>"]);
            await writeJson(directory, `request-${index}.json`, { index, method: request.method, kind: request.path.endsWith("png") ? "Image" : request.path.endsWith(".js") ? "Script" : "Fetch",
              url: origin + request.path, headers, offsetMs: request.offsetMs, bodyExpected: Boolean(request.body),
              ...(request.script && { initiator: { type: "script", scripts: [origin + request.script] } }) });
            if (request.body) await writeJson(directory, `request-${index}.body.json`, { encoding: "text", content: request.body });
            if (!request.path.endsWith("png")) {
              const response = await fetch(origin + request.path, { method: request.method, body: request.body, headers: request.sign ? { "x-signature": request.sign } : {} });
              await writeJson(directory, `response-${index}.json`, { status: response.status });
              await writeJson(directory, `response-${index}.body.json`, { encoding: "text", content: await response.text() });
            }
          }
          return { ok: true };
        }
        const { directory, requests } = capture.get(task.browserId);
        await writeJson(directory, "steps.json", [{ kind: "fill", path: new URL(task.page).pathname, label: "商品编号", locator: { css: "#sku" }, offsetMs: 7000, sample: "original" }]);
        await writeJson(directory, "state.json", { status: "complete", count: requests.length });
        return { ok: true };
      },
      dispatch: async task => {
        assert.equal(task.archive, true);
        consumeRecordingApiTicket(task.ticket, task.payload);
        const { directory, index } = JSON.parse(task.payload);
        const request = await archiveExchange(directory, index);
        const body = await archiveBody(directory, index, "request");
        const headers = Object.fromEntries(request.headers.filter(([key]) => key !== "cookie"));
        const url = new URL(request.url);
        if (request.signing) {
          const { target, parts } = request.signing;
          const sign = sha256(parts.map(part => part ?? body?.content ?? "").join(""));
          if (target.location === "header") headers[target.name] = sign;
          else url.searchParams.set(target.name, sign);
        }
        const response = await fetch(url, { method: request.method, body: body?.content, headers, redirect: "manual" });
        const status = response.status;
        await writeJson(directory, `response-${index}.body.json`, { encoding: "text", content: await response.text() });
        const failure = status === 302 ? { stage: "redirect", status, location: `${origin}/login`, dispatched: true } : undefined;
        return { archived: true, status, captured: true, failure };
      },
      saved: () => assert.fail("legacy recording execution"),
      archiveSaved: async (id, reply, source, failed) => {
        transcriptContent.push(reply);
        manager.appendCustomMessageEntry(BROWSER_RECORDING_MESSAGE, reply, true, { recordingId: id, apiSource: source, replayFailed: Boolean(failed) });
      },
    });
    const context = { cwd: project, sessionManager: manager };
    try {
      await hooks.get("before_agent_start")({ messageType: "user", prompt }, context);
      assert.ok(active.includes(toolName));
      return JSON.parse((await tools.get(toolName).execute("tool", input, undefined, undefined, context)).content[0].text);
    } finally { unbind(); }
  }

  async function record(manager, page) {
    assert.equal((await turn(manager, `录制 ${page} 的网页和请求`, names.record, { action: "start", url: page, captureApi: true })).status, "recording");
    return turn(manager, "结束录制", names.record, { action: "finish" });
  }
  const sessions = join(root, "sessions");
  let manager = SessionManager.create(project, sessions);
  const opening = { action: "start", url: `${origin}/page-a`, captureApi: true };
  startMode = "unacknowledged";
  assert.match((await turn(manager, `录制 ${opening.url}`, names.record, opening)).error, /未收到桌面端/);
  assert.equal(calls.length, 0);
  manager = SessionManager.open(manager.getSessionFile());
  startMode = "empty";
  assert.match((await turn(manager, "重新开始录制", names.record, { action: "start", url: `${origin}/other` })).error, /提供要录制的网页地址/);
  assert.equal((await turn(manager, "重新开始录制", names.record, { action: "start" })).status, "recording");
  assert.match((await turn(manager, `再打开 ${opening.url}`, names.record, opening)).error, /已有暂存录制/);
  assert.equal((await turn(manager, "结束录制", names.record, { action: "finish" })).count, 0);
  startMode = "normal";
  const single = await record(manager, `${origin}/page-a`);
  assert.equal(single.count, 3);
  const lookup = [{ request: 1, edits: [{ location: "query", path: ["id"], operation: "set", value: "second" }] }];
  const singleRun = await turn(manager, "再查 second", names.query, { plan: lookup });
  assert.equal(singleRun.steps[0].status, 200);
  const singleResult = await turn(manager, "上次实际返回", names.read, { part: "response", dataPath: ["result", "id"] });
  assert.equal(singleResult.data.body, "second");
  const beforeUnknown = calls.length;
  const unresolved = await turn(manager, "直接用 API 查浏览器签名接口", names.query, { recordingId: single.recordingId,
    plan: [{ request: 2, edits: [{ location: "query", path: ["id"], operation: "set", value: "browser-new" }] }] });
  assert.match(unresolved.error, /尚缺可验证的生成规则.*补录.*网页回放/);
  assert.equal(calls.length, beforeUnknown);
  const browserVerification = await turn(manager, "用网页方式换个编号试查", names.page, { recordingId: single.recordingId, targetRequest: 2,
    inputs: [{ step: 1, value: "browser-new" }], responseCheck: { step: 1, path: ["result", "id"] } });
  assert.equal(browserVerification.requestIndex, 1);
  const browserResult = await turn(manager, "看网页回放返回的编号", names.read, { part: "response", dataPath: ["result", "id"] });
  assert.equal(browserResult.data.body, "browser-new");
  assert.equal(browserResult.data.index, 1);
  const browserSkill = await turn(manager, "把这次网页回放做成 Skill", names.save, { verificationId: browserVerification.recordingId,
    name: "browser-lookup", title: "网页查询", instructions: "读取目标接口返回的编号。", pageInputs: [{ step: 1, name: "id" }], resultPaths: [["result", "id"]] });
  assert.match(await readFile(browserSkill.filePath, "utf8"), /在侧栏回放网页操作/);
  const browserChat = SessionManager.create(project, sessions);
  const browserRun = await turn(browserChat, "用网页查询找 browser-skill", names.skill, { name: browserSkill.name, inputs: { id: "browser-skill" } });
  assert.equal(browserRun.requestIndex, 1);
  assert.equal((await turn(browserChat, "看返回编号", names.read, { part: "response", dataPath: ["result", "id"] })).data.body, "browser-skill");

  const chain = await record(manager, `${origin}/page-b`);
  assert.equal(chain.count, 4);
  manager = SessionManager.open(manager.getSessionFile());
  const beforeInspect = calls.length;
  const fields = await turn(manager, "给我看看当时的请求和参数", names.read, { part: "request", request: 2 });
  assert.equal(fields.data.body.store, "recorded-catalog");
  assert.equal(fields.data.offsetMs, 12000);
  assert.deepEqual(fields.data.initiator.scripts, [`${origin}/page-b.js`]);
  const scripts = await turn(manager, "找触发脚本", names.read, { part: "requests", kind: "Script", urlContains: "/page-b.js" });
  assert.deepEqual(scripts.data.items.map(item => item.index), [4]);
  const earlier = await turn(manager, "找前置接口", names.read, { part: "requests", kind: "Fetch", beforeRequest: 2 });
  assert.deepEqual(earlier.data.items.map(item => item.index), [1]);
  const script = await turn(manager, "读签名脚本", names.read, { part: "response", request: 4 });
  assert.equal(script.data.body, catalogScript);
  const curl = await turn(manager, "看一下 curl 示例", names.read, { part: "curl", request: 2 });
  assert.match(curl.data.curl, /<eureka:credential>/);
  assert.equal(calls.length, beforeInspect, "reading history makes no network requests");
  const artifact = await new Response(await archiveDownload(manager, chain.recordingId)).json();
  assert.equal(artifact.requests.length, 4);
  assert.match(artifact.requests[1].response.content, /商品商品/);
  const page = await turn(manager, "网页复现并填新编号", names.page, { inputs: [{ step: 1, value: "page-input" }] });
  assert.equal(page.ok, true);
  assert.deepEqual(pageReplay.inputs, [{ step: 1, value: "page-input" }]);

  const plan = [{ request: 1, edits: [] }, { request: 2, edits: [
    { location: "body", path: ["store"], operation: "fromResponse", step: 1, responsePath: ["result", "catalog"] },
    { location: "body", path: ["sku"], operation: "set", value: "new-sku" },
    { location: "body", path: ["page"], operation: "set", value: 3 },
    { location: "query", path: ["t"], operation: "runtime", generator: "timestampMs" },
  ], signature: { target: { location: "header", name: "x-signature" }, parts: [
    { kind: "literal", value: "catalog:" }, { kind: "fromResponse", step: 1, responsePath: ["result", "catalog"] },
    { kind: "literal", value: ":" }, { kind: "field", location: "query", path: ["t"] },
    { kind: "literal", value: ":" }, { kind: "body" },
  ] } }];
  allow = false;
  assert.match((await turn(manager, "查 new-sku 第3页", names.query, { plan })).error, /未获确认/);
  assert.equal(calls.length, beforeInspect);
  allow = true;
  const checked = await turn(manager, "查 new-sku 第3页", names.query, { plan });
  assert.ok(checked.recordingId);
  assert.equal(checked.failure, undefined);
  assert.equal(checked.steps.length, 2);
  assert.match(confirmationMessages.at(-1), /bootstrap[\s\S]*catalog-search/);
  assert.deepEqual(calls.slice(beforeInspect).map(call => call.path), ["/bootstrap", "/catalog-search"]);
  assert.deepEqual(JSON.parse(calls.at(-1).body), { store: "fresh-catalog", sku: "new-sku", page: 3 });
  assert.equal(calls.at(-1).business, "seasonal");
  const signatureExample = await turn(manager, "看回放请求头", names.read, { part: "request", request: 2 });
  assert.equal(Object.fromEntries(signatureExample.data.headers)["x-signature"], "<eureka:credential>");
  assert.ok(Buffer.byteLength(archiveToolText({ value: "商品".repeat(30_000) })) <= 32 * 1024);
  assert.ok(transcriptContent.every(text => !text.includes("fresh-catalog") && !text.includes("商品商品")));

  const skillPlan = structuredClone(plan);
  skillPlan[1].edits[1] = { location: "body", path: ["sku"], operation: "input", input: "sku" };
  skillPlan[1].edits[2] = { location: "body", path: ["page"], operation: "input", input: "page" };
  const saved = await turn(manager, "把刚才查的流程保存成项目 Skill", names.save,
    { verificationId: checked.recordingId, name: "catalog-lookup", title: "目录查询", instructions: "按输入查询并展示结果。", plan: skillPlan, resultPaths: [["result", "sku"]] });
  assert.match(await readFile(saved.filePath, "utf8"), /eureka_run_recorded_query_skill/);
  const newChat = SessionManager.create(project, sessions);
  const executed = await turn(newChat, "用目录查询查 skill-sku 第9页", names.skill, { name: saved.name, inputs: { sku: "skill-sku", page: 9 } });
  assert.equal(executed.steps.length, 2);
  assert.equal(executed.failure, undefined);
  assert.deepEqual(JSON.parse(calls.at(-1).body), { store: "fresh-catalog", sku: "skill-sku", page: 9 });

  for (const failureMode of ["redirect", "no-field"]) {
    mode = failureMode;
    const beforeFailure = calls.length;
    const failed = await turn(manager, "再查", names.query, { plan });
    assert.deepEqual(calls.slice(beforeFailure).map(call => call.path), ["/bootstrap"]);
    assert.equal(failed.failure.step, failureMode === "redirect" ? 1 : 2);
    if (failureMode === "redirect") {
      const diagnostic = await turn(manager, "读失败的响应", names.read, { recordingId: failed.recordingId, part: "response", request: 1 });
      assert.equal(diagnostic.data.failure.status, 302);
      assert.equal(diagnostic.data.failure.location, `${origin}/login`);
    }
  }
});

function writeJson(directory, name, value) { return writeFile(join(directory, name), JSON.stringify(value)); }
