import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") },
});

test("subagent chats use the global workspace and resume legacy history without rewriting it", async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-subagent-binding-"));
  const agentDir = join(root, "agent");
  const globalCwd = join(agentDir, "eureka-subagent-workspace");
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await Promise.all([projectA, projectB].map(cwd => mkdir(cwd)));
  const { listAllSessions } = await jiti.import("../../features/sessions/server/session-reader.ts");
  const { updateSessionArchive } = await jiti.import("../../features/sessions/server/session-archives.ts");
  const { writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
  const { POST } = await jiti.import("../../app/api/subagents/[id]/chat/route.ts");
  const { DELETE } = await jiti.import("../../app/api/sessions/[id]/route.ts");
  const fields = { name: "Bot A", description: "Local helper", systemPrompt: "Help.", model: null, skills: [] };
  const bot = writeSubagent(agentDir, fields);
  const otherBot = writeSubagent(agentDir, { ...fields, name: "Bot B" });
  const open = async (id, body) => {
    const response = await POST(new Request(`http://localhost/api/subagents/${id}/chat`, {
      method: "POST", headers: { Host: "localhost", Origin: "http://localhost", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ id }) });
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    assert.equal(result.cwd, globalCwd);
    return result.session;
  };
  const archived = { archivedAt: new Date().toISOString(), turnCount: 1, lastConversationAt: null };
  async function legacy(cwd, timestamp, text, subagent) {
    const manager = SessionManager.create(cwd);
    const header = { ...manager.getHeader(), eurekaSubagent: subagent };
    const entries = [header];
    if (text) entries.push({ type: "message", id: "00000001", parentId: null, timestamp: new Date(timestamp).toISOString(), message: { role: "user", content: text, timestamp } });
    await writeFile(manager.getSessionFile(), entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
    return manager.getSessionId();
  }

  const then = Date.now() - 10_000;
  const earlier = await legacy(projectA, then, "Past message", { id: bot.id, name: bot.name });
  const latest = await legacy(projectB, then + 1000, "Continue this one", { id: bot.id, name: bot.name });
  const archivedLegacy = await legacy(projectA, then + 2000, "Archived legacy", { id: bot.id, name: bot.name });
  await legacy(projectA, then + 3000, null, { id: bot.id, name: bot.name });
  await updateSessionArchive(archivedLegacy, () => archived);

  const existing = await open(bot.id, { create: false });
  assert.equal(existing.id, latest);
  assert.equal(existing.cwd, globalCwd);
  assert.equal(existing.projectRoot, globalCwd);
  assert.equal(SessionManager.open(existing.path).getCwd(), projectB);
  assert.equal((await open(bot.id, { cwd: projectA })).id, latest);
  assert.equal(await open(otherBot.id, { create: false }), null);
  await assert.rejects(stat(globalCwd), { code: "ENOENT" });
  assert.equal((await listAllSessions({ force: true })).length, 4);

  const pair = await Promise.all([
    open(otherBot.id, { cwd: projectA }),
    open(otherBot.id, { cwd: projectB }),
  ]);
  assert.equal(pair[0].id, pair[1].id);
  assert.deepEqual(pair.map(session => session.cwd), [globalCwd, globalCwd]);
  assert.equal(SessionManager.open(pair[0].path).getCwd(), globalCwd);
  assert.notEqual(pair[0].id, latest);
  assert.equal((await listAllSessions({ force: true })).length, 5);

  await updateSessionArchive(latest, () => archived);
  assert.equal((await open(bot.id, { cwd: projectA })).archivedAt, archived.archivedAt);
  await updateSessionArchive(latest, () => null);
  assert.equal((await open(bot.id, { create: false })).archivedAt, undefined);

  const deleted = await DELETE(new Request(`http://localhost/api/sessions/${latest}`), { params: Promise.resolve({ id: latest }) });
  assert.ok(deleted.ok, await deleted.text());
  assert.equal(await open(bot.id, { create: false }), null);
  assert.ok((await listAllSessions()).some(session => session.id === earlier));
  const replacement = await open(bot.id, { cwd: projectA });
  assert.notEqual(replacement.id, latest);
  assert.notEqual(replacement.id, earlier);
  assert.equal(replacement.cwd, globalCwd);
  assert.equal((await open(bot.id, { cwd: projectB })).id, replacement.id);
  assert.equal((await open(otherBot.id, { create: false })).id, pair[0].id);
});

test("local subagent chat uses its own prompt, skills, and live knowledge permissions", { timeout: 180000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-subagent-chat-"));
  const agentDir = join(root, "agent");
  const globalCwd = join(agentDir, "eureka-subagent-workspace");
  const cwd = join(root, "project");
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    globalThis.__eurekaProviderModelRuntime = undefined;
    delete globalThis.__eurekaSubagentChatFixture;
    delete globalThis.__eurekaSubagentProjectFixture;
    delete globalThis.__eurekaSubagentScriptId;
    delete globalThis.__eurekaDelegationFixtureStarted;
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  await mkdir(join(cwd, ".pi", "skills", "project-only"), { recursive: true });
  await writeFile(join(cwd, ".pi", "skills", "project-only", "SKILL.md"), "---\nname: project-only\ndescription: Project fixture\n---\nProject skill instruction");
  await writeFile(join(cwd, "AGENTS.md"), "PROJECT INSTRUCTIONS SHOULD NOT BE LOADED");
  await writeFile(join(cwd, ".pi", "extensions", "project.ts"), `
    export default function () { globalThis.__eurekaSubagentProjectFixture = true; }
  `);
  for (const name of ["chosen", "unselected", "disabled-skill"]) {
    const dir = join(agentDir, "skills", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture skill\n${name === "disabled-skill" ? "disable-model-invocation: true\n" : ""}---\n${name} instructions body.\n`);
  }
  const scriptFolder = join(agentDir, "skills", "chosen", "scripts");
  await mkdir(scriptFolder);
  await writeFile(join(scriptFolder, "test.cjs"), "console.log('script-confirmed');");

  await writeFile(join(agentDir, "extensions", "provider.ts"), `
    import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
    let turns = 0;
    export default function (pi) {
      pi.registerProvider("subagent-fixture", {
        name: "Subagent fixture", baseUrl: "https://unused.invalid/v1", api: "openai-completions", apiKey: "fixture-key",
        models: ["fixture", "fixture-two"].map(id => ({ id, name: id, reasoning: true, input: ["text"], contextWindow: 8192, maxTokens: 64,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
        streamSimple(model, context, options) {
          globalThis.__eurekaSubagentChatFixture = { context, apiKey: options.apiKey, reasoning: options.reasoning, modelId: model.id };
          const stream = createAssistantMessageEventStream();
          const last = context.messages.at(-1);
          const delegationResult = context.messages.some(message => JSON.stringify(message.content).includes("A local subagent finished the explicitly requested task."));
          const searchResults = last?.role === "toolResult" ? JSON.parse(last.content[0].text) : null;
          const excerpt = searchResults?.excerpts?.[0];
          const lastUserMsg = [...context.messages].reverse().find(message => message.role === "user" && !JSON.stringify(message.content).includes("[EUREKA USER INPUT OFF]"));
          const userText = lastUserMsg ? typeof lastUserMsg.content === "string" ? lastUserMsg.content
            : lastUserMsg.content.map(item => item.text ?? "").join("") : "";
          const scriptRequest = userText.includes("Run configured script");
          const skillRequest = userText.includes("Load enabled skill");
          const unselectedSkillRequest = userText.includes("Load unselected skill");
          const cancelRequest = userText.includes("Wait for cancellation");
          const ordinaryFollowUp = userText.includes("Ordinary main follow-up");
          const textOnly = userText === "Text only fixture";
          const multiPartnerRequest = userText.includes("Multi partner task");
          const multiSubtask = userText.startsWith("Subtask for ");
          const multiResults = last?.role === "toolResult" && last.toolName === "eureka_delegate_subagent";
          const content = textOnly
            ? [{ type: "text", text: "Text-only reply" }]
            : multiResults
            ? [{ type: "text", text: "Combined multi-partner summary" }]
            : multiPartnerRequest
            ? (globalThis.__eurekaMultiBotIds ?? []).map((id, i) => ({
                type: "toolCall",
                id: "delegate-" + ++turns,
                name: "eureka_delegate_subagent",
                arguments: { subagentId: id, task: "Subtask for " + (i === 0 ? "Alpha" : "Beta") },
              }))
            : multiSubtask
            ? [{ type: "text", text: "Done: " + userText }]
            : ordinaryFollowUp
            ? [{ type: "text", text: "Ordinary main reply" }]
            : delegationResult
            ? [{ type: "text", text: "Main agent summary (指标.md, lines 1–2)" }]
            : searchResults
            ? [{ type: "text", text: searchResults.stdout ?? searchResults.instructions ?? (excerpt ? "Subagent response (" + excerpt.name + ", lines " + excerpt.startLine + "–" + excerpt.endLine + ")" : "No matching document.") }]
            : [{ type: "toolCall", id: "tool-" + ++turns,
              name: scriptRequest ? "eureka_subagent_script" : (skillRequest || unselectedSkillRequest) ? "eureka_subagent_skill" : "eureka_subagent_knowledge",
              arguments: scriptRequest ? { action: "run", id: globalThis.__eurekaSubagentScriptId, args: ["verified"] }
                : skillRequest ? { action: "read", name: "chosen" }
                  : unselectedSkillRequest ? { action: "read", name: "unselected" } : { query: "退款率" } }];
          const stopReason = textOnly || multiResults || multiSubtask || ordinaryFollowUp || (!multiPartnerRequest && delegationResult) || searchResults ? "stop" : "toolUse";
          const message = { role: "assistant", content,
            api: model.api, provider: model.provider, model: model.id, stopReason, timestamp: Date.now(),
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
          if (cancelRequest) {
            globalThis.__eurekaDelegationFixtureStarted?.();
            const timer = setTimeout(() => {
              stream.push({ type: "done", reason: "stop", message: { ...message, stopReason: "stop", content: [{ type: "text", text: "Late reply" }] } });
              stream.end();
            }, 1000);
            options.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              const aborted = { ...message, content: [], stopReason: "aborted", errorMessage: "Aborted" };
              stream.push({ type: "error", reason: "aborted", error: aborted });
              stream.end(aborted);
            }, { once: true });
            return stream;
          }
          stream.push({ type: "done", reason: stopReason, message }); stream.end(); return stream;
        },
      });
    }
  `);

  const { listSubagentSkills } = await jiti.import("../../features/subagents/server/subagent-resources.ts");
  const { SUBAGENT_TOOL_PRESETS } = await jiti.import("../../features/subagents/shared/subagent-capabilities.ts");
  const { getSubagent, writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
  const { subagentCapabilityCatalog } = await jiti.import("../../features/subagents/server/subagent-capability-service.ts");
  const { startRpcSession, sendSessionToolCommand } = await jiti.import("../../server/agent/rpc-manager.ts");
  const { listAllSessions } = await jiti.import("../../features/sessions/server/session-reader.ts");
  const { subscribeSessionCompletions } = await jiti.import("../../features/sessions/server/session-completions.ts");
  const { importSubagentKnowledge, removeSubagentKnowledge } = await jiti.import("../../features/subagents/server/subagent-knowledge.ts");
  const { listRemoteSessions, openRemoteSession, commandRemoteSession } = await jiti.import("../../features/remote-access/server/sessions.ts");
  const { POST } = await jiti.import("../../app/api/subagents/[id]/chat/route.ts");
  const { GET } = await jiti.import("../../app/api/sessions/[id]/route.ts");
  const [skill] = (await listSubagentSkills(agentDir)).filter(option => option.name === "chosen");
  const name = "数据分析助手";
  const systemPrompt = "Answer as the data analysis assistant.";
  const model = { provider: "subagent-fixture", modelId: "fixture" };
  const fields = { name, description: "Analyze data", systemPrompt, model, thinkingLevel: "high", skills: [{ id: skill.id, name: skill.name }] };
  const subagent = writeSubagent(agentDir, fields);
  const independent = writeSubagent(agentDir, { ...fields, name: "Other agent" });
  const document = importSubagentKnowledge(agentDir, subagent.id, { name: "指标.md", content: Buffer.from("# 指标\n退款率按订单计算").toString("base64") });
  importSubagentKnowledge(agentDir, independent.id, { name: "Private.txt", content: Buffer.from("退款率另有私有规则").toString("base64") });
  const open = (directory, origin = "http://localhost") => POST(new Request(`http://localhost/api/subagents/${subagent.id}/chat`, {
    method: "POST", headers: { Host: "localhost", Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: directory }),
  }), { params: Promise.resolve({ id: subagent.id }) });

  assert.equal((await open(cwd, "https://other.invalid")).status, 403);
  const response = await open(cwd);
  assert.equal(response.status, 201);
  const { session: info } = await response.json();
  const identity = { id: subagent.id, name };
  assert.deepEqual(info.subagent, identity);
  assert.equal(info.messageCount, 0);
  assert.equal(info.cwd, globalCwd);
  assert.equal(SessionManager.open(info.path).getSessionName(), name);
  // Simulate a transcript written before dedicated chats were detached from projects.
  const [rawHeader, ...entries] = (await readFile(info.path, "utf8")).split("\n");
  await writeFile(info.path, [JSON.stringify({ ...JSON.parse(rawHeader), cwd }), ...entries].join("\n"));
  assert.ok((await listAllSessions({ force: true })).some(item => item.id === info.id));
  const ordinary = SessionManager.create(cwd);
  await writeFile(ordinary.getSessionFile(), JSON.stringify(ordinary.getHeader()) + "\n");
  await listAllSessions({ force: true });
  assert.ok((await listRemoteSessions(0)).sessions.some(item => item.id === ordinary.getSessionId()));
  assert.ok(!(await listRemoteSessions(0)).sessions.some(item => item.id === info.id));
  await assert.rejects(openRemoteSession(info.id), { code: "session_missing" });
  assert.equal((await openRemoteSession(ordinary.getSessionId())).cwd, cwd);
  const history = () => GET(new Request(`http://localhost/api/sessions/${info.id}`), { params: Promise.resolve({ id: info.id }) });
  assert.deepEqual((await (await history()).json()).info.subagent, identity);
  assert.equal((await (await history()).json()).info.cwd, globalCwd);
  assert.deepEqual(await sendSessionToolCommand(info.id, info.path, { type: "get_tools" }), []);
  await assert.rejects(sendSessionToolCommand(info.id, info.path, { type: "set_tools", toolNames: ["read"] }));

  const { session } = await startRpcSession(info.id, info.path, undefined);
  try {
    assert.equal(session.cwd, globalCwd);
    await assert.rejects(session.send({ type: "bash", command: "echo test" }));
    assert.deepEqual((await session.send({ type: "get_tools" })).filter(tool => tool.active).map(tool => tool.name), ["eureka_subagent_knowledge"]);
    await assert.rejects(commandRemoteSession(info.id, { action: "send", message: "Remote query" }, () => {}), { code: "session_missing" });
    async function sendPrompt(message, onUi) {
      const done = Promise.withResolvers();
      const unsubscribe = session.onEvent(event => {
        if (event.type === "prompt_done") done.resolve();
        if (event.type === "extension_ui_request" && onUi) Promise.resolve().then(() => onUi(event)).catch(done.reject);
      });
      const timeout = setTimeout(() => done.reject(new Error("The subagent prompt did not finish")), 10000);
      try {
        await Promise.all([
          session.send({ type: "prompt", message, automationTask: { ignored: true } }),
          done.promise,
        ]);
      } finally {
        clearTimeout(timeout);
        unsubscribe();
      }
    }
    const renamed = writeSubagent(agentDir, { ...fields, name: "dumi" }, getSubagent(agentDir, subagent.id));
    const completions = [];
    const unsubscribeCompletion = subscribeSessionCompletions(completion => {
      if (completion.sessionId === info.id) completions.push(completion);
    });
    try {
      await sendPrompt("Start analysis");
    } finally {
      unsubscribeCompletion();
    }
    assert.deepEqual(completions.map(completion => completion.title), [renamed.name]);
    assert.equal(SessionManager.open(info.path).getSessionName(), name);
    const { context, apiKey, reasoning, modelId } = globalThis.__eurekaSubagentChatFixture;
    assert.equal(reasoning, "high");
    assert.equal(modelId, model.modelId);
    const promptText = getCurrentSystemPrompt(context.messages);
    assert.ok(promptText.includes(systemPrompt));
    assert.match(promptText, /Enabled Skills.*\n.*"name":"chosen"/);
    assert.doesNotMatch(promptText, /"name":"unselected"/);
    assert.ok(promptText.includes("filename and the returned line range"));
    assert.match(promptText, /Before the first tool call of a substantial task, send one short user-facing progress update/);
    assert.doesNotMatch(promptText, /instructions body|PROJECT INSTRUCTIONS|project-only|disabled-skill/);
    assert.deepEqual(getCurrentTools(context.messages).map(tool => tool.name).sort(), [
      "eureka_subagent_knowledge", "eureka_subagent_schedule", "eureka_subagent_schedule_results", "eureka_subagent_skill",
      "find", "grep", "ls", "read",
    ]);
    assert.match(context.messages.at(-1).content[0].text, /退款率按订单计算/);
    assert.doesNotMatch(context.messages.at(-1).content[0].text, /另有私有规则/);
    assert.equal(globalThis.__eurekaSubagentProjectFixture, undefined);
    assert.equal(apiKey, "fixture-key");
    const reloaded = await (await history()).json();
    assert.deepEqual(reloaded.info.subagent, identity);
    assert.ok(reloaded.context.messages.some(message => message.role === "assistant" && message.content[0].text === "Subagent response (指标.md, lines 1–2)"));
    await sendPrompt("Load enabled skill");
    assert.match(JSON.parse(globalThis.__eurekaSubagentChatFixture.context.messages.at(-1).content[0].text).instructions, /chosen instructions body/);
    await sendPrompt("Load unselected skill");
    assert.match(globalThis.__eurekaSubagentChatFixture.context.messages.at(-1).content[0].text, /未启用或不可用/);
    removeSubagentKnowledge(agentDir, subagent.id, document.id);
    await sendPrompt("Search again");
    assert.deepEqual(JSON.parse(globalThis.__eurekaSubagentChatFixture.context.messages.at(-1).content[0].text), { excerpts: [] });
    const options = await subagentCapabilityCatalog(agentDir);
    const script = options.options.find(option => option.kind === "script" && option.skillId === skill.id);
    globalThis.__eurekaSubagentScriptId = script.id;
    writeSubagent(agentDir, { ...fields, model: { ...model, modelId: "fixture-two" }, thinkingLevel: "low", capabilities: [script],
      toolPermissions: SUBAGENT_TOOL_PRESETS.full }, getSubagent(agentDir, subagent.id));
    await sendPrompt("Run configured script", event => assert.notEqual(event.method, "confirm"));
    assert.equal(globalThis.__eurekaSubagentChatFixture.modelId, "fixture-two");
    assert.equal(globalThis.__eurekaSubagentChatFixture.reasoning, "low");
    assert.match(JSON.parse(globalThis.__eurekaSubagentChatFixture.context.messages.at(-1).content[0].text).stdout, /script-confirmed/);
    writeSubagent(agentDir, { ...fields, skills: [], capabilities: [] }, getSubagent(agentDir, subagent.id));
    await sendPrompt("No skills selected");
    const noSkillPrompt = getCurrentSystemPrompt(globalThis.__eurekaSubagentChatFixture.context.messages);
    assert.doesNotMatch(noSkillPrompt, /Enabled Skills|"name":"chosen"/);
    const expectedShell = process.platform === "win32" ? "powershell" : "bash";
    assert.deepEqual(getCurrentTools(globalThis.__eurekaSubagentChatFixture.context.messages).map(tool => tool.name).sort(), [
      "edit", "eureka_subagent_knowledge", "eureka_subagent_schedule", "eureka_subagent_schedule_results",
      "find", "grep", "ls", expectedShell, "read", "write",
    ].sort());
    writeSubagent(agentDir, { ...fields, skills: [], capabilities: [], toolPermissions: SUBAGENT_TOOL_PRESETS.none }, getSubagent(agentDir, subagent.id));
    await sendPrompt("Text only fixture");
    const textOnlyMessages = globalThis.__eurekaSubagentChatFixture.context.messages;
    assert.deepEqual(getCurrentTools(textOnlyMessages), []);
    assert.ok(!textOnlyMessages.some(message => message.customType === "eureka_subagent_schedule_context"));
    writeSubagent(agentDir, { ...fields, skills: [], capabilities: [], toolPermissions: SUBAGENT_TOOL_PRESETS.default }, getSubagent(agentDir, subagent.id));

    await mkdir(join(root, "main-chat"), { recursive: true });
    importSubagentKnowledge(agentDir, subagent.id, { name: "指标.md", content: Buffer.from("# 指标\n退款率按订单计算").toString("base64") });
    const { session: main } = await startRpcSession("new-main-chat", "", join(root, "main-chat"), { initialModel: model });
    const cards = [];
    let finished = Promise.withResolvers();
    const unsubscribe = main.onEvent(event => {
      if (event.type === "subagent_delegation") cards.push(event.card);
      if (event.type === "prompt_done") finished.resolve();
    });
    const deadline = setTimeout(() => finished.reject(new Error("Main chat delegation did not settle")), 10000);
    try {
      const activeCodingTools = async () => (await main.send({ type: "get_tools" }))
        .filter(tool => tool.active && ["read", "bash", "edit", "write"].includes(tool.name)).map(tool => tool.name);
      const originalTools = await activeCodingTools();
      await main.send({ type: "prompt", message: "你有什么知识库", delegateSubagentId: subagent.id });
      await finished.promise;
      assert.equal(cards[0]?.status, "running");
      assert.ok(cards.some(card => card.status === "running" && card.activity?.kind === "tool" && card.activity.toolName === "eureka_subagent_knowledge"));
      assert.ok(cards.some(card => card.status === "running" && card.text.includes("指标.md")));
      const card = cards.at(-1);
      assert.equal(card?.status, "completed");
      assert.equal(card.activity, undefined);
      assert.equal(card.model?.provider, "subagent-fixture");
      assert.equal(card.model?.modelId, "fixture");
      assert.equal(card.botId, subagent.id);
      assert.equal(card.name, name);
      const branch = main.inner.sessionManager.getBranch();
      const result = branch.findIndex(entry => entry.type === "custom_message" && entry.customType === "eureka-subagent-delegation");
      assert.ok(result > 0);
      assert.deepEqual(branch[result].details, card);
      assert.deepEqual(branch[result].content, []);
      assert.ok(branch.slice(result + 1).some(entry => entry.type === "message" && entry.message.role === "assistant"
        && entry.message.content.some(block => block.type === "text" && block.text === "Main agent summary (指标.md, lines 1–2)")));
      const summaryContext = globalThis.__eurekaSubagentChatFixture.context.messages;
      assert.deepEqual(getCurrentTools(summaryContext), []);
      assert.match(getCurrentSystemPrompt(summaryContext), /Interpret questions about ‘you’.*as questions about that subagent/);
      assert.match(JSON.stringify(summaryContext), /A local subagent finished.*指标\.md/);
      assert.deepEqual(await activeCodingTools(), originalTools);
      assert.equal(session.inner.sessionManager.getBranch().some(entry => entry.type === "custom_message" && entry.customType === "eureka-subagent-delegation"), false);

      finished = Promise.withResolvers();
      await main.send({ type: "prompt", message: "Ordinary main follow-up" });
      await finished.promise;
      const ordinaryContext = globalThis.__eurekaSubagentChatFixture.context.messages;
      assert.ok(getCurrentTools(ordinaryContext).some(tool => tool.name === "read"));
      assert.doesNotMatch(getCurrentSystemPrompt(ordinaryContext), /final reply for an explicit subagent command/);
      assert.doesNotMatch(JSON.stringify(ordinaryContext), /A local subagent finished the explicitly requested task/);

      cards.length = 0;
      finished = Promise.withResolvers();
      const childStarted = Promise.withResolvers();
      let providerStarts = 0;
      globalThis.__eurekaDelegationFixtureStarted = () => { providerStarts++; childStarted.resolve(); };
      const pending = main.send({ type: "prompt", message: "Wait for cancellation", delegateSubagentId: subagent.id });
      await Promise.race([childStarted.promise, finished.promise]);
      await main.send({ type: "abort" });
      await Promise.all([pending, finished.promise]);
      assert.equal(cards.at(-1)?.status, "stopped");
      assert.ok(cards.every(card => !card.text.includes("Late reply")));
      assert.equal(providerStarts, 1, "aborting the child avoids a main model request");

      const secondSubagent = writeSubagent(agentDir, { ...fields, name: "Second Partner", description: "Handles copywriting", skills: [], capabilities: [] });
      globalThis.__eurekaMultiBotIds = [subagent.id, secondSubagent.id];
      cards.length = 0;
      finished = Promise.withResolvers();
      await main.send({ type: "prompt", message: "Multi partner task", delegateSubagentIds: [subagent.id, secondSubagent.id] });
      await finished.promise;
      const completedMulti = cards.filter(card => card.status === "completed");
      assert.equal(completedMulti.length, 2);
      assert.deepEqual(completedMulti.map(card => card.botId).sort(), [subagent.id, secondSubagent.id].sort());
      assert.ok(completedMulti.every(card => card.request === "Multi partner task"));
      assert.deepEqual(completedMulti.map(card => card.task).sort(), ["Subtask for Alpha", "Subtask for Beta"]);
      const multiBranch = main.inner.sessionManager.getBranch();
      const persistedDelegations = multiBranch.filter(entry => entry.type === "message"
        && entry.message.role === "toolResult" && entry.message.toolName === "eureka_delegate_subagent");
      assert.equal(persistedDelegations.length, 2);
      assert.ok(persistedDelegations.every(entry => entry.message.details?.subagentDelegation?.status === "completed"));
      assert.deepEqual(await activeCodingTools(), originalTools);
      assert.equal((await main.send({ type: "get_tools" })).some(tool => tool.name === "eureka_delegate_subagent" && tool.active), false);
      delete globalThis.__eurekaMultiBotIds;
    } finally {
      clearTimeout(deadline);
      unsubscribe();
      main.destroy();
    }
  } finally {
    session.destroy();
  }
});
