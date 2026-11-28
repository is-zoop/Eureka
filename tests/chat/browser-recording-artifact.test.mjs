import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { loadSkillsFromDir, ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") } });
const { normalizeRecording, saveRecording, readRecording } = await jiti.import("../../features/browser-recording/server/recording-store.ts");
const { createDemoRecordingSkill, demoRecordingMode, queryRecordedDemoProduct } = await jiti.import("../../features/browser-recording/server/recording-skill.ts");
const { BROWSER_RECORDING_MESSAGE } = await jiti.import("../../features/browser-recording/shared/recording-transcript.ts");
const { isRecordingLoginRequest, parseReplayChange, resolveReplayInputs } = await jiti.import("../../features/browser-recording/shared/recording-replay.ts");
const { RecordingReplaySubmissions } = await jiti.import("../../features/browser-recording/shared/recording-replay-submissions.ts");
const { consumeRecordingApiTicket, issueRecordingApiTicket, prepareRecordedLookup } = await jiti.import("../../features/browser-recording/server/recording-api-replay.ts");
const { EUREKA_BROWSER_RECORDING_EXTENSION, REPLAY_RECORDING_API } = await jiti.import("../../features/browser-recording/server/recording-extension.ts");
const { bindRecordingReplayClient, parseReplayClientReply } = await jiti.import("../../features/browser-recording/server/recording-replay-client.ts");
const { recordedApiFields } = await jiti.import("../../features/browser-recording/server/recording-api-fields.ts");
const { suppliedReplayEdit } = await jiti.import("../../features/browser-recording/shared/recording-replay-bridge.ts");
const { viewRecordedResponse } = await jiti.import("../../features/browser-recording/server/recording-response-view.ts");
const { GET } = await jiti.import("../../app/api/automation/research-demo/route.ts");

test("rejecting a later prompt preserves the original browser replay request", () => {
  const submissions = new RecordingReplaySubmissions();
  submissions.add("accepted", "chat");
  submissions.add("rejected", "chat");
  submissions.remove("rejected");
  assert.equal(submissions.claim("rejected", "chat", "rejected-request"), undefined);
  assert.equal(submissions.claim("accepted", "other-chat", "query"), undefined);
  const query = submissions.claim("accepted", "chat", "query");
  assert.equal(query.signal.aborted, false);
  assert.equal(submissions.claim("accepted", "chat", "query"), undefined);
  submissions.closeRequest("query");
  assert.equal(query.signal.aborted, true);
  const retry = submissions.claim("accepted", "chat", "after-login");
  submissions.remove("accepted");
  assert.equal(retry.signal.aborted, true);
  assert.ok(isRecordingLoginRequest("可以再让我登录一次"));
  assert.ok(isRecordingLoginRequest("请打开卖家后台登录页面"));
  assert.equal(isRecordingLoginRequest("这次是没登录成功吗"), false);
});

test("a pending recording task recovered after a lost acknowledgement still executes only once", () => {
  const submissions = new RecordingReplaySubmissions();
  submissions.add("originating-submission", "chat");
  assert.equal(submissions.clientFor("different-chat"), undefined);
  assert.equal(submissions.clientFor("chat"), "originating-submission");
  const first = submissions.claim("originating-submission", "chat", "task");
  assert.equal(submissions.claim("originating-submission", "chat", "task"), undefined);
  submissions.release("originating-submission", "task", first);
  const recovered = submissions.claim("originating-submission", "chat", "task");
  assert.ok(recovered);
  submissions.release("originating-submission", "task", first);
  assert.equal(submissions.claim("originating-submission", "chat", "task"), undefined);
  submissions.remove("originating-submission");
  assert.equal(recovered.signal.aborted, true);
});

test("new-session promotion retains the first recording submission and a real session switch aborts it", () => {
  const submissions = new RecordingReplaySubmissions();
  submissions.add("first-turn", "session-created-by-ensure");
  submissions.retainSession("session-created-by-ensure");
  assert.equal(submissions.clientFor("session-created-by-ensure"), "first-turn");
  const first = submissions.claim("first-turn", "session-created-by-ensure", "start");
  assert.ok(first);
  submissions.retainSession("different-chat");
  assert.equal(first.signal.aborted, true);
  assert.equal(submissions.clientFor("session-created-by-ensure"), undefined);
});

test("RPC retains an unreceived recording task and accepts repeated acknowledgement until settlement", async () => {
  const { AgentSessionWrapper } = await jiti.import("../../server/agent/rpc-manager.ts");
  const wrapper = Object.assign(Object.create(AgentSessionWrapper.prototype), {
    inner: { sessionManager: {} }, pendingUiRequests: new Map(), pendingUiResponses: new Map(), listeners: [],
  });
  const clientId = "00000000-0000-4000-8000-000000000002";
  const result = wrapper.requestExtensionUi({ method: "recordingApiReplay", clientId, request: { browserAction: "start" } },
    "timed out", response => response.value, 10_000, undefined, { timeout: 5000, value: "not received" });
  assert.equal(wrapper.getPendingRecordingBrowserTask("00000000-0000-4000-8000-000000000003"), null);
  const pending = wrapper.getPendingRecordingBrowserTask(clientId);
  assert.equal(pending.request.browserAction, "start");
  const receipt = { type: "extension_ui_response", id: pending.id, acknowledged: true };
  assert.equal(wrapper.resolveExtensionUiResponse(receipt), true);
  assert.equal(wrapper.resolveExtensionUiResponse(receipt), true);
  wrapper.resolveExtensionUiResponse({ type: "extension_ui_response", id: pending.id, value: "started" });
  assert.equal(await result, "started");
  assert.equal(wrapper.getPendingRecordingBrowserTask(clientId), null);
});

test("recording artifacts keep long match offsets and redact candidate evidence", () => {
  const id = "ce742c67-3317-407d-88b0-69fbc30d8d7c";
  const evidence = { location: "query", name: "param.itemIds", inputStep: 1, offsetMs: 8200, finalValue: true };
  const weak = { ...evidence, name: "page", offsetMs: -140, finalValue: false };
  const raw = {
    id, startUrl: "https://seller.example/items", steps: [{ kind: "fill", label: "商品 ID", path: "/items" }],
    requests: [{ step: 1, method: "GET", path: "/search", association: { offsetMs: 8200, evidence: [evidence, { ...evidence, name: "authorization" }] } }],
    network: { observed: 2, candidates: [{ kind: "xhr", reason: "input-changed", origin: "https://search.example", path: "/suggestions", step: 1, offsetMs: -140, evidence: [weak, { ...weak, inputStep: 2 }] }] },
  };
  const record = normalizeRecording(raw, id);
  assert.deepEqual(record.requests[0].association, { offsetMs: 8200, evidence: [evidence] });
  assert.deepEqual(record.network.candidates[0].evidence, [weak]);
  assert.equal(record.network.candidates[0].offsetMs, -140);
  assert.equal(normalizeRecording({ ...raw, apiSource: { id, requestIndex: 1 } }, id).requests[0].association, undefined);
});

test("recorded GET plans bind input and one-use tickets to the exact request", async () => {
  const sessionId = "ce742c67-3317-407d-88b0-69fbc30d8d7c";
  const record = normalizeRecording({
    id: sessionId, startUrl: "http://127.0.0.1:8080/automation-research-demo.html",
    steps: [{ kind: "fill", path: "/automation-research-demo.html", label: "商品编号" }, { kind: "click", path: "/automation-research-demo.html", label: "查询" }],
    requests: [{ step: 2, method: "GET", origin: "http://127.0.0.1:8080", path: "/api/automation/research-demo",
      parameters: [{ location: "query", name: "itemId", source: "商品编号", inputStep: 1, values: ["DEMO-001"] }],
      example: { query: [["itemId", "DEMO-001"]], body: { kind: "none" }, headers: [["Accept", "application/json"], ["Cookie", "s=private"]] },
      response: { status: 200, body: { ok: true, product: { id: "DEMO-001" } } },
    }],
  }, sessionId);
  assert.deepEqual(record.requests[0].example.headers, [["accept", "application/json"], ["cookie", null]]);
  let calls = 0;
  for (const value of ["DEMO-002", "DEMO-001"]) {
    const { ticket, payload, plan } = await issueRecordingApiTicket(record, 1, value, `automation:recording:${sessionId}`);
    assert.throws(() => consumeRecordingApiTicket(ticket, payload + " "), /授权无效/);
    consumeRecordingApiTicket(ticket, payload);
    assert.throws(() => consumeRecordingApiTicket(ticket, payload), /授权无效/);
    const url = new URL(plan.declaration.url);
    url.searchParams.set("itemId", plan.input.query.itemId);
    const response = await GET(new Request(url));
    calls++;
    assert.equal((await response.json()).product.id, value);
  }
  assert.equal(calls, 2);
  assert.equal(prepareRecordedLookup(record, { ...record.requests[0], method: "POST" }, "DEMO-002"), null);
  assert.equal(prepareRecordedLookup(record, { ...record.requests[0], origin: "https://unrelated.example" }, "DEMO-002"), null);
  const row = record.requests[0];
  assert.equal(prepareRecordedLookup(record, { ...row, example: { ...row.example, headers: [["x-business-filter", "stock"]] } }, "DEMO-002"), null);
  const other = { ...row, origin: "https://catalog.example", path: "/lookup" };
  const otherRecord = { ...record, startUrl: "https://catalog.example/products", requests: [other] };
  assert.equal(prepareRecordedLookup(otherRecord, other, "002"), null, "generic endpoints require the model's verification flow");
  assert.equal(prepareRecordedLookup(otherRecord, other, "002", true).input.query.itemId, "002");
  assert.equal(prepareRecordedLookup(otherRecord, { ...other, origin: "https://unrelated.example" }, "002", true).input.query.itemId, "002");
  assert.equal(prepareRecordedLookup(otherRecord, { ...other, method: "POST" }, "002", true).declaration.method, "POST");
  const multis = { ...other, example: { ...other.example, query: [["itemId", "001"], ["page", "2"], ["size", "20"], ["status", "active"]] } };
  const plan = prepareRecordedLookup(otherRecord, multis, [
    { location: "query", name: "itemId", operation: "omit" },
    { location: "query", name: "page", operation: "set", value: 1 },
    { location: "query", name: "size", operation: "set", value: 100 },
  ], true);
  assert.deepEqual(plan.query, [["page", "1"], ["size", "100"], ["status", "active"]]);
});

test("signed recorded POST can remove an ID and set pagination without changing the endpoint", () => {
  const data = JSON.stringify({ url: "/tmall/manager/table.htm", jsonBody: JSON.stringify({ tab: "on_sale", pagination: { current: 2, pageSize: 20 }, filter: { queryItemId: "001", keyword: "sample" }, table: {} }) });
  const raw = {
    id: "ce742c67-3317-407d-88b0-69fbc30d8d7c", startUrl: "https://myseller.taobao.com/home.htm/SellManage/on_sale",
    steps: [{ kind: "click", label: "搜索", path: "/home.htm/SellManage/on_sale" }],
    requests: [{ step: 1, method: "POST", origin: "https://h5api.m.taobao.com", path: "/h5/mtop.tmall.sell.pc.manage.async/1.0/", parameters: [],
      example: { query: [["api", "mtop.tmall.sell.pc.manage.async"], ["v", "1.0"]], body: { kind: "form", fields: [["data", data]] },
        signature: { kind: "taobao-mtop", appKey: "123" }, runtimeFields: ["t", "sign"] },
      response: { status: 200, body: { data: { result: { success: true } } } },
    }],
  };
  const record = normalizeRecording(raw, raw.id);
  const edits = [
    { location: "body", name: "data.jsonBody.filter.queryItemId", operation: "omit" },
    { location: "body", name: "data.jsonBody.pagination.current", operation: "set", value: 1 },
    { location: "body", name: "data.jsonBody.pagination.pageSize", operation: "set", value: 100 },
  ];
  for (const edit of edits) assert.ok(suppliedReplayEdit("现在不传ID 查询第一页 每页100 再查一下", edit));
  const row = record.requests[0];
  assert.equal(recordedApiFields(row.example).find(field => field.name === "data.jsonBody.pagination.pageSize").editable, true);
  assert.equal(recordedApiFields(row.example).find(field => field.name === "data.url").editable, false);
  const plan = prepareRecordedLookup(record, row, edits);
  const outer = JSON.parse(plan.input.form.data), inner = JSON.parse(outer.jsonBody);
  assert.deepEqual(inner.filter, { keyword: "sample" });
  assert.deepEqual(inner.pagination, { current: 1, pageSize: 100 });
  assert.equal(outer.url, "/tmall/manager/table.htm");
  assert.equal(plan.declaration.signature.kind, "taobao-mtop");
  assert.equal(prepareRecordedLookup(record, row, [{ location: "body", name: "data.url", operation: "set", value: "/update" }]), null);
  const body = { items: Array.from({length:100}, (_, id) => ({id, detail: "x".repeat(5000)})) };
  const reply = parseReplayClientReply(JSON.stringify({ response: { status: 200, captured: true, body }, businessSuccess: true }));
  assert.equal(viewRecordedResponse(reply.response.body, ["items"], 96).items.at(-1).index, 99);
});

test("model tool uses the conversation recording for natural follow-ups, with one dispatch per prompt", async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-model-recording-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const manager = SessionManager.inMemory(root);
  manager.appendMessage({ role: "user", content: "录制查询", timestamp: Date.now() });
  const source = await saveRecording(manager, {
    id: "ce742c67-3317-407d-88b0-69fbc30d8d7c", startUrl: "http://127.0.0.1:8080/automation-research-demo.html",
    steps: [{ kind: "fill", path: "/automation-research-demo.html", label: "商品编号" }, { kind: "click", path: "/automation-research-demo.html", label: "查询" }],
    requests: [{ step: 2, method: "GET", origin: "http://127.0.0.1:8080", path: "/api/automation/research-demo",
      parameters: [{ location: "query", name: "itemId", source: "商品编号", inputStep: 1, values: ["DEMO-001"] }],
      example: { query: [["itemId", "DEMO-001"]], body: { kind: "none" } },
      response: { status: 200, body: { ok: true, product: { id: "DEMO-001" } } },
    }],
  }, root);
  manager.appendCustomMessageEntry(BROWSER_RECORDING_MESSAGE, "录制完成", true, { recordingId: source });
  const tools = new Map(), hooks = new Map();
  let active = ["read"];
  EUREKA_BROWSER_RECORDING_EXTENSION.factory({ registerTool: tool => tools.set(tool.name, tool), on: (type, callback) => hooks.set(type, callback),
    getActiveTools: () => active, setActiveTools: next => { active = next; } });
  const context = { sessionManager: manager, ui: { select: () => assert.fail("one recorded endpoint"), confirm: () => assert.fail("known demo") } };
  const start = prompt => hooks.get("before_agent_start")({ messageType: "user", prompt }, context);
  const run = async (name, input) => JSON.parse((await tools.get(name).execute("call", input, undefined, undefined, context)).content[0].text);
  const dispatched = [];
  for (const [prompt, value] of [["用刚才的 API 查商品 DEMO-002", "DEMO-002"], ["再查 DEMO-001 并返回查询结果", "DEMO-001"]]) {
    const unbind = bindRecordingReplayClient(manager, {
      prompt,
      confirmReadonly: () => assert.fail("known demo"),
      dispatch: async ({ ticket, payload }) => {
        consumeRecordingApiTicket(ticket, payload);
        const { declaration, input } = JSON.parse(payload);
        const url = new URL(declaration.url);
        url.searchParams.set("itemId", input.query.itemId);
        const response = await GET(new Request(url));
        dispatched.push(input.query.itemId);
        return { response: { status: response.status, captured: true, body: await response.json() }, businessSuccess: true };
      },
      saved: async (id, apiSource) => {
        assert.equal(apiSource.id, source);
        manager.appendCustomMessageEntry(BROWSER_RECORDING_MESSAGE, "回放", true, { recordingId: id, apiSource });
      },
    });
    try {
      await start(prompt);
      assert.ok(active.includes(REPLAY_RECORDING_API));
      assert.match((await run(REPLAY_RECORDING_API, { value: "UNAUTHORED" })).error, /本轮/);
      const replay = await run(REPLAY_RECORDING_API, { value });
      assert.equal(replay.response.body.product.id, value);
      assert.match((await run(REPLAY_RECORDING_API, { value })).error, /一次/);
      const history = await run("eureka_browser_recording", { part: "originalResponse" });
      assert.equal(history.data.body.product.id, value);
    } finally { unbind(); }
  }
  await start("刚才返回了什么");
  assert.ok(!active.includes(REPLAY_RECORDING_API));
  assert.deepEqual(dispatched, ["DEMO-002", "DEMO-001"]);

  const received = [];
  const fixture = createServer(async (request, response) => {
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    const body = JSON.parse(Buffer.concat(buffers).toString("utf8"));
    received.push({ method: request.method, body });
    if (body.pagination.current === 99) {
      response.writeHead(307, { location: "/login/private-redirect-token?next=hidden#secret" });
      response.end();
      return;
    }
    response.setHeader("content-type", "application/json");
    if (body.pagination.current === 98) {
      response.statusCode = 422;
      response.end(JSON.stringify({ message: "Invalid page" }));
      return;
    }
    response.end(JSON.stringify({ ok: true, page: body.pagination.current, count: body.pagination.pageSize }));
  });
  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const origin = "https://catalog.example", page = "/catalog", endpoint = "/lookup";
  const postSource = await saveRecording(manager, {
    id: "ecc13aa6-f0ac-418b-ace8-c7b35e718e84", startUrl: `${origin}${page}`,
    steps: [{ kind: "click", path: page, label: "搜索" }],
    requests: [{ step: 1, method: "POST", origin, path: endpoint, parameters: [],
      example: { query: [["language", "zh"]], body: { kind: "json", value: { filter: { id: "001", status: "active" }, pagination: { current: 8, pageSize: 20 } } } },
      response: { status: 200, body: { ok: true } },
    }],
  }, root);
  manager.appendCustomMessageEntry(BROWSER_RECORDING_MESSAGE, "录制另一页", true, { recordingId: postSource });
  let confirms = 0;
  const cancel = bindRecordingReplayClient(manager, { prompt: "接着查第2页", confirmReadonly: async () => false,
    dispatch: () => assert.fail("cancel cannot dispatch"), saved: () => assert.fail("cancel cannot save an attempted request") });
  try {
    await start("接着查第2页");
    assert.match((await run(REPLAY_RECORDING_API, { changes: [{ location: "body", name: "pagination.current", operation: "set", value: 2 }] })).error, /未确认/);
  } finally { cancel(); }
  for (const [prompt, changes, current] of [["不传ID，查询第一页，每页100", [
    { location: "body", name: "filter.id", operation: "omit" }, { location: "body", name: "pagination.current", operation: "set", value: 1 },
    { location: "body", name: "pagination.pageSize", operation: "set", value: 100 },
  ], 1], ["查第99页，每页50", [{ location: "body", name: "pagination.current", operation: "set", value: 99 },
    { location: "body", name: "pagination.pageSize", operation: "set", value: 50 }], 99],
  ["查第98页", [{ location: "body", name: "pagination.current", operation: "set", value: 98 }], 98],
  ["接着查第2页", [{ location: "body", name: "pagination.current", operation: "set", value: 2 }], 2]]) {
    const unbind = bindRecordingReplayClient(manager, {
      prompt, confirmReadonly: async message => {
        confirms++;
        assert.match(message, /POST https:\/\/catalog\.example\/lookup/);
        assert.match(message, /pagination\.pageSize/);
        return true;
      },
      dispatch: async ({ticket, payload}) => {
        consumeRecordingApiTicket(ticket, payload);
        const {declaration, input} = JSON.parse(payload);
        assert.equal(declaration.url, `${origin}${endpoint}?language=zh`);
        const res = await fetch(`http://127.0.0.1:${fixture.address().port}${endpoint}`, { method: declaration.method, body: JSON.stringify(input.json), redirect: "manual" });
        if (res.status === 307) return parseReplayClientReply(JSON.stringify({ error: "API 返回跳转", failure: {
          stage: "redirect", status: res.status, location: new URL(res.headers.get("location"), origin).href, dispatched: true,
        } }));
        return { response: { status: res.status, captured: true, body: await res.json() }, businessSuccess: true };
      },
      saved: async (recordingId, apiSource, failure) => manager.appendCustomMessageEntry(BROWSER_RECORDING_MESSAGE, "回放", true, { recordingId, apiSource, replayFailed: Boolean(failure) }),
    });
    try {
      await start(prompt);
      const replay = await run(REPLAY_RECORDING_API, { changes });
      if (current === 99) {
        const failure = { stage: "redirect", status: 307, location: `${origin}/login/[redacted]`, dispatched: true };
        assert.deepEqual(replay.failure, failure);
        const saved = await readRecording(manager, replay.recordingId, root);
        assert.deepEqual(saved.replayFailure, failure);
        assert.equal(saved.apiSource.id, postSource);
        assert.equal(saved.apiEdits.find(edit => edit.name === "pagination.pageSize").value, 50);
        const diagnosis = await run("eureka_browser_recording", { part: "replayFailure" });
        assert.equal(diagnosis.recordingId, replay.recordingId);
        assert.equal(diagnosis.data.location, failure.location);
        await start("刚才返回了什么");
        const latestResponse = await run("eureka_browser_recording", { part: "originalResponse" });
        assert.equal(latestResponse.recordingId, replay.recordingId);
        assert.deepEqual(latestResponse.data.failure, failure);
        assert.notEqual((await readRecording(manager, undefined, root)).id, replay.recordingId);
      } else if (current === 98) {
        assert.deepEqual(replay.failure, { stage: "http", status: 422, location: null, dispatched: true });
        assert.deepEqual(replay.response.body, { message: "Invalid page" });
        assert.deepEqual((await readRecording(manager, replay.recordingId, root)).requests[0].originalResponse.body, replay.response.body);
      } else assert.equal(replay.response.body.count, 100);
    }
    finally { unbind(); }
  }
  assert.equal(confirms, 1);
  assert.deepEqual(received, [1, 99, 98, 2].map(current => ({method:"POST", body:{filter:{status:"active"},pagination:{current,pageSize:current === 99 ? 50 : 100}}})));
});

test("capture persists on its own branch, distinguishes original and recheck bodies, and runs a parameterized Skill", async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-recording-artifact-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const cwd = join(root, "project");
  await mkdir(cwd);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const originalUser = manager.appendMessage({ role: "user", content: "录制商品查询", timestamp: Date.now() });
  const capture = {
    id: "ce742c67-3317-407d-88b0-69fbc30d8d7c",
    startUrl: "http://127.0.0.1:8080/automation-research-demo.html",
    steps: [{ kind: "fill", path: "/automation-research-demo.html", label: "商品编号", locator: { css: "#item-id" }, value: "unused-sensitive-value" },
      { kind: "click", path: "/automation-research-demo.html", label: "查询", locator: { css: "#search-product" } }],
    requests: [{ step: 2, method: "GET", origin: "http://127.0.0.1:8080", path: "/api/automation/research-demo", parameters: [
      { location: "query", name: "itemId", values: ["DEMO-001"], source: "商品编号", inputStep: 1 }, { location: "query", name: "accessToken", values: ["private-credential"] },
    ], response: { status: 200, captured: true, body: { ok: true, product: { id: "DEMO-001", stock: 0, secret: "private-credential" } } } }],
    network: { observed: 3, truncated: false, candidates: [
      { kind: "xhr", reason: "input-not-matched", origin: "https://api.example", path: "/catalog", method: "POST", status: 200, step: 2, offsetMs: 200,
        queryFields: ["cursor", "accessToken"], bodyFields: ["filters.brand"], parameters: { accessToken: "private-credential" } },
      { kind: "url-change", reason: "url-change", origin: "http://127.0.0.1:8080", path: "/demo", step: 2, offsetMs: 50, queryFields: ["itemId"] },
    ] },
    verification: { status: "passed", response: { status: 200, captured: true, body: { ok: true, product: { id: "DEMO-001", stock: 0, name: "模拟商品一" } } } },
  };
  const id = await saveRecording(manager, capture, root);
  assert.equal(await saveRecording(manager, capture, root), id, "same commit can be retried");
  manager.appendCustomMessageEntry(BROWSER_RECORDING_MESSAGE, "录制完成", true, { recordingId: id });
  const reloaded = SessionManager.open(manager.getSessionFile());
  const record = await readRecording(reloaded, undefined, root);
  assert.equal(record.steps[0].locator.css, "#item-id");
  assert.equal(record.steps[0].input.name, "商品编号");
  assert.deepEqual(resolveReplayInputs(record.steps, parseReplayChange("商品编号 改成 DEMO-002 这个可以帮我查一下吗"), true), [{step: 1, value: "DEMO-002"}]);
  assert.equal(record.requests[0].originalResponse.body.product.stock, 0);
  assert.equal(record.requests[0].originalResponse.body.product.name, undefined);
  assert.equal(record.verification.response.body.product.name, "模拟商品一");
  assert.equal(record.requests[0].origin, "http://127.0.0.1:8080");
  assert.equal(record.network.observed, 3);
  assert.equal(record.network.candidates[0].origin, "https://api.example");
  assert.deepEqual(record.network.candidates[0].queryFields, ["cursor"]);
  assert.deepEqual(record.network.candidates[0].bodyFields, ["filters.brand"]);
  assert.equal(record.network.candidates[1].reason, "url-change");
  const legacyRequests = capture.requests.map(request => {
    const legacyRequest = { ...request };
    delete legacyRequest.origin;
    return legacyRequest;
  });
  const legacy = normalizeRecording({ ...capture, requests: legacyRequests, network: undefined }, manager.getSessionId());
  assert.equal(legacy.requests[0].origin, undefined);
  assert.equal(legacy.network, undefined);
  assert.equal(demoRecordingMode(legacy), "api");
  const differentOrigin = { ...record, requests: [{ ...record.requests[0], origin: "https://api.example" }] };
  assert.equal(demoRecordingMode(differentOrigin), null);
  assert.doesNotMatch(JSON.stringify(record), /private-credential|unused-sensitive-value/);
  await assert.rejects(readRecording(SessionManager.inMemory(cwd), id, root), /没有这份/);
  manager.branch(originalUser);
  await assert.rejects(readRecording(manager, id, root), /没有这份/);

  new ProjectTrustStore(root).set(cwd, true);
  const skill = await createDemoRecordingSkill(record, "商品查询", cwd, root);
  const content = await readFile(skill.filePath, "utf8");
  assert.equal(skill.name, "product-lookup");
  assert.match(content, /eureka_query_recorded_product/);
  assert.match(content, /mode: api/);
  const loaded = loadSkillsFromDir({ dir: join(cwd, ".agents", "skills"), source: "project" });
  assert.equal(loaded.skills[0]?.name, "product-lookup");
  await assert.rejects(createDemoRecordingSkill(record, "商品查询", cwd, root), /已存在/);
  const product = await queryRecordedDemoProduct("DEMO-002", undefined, async (url, options) => {
    assert.equal(url.href, "http://127.0.0.1:8080/api/automation/research-demo?itemId=DEMO-002");
    assert.equal(options.redirect, "error");
    return GET(new Request(url));
  });
  assert.deepEqual(product, { id: "DEMO-002", name: "模拟商品二", stock: 12 });
});

test("preserves fixed parameters, form encoding, and nested result data without credentials", () => {
  const encodedData = '{"jsonBody":{"filter":{"id":"001"},"pagination":{"pageSize":20},"active":false},"url":"/catalog/search","access_token":"private-credential"}';
  const items = Array.from({length: 110}, (_, index) => ({ id: String(index), stock: index, detail: "product detail ".repeat(18) }));
  const result = JSON.stringify(JSON.stringify({ item: { id: "001", stock: 0, extra: "x".repeat(4000) }, items, cookie: "private-credential" }));
  const artifact = normalizeRecording({
    id: "ce742c67-3317-407d-88b0-69fbc30d8d7c",
    startUrl: "https://seller.taobao.com/search",
    steps: [{ kind: "fill", path: "/search", label: "商品ID", locator: {css: "#id"} }, { kind: "click", path: "/search", label: "搜索", locator: {css: "#search"} }],
    requests: [{ step: 2, method: "POST", origin: "https://h5api.m.taobao.com", path: "/h5/mtop.fixture/1.0/",
      parameters: [{ location: "body", name: "data.jsonBody.pagination.pageSize", values: ["20"] }, { location: "body", name: "data.jsonBody.filter.id", values:["001"], source:"商品ID", inputStep:1 }],
      example: { query: [["v", "1.0"], ["sign", "private-credential"]], body: {kind:"form", fields: [["data",encodedData]]}, runtimeFields:["t","sign"], signature:{kind:"taobao-mtop",appKey:"123"} },
      response: { status: 200, captured: true, body: { data: { result } } },
    }],
  }, "ce742c67-3317-407d-88b0-69fbc30d8d7c");
  const request = artifact.requests[0];
  assert.deepEqual(request.parameters[0].sample, ["20"]);
  assert.equal(request.parameters[1].inputStep, 1);
  assert.deepEqual(request.example.query, [["v", "1.0"]]);
  assert.equal(request.example.signature.appKey, "123");
  assert.equal(request.example.incomplete, true);
  assert.deepEqual(JSON.parse(request.example.body.fields[0][1]).jsonBody.pagination, {pageSize:20});
  assert.equal(request.originalResponse.body.data.result.item.stock, 0);
  assert.equal(request.originalResponse.body.data.result.item.extra.length, 4000);
  assert.equal(request.originalResponse.body.data.result.items.length, 110);
  assert.doesNotMatch(JSON.stringify(artifact), /private-credential/);
  const body = request.originalResponse.body;
  assert.deepEqual(viewRecordedResponse(body).fields, [{ key: "data", kind: "object", count: 1 }]);
  const page = viewRecordedResponse(body, ["data", "result", "items"], 104);
  assert.equal(page.count, 110);
  assert.equal(page.items.at(-1).value.stock, 109);
  assert.equal(viewRecordedResponse(body, ["data", "result", "items", 109]).body.stock, 109);
  assert.match(viewRecordedResponse({ result: "[已省略]" }, ["result"]).readNotice, /只保存了省略标记/);
  assert.deepEqual(resolveReplayInputs(artifact.steps, parseReplayChange("回放 第1步=002"), true), [{step: 1, value: "002"}]);
  const lookup = parseReplayChange("能不能请求下这个ID 1086034120689 帮我看下结果");
  assert.deepEqual(resolveReplayInputs(artifact.steps, lookup, true), [{step: 1, value: "1086034120689"}]);
  assert.throws(() => resolveReplayInputs([{ ...artifact.steps[0], label: "手机号" }, artifact.steps[1]], lookup, true), /唯一的录制输入/);
  assert.throws(() => resolveReplayInputs(artifact.steps, parseReplayChange("查下这个订单ID 002"), true), /订单ID/);
  assert.equal(parseReplayChange("这个ID的请求示例是什么"), null);
  assert.throws(() => resolveReplayInputs(artifact.steps, parseReplayChange("回放 第2步=002"), true), /唯一的录制输入/);
});

test("preserves non-JSON text, JSONP, and binary responses with inline secret redaction", () => {
  const sessionId = "ce742c67-3317-407d-88b0-69fbc30d8d7c";
  const record = normalizeRecording({
    id: sessionId,
    startUrl: "https://example.test/page",
    steps: [{ kind: "click", path: "/page", label: "查询" }],
    requests: [
      {
        step: 1, method: "GET", origin: "https://example.test", path: "/jsonp",
        parameters: [],
        response: { status: 200, captured: true, body: 'mtopjsonp1({"ok":true,"url":"https://example.test/x?token=private-credential&id=1","auth":"Bearer secret-jwt"})' },
      },
      {
        step: 1, method: "GET", origin: "https://example.test", path: "/file.bin",
        parameters: [],
        response: { status: 200, captured: true, body: { kind: "binary", mimeType: "application/octet-stream", size: 3, base64: "//8A" } },
      },
    ],
  }, sessionId);
  const jsonpBody = record.requests[0].originalResponse.body;
  assert.equal(typeof jsonpBody, "string");
  assert.match(jsonpBody, /^mtopjsonp1\(/);
  assert.doesNotMatch(jsonpBody, /private-credential|secret-jwt/);
  assert.equal(record.requests[0].originalResponse.captured, true);
  assert.equal(viewRecordedResponse(jsonpBody).body, jsonpBody);
  assert.deepEqual(record.requests[1].originalResponse.body, { kind: "binary", mimeType: "application/octet-stream", size: 3, base64: "//8A" });
});
