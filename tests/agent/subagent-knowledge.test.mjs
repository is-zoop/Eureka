import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const collection = await jiti.import("../../app/api/subagents/[id]/knowledge/route.ts");
const item = await jiti.import("../../app/api/subagents/[id]/knowledge/[documentId]/route.ts");
const { getSubagent, writeSubagent } = await jiti.import("../../features/subagents/server/subagent-store.ts");
const { searchSubagentKnowledge } = await jiti.import("../../features/subagents/server/subagent-knowledge.ts");
const { createSubagentKnowledgeTool } = await jiti.import("../../features/subagents/server/subagent-knowledge-tool.ts");
const { listProjectFiles, previewProjectFile } = await jiti.import("../../features/remote-access/server/files.ts");

function route(id, method = "GET", body, documentId, origin = "http://localhost") {
  const request = new Request(`http://localhost/api/subagents/${id}/knowledge`, {
    method,
    headers: { Host: "localhost", Origin: origin, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (documentId ? item.DELETE : collection[method])(request, { params: Promise.resolve({ id, documentId }) });
}

const upload = (id, name, content) => route(id, "POST", { name, content: Buffer.from(content).toString("base64") });

test("knowledge imports stay private, remain individually searchable, and can be removed", async t => {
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
  assert.deepEqual(await (await route(id)).json(), { documents: [] });
  assert.equal((await route(id, "GET", undefined, undefined, "https://other.invalid")).status, 403);
  assert.equal((await route("missing")).status, 404);

  const name = "指标口径.md";
  const text = `# 指标口径\r\n\r\n退款率 = 已退款订单数 / 付款订单数\r\n`;
  const imported = await upload(id, name, text);
  assert.equal(imported.status, 201);
  const { document } = await imported.json();
  assert.equal(document.name, name);
  assert.equal(document.size, Buffer.byteLength(text));
  assert.deepEqual(Object.keys(document).sort(), ["id", "importedAt", "name", "size"]);
  assert.deepEqual((await (await upload(id, name, text)).json()).document, document);
  assert.equal((await upload(id, name, "new definition")).status, 409);
  assert.equal((await upload(id, "../outside.txt", "x")).status, 415);
  assert.equal((await upload(id, "unsupported.pdf", "x")).status, 415);
  assert.equal((await upload(id, "invalid.txt", Buffer.from([0xc0, 0xaf]))).status, 415);
  assert.equal((await upload(id, "too-big.txt", Buffer.alloc(128 * 1024 + 1, "x"))).status, 413);
  const [manual, independent] = await Promise.all([
    upload(id, "Manual.txt", "Before opening the dashboard, check the region filter."),
    upload(other, "Private.txt", "退款率应以此处的私有数据为准。"),
  ]);
  assert.equal(manual.status, 201);
  assert.equal(independent.status, 201);
  const reopened = await (await route(id)).json();
  assert.equal(reopened.documents.length, 2);
  assert.ok(!JSON.stringify(reopened).includes("已退款订单数"));
  assert.deepEqual(searchSubagentKnowledge(root, id, ""), { documents: [name, "Manual.txt"], excerpts: [] });
  const result = searchSubagentKnowledge(root, id, "退款率");
  assert.equal(result.excerpts[0].name, name);
  assert.equal(result.excerpts[0].startLine, 1);
  assert.match(result.excerpts[0].text.split("\n")[2], /已退款订单数/);
  assert.doesNotMatch(JSON.stringify(result), /私有数据/);
  assert.equal(searchSubagentKnowledge(root, id, "region filter").excerpts[0].name, "Manual.txt");
  const tool = createSubagentKnowledgeTool(root, id);
  const lookup = () => tool.execute("lookup", { query: "退款率" }, undefined, undefined, { sessionManager: {} });
  assert.equal(JSON.parse((await lookup()).content[0].text).excerpts[0].name, name);
  writeSubagent(root, { ...fields, toolPermissions: { knowledge: false, skills: true, mcpRead: true, mcpOther: false, scripts: false } }, getSubagent(root, id));
  await assert.rejects(lookup(), /已关闭知识库/);
  assert.equal((await route(id)).status, 200);
  assert.deepEqual(searchSubagentKnowledge(root, other, "region filter"), { excerpts: [] });
  assert.equal((await route(other, "DELETE", undefined, document.id)).status, 404);

  for (let index = 2; index < 20; index++) assert.equal((await upload(id, `File ${index}.txt`, "content")).status, 201);
  assert.equal((await upload(id, "Extra.txt", "content")).status, 409);
  const privateRoot = join(root, "eureka-subagent-knowledge");
  await mkdir(join(root, "project"));
  await mkdir(join(root, "sessions"));
  await writeFile(join(root, "sessions", "chat.jsonl"), "Private transcript");
  await writeFile(join(root, "project", "shared.txt"), "Shared project file");
  assert.ok((await listProjectFiles(root, "")).every(row => !["eureka-subagent-knowledge", "sessions"].includes(row.name)));
  await assert.rejects(previewProjectFile(privateRoot, `${id}.json`));
  await assert.rejects(previewProjectFile(root, "sessions/chat.jsonl"));
  assert.equal((await previewProjectFile(root, "project/shared.txt")).text, "Shared project file");

  const removed = await route(id, "DELETE", undefined, document.id);
  assert.equal(removed.status, 200);
  assert.deepEqual((await removed.json()).document, document);
  assert.deepEqual(searchSubagentKnowledge(root, id, "退款率"), { excerpts: [] });
  assert.equal(searchSubagentKnowledge(root, other, "退款率").excerpts[0].name, "Private.txt");
});
