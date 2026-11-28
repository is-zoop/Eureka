import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const source = await readFile(new URL("../../features/chat/client/useAgentSession.ts", import.meta.url), "utf8");
const { getCachedModelCatalog, getCatalogDefaultModel, getCatalogThinkingPin, loadModelCatalog } =
  await createJiti(import.meta.url, { tsconfigPaths: true }).import("../../features/chat/client/model-catalog-cache.ts");

function catalog(id, pin) {
  return {
    models: { ["test:" + id]: id },
    modelList: [{ id, name: id, provider: "test" }],
    defaultModel: { modelId: id, provider: "test" },
    thinkingLevelPins: { ["test/" + id]: pin },
  };
}

test("same-directory composers can display the previous default while a shared refresh runs", async (t) => {
  const cwd = "/project-a";
  const older = catalog("previous", "high");
  const next = catalog("updated", "medium");
  const pending = Promise.withResolvers();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 1 ? Response.json(older) : pending.promise);

  assert.equal(getCachedModelCatalog(cwd), undefined);
  await loadModelCatalog(cwd);
  const refresh = loadModelCatalog(cwd);
  assert.equal(loadModelCatalog(cwd), refresh);
  const cached = getCachedModelCatalog(cwd);
  const defaultModel = getCatalogDefaultModel(cached);
  assert.deepEqual(defaultModel, older.defaultModel);
  assert.equal(getCatalogThinkingPin(cached, defaultModel), "high");
  assert.equal(getCachedModelCatalog("/project-b"), undefined);
  pending.resolve(Response.json(next));
  await refresh;
  assert.deepEqual(getCatalogDefaultModel(getCachedModelCatalog(cwd)), next.defaultModel);
  assert.equal(calls, 2);
});

test("a failed refresh retains the previous default but a valid empty catalog clears it", async (t) => {
  const cwd = "/project-refresh";
  const previous = catalog("previous", "high");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) return Response.json(previous);
    if (calls === 2) return Response.json({ models: {}, modelList: [], modelError: "Model list temporarily unavailable" });
    return Response.json({ models: {}, modelList: [] });
  });
  await loadModelCatalog(cwd);
  await assert.rejects(loadModelCatalog(cwd, true), /temporarily unavailable/);
  assert.deepEqual(getCachedModelCatalog(cwd), previous);
  await loadModelCatalog(cwd);
  assert.equal(getCatalogDefaultModel(getCachedModelCatalog(cwd)), null);
});

test("new-session startup sends only explicit browser overrides", () => {
  const ensureSource = source.slice(
    source.indexOf("const ensureNewSession"),
    source.indexOf("const loadSlashCommands"),
  );

  assert.match(ensureSource, /const selectedModel = newSessionModelOverrideRef\.current;/);
  assert.doesNotMatch(ensureSource, /newSessionModel \?\? newSessionDefaultModel/);
  assert.match(ensureSource, /const selectedThinkingLevel = thinkingLevelOverrideRef\.current;/);
  assert.doesNotMatch(ensureSource, /thinkingLevel !== "auto"/);
});

test("new-session startup adopts server state only while explicit overrides are unchanged", () => {
  const ensureSource = source.slice(
    source.indexOf("const ensureNewSession"),
    source.indexOf("const loadSlashCommands"),
  );

  assert.match(
    ensureSource,
    /result\.model && newSessionModelOverrideRef\.current === selectedModel/,
  );
  assert.match(ensureSource, /setPendingModel\(result\.model\)/);
  assert.match(ensureSource, /setNewSessionDefaultModel\(result\.model\)/);
  assert.match(
    ensureSource,
    /thinkingLevelOverrideRef\.current === selectedThinkingLevel/,
  );
  assert.match(ensureSource, /setThinkingLevel\(result\.thinkingLevel\)/);
});

test("model-list refresh does not overwrite a live session or explicit thinking override", () => {
  const loadModelsSource = source.slice(
    source.indexOf("const loadModels = useCallback"),
    source.indexOf("const handleBuiltinSlashCommand"),
  );

  assert.match(loadModelsSource, /if \(isNew && !sessionIdRef\.current\)/);
  assert.match(
    loadModelsSource,
    /thinkingLevelOverrideRef\.current === null/,
  );
  assert.match(loadModelsSource, /setThinkingLevel\(\(pinned[\s\S]*\?\? "auto"\)/);
});
