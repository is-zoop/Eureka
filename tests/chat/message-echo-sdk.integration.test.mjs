import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { createJiti } from "jiti";
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

const jiti = createJiti(import.meta.url);
const { chatMessageFromEvent } = await jiti.import("../../features/chat/shared/streaming-message.ts");
const { userMessageKey, appendDeliveredUserMessage } = await jiti.import("../../server/agent/prompt-recovery.ts");
const { appendBrowserRecordingTranscript, appendDormantRecordingTranscript, parseBrowserRecordingTranscript, BROWSER_RECORDING_MESSAGE } = await jiti.import("../../features/browser-recording/shared/recording-transcript.ts");

test("a recording creates and updates a dormant session with real history entries", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "eureka-recording-dormant-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });
  const routeJiti = createJiti(import.meta.url, {
    tsconfigPaths: true,
    alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") },
  });
  const { POST } = await routeJiti.import("../../app/api/browser-recordings/route.ts");
  const response = await POST(new Request("http://127.0.0.1:8080/api/browser-recordings", {
    method: "POST",
    headers: { host: "127.0.0.1:8080", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: dir, request: "录制网页", reply: "正在打开网页。", toolNames: [], provider: "example", modelId: "selected-model", thinkingLevel: "high" }),
  }));
  const { sessionId, path, entries: initial, error } = await response.json();
  assert.equal(response.status, 200, error);
  assert.equal(globalThis.__piSessions?.has(sessionId) ?? false, false);
  assert.deepEqual(initial.map(entry => entry.message.role), ["user", "custom"]);
  const reopened = SessionManager.open(path);
  assert.deepEqual(reopened.getBranch().slice(-2).map(entry => entry.id), initial.map(entry => entry.id));
  const result = appendDormantRecordingTranscript(reopened, { request: undefined, reply: "录制完成。" }, "00000000-0000-4000-8000-000000000001");
  assert.equal(result[0].message.details.recordingId, "00000000-0000-4000-8000-000000000001");
  const context = SessionManager.open(path).buildSessionProjection();
  assert.equal(context.model.modelId, "selected-model");
  assert.equal(context.thinkingLevel, "high");
  assert.deepEqual(context.messages.map(message => message.role), ["user", "custom", "custom"]);
  assert.equal((await SessionManager.list(dir))[0].firstMessage, "录制网页");
});

test("a browser recording starts a persisted conversation without starting a model turn", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "eureka-recording-transcript-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await writeFile(join(dir, "auth.json"), "{}");
  const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models-store.json"), refreshOnCreate: false });
  const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, modelRuntime: runtime, settingsManager: SettingsManager.inMemory(), resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  const manager = SessionManager.create(dir, join(dir, "sessions"));
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager });
  t.after(() => session.dispose());
  let started = false;
  session.subscribe(event => { if (event.type === "agent_start") started = true; });

  await appendBrowserRecordingTranscript(session, parseBrowserRecordingTranscript({ request: "录制查询并复现", reply: "正在打开网页。" }));
  await appendBrowserRecordingTranscript(session, parseBrowserRecordingTranscript({ reply: "1. 填写商品编号\n2. 点击查询" }));
  await appendBrowserRecordingTranscript(session, parseBrowserRecordingTranscript({ reply: "网页回放完成。" }));

  const saved = SessionManager.open(manager.getSessionFile()).getBranch();
  const user = saved.find(entry => entry.type === "message" && entry.message.role === "user");
  assert.equal(user.message.content[0].text, "录制查询并复现");
  assert.deepEqual(saved.filter(entry => entry.type === "custom_message" && entry.customType === BROWSER_RECORDING_MESSAGE).map(entry => entry.content), [
    "正在打开网页。", "1. 填写商品编号\n2. 点击查询", "网页回放完成。",
  ]);
  const listed = await SessionManager.list(dir, join(dir, "sessions"));
  assert.equal(listed.find(item => item.id === manager.getSessionId())?.firstMessage, "录制查询并复现");
  assert.equal(started, false);
});

test("real SDK system checkpoints reproduce the old duplicate and do not interrupt the optimistic echo after filtering", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "eureka-message-echo-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await writeFile(join(dir, "auth.json"), "{}");
  const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models-store.json"), refreshOnCreate: false });
  runtime.registerProvider("echo-fixture", { api: "openai-completions", baseUrl: "https://unused.invalid/v1", apiKey: "fixture", models: [{ id: "fixture", name: "Fixture", input: ["text"], reasoning: false, contextWindow: 8192, maxTokens: 64, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  runtime.registerNativeProvider({ ...runtime.getProvider("echo-fixture"), streamSimple: () => {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => stream.push({ type: "done", reason: "stop", message: { role: "assistant", provider: "echo-fixture", model: "fixture", api: "openai-completions", content: [{ type: "text", text: "Hello!" }], stopReason: "stop", timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } })); return stream;
  } });
  const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, modelRuntime: runtime, settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }), resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
  const manager = SessionManager.inMemory(dir);
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: runtime.getModel("echo-fixture", "fixture") });
  t.after(() => session.dispose());
  let displayed = [], pendingKey = null;
  const completed = [];
  session.subscribe((event) => {
    if (event.type !== "message_end") return;
    completed.push(event.message);
    const message = chatMessageFromEvent(event.message);
    if (!message) return;
    if (message.role === "user") {
      displayed = appendDeliveredUserMessage(displayed, message, pendingKey); pendingKey = null;
    } else displayed = [...displayed, message];
  });
  const submit = async () => {
    const optimistic = { role: "user", content: "hello", timestamp: Date.now() };
    displayed = [...displayed, optimistic]; pendingKey = userMessageKey(optimistic);
    await session.prompt("hello");
  };
  await submit();
  assert.equal(completed[0].role, "system", "SDK 1.5 sends its prompt/tool checkpoint before the user echo");
  assert.deepEqual(displayed.map((message) => message.role), ["user", "assistant"]);
  assert.equal(manager.getEntries().filter((entry) => entry.type === "message" && entry.message.role === "user").length, 1);

  // Replaying the unfiltered old path demonstrates the exact reported bug.
  const original = { role: "user", content: "hello" };
  let old = [original], oldPending = userMessageKey(original);
  for (const message of completed) {
    if (message.role === "user") { old = appendDeliveredUserMessage(old, message, oldPending); oldPending = null; }
    else old.push(message);
  }
  assert.equal(old.filter((message) => message.role === "user").length, 2);

  await submit();
  assert.deepEqual(displayed.map((message) => message.role), ["user", "assistant", "user", "assistant"], "two intentional identical submissions remain separate");
});

test("both live event handlers filter transcript-only messages before changing chat or stream state", async () => {
  const source = await readFile(new URL("../../features/chat/client/useAgentSession.ts", import.meta.url), "utf8");
  assert.match(source, /const msg = chatMessageFromEvent\(event\.message\);\s*if \(!msg\) break;/);
  assert.match(source, /const completed = chatMessageFromEvent\(event\.message\);\s*if \(!completed\) break;/);
  for (const value of [null, { role: "system", content: "Private system prompt", toolsAdded: [] }, { role: "future_metadata" }]) assert.equal(chatMessageFromEvent(value), undefined);
  for (const role of ["user", "assistant", "toolResult", "custom", "bashExecution"]) {
    const value = { role, content: [] };
    assert.equal(chatMessageFromEvent(value), value);
  }
});
