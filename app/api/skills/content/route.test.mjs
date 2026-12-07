import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

test("the local skill detail reads its own documents and guards source edits", async t => {
  const root = resolve(mkdtempSync(join(tmpdir(), "eureka-local-skill-content-")));
  const agentDir = join(root, "agent"), cwd = join(root, "project");
  const skillDir = join(cwd, ".agents", "skills", "example");
  const filePath = join(skillDir, "SKILL.md"), otherPath = join(cwd, "private.md");
  const original = "---\r\nname: example\r\ndescription: Example skill\r\n---\r\nOriginal skill body\r\n";
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(filePath, original);
  writeFileSync(otherPath, "private data");
  writeFileSync(join(skillDir, "CHANGELOG.md"), "# Changes");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR, previousCache = globalThis.__piAllowedRootsCache;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  globalThis.__piAllowedRootsCache = { roots: new Set([cwd]), expiresAt: Date.now() + 120000 };
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    globalThis.__piAllowedRootsCache = previousCache;
    assert.equal(dirname(root), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  });
  const { GET, PUT } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./route.ts");
  const url = (file = filePath) => `http://localhost/api/skills/content?${new URLSearchParams({ cwd, filePath: file })}`;
  const headers = { host: "localhost" };
  const get = (file) => GET(new Request(url(file), { headers }));
  const response = await get();
  assert.equal(response.status, 200, await response.clone().text());
  const initial = await response.json();
  assert.equal(initial.source, original);
  assert.deepEqual(initial.documents, { quickStart: "", readme: "Original skill body" });
  assert.equal(initial.changelog, "# Changes");
  assert.equal((await get(otherPath)).status, 404);

  writeFileSync(join(skillDir, "README.md"), "Separate readme");
  writeFileSync(join(skillDir, "quick_start.md"), "Quick guide");
  const updated = original.replace("Original skill body", "Revised instructions");
  const put = (body, requestHeaders = {}) => PUT(new Request(url(), { method: "PUT",
    headers: { ...headers, "content-type": "text/plain;charset=utf-8", "if-match": initial.revision, ...requestHeaders }, body }));
  assert.equal((await put(updated, { origin: "https://elsewhere.test" })).status, 403);
  assert.equal((await put("missing description")).status, 422);
  const saved = await put(updated);
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual((await saved.json()).documents, { quickStart: "Quick guide", readme: "Separate readme" });
  assert.equal((await put(original)).status, 409);
  assert.equal(readFileSync(filePath, "utf8"), updated);
});
