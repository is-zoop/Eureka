import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { createJiti } from "jiti";
import { WORKSPACE_BROWSER_SESSION_ID } from "../../../features/workspace/platform/browser-types.ts";

test("browser APIs reject guests, bind identity and dispose streaming subscriptions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "eureka-browser-api-"));
  const fixture = { user: "a", runtimeUser: "a", calls: [], cleaned: 0 };
  globalThis.__browserApiFixture = fixture;
  t.after(async () => { delete globalThis.__browserApiFixture; await rm(root, { recursive: true, force: true }); });
  const files = {
    "server/browser/browser-access.ts": await readFile("server/browser/browser-access.ts", "utf8"),
    "features/workspace/platform/browser-types.ts": await readFile("features/workspace/platform/browser-types.ts", "utf8"),
    "lib/request-security.ts": await readFile("lib/request-security.ts", "utf8"),
    "lib/auth/session.ts": `exports.readAuthSession=async()=>{const f=globalThis.__browserApiFixture;return f.user?{principal:{subject:f.user}}:null}`,
    "lib/auth/runtime-session.ts": `exports.readRuntimeHazeSession=()=>{const f=globalThis.__browserApiFixture;return f.runtimeUser?{principal:{subject:f.runtimeUser}}:null}`,
    "lib/auth/config.ts": `exports.getAuthConfig=()=>({issuer:'https://haze.example'})`,
    "server/agent/rpc-manager.ts": `exports.getRpcSession=id=>id==='chat'?{isAlive:()=>true}:null`,
    "features/sessions/server/session-reader.ts": `exports.resolveSessionPath=async()=>null`,
    "server/browser/browser-runtime.ts": `
      exports.browserOwner=(source,subject)=>JSON.stringify([source,subject]);
      exports.hasBrowser=()=>false;
      exports.browserState=(owner,sessionId)=>({sessionId,activeTabId:null,tabs:[]});
      exports.browserReady=async()=>true;
      exports.browserAction=async(owner,id,body)=>{if(body.action==='bad')throw Error('http://secret.example/#launch=private');globalThis.__browserApiFixture.calls.push({owner,id,action:body.action});if(body.action==='new-tab')return {tabId:'new-tab'}};
      exports.closeBrowser=async()=>{};
      exports.takeBrowserDownload=(owner,id,downloadId)=>id==='chat'&&downloadId==='file'?{filename:'报表.html',stream:new Response('<script>throw 1</script>').body}:null;
      exports.cancelBrowserDownload=(owner,id,downloadId)=>id==='chat'&&downloadId==='file';
      exports.subscribeBrowser=(owner,id,send,frames)=>{send({type:'state',state:{sessionId:id,tabs:[],activeTabId:null}});globalThis.__browserApiFixture.calls.push({owner,id,frames});return()=>{globalThis.__browserApiFixture.cleaned++}};
    `,
  };
  for (const [file, source] of Object.entries(files)) { const path = join(root, file); await mkdir(resolve(path, ".."), { recursive: true }); await writeFile(path, source); }
  const jiti = createJiti(import.meta.url, { alias: { "@": root, "next/server": import.meta.resolve("next/server.js") } });
  const routes = await jiti.import("./route.ts");
  const events = await jiti.import("./events/route.ts");
  const downloads = await jiti.import("./download/route.ts");
  const request = () => new Request("http://localhost/api/browser?sessionId=chat");
  const workspaceRequest = () => new Request(`http://localhost/api/browser?sessionId=${encodeURIComponent(WORKSPACE_BROWSER_SESSION_ID)}`);
  fixture.user = null;
  const download = (options) => new Request("http://localhost/api/browser/download?sessionId=chat&id=file", options);
  assert.equal((await downloads.GET(download())).status, 403);
  assert.equal((await routes.GET(request())).status, 403);
  assert.equal((await routes.GET(workspaceRequest())).status, 403);
  assert.equal((await events.GET(request())).status, 403);
  fixture.user = "a"; fixture.runtimeUser = "b";
  assert.equal((await routes.GET(request())).status, 403);
  fixture.runtimeUser = "a";
  assert.equal((await downloads.GET(download({ headers: { "Sec-Fetch-Site": "cross-site" } }))).status, 403);
  const attachment = await downloads.GET(download());
  assert.equal(attachment.status, 200);
  assert.equal(attachment.headers.get("content-disposition"), "attachment; filename*=UTF-8''%E6%8A%A5%E8%A1%A8.html");
  assert.equal(attachment.headers.get("content-type"), "application/octet-stream");
  assert.equal(attachment.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await attachment.text(), "<script>throw 1</script>");
  assert.equal((await downloads.DELETE(download({ method: "DELETE" }))).status, 204);
  assert.equal((await routes.GET(new Request("http://localhost/api/browser?sessionId=missing"))).status, 403);
  assert.equal((await routes.GET(request())).status, 200);
  assert.equal((await routes.GET(workspaceRequest())).status, 200);
  assert.equal((await routes.GET(new Request("http://localhost/api/browser?sessionId=workspace:other"))).status, 403);
  assert.equal((await routes.GET(new Request("http://localhost/api/browser?sessionId=automation:owned"))).status, 403, "retired automation drafts cannot use the proxy browser API");
  assert.equal((await routes.GET(new Request("http://localhost/api/browser?sessionId=automation:foreign"))).status, 403);
  const stateResponse = await routes.GET(request());
  assert.equal(stateResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await stateResponse.json(), { state: { sessionId: "chat", activeTabId: null, tabs: [] }, ready: true });
  const post = (action, sessionId = "chat") => routes.POST(new Request("http://localhost/api/browser", { method: "POST", body: JSON.stringify({ sessionId, action }) }));
  assert.equal((await post("open")).status, 200);
  assert.equal(fixture.calls[0].owner, '["https://haze.example","a"]');
  assert.equal((await (await post("new-tab", WORKSPACE_BROWSER_SESSION_ID)).json()).tabId, "new-tab");
  const error = await post("bad");
  assert.equal(error.status, 400); assert.ok(!JSON.stringify(await error.json()).includes("private"));
  const abort = new AbortController();
  const stream = await events.GET(new Request("http://localhost/api/browser/events?sessionId=chat&frames=1", { signal: abort.signal }));
  assert.equal(stream.headers.get("Content-Type"), "text/event-stream");
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"state"/);
  assert.equal(fixture.calls.at(-1).frames, true);
  abort.abort();
  assert.equal(fixture.cleaned, 1);
  assert.equal((await reader.read()).done, true);
});

test("staged browser downloads keep their bytes and release temporary files on save or cancel", async () => {
  const { BrowserDownloads } = await createJiti(import.meta.url).import("../../../server/browser/browser-downloads.ts");
  const calls = [];
  const bytes = Buffer.from([0, 255, 10]);
  const download = () => ({
    suggestedFilename: () => "../报表.csv",
    failure: async () => null,
    createReadStream: async () => Readable.from([bytes], { objectMode: false }),
    cancel: async () => { calls.push("cancel"); },
    delete: async () => { calls.push("delete"); },
  });
  const staged = new BrowserDownloads(() => {}, () => assert.fail("unexpected transfer failure"), () => true);
  const signal = new AbortController().signal;
  staged.offer(download());
  const first = staged.pending;
  assert.equal(first.filename, ".._报表.csv");
  const saved = await staged.take(first.id, signal);
  assert.equal(await staged.take(first.id, signal), null);
  assert.deepEqual(Buffer.from(await new Response(saved.stream).arrayBuffer()), bytes);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls, ["delete"]);

  staged.offer(download());
  const second = staged.pending;
  assert.equal(staged.cancel(second.id), true);
  assert.equal(await staged.take(second.id, signal), null);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(calls, ["delete", "cancel", "delete"]);
});
