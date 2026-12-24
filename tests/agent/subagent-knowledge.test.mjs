import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true,
  alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") } });
const collection = await jiti.import("../../app/api/subagents/[id]/knowledge/route.ts");
const { writeSubagent, getSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
const { libraryBindings, permits, validScopes } = await jiti.import("../../features/subagents/server/subagent-knowledge.ts");
const { searchPayload } = await jiti.import("../../features/subagents/server/subagent-haze.ts");
const { knowledgeResult } = await jiti.import("../../features/subagents/server/subagent-joint-search.ts");
const { createSubagentKnowledgeTool } = await jiti.import("../../features/subagents/server/subagent-knowledge-tool.ts");
const { listProjectFiles, previewProjectFile } = await jiti.import("../../features/remote-access/server/files.ts");

const scopes = [{ id: 1, documents: null }, { id: 2, documents: [3, 4] }];

test("document scopes constrain both the request and returned passages", () => {
  assert.deepEqual(searchPayload(scopes, "check"), {
    knowledge_base_ids: [1, 2], document_ids_by_base: { 2: [3, 4] }, query: "check", limit: 5,
  });
  assert.ok(permits(scopes, 1, 123));
  assert.ok(permits(scopes, 2, 4));
  assert.ok(!permits(scopes, 2, 123));
  assert.ok(!permits(scopes, 3, 4));
  assert.ok(!permits(scopes, 1, undefined));
  for (const documents of [[], undefined, [0], [1, 1], [null], ["1"]]) {
    assert.equal(validScopes([{ id: 1, documents }]), false);
  }
  assert.equal(validScopes([...scopes, ...scopes]), false);
  const result = knowledgeResult({ hits: [{ text: "a".repeat(800) }, { text: "b".repeat(800) }, { text: "c" }] });
  assert.deepEqual(result.excerpts.map(hit => hit.text.length), [800, 1]);
  assert.ok(knowledgeResult({ hits: [], libraries: Array.from({ length: 100 }, (_, id) => ({ id, name: "x".repeat(200) })) }).truncated);
});

test("legacy local files are ignored and private, bindings are isolated and version checked", async t => {
  const root = await mkdtemp(join(tmpdir(), "eureka-subagent-knowledge-"));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const fields = { name: "Research", description: "Read references", systemPrompt: "Use available references", model: null, skills: [] };
  const { id } = writeSubagent(root, fields);
  const { id: other } = writeSubagent(root, { ...fields, name: "Other" });
  assert.equal(collection.POST, undefined);
  const privateRoot = join(root, "eureka-subagent-knowledge");
  await mkdir(privateRoot);
  await writeFile(join(privateRoot, id + ".json"), "never parse legacy files");
  const tool = createSubagentKnowledgeTool(root, id);
  const lookup = async () => JSON.parse((await tool.execute("lookup", { query: "private" }, undefined, undefined, { sessionManager: {} })).content[0].text);
  assert.deepEqual(await lookup(), { excerpts: [] });
  assert.ok((await listProjectFiles(root, "")).every(row => row.name !== "eureka-subagent-knowledge"));
  await assert.rejects(previewProjectFile(privateRoot, id + ".json"));
  const key = createHash("sha256").update(JSON.stringify(["issuer", "me"])).digest("hex");
  await writeFile(join(privateRoot, id + ".haze.json"), JSON.stringify({ [key]: [1] }));
  const store = libraryBindings(root, id, "issuer", "me");
  assert.deepEqual(store.scopes(), scopes.slice(0, 1));
  store.save(scopes, store.scopes());
  assert.throws(() => store.save([], []), /editConflict/);
  assert.deepEqual(store.scopes(), scopes);
  assert.deepEqual(libraryBindings(root, id, "issuer", "other").scopes(), []);
  assert.deepEqual(libraryBindings(root, other, "issuer", "me").scopes(), []);
  assert.equal((await lookup()).haze, "login_required");
  const permissions = { knowledge: false, skills: true, mcpRead: true, mcpOther: false, scripts: false };
  writeSubagent(root, { ...fields, toolPermissions: permissions }, getSubagent(root, id));
  assert.equal((await lookup()).haze, "login_required");
  writeSubagent(root, { ...fields, toolPermissions: { ...permissions, skills: false, mcpRead: false } }, getSubagent(root, id));
  await assert.rejects(lookup(), /已关闭知识库/);
  const legacy = await jiti.import("../../app/api/subagents/[id]/knowledge/[documentId]/route.ts");
  const remove = origin => legacy.DELETE(new Request("http://localhost/api/subagents/" + id + "/knowledge/old", {
    method: "DELETE", headers: { Host: "localhost", Origin: origin },
  }));
  assert.equal((await remove("http://localhost")).status, 410);
  assert.equal((await remove("https://other.invalid")).status, 403);
});
