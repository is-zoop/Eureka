import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { SessionManager } from "@earendil-works/pi-coding-agent";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") },
});

const {
  OPEN_BROWSER_TOOL,
  READ_BROWSER_TOOL,
  GET_BROWSER_COOKIES_TOOL,
  LOGIN_BROWSER_TOOL,
  chatBrowserId,
  normalizeOpenBrowserUrl,
  createBrowserOpenExtension,
} = await jiti.import("../../server/agent/browser-open-extension.ts");
const { bindRecordingReplayClient, parseBrowserCookiesTaskReply, parseBrowserLoginTaskReply } = await jiti.import("../../features/browser-recording/server/recording-replay-client.ts");
const { createArchiveDraft, markArchiveStarted } = await jiti.import("../../features/browser-recording/server/recording-archive-store.ts");

function setupExtension(dependencies = {}) {
  const tools = new Map();
  const hooks = new Map();
  let active = ["read", "write"];
  const ext = createBrowserOpenExtension(dependencies);
  ext.factory({
    registerTool: (tool) => tools.set(tool.name, tool),
    on: (type, callback) => hooks.set(type, callback),
    getActiveTools: () => active,
    setActiveTools: (next) => { active = next; },
  });
  return {
    tools,
    hooks,
    getActive: () => active,
    setActive: (next) => { active = next; },
  };
}

for (const subagentMode of [false, true]) {
  test(`visual tool scopes screenshots and single-use actions in ${subagentMode ? "subagent" : "chat"}`, async t => {
    const manager = SessionManager.inMemory();
    const ctx = { sessionManager: manager };
    const harness = setupExtension({ subagentMode, isRemote: () => false, getHazeBrowserOwner: () => null });
    if (subagentMode) harness.setActive(["eureka_subagent_knowledge"]);
    const calls = [];
    t.after(bindRecordingReplayClient(manager, {
      prompt: "找蓝色方块",
      visualBrowser: async (id,args) => {
        assert.equal(id,chatBrowserId(manager.getSessionId()));
        calls.push(args);
        return args.action === "screenshot" ? {id:"private",title:"test",url:"https://example.test/?secret=1",
          capturedAt:1,text:"",viewport:{width:500,height:300,scrollX:0,scrollY:0},elements:[],limitations:[],
          image:{mimeType:"image/jpeg",data:"/9j/2Q=="}} : {dispatched:true};
      },
    }));
    await harness.hooks.get("before_agent_start")({messageType:"user",prompt:"找蓝色方块"},ctx);
    assert.ok(harness.getActive().includes("eureka_browser_visual"));
    const run = input => harness.tools.get("eureka_browser_visual").execute("visual",input,undefined,undefined,ctx);
    const shot = await run({action:"screenshot"});
    assert.equal(shot.content[1].type,"image");
    assert.doesNotMatch(shot.content[0].text,/private|secret|base64/);
    const click = {action:"click",x:35,y:56,snapshot:JSON.parse(shot.content[0].text).snapshot};
    await run(click);
    assert.deepEqual(calls[1],{...click,snapshot:"private"});
    await assert.rejects(run(click),/快照/);
    assert.equal(calls.length,2);
    if (!subagentMode) {
      harness.setActive(["read"]);
      await harness.hooks.get("before_agent_start")({messageType:"user",prompt:"继续"},ctx);
      await assert.rejects(run(click),/权限/);
    }
  });
  test(`webpage read accepts the desktop receipt and returns content in ${subagentMode ? "subagent" : "chat"}`, async t => {
    const { AgentSessionWrapper } = await jiti.import("../../server/agent/rpc-manager.ts");
    const manager = SessionManager.inMemory();
    const clientId = "12345678-1234-1234-1234-123456789abc";
    const events = [];
    const rpc = Object.assign(Object.create(AgentSessionWrapper.prototype), {
      inner: { sessionManager: manager },
      subagentChat: subagentMode ? { id: "test" } : undefined,
      pendingUiRequests: new Map(),
      pendingUiResponses: new Map(),
      emit: event => events.push(event),
    });
    const controller = new AbortController();
    t.after(() => clearTimeout(rpc.idleTimer));
    t.after(() => controller.abort());
    t.after(bindRecordingReplayClient(manager, {
      prompt: "列出商品编号",
      readBrowser: (id, signal) => rpc.requestBrowserRead(clientId, id, signal),
    }));
    const harness = setupExtension({ subagentMode, isRemote: () => false, getHazeBrowserOwner: () => null });
    if (subagentMode) harness.setActive(["eureka_subagent_knowledge"]);
    const ctx = { sessionManager: manager };
    await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "列出商品编号" }, ctx);
    const result = harness.tools.get(READ_BROWSER_TOOL).execute("read", {}, controller.signal, undefined, ctx);
    const [event] = events;
    assert.equal(event.method, "recordingApiReplay");
    assert.equal(event.clientId, clientId);
    assert.deepEqual(event.request, { browserAction: "read", browserId: chatBrowserId(manager.getSessionId()) });
    const response = { type: "extension_ui_response", id: event.id };
    assert.equal(await rpc.send({ ...response, acknowledged: true }), true);
    const value = JSON.stringify({ title: "列表", url: "https://example.test/", text: "商品 A id=12345", limitations: [] });
    await rpc.send({ ...response, value });
    assert.equal(JSON.parse((await result).content[0].text).text, "商品 A id=12345");
    assert.equal(rpc.pendingUiRequests.size, 0);
    assert.equal(await rpc.send({ ...response, acknowledged: true }), false);
  });
}

test("chatBrowserId, normalizeOpenBrowserUrl and cookie reply parsing enforce contracts", () => {
  const uuid = "434d2d74-06a4-4bab-bf64-ebbf460ae32b";
  assert.equal(chatBrowserId(uuid), `automation:browser:${uuid}`);
  assert.ok(chatBrowserId(uuid).length <= 100);

  const longId = "x".repeat(120);
  const hashed = chatBrowserId(longId);
  assert.ok(hashed.startsWith("automation:browser:"));
  assert.ok(hashed.length <= 100);
  assert.equal(hashed, chatBrowserId(longId));

  assert.equal(normalizeOpenBrowserUrl("  https://myseller.taobao.com/home.htm  "), "https://myseller.taobao.com/home.htm");
  assert.equal(normalizeOpenBrowserUrl("http://localhost:3000/app"), "http://localhost:3000/app");
  assert.throws(() => normalizeOpenBrowserUrl("about:blank"), /HTTP\/HTTPS/);
  assert.throws(() => normalizeOpenBrowserUrl("file:///C:/Windows/win.ini"), /HTTP\/HTTPS/);
  assert.throws(() => normalizeOpenBrowserUrl("javascript:alert(1)"), /HTTP\/HTTPS/);
  assert.throws(() => normalizeOpenBrowserUrl("https://user:pass@example.com"), /不含用户名密码/);
  assert.throws(() => normalizeOpenBrowserUrl("not-a-url"), /HTTP\/HTTPS/);

  assert.deepEqual(
    parseBrowserCookiesTaskReply(JSON.stringify({
      ok: true,
      url: "https://fxg.jinritemai.com/",
      cookies: { sessionid: "abc", invalid: 123 },
      cookieHeader: "sessionid=abc",
      count: 1,
    })),
    { ok: true, url: "https://fxg.jinritemai.com/", cookies: { sessionid: "abc" }, cookieHeader: "sessionid=abc", count: 1 },
  );
  assert.deepEqual(parseBrowserCookiesTaskReply(JSON.stringify({ error: "读取失败" })), { error: "读取失败" });
  assert.match(parseBrowserCookiesTaskReply("not-json").error, /无法读取/);

  assert.deepEqual(
    parseBrowserLoginTaskReply(JSON.stringify({
      ok: true,
      status: "filled",
      filled: true,
      filledUsername: true,
      submitted: true,
      navigated: true,
      username: "elle女装旗舰:陶老师",
      domain: "taobao.com",
      url: "https://myseller.taobao.com/home.htm",
      password: "must-never-survive-parsing",
    })),
    {
      ok: true,
      status: "filled",
      loginStatus: "logged_in",
      filled: true,
      filledUsername: true,
      submitted: true,
      navigated: true,
      username: "elle女装旗舰:陶老师",
      domain: "taobao.com",
      url: "https://myseller.taobao.com/home.htm",
    },
  );
  assert.deepEqual(
    parseBrowserLoginTaskReply(JSON.stringify({
      ok: false,
      status: "multiple_accounts",
      domain: "taobao.com",
      usernames: ["a", "b"],
      error: "请指定账号",
    })),
    { ok: false, status: "multiple_accounts", domain: "taobao.com", usernames: ["a", "b"], error: "请指定账号" },
  );
});

test("eureka_open_browser and eureka_get_browser_cookies work via desktop built-in browser without recording", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "eureka-open-browser-")));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const manager = SessionManager.create(root, join(root, "sessions"));
  const openedRequests = [];
  const cookieRequests = [];
  const loginRequests = [];
  let recordingCalled = false;
  let desktopReply = { ok: true };
  let desktopLoginReply = {
    ok: true,
    status: "filled",
    loginStatus: "logged_in",
    filled: true,
    filledUsername: true,
    submitted: true,
    navigated: true,
    username: "elle女装旗舰:陶老师",
    domain: "taobao.com",
    url: "https://myseller.taobao.com/home.htm",
  };
  let desktopCookiesReply = {
    ok: true,
    url: "https://fxg.jinritemai.com/",
    cookies: { sessionid: "s-1", sessionid_ss: "s-2" },
    cookieHeader: "sessionid=s-1; sessionid_ss=s-2",
    count: 2,
  };
  let webFallbackCookies = { url: "https://fxg.jinritemai.com/", cookies: {}, cookieHeader: "", count: 0 };

  const harness = setupExtension({
    getHazeBrowserOwner: () => '["https://haze.example","user-1"]',
    getWebBrowserCookies: async () => webFallbackCookies,
    isRemote: () => false,
  });
  assert.equal(harness.tools.get(OPEN_BROWSER_TOOL).defaultActive, false);
  assert.equal(harness.tools.get(GET_BROWSER_COOKIES_TOOL).defaultActive, false);
  assert.equal(harness.tools.get(LOGIN_BROWSER_TOOL).defaultActive, false);

  const unbind = bindRecordingReplayClient(manager, {
    prompt: "打开浏览器 访问 抖店 并读取 cookie",
    confirmReadonly: async () => false,
    dispatch: async () => ({ error: "unused" }),
    browser: async () => { recordingCalled = true; return { ok: true }; },
    openBrowser: async (req) => { openedRequests.push(req); return desktopReply; },
    readBrowser: async browserId => {
      assert.equal(browserId, chatBrowserId(manager.getSessionId()));
      return { ok: true, text: "商品 A id=12345", url: "https://example.test/", title: "列表", limitations: [] };
    },
    getBrowserCookies: async (req) => { cookieRequests.push(req); return desktopCookiesReply; },
    fillBrowserLogin: async (req) => { loginRequests.push(req); return desktopLoginReply; },
    saved: async () => {},
  });

  try {
    const ctx = { cwd: root, sessionManager: manager };
    await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "打开浏览器 访问 千牛登录页面" }, ctx);
    assert.ok(harness.getActive().includes(OPEN_BROWSER_TOOL));
    assert.ok(harness.getActive().includes(GET_BROWSER_COOKIES_TOOL));
    assert.ok(harness.getActive().includes(LOGIN_BROWSER_TOOL));

    await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "按价格排序" }, ctx);
    assert.ok(harness.getActive().includes(READ_BROWSER_TOOL));
    const page = await harness.tools.get(READ_BROWSER_TOOL).execute("read-current", {}, undefined, undefined, ctx);
    assert.equal(JSON.parse(page.content[0].text).text, "商品 A id=12345");
    assert.equal(recordingCalled, false);
    assert.equal(openedRequests.length, 0);

    // Saved-account autofill login (no password ever crosses to tool output)
    const loginTool = harness.tools.get(LOGIN_BROWSER_TOOL);
    const loginRes = await loginTool.execute("call-login-1", {
      url: "https://loginmyseller.taobao.com/?sub=true",
      username: "elle女装旗舰:陶老师",
    }, undefined, undefined, ctx);
    assert.equal(loginRes.isError, undefined);
    const loginPayload = JSON.parse(loginRes.content[0].text);
    assert.equal(loginPayload.status, "logged_in");
    assert.equal(loginPayload.loginStatus, "logged_in");
    assert.equal(loginPayload.nextAction, "read_cookies");
    assert.equal(loginPayload.username, "elle女装旗舰:陶老师");
    assert.equal(loginPayload.navigated, true);
    assert.equal("password" in loginPayload, false);
    assert.deepEqual(loginRequests, [{
      browserId: chatBrowserId(manager.getSessionId()),
      page: "https://loginmyseller.taobao.com/?sub=true",
      username: "elle女装旗舰:陶老师",
      submit: true,
    }]);

    // When verification is required, same-turn cookie read is blocked until next user turn
    desktopLoginReply = {
      ok: true,
      status: "filled",
      loginStatus: "verification_required",
      filled: true,
      filledUsername: true,
      submitted: true,
      navigated: false,
      username: "elle女装旗舰:陶老师",
      domain: "taobao.com",
      url: "https://loginmyseller.taobao.com/?sub=true",
      verificationHint: "页面出现了滑块或图形验证码",
    };
    const verifyRes = await loginTool.execute("call-login-verify", {
      url: "https://loginmyseller.taobao.com/?sub=true",
      username: "elle女装旗舰:陶老师",
    }, undefined, undefined, ctx);
    assert.equal(verifyRes.isError, undefined);
    const verifyPayload = JSON.parse(verifyRes.content[0].text);
    assert.equal(verifyPayload.loginStatus, "verification_required");
    assert.equal(verifyPayload.nextAction, "attempt_visual_verification");
    assert.match(verifyPayload.message, /eureka_browser_visual/);

    const cookieTool = harness.tools.get(GET_BROWSER_COOKIES_TOOL);
    const blockedCookie = await cookieTool.execute("call-ck-blocked", { url: "https://myseller.taobao.com/" }, undefined, undefined, ctx);
    assert.equal(blockedCookie.isError, true);
    // Reading page contents stays available during verification so the model can inspect the page.
    const blockedRead = await harness.tools.get(READ_BROWSER_TOOL).execute("blocked-read", {}, undefined, undefined, ctx);
    assert.equal(blockedRead.isError, undefined);
    assert.match(blockedRead.content[0].text, /商品 A/);
    assert.equal(cookieRequests.length, 0);

    // On the follow-up turn after user completes verification, cookie read works again
    await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "我已完成验证码，请继续获取 cookies" }, ctx);

    const openTool = harness.tools.get(OPEN_BROWSER_TOOL);
    const response = await openTool.execute("call-1", { url: "https://myseller.taobao.com/home.htm" }, undefined, undefined, ctx);
    assert.equal(response.isError, undefined);
    const payload = JSON.parse(response.content[0].text);
    assert.equal(payload.status, "opened");
    assert.equal(payload.mode, "desktop");
    assert.equal(payload.url, "https://myseller.taobao.com/home.htm");
    assert.equal(recordingCalled, false);
    assert.deepEqual(openedRequests, [{
      browserId: chatBrowserId(manager.getSessionId()),
      page: "https://myseller.taobao.com/home.htm",
    }]);

    // Direct cookie read from desktop WebView2 without confirmation
    const cookieRes = await cookieTool.execute("call-ck-1", { url: "https://fxg.jinritemai.com/" }, undefined, undefined, ctx);
    assert.equal(cookieRes.isError, undefined);
    const cookiePayload = JSON.parse(cookieRes.content[0].text);
    assert.equal(cookiePayload.status, "ok");
    assert.equal(cookiePayload.mode, "desktop");
    assert.equal(cookiePayload.count, 2);
    assert.deepEqual(cookiePayload.cookies, { sessionid: "s-1", sessionid_ss: "s-2" });
    assert.equal(cookiePayload.cookieHeader, "sessionid=s-1; sessionid_ss=s-2");
    assert.deepEqual(cookieRequests, [{
      browserId: chatBrowserId(manager.getSessionId()),
      page: "https://fxg.jinritemai.com/",
    }]);

    // When desktop has 0 cookies, seamlessly falls back to session Playwright cookies if present
    desktopCookiesReply = { ok: true, url: "https://fxg.jinritemai.com/", cookies: {}, cookieHeader: "", count: 0 };
    webFallbackCookies = {
      url: "https://fxg.jinritemai.com/",
      cookies: { sid_tt: "web-session" },
      cookieHeader: "sid_tt=web-session",
      count: 1,
    };
    const fallbackRes = await cookieTool.execute("call-ck-2", { url: "https://fxg.jinritemai.com/" }, undefined, undefined, ctx);
    const fallbackPayload = JSON.parse(fallbackRes.content[0].text);
    assert.equal(fallbackPayload.mode, "web");
    assert.equal(fallbackPayload.count, 1);
    assert.deepEqual(fallbackPayload.cookies, { sid_tt: "web-session" });

    // Propagates desktop failure cleanly
    desktopReply = { error: "内置浏览器未就绪。" };
    const failed = await openTool.execute("call-2", { url: "https://example.com" }, undefined, undefined, ctx);
    assert.equal(failed.isError, true);
    assert.equal(JSON.parse(failed.content[0].text).error, "内置浏览器未就绪。");

    // Rejects invalid URLs without calling desktop
    const countBeforeInvalid = openedRequests.length;
    const invalid = await openTool.execute("call-3", { url: "file:///etc/passwd" }, undefined, undefined, ctx);
    assert.equal(invalid.isError, true);
    assert.equal(openedRequests.length, countBeforeInvalid);

    // Blocks opening while an active recording draft is in progress
    desktopReply = { ok: true };
    const draft = await createArchiveDraft(manager, "https://example.com/record", false);
    await markArchiveStarted(draft);
    const duringRecording = await openTool.execute("call-4", { url: "https://example.com" }, undefined, undefined, ctx);
    assert.equal(duringRecording.isError, true);
    assert.match(JSON.parse(duringRecording.content[0].text).error, /进行中的网页录制/);
  } finally {
    unbind();
  }
});

test("eureka_open_browser and eureka_get_browser_cookies fall back to server built-in browser on web and respect guards", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "eureka-open-browser-web-")));
  t.after(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }); });

  const manager = SessionManager.create(root, join(root, "sessions"));
  const ctx = { cwd: root, sessionManager: manager };

  // Guest web mode (no desktop client, no Haze owner) -> stays inactive
  const guestHarness = setupExtension({ getHazeBrowserOwner: () => null, isRemote: () => false });
  await guestHarness.hooks.get("before_agent_start")({ messageType: "user", prompt: "打开 https://example.com" }, ctx);
  assert.equal(guestHarness.getActive().includes(OPEN_BROWSER_TOOL), false);
  assert.equal(guestHarness.getActive().includes(GET_BROWSER_COOKIES_TOOL), false);

  // Logged-in web mode -> activates and calls server openBrowser / getBrowserCookies
  const webCalls = [];
  const webCookieCalls = [];
  let webError = null;
  const webHarness = setupExtension({
    getHazeBrowserOwner: () => '["https://haze.example","user-1"]',
    isRemote: () => false,
    openWebBrowser: async (owner, sessionId, url, reuseKey) => {
      if (webError) throw webError;
      webCalls.push({ owner, sessionId, url, reuseKey });
      return { tabId: "tab-42" };
    },
    getWebBrowserCookies: async (owner, sessionId, url) => {
      if (webError) throw webError;
      webCookieCalls.push({ owner, sessionId, url });
      return { url, cookies: { sessionid: "web-1" }, cookieHeader: "sessionid=web-1", count: 1 };
    },
  });

  await webHarness.hooks.get("before_agent_start")({ messageType: "user", prompt: "打开千牛登录页" }, ctx);
  assert.ok(webHarness.getActive().includes(OPEN_BROWSER_TOOL));
  assert.ok(webHarness.getActive().includes(GET_BROWSER_COOKIES_TOOL));

  const openTool = webHarness.tools.get(OPEN_BROWSER_TOOL);
  const ok = await openTool.execute("call-web-1", { url: "https://myseller.taobao.com/home.htm" }, undefined, undefined, ctx);
  assert.equal(ok.isError, undefined);
  assert.deepEqual(JSON.parse(ok.content[0].text).tabId, "tab-42");
  assert.deepEqual(webCalls, [{
    owner: '["https://haze.example","user-1"]',
    sessionId: manager.getSessionId(),
    url: "https://myseller.taobao.com/home.htm",
    reuseKey: "https://myseller.taobao.com/home.htm",
  }]);

  const cookieTool = webHarness.tools.get(GET_BROWSER_COOKIES_TOOL);
  const webCk = await cookieTool.execute("call-web-ck", { url: "https://myseller.taobao.com/" }, undefined, undefined, ctx);
  assert.equal(webCk.isError, undefined);
  assert.deepEqual(JSON.parse(webCk.content[0].text).cookies, { sessionid: "web-1" });
  assert.deepEqual(webCookieCalls, [{
    owner: '["https://haze.example","user-1"]',
    sessionId: manager.getSessionId(),
    url: "https://myseller.taobao.com/",
  }]);

  // Playwright raw error is sanitized
  webError = new Error("net::ERR_NAME_NOT_RESOLVED at https://secret.internal/#token=abc");
  const errResult = await openTool.execute("call-web-2", { url: "https://example.com" }, undefined, undefined, ctx);
  assert.equal(errResult.isError, true);
  assert.doesNotMatch(errResult.content[0].text, /token=abc/);

  // Guard: custom-triggered run does not activate
  await webHarness.hooks.get("before_agent_start")({ messageType: "custom", message: {} }, ctx);
  assert.equal(webHarness.getActive().includes(OPEN_BROWSER_TOOL), false);
  assert.equal(webHarness.getActive().includes(GET_BROWSER_COOKIES_TOOL), false);

  // Guard: remote action does not activate
  const remoteHarness = setupExtension({
    getHazeBrowserOwner: () => '["https://haze.example","user-1"]',
    isRemote: () => true,
  });
  await remoteHarness.hooks.get("before_agent_start")({ messageType: "user", prompt: "打开 https://example.com" }, ctx);
  assert.equal(remoteHarness.getActive().includes(OPEN_BROWSER_TOOL), false);
  assert.equal(remoteHarness.getActive().includes(GET_BROWSER_COOKIES_TOOL), false);

  // Guard: disabled tools (none preset) does not activate
  webHarness.setActive([]);
  await webHarness.hooks.get("before_agent_start")({ messageType: "user", prompt: "打开 https://example.com" }, ctx);
  assert.equal(webHarness.getActive().includes(OPEN_BROWSER_TOOL), false);
  assert.equal(webHarness.getActive().includes(GET_BROWSER_COOKIES_TOOL), false);

  // Guard: plan mode does not activate
  webHarness.setActive(["read"]);
  manager.appendCustomEntry("eureka_plan", {
    planModeActive: true,
    phase: "planning",
    revision: 1,
    content: "",
    todos: [],
    annotations: [],
    originalToolNames: ["read", "write"],
  });
  await webHarness.hooks.get("before_agent_start")({ messageType: "user", prompt: "打开 https://example.com" }, ctx);
  assert.equal(webHarness.getActive().includes(OPEN_BROWSER_TOOL), false);
  assert.equal(webHarness.getActive().includes(GET_BROWSER_COOKIES_TOOL), false);
});

test("subagent mode activates built-in browser tools without read and respects subagent command contract", async (t) => {
  const { subagentChatCommand } = await jiti.import("../../features/subagents/server/subagent-chat.ts");
  const root = await realpath(await mkdtemp(join(tmpdir(), "eureka-open-browser-subagent-")));
  t.after(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }); });

  const manager = SessionManager.create(root, join(root, "sessions"));
  const ctx = { cwd: root, sessionManager: manager };
  const harness = setupExtension({ subagentMode: true, getHazeBrowserOwner: () => null, isRemote: () => false });
  harness.setActive(["eureka_subagent_knowledge"]);

  const clientId = "12345678-1234-1234-1234-123456789abc";
  assert.deepEqual(
    subagentChatCommand({ type: "prompt", message: "打开网页", recordingReplayClient: clientId, modelId: "ignored" }),
    { type: "prompt", message: "打开网页", images: undefined, streamingBehavior: undefined, recordingReplayClient: clientId },
  );
  assert.deepEqual(
    subagentChatCommand({ type: "extension_ui_response", id: "req-1", acknowledged: true }),
    { type: "extension_ui_response", id: "req-1", acknowledged: true },
  );
  assert.deepEqual(
    subagentChatCommand({ type: "extension_ui_response", id: "req-1", value: '{"ok":true}' }),
    { type: "extension_ui_response", id: "req-1", value: '{"ok":true}' },
  );

  const unbind = bindRecordingReplayClient(manager, {
    prompt: "在内置浏览器打开 https://bi.paiwo188.com/",
    confirmReadonly: async () => false,
    dispatch: async () => ({ error: "unused" }),
    openBrowser: async () => ({ ok: true }),
    getBrowserCookies: async () => ({ ok: true, url: "https://bi.paiwo188.com/", cookies: {}, cookieHeader: "", count: 0 }),
    fillBrowserLogin: async () => ({
      ok: true,
      status: "filled",
      loginStatus: "logged_in",
      filled: true,
      filledUsername: true,
      submitted: true,
      navigated: true,
      username: "u",
      domain: "paiwo188.com",
      url: "https://bi.paiwo188.com/",
    }),
    saved: async () => {},
  });

  try {
    const startResult = await harness.hooks.get("before_agent_start")(
      { messageType: "user", prompt: "打开 https://bi.paiwo188.com/", systemPrompt: "You are Dumi." },
      ctx,
    );
    assert.ok(harness.getActive().includes(OPEN_BROWSER_TOOL));
    assert.ok(harness.getActive().includes(GET_BROWSER_COOKIES_TOOL));
    assert.ok(harness.getActive().includes(LOGIN_BROWSER_TOOL));
    assert.match(startResult.systemPrompt, /You are Dumi\./);
    assert.match(startResult.systemPrompt, /eureka_open_browser/);

    // Subagent with tool preset "none" (empty active tools) stays disabled
    harness.setActive([]);
    await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "打开 https://bi.paiwo188.com/" }, ctx);
    assert.equal(harness.getActive().includes(OPEN_BROWSER_TOOL), false);
  } finally {
    unbind();
  }
});

test("real pi SDK subagent chat session registers and activates built-in browser, local, image, and clarification tools", async (t) => {
  const { createAgentSessionFromServices } = await import("@earendil-works/pi-coding-agent");
  const { writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
  const { createSubagentCapabilities } = await jiti.import("../../features/subagents/server/subagent-capability-runtime.ts");
  const { createSubagentKnowledgeTool } = await jiti.import("../../features/subagents/server/subagent-knowledge-tool.ts");
  const { installSubagentScheduleChat } = await jiti.import("../../features/subagents/server/subagent-schedule-extension.ts");
  const { createSubagentSessionServices, SUBAGENT_CHAT_ALLOWED_TOOLS, SUBAGENT_SCHEDULE_ALLOWED_TOOLS } = await jiti.import("../../features/subagents/server/subagent-session-services.ts");
  const { SUBAGENT_SCHEDULE_RESULT_TOOL, SUBAGENT_SCHEDULE_TOOL } = await jiti.import("../../features/subagents/shared/subagent-schedule.ts");
  const { SUBAGENT_TOOL_PRESETS, subagentLocalTools } = await jiti.import("../../features/subagents/shared/subagent-capabilities.ts");
  const { subagentChatCommand } = await jiti.import("../../features/subagents/server/subagent-chat.ts");
  const { IMAGE_GENERATION_TOOL } = await jiti.import("../../server/agent/image-generation-extension.ts");
  const { PLAN_MODE_QUESTION_TOOL } = await jiti.import("../../features/chat/shared/plan-mode.ts");
  const { ClarificationRuntime } = await jiti.import("../../server/agent/clarification-runtime.ts");
  const { readCommandEnvironment } = await jiti.import("../../server/agent/command-environment-store.ts");

  assert.deepEqual(subagentLocalTools(SUBAGENT_TOOL_PRESETS.none, "powershell"), []);
  assert.deepEqual(subagentLocalTools(SUBAGENT_TOOL_PRESETS["read-only"], "powershell"), ["read", "grep", "find", "ls"]);
  assert.deepEqual(subagentLocalTools(SUBAGENT_TOOL_PRESETS.default, "powershell"), ["read", "powershell", "edit", "write"]);
  assert.deepEqual(subagentLocalTools(SUBAGENT_TOOL_PRESETS.default, "bash"), ["read", "bash", "edit", "write"]);
  assert.deepEqual(subagentLocalTools(SUBAGENT_TOOL_PRESETS.full, "powershell"), ["powershell", "read", "edit", "write", "grep", "find", "ls"]);

  const clientId = "12345678-1234-1234-1234-123456789abc";
  assert.deepEqual(
    subagentChatCommand({ type: "prompt", message: "整理文件", clarificationEnabled: true, recordingReplayClient: clientId }),
    { type: "prompt", message: "整理文件", images: undefined, streamingBehavior: undefined, clarificationEnabled: true, recordingReplayClient: clientId },
  );
  assert.deepEqual(
    subagentChatCommand({ type: "answer_clarification", groupId: "g-1", responses: [{ questionId: "q-1", optionIds: ["a"] }], recordingReplayClient: clientId }),
    { type: "answer_clarification", groupId: "g-1", responses: [{ questionId: "q-1", optionIds: ["a"] }], recordingReplayClient: clientId },
  );
  assert.deepEqual(
    subagentChatCommand({ type: "cancel_clarification", groupId: "g-1" }),
    { type: "cancel_clarification", groupId: "g-1" },
  );

  const root = await realpath(await mkdtemp(join(tmpdir(), "eureka-subagent-sdk-browser-")));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const expectedShell = await readCommandEnvironment();
  const bot = writeSubagent(root, {
    name: "Dumi",
    description: "Partner",
    systemPrompt: "You are Dumi.",
    model: null,
    skills: [],
    toolPermissions: { ...SUBAGENT_TOOL_PRESETS.default },
  });
  const capabilities = createSubagentCapabilities(
    root,
    bot.id,
    undefined,
    [SUBAGENT_SCHEDULE_TOOL, SUBAGENT_SCHEDULE_RESULT_TOOL],
    { includeLocalTools: true },
  );
  const services = await createSubagentSessionServices(root, root, bot, capabilities, installSubagentScheduleChat(root, bot.id));
  const sessionManager = SessionManager.create(root, join(root, "sessions"));
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager,
    tools: [...SUBAGENT_CHAT_ALLOWED_TOOLS],
    customTools: [createSubagentKnowledgeTool(root, bot.id), ...capabilities.tools],
  });
  t.after(() => session.dispose());

  // All built-in browser, local, image, and clarification tools must survive the SDK allow-list
  const registered = session.getAllTools().map((tool) => tool.name);
  for (const name of [OPEN_BROWSER_TOOL, READ_BROWSER_TOOL, GET_BROWSER_COOKIES_TOOL, LOGIN_BROWSER_TOOL, IMAGE_GENERATION_TOOL, PLAN_MODE_QUESTION_TOOL, "read", "write", "edit", expectedShell]) {
    assert.ok(registered.includes(name), `missing ${name} in ${registered.join(",")}`);
  }

  const clarification = new ClarificationRuntime(sessionManager, () => {});
  t.after(() => clarification.dispose());
  clarification.task = { id: "task-1", plugins: [], clarificationEnabled: true };

  const unbind = bindRecordingReplayClient(sessionManager, {
    readBrowser: async () => ({ error: "no page" }),
    prompt: "在内置浏览器打开 https://bi.paiwo188.com/",
    confirmReadonly: async () => false,
    dispatch: async () => ({ error: "unused" }),
    openBrowser: async () => ({ ok: true }),
    getBrowserCookies: async () => ({ ok: true, url: "https://bi.paiwo188.com/", cookies: {}, cookieHeader: "", count: 0 }),
    fillBrowserLogin: async () => ({
      ok: true,
      status: "filled",
      loginStatus: "logged_in",
      filled: true,
      filledUsername: true,
      submitted: true,
      navigated: true,
      username: "u",
      domain: "paiwo188.com",
      url: "https://bi.paiwo188.com/",
    }),
    saved: async () => {},
  });

  try {
    const startResult = await session._extensionRunner.emitBeforeAgentStart(
      { messageType: "user", prompt: "帮我画一张商品活动海报" },
      session._baseSystemPromptOptions,
    );
    const active = session.getActiveToolNames();
    for (const name of [OPEN_BROWSER_TOOL, READ_BROWSER_TOOL, GET_BROWSER_COOKIES_TOOL, LOGIN_BROWSER_TOOL, IMAGE_GENERATION_TOOL, PLAN_MODE_QUESTION_TOOL, "read", "write", "edit", expectedShell]) {
      assert.ok(active.includes(name), `active tools missing ${name}: ${active.join(",")}`);
    }
    assert.match(startResult.systemPromptOptions.forceSystemPrompt ?? "", /eureka_open_browser/);
    assert.match(startResult.systemPromptOptions.forceSystemPrompt ?? "", /eureka_read_webpage/);
    assert.equal(clarification.allowed, true);
  } finally {
    unbind();
  }

  // Scheduled run gets the same local file & terminal permissions without foreground-only browser/image/clarification tools
  const scheduleCapabilities = createSubagentCapabilities(root, bot.id, { assertCurrent: () => {} }, [], { includeLocalTools: true });
  const scheduleServices = await createSubagentSessionServices(root, root, bot, scheduleCapabilities);
  const { session: scheduleSession } = await createAgentSessionFromServices({
    services: scheduleServices,
    sessionManager: SessionManager.inMemory(root),
    tools: [...SUBAGENT_SCHEDULE_ALLOWED_TOOLS],
    customTools: [createSubagentKnowledgeTool(root, bot.id), ...scheduleCapabilities.tools],
  });
  t.after(() => scheduleSession.dispose());
  await scheduleSession._extensionRunner.emitBeforeAgentStart(
    { messageType: "user", prompt: "读取本地数据并写入报表" },
    scheduleSession._baseSystemPromptOptions,
  );
  const scheduleActive = scheduleSession.getActiveToolNames();
  for (const name of ["read", "write", "edit", expectedShell]) {
    assert.ok(scheduleActive.includes(name), `schedule active tools missing ${name}: ${scheduleActive.join(",")}`);
  }
  for (const forbidden of [OPEN_BROWSER_TOOL, IMAGE_GENERATION_TOOL, PLAN_MODE_QUESTION_TOOL]) {
    assert.equal(scheduleActive.includes(forbidden), false, `schedule should not activate ${forbidden}`);
  }
});

test("visual verification is allowed during login verification and clears the block after passing", async t => {
  const manager = SessionManager.inMemory();
  const ctx = { sessionManager: manager };
  const harness = setupExtension({ isRemote: () => false, getHazeBrowserOwner: () => null });
  const visualCalls = [];
  const cookieRequests = [];
  let visualReply = {
    id: "view:1:stamp", capturedAt: 1, title: "登录", url: "https://loginmyseller.taobao.com/?sub=true",
    text: "向右滑动验证", elements: [], limitations: [],
    viewport: { width: 500, height: 300, scrollX: 0, scrollY: 0 },
    challenge: { present: true, kind: "slider", signals: "private" },
    image: { mimeType: "image/jpeg", data: "/9j/2Q==" },
  };
  const unbind = bindRecordingReplayClient(manager, {
    prompt: "用已保存账号登录淘宝",
    confirmReadonly: async () => false,
    dispatch: async () => ({ error: "unused" }),
    openBrowser: async () => ({ ok: true }),
    readBrowser: async () => ({ ok: true, text: "", url: "https://loginmyseller.taobao.com/", title: "登录", limitations: [] }),
    getBrowserCookies: async req => { cookieRequests.push(req); return { ok: true, url: "https://myseller.taobao.com/", cookies: { cookie2: "c2" }, cookieHeader: "cookie2=c2", count: 1 }; },
    fillBrowserLogin: async () => ({
      ok: true, status: "filled", loginStatus: "verification_required", filled: true, filledUsername: true,
      submitted: true, navigated: false, username: "shop:user", domain: "taobao.com",
      url: "https://loginmyseller.taobao.com/?sub=true", verificationHint: "页面出现了滑块或图形验证码",
    }),
    visualBrowser: async (_id, args) => { visualCalls.push(args); return visualReply; },
    saved: async () => {},
  });
  t.after(unbind);
  await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "用已保存账号登录淘宝" }, ctx);
  const loginRes = await harness.tools.get(LOGIN_BROWSER_TOOL).execute("l1", {
    url: "https://loginmyseller.taobao.com/?sub=true", username: "shop:user",
  }, undefined, undefined, ctx);
  const loginPayload = JSON.parse(loginRes.content[0].text);
  assert.equal(loginPayload.loginStatus, "verification_required");
  assert.equal(loginPayload.nextAction, "attempt_visual_verification");

  const cookieTool = harness.tools.get(GET_BROWSER_COOKIES_TOOL);
  const blocked = await cookieTool.execute("c1", { url: "https://myseller.taobao.com/" }, undefined, undefined, ctx);
  assert.equal(blocked.isError, true);
  assert.equal(cookieRequests.length, 0);

  const visual = harness.tools.get("eureka_browser_visual");
  const shot = await visual.execute("v1", { action: "screenshot" }, undefined, undefined, ctx);
  const shotPayload = JSON.parse(shot.content[0].text);
  assert.equal(shotPayload.challenge.present, true);
  assert.equal(shotPayload.challenge.kind, "slider");
  assert.equal("signals" in shotPayload.challenge, false);
  assert.equal(shotPayload.verification.status, "auto_attempt_allowed");
  assert.equal(shotPayload.verification.attemptsLeft, 3);
  assert.equal(shot.content[1].type, "image");

  visualReply = { dispatched: true, verification: { kind: "slider", status: "passed" } };
  const drag = await visual.execute("v2", {
    action: "drag", x: 200, y: 260, toX: 420, toY: 260, durationMs: 800, snapshot: shotPayload.snapshot,
  }, undefined, undefined, ctx);
  const dragPayload = JSON.parse(drag.content[0].text);
  assert.equal(dragPayload.verification.status, "passed");
  assert.equal(visualCalls[1].durationMs, 800);
  assert.equal(visualCalls[1].snapshot, "view:1:stamp");

  const cookies = await cookieTool.execute("c2", { url: "https://myseller.taobao.com/" }, undefined, undefined, ctx);
  assert.equal(cookies.isError, undefined);
  assert.equal(JSON.parse(cookies.content[0].text).count, 1);
  assert.equal(cookieRequests.length, 1);
});

test("visual verification stops after bounded attempts and hands off to the user", async t => {
  const manager = SessionManager.inMemory();
  const ctx = { sessionManager: manager };
  const harness = setupExtension({ isRemote: () => false, getHazeBrowserOwner: () => null });
  const actions = [];
  const unbind = bindRecordingReplayClient(manager, {
    prompt: "登录",
    visualBrowser: async (_id, args) => {
      actions.push(args.action);
      if (args.action === "screenshot" || args.action === "observe") {
        return {
          id: `view:${actions.length}:stamp`, capturedAt: 1, title: "登录", url: "https://login.example.test/",
          text: "请拖动滑块", elements: [], limitations: [],
          viewport: { width: 500, height: 300, scrollX: 0, scrollY: 0 },
          challenge: { present: true, kind: "slider" },
          ...(args.action === "screenshot" ? { image: { mimeType: "image/jpeg", data: "/9j/2Q==" } } : {}),
        };
      }
      return { dispatched: true, verification: { kind: "slider", status: "failed" } };
    },
  });
  t.after(unbind);
  await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "登录" }, ctx);
  const run = input => harness.tools.get("eureka_browser_visual").execute("visual", input, undefined, undefined, ctx);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const shot = await run({ action: "screenshot" });
    const page = JSON.parse(shot.content[0].text);
    assert.equal(page.verification.status, "auto_attempt_allowed");
    assert.equal(page.verification.attemptsLeft, 4 - attempt);
    const result = await run({ action: "drag", x: 100, y: 200, toX: 300, toY: 200, snapshot: page.snapshot });
    const payload = JSON.parse(result.content[0].text);
    assert.equal(payload.verification.status, "failed");
    assert.equal(payload.attemptsLeft, 3 - attempt);
  }
  assert.equal(actions.filter(action => action === "drag").length, 3);
  const blockedShot = await run({ action: "screenshot" });
  const blockedPage = JSON.parse(blockedShot.content[0].text);
  assert.equal(blockedPage.verification.status, "manual_required");
  await assert.rejects(
    run({ action: "drag", x: 100, y: 200, toX: 300, toY: 200, snapshot: blockedPage.snapshot }),
    /手动完成验证|已用完|已暂停/,
  );
  assert.equal(actions.filter(action => action === "drag").length, 3);
});

test("iframe verification candidate allows screenshot inspection and bounded attempts", async t => {
  const manager = SessionManager.inMemory();
  const ctx = { sessionManager: manager };
  const harness = setupExtension({ isRemote: () => false, getHazeBrowserOwner: () => null });
  const actions = [];
  const unbind = bindRecordingReplayClient(manager, {
    prompt: "登录",
    visualBrowser: async (_id, args) => {
      actions.push(args.action);
      if (args.action === "screenshot" || args.action === "observe") {
        return {
          id: `view:${actions.length}:stamp`, capturedAt: 1, title: "登录", url: "https://login.example.test/",
          text: "欢迎登录", elements: [], limitations: [],
          viewport: { width: 500, height: 300, scrollX: 0, scrollY: 0 },
          challenge: { present: true, kind: "unknown" },
          ...(args.action === "screenshot" ? { image: { mimeType: "image/jpeg", data: "/9j/2Q==" } } : {}),
        };
      }
      return { dispatched: true, verification: { kind: "unknown", status: "pending" } };
    },
  });
  t.after(unbind);
  await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "登录" }, ctx);
  const run = input => harness.tools.get("eureka_browser_visual").execute("visual", input, undefined, undefined, ctx);
  const shot = await run({ action: "screenshot" });
  const page = JSON.parse(shot.content[0].text);
  assert.equal(page.challenge.kind, "unknown");
  assert.equal(page.verification.status, "auto_attempt_allowed");
  assert.match(page.verification.hint, /iframe/);
  const result = await run({ action: "drag", x: 100, y: 200, toX: 300, toY: 200, snapshot: page.snapshot });
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.verification.status, "pending");
  assert.equal(payload.attemptsLeft, 2);
  assert.match(payload.message, /验证结果尚未确认/);
});
test("no_login_form keeps visual and webpage tools available for switching the login method", async t => {
  const manager = SessionManager.inMemory();
  const ctx = { sessionManager: manager };
  const harness = setupExtension({ isRemote: () => false, getHazeBrowserOwner: () => null });
  const unbind = bindRecordingReplayClient(manager, {
    prompt: "用已保存账号登录抖店",
    confirmReadonly: async () => false,
    dispatch: async () => ({ error: "unused" }),
    openBrowser: async () => ({ ok: true }),
    readBrowser: async () => ({ ok: true, url: "https://fxg.jinritemai.com/login/common", title: "抖店登录", text: "手机登录 邮箱登录", limitations: [] }),
    getBrowserCookies: async () => ({ ok: true, url: "https://fxg.jinritemai.com/", cookies: {}, cookieHeader: "", count: 0 }),
    fillBrowserLogin: async () => ({ ok: false, status: "no_login_form", domain: "jinritemai.com", username: "shop@example.com", url: "https://fxg.jinritemai.com/login/common", error: "未在当前页面检测到可填写的账号密码输入框" }),
    visualBrowser: async (_id, args) => ({
      id: "view:noform:stamp", capturedAt: 1, title: "抖店登录", url: "https://fxg.jinritemai.com/login/common",
      text: "手机登录 邮箱登录", elements: [], limitations: [],
      viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0 },
      challenge: { present: false, kind: null },
      ...(args.action === "screenshot" ? { image: { mimeType: "image/jpeg", data: "/9j/2Q==" } } : {}),
      ...(args.action === "click" ? { dispatched: true } : {}),
    }),
    saved: async () => {},
  });
  t.after(unbind);
  await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "用已保存账号登录抖店" }, ctx);
  const loginRes = await harness.tools.get(LOGIN_BROWSER_TOOL).execute("l1", { url: "https://fxg.jinritemai.com/login/common" }, undefined, undefined, ctx);
  assert.equal(loginRes.isError, true);
  const loginPayload = JSON.parse(loginRes.content[0].text);
  assert.equal(loginPayload.status, "no_login_form");
  assert.match(loginPayload.hint, /eureka_browser_visual/);
  const readRes = await harness.tools.get(READ_BROWSER_TOOL).execute("r1", {}, undefined, undefined, ctx);
  assert.equal(readRes.isError, undefined);
  assert.match(readRes.content[0].text, /邮箱登录/);
  const visual = harness.tools.get("eureka_browser_visual");
  const shot = await visual.execute("v1", { action: "screenshot" }, undefined, undefined, ctx);
  assert.equal(shot.isError, undefined);
  const page = JSON.parse(shot.content[0].text);
  assert.equal(page.challenge.present, false);
  assert.equal("verification" in page, false);
  assert.equal(shot.content[1].type, "image");
  const click = await visual.execute("v2", { action: "click", x: 120, y: 80, snapshot: page.snapshot }, undefined, undefined, ctx);
  assert.equal(click.isError, undefined);
});
test("ordinary clicks on a login verification page do not consume verification attempts", async t => {
  const manager = SessionManager.inMemory();
  const ctx = { sessionManager: manager };
  const harness = setupExtension({ isRemote: () => false, getHazeBrowserOwner: () => null });
  const unbind = bindRecordingReplayClient(manager, {
    prompt: "登录",
    visualBrowser: async (_id, args) => {
      if (args.action === "screenshot" || args.action === "observe") {
        return {
          id: "view:click:stamp", capturedAt: 1, title: "登录", url: "https://login.example.test/",
          text: "登录", elements: [], limitations: [], viewport: { width: 1000, height: 800, scrollX: 0, scrollY: 0 },
          challenge: { present: true, kind: "unknown" },
          ...(args.action === "screenshot" ? { image: { mimeType: "image/jpeg", data: "/9j/2Q==" } } : {}),
        };
      }
      return { dispatched: true, verification: { kind: "unknown", status: "passed" } };
    },
  });
  t.after(unbind);
  await harness.hooks.get("before_agent_start")({ messageType: "user", prompt: "登录" }, ctx);
  const run = input => harness.tools.get("eureka_browser_visual").execute("visual", input, undefined, undefined, ctx);
  const shot = await run({ action: "screenshot" });
  const page = JSON.parse(shot.content[0].text);
  const click = await run({ action: "click", x: 300, y: 200, snapshot: page.snapshot });
  assert.match(click.content[0].text, /操作已派发/);
  const again = await run({ action: "screenshot" });
  const next = JSON.parse(again.content[0].text);
  assert.equal(next.verification.attemptsLeft, 3);
  assert.equal(next.verification.status, "auto_attempt_allowed");
});

test("desktop chat authorizes a download only from this prompt and reports the actual saved file", async t => {
  const manager = SessionManager.inMemory();
  const ctx = { sessionManager: manager };
  const harness = setupExtension({ isRemote: () => false, getHazeBrowserOwner: () => null });
  const directory = "D:\\运营 资料\\订单";
  const prompt = '请把报表导出到 "' + directory + '"';
  const calls = [];
  const path = directory + "\\报表 (1).xlsx";
  t.after(bindRecordingReplayClient(manager, {
    prompt,
    visualBrowser: async (_id, args) => {
      if (args.action === "observe") return { id:"private", title:"test", url:"https://example.test/",
        capturedAt:1, text:"", viewport:{width:500,height:300,scrollX:0,scrollY:0}, elements:[], limitations:[] };
      calls.push(args);
      return { dispatched:true, download:{ path, bytes:42 } };
    },
  }));
  const start = await harness.hooks.get("before_agent_start")({messageType:"user", prompt, systemPrompt:"test"},ctx);
  assert.match(start.systemPrompt,/downloadDirectory/);
  const run = input => harness.tools.get("eureka_browser_visual").execute("visual",input,undefined,undefined,ctx);
  const click = async extra => {
    const shot = await run({action:"observe"});
    return run({action:"click", x:10, y:20, snapshot:JSON.parse(shot.content[0].text).snapshot, ...extra});
  };
  await assert.rejects(click({downloadDirectory:"D:\\其他"}), /本轮/);
  await assert.rejects(click({downloadDirectory:"D:\\运营"}), /本轮/);
  await assert.rejects(click({downloadDirectory:directory,downloadName:"../escape.xlsx"}), /文件名/);
  await click({chatDownload:{directory:"D:\\其他"}});
  assert.equal(calls[0].chatDownload, undefined);
  const result = await click({downloadDirectory:directory});
  assert.deepEqual(calls[1].chatDownload, {directory});
  assert.deepEqual(JSON.parse(result.content[0].text), {status:"downloaded",path,bytes:42});
});
