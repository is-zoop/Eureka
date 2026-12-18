import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") },
});
const collection = await jiti.import("../../app/api/subagents/route.ts");
const item = await jiti.import("../../app/api/subagents/[id]/route.ts");
const catalog = await jiti.import("../../app/api/subagents/skills/route.ts");
const capabilities = await jiti.import("../../app/api/subagents/capabilities/route.ts");
const modelsCache = await jiti.import("../../server/models/models-cache.ts");
const avatarFile = await jiti.import("../../app/api/subagents/[id]/avatar/route.ts");
const { SUBAGENT_AVATAR_PRESETS } = await jiti.import("../../features/subagents/shared/subagent-avatar.ts");
const { SUBAGENT_TOOL_PRESETS, subagentToolPreset, subagentToolPermissions } = await jiti.import("../../features/subagents/shared/subagent-capabilities.ts");

function api(path = "", method = "GET", body, origin = "http://localhost") {
  return new Request(`http://localhost/api/subagents${path}`, {
    method,
    headers: { Host: "localhost", Origin: origin, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function installSkill(root, name, disabled = false) {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} fixture\n${disabled ? "disable-model-invocation: true\n" : ""}---\nInternal fixture instructions.\n`);
}

test("local subagent creation, edit and resource selections survive separate requests", async t => {
  const root = mkdtempSync(join(tmpdir(), "eureka-subagent-config-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(() => {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    modelsCache.invalidateModelsCache();
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    rmSync(root, { recursive: true, force: true });
  });

  const skillRoot = join(root, "skills");
  installSkill(skillRoot, "subagent-fixture-one");
  installSkill(skillRoot, "subagent-fixture-two");
  installSkill(skillRoot, "subagent-fixture-disabled", true);
  installSkill(skillRoot, "subagent-fixture-managed");
  installSkill(join(root, ".pi", "skills"), "subagent-fixture-project");
  writeFileSync(join(root, "eureka-haze-capabilities.json"), JSON.stringify({ version: 1, installs: [{
    type: "Skill", scope: "global", capabilityId: "managed-skill", name: "Managed fixture", version: "1",
    skillPath: join(skillRoot, "subagent-fixture-managed"),
  }] }));
  const marker = join(root, "extension-executed");
  mkdirSync(join(root, "extensions"));
  writeFileSync(join(root, "extensions", "fixture.ts"), `import { writeFileSync } from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(marker)}, 'ran'); }`);

  const initialList = await collection.GET(api());
  assert.equal(initialList.headers.get("cache-control"), "no-store");
  assert.deepEqual(await initialList.json(), { subagents: [] });
  const skillsResponse = await catalog.GET(api("/skills"));
  assert.equal(skillsResponse.status, 200);
  const { skills } = await skillsResponse.json();
  const fixtures = skills.filter(skill => skill.name.startsWith("subagent-fixture-"));
  assert.deepEqual(fixtures.map(skill => skill.name), ["subagent-fixture-managed", "subagent-fixture-one", "subagent-fixture-two"]);
  assert.deepEqual(Object.keys(fixtures[0]).sort(), ["description", "id", "name", "organizationCapability", "origin"]);
  assert.equal(fixtures[0].origin, "organization");
  assert.deepEqual(fixtures[0].organizationCapability, { capabilityId: "managed-skill" });
  assert.deepEqual(Object.keys(fixtures[1]).sort(), ["description", "id", "name", "origin"]);
  assert.equal(fixtures[1].origin, "local");
  assert.equal(existsSync(marker), false);
  const registryPath = join(root, "eureka-haze-capabilities.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  registry.installs[0].disabled = true;
  writeFileSync(registryPath, JSON.stringify(registry));
  const updatedCatalog = await (await catalog.GET(api("/skills"))).json();
  assert.ok(!updatedCatalog.skills.some(skill => skill.name === "subagent-fixture-managed"));
  registry.installs[0].disabled = false;
  writeFileSync(registryPath, JSON.stringify(registry));

  const model = { provider: "fixture-provider", modelId: "fixture-model" };
  await modelsCache.loadModelsWithCache(`global:${root}`, async () => ({
    modelList: [{ provider: model.provider, id: model.modelId, name: "Fixture model" }],
    defaultModel: model,
    thinkingLevels: { [`${model.provider}:${model.modelId}`]: ["off", "low", "medium"] },
  }));
  const input = { name: "  分析助手  ", description: "分析经营数据", systemPrompt: "  Keep this multiline prompt.\n\nInclude sources.\n", model, skillIds: fixtures.map(skill => skill.id) };
  writeFileSync(join(root, "mcp.json"), JSON.stringify({ mcpServers: { fixture: { url: "https://example.invalid/mcp" } } }));
  const { connectors } = await (await capabilities.GET(api("/capabilities"))).json();
  const connectorId = connectors.find(connector => connector.label === "fixture").id;
  const invalidConnector = await collection.POST(api("", "POST", { ...input, model: null, connectorIds: ["a".repeat(64)] }));
  assert.equal(invalidConnector.status, 400);
  assert.deepEqual(await invalidConnector.json(), { error: "invalidConnector" });
  const badReasoning = await collection.POST(api("", "POST", { ...input, thinkingLevel: "max" }));
  assert.equal(badReasoning.status, 400);
  assert.deepEqual(await badReasoning.json(), { error: "invalidThinkingLevel" });
  const toolPermissions = { knowledge: false, skills: true, mcpRead: true, mcpOther: false, scripts: true };
  const invalidPermissions = await collection.POST(api("", "POST", { ...input, toolPermissions: { ...toolPermissions, scripts: "true" } }));
  assert.equal(invalidPermissions.status, 400);
  const created = await collection.POST(api("", "POST", { ...input, thinkingLevel: "medium", connectorIds: [connectorId], toolPermissions }));
  assert.equal(created.status, 201);
  const { subagent } = await created.json();
  const context = { params: Promise.resolve({ id: subagent.id }) };
  const readStored = () => JSON.parse(readFileSync(join(root, "eureka-subagents", `${subagent.id}.json`), "utf8"));
  assert.deepEqual(readStored(), subagent);
  assert.deepEqual(subagent.toolPermissions, toolPermissions);
  assert.equal(subagentToolPreset(subagent.toolPermissions), undefined);
  assert.equal(subagent.name, "分析助手");
  assert.equal(subagent.systemPrompt, input.systemPrompt);
  assert.deepEqual(subagent.model, model);
  assert.equal(subagent.thinkingLevel, "medium");
  assert.deepEqual(subagent.connectorIds, [connectorId]);
  assert.deepEqual(subagent.skills.map(skill => skill.id), input.skillIds);

  const defaultCreated = await collection.POST(api("", "POST", { ...input, name: "默认模型助手", model: null, skillIds: [] }));
  assert.equal(defaultCreated.status, 201);
  const { subagent: defaultSubagent } = await defaultCreated.json();
  assert.deepEqual([defaultSubagent.model, defaultSubagent.skills], [null, []]);
  assert.equal(defaultSubagent.thinkingLevel, undefined);
  assert.deepEqual(defaultSubagent.connectorIds, []);
  assert.deepEqual(defaultSubagent.toolPermissions, SUBAGENT_TOOL_PRESETS.default);
  assert.equal(subagentToolPreset(subagentToolPermissions({ capabilities: [{ kind: "mcp" }] })), "default");

  // A removed skill and model can remain selected while other fields are edited.
  writeFileSync(join(skillRoot, "subagent-fixture-one", "SKILL.md"), "---\nname: subagent-fixture-one\ndescription: disabled\ndisable-model-invocation: true\n---\n");
  modelsCache.invalidateModelsCache();
  const edited = await item.PATCH(api(`/${subagent.id}`, "PATCH", { ...input, name: "更新后的助手", updatedAt: subagent.updatedAt }), context);
  assert.equal(edited.status, 200);
  const { subagent: changed } = await edited.json();
  assert.equal(changed.id, subagent.id);
  assert.equal(changed.createdAt, subagent.createdAt);
  assert.ok(changed.updatedAt > subagent.updatedAt);
  assert.deepEqual(changed.skills, subagent.skills);
  assert.equal(changed.thinkingLevel, "medium");
  assert.deepEqual(changed.connectorIds, [connectorId]);
  assert.deepEqual(changed.toolPermissions, toolPermissions);
  assert.deepEqual(await (await item.GET(api(`/${subagent.id}`), context)).json(), { subagent: changed });
  assert.deepEqual(readStored(), changed);
  const { subagents } = await (await collection.GET(api())).json();
  assert.deepEqual(subagents.map(agent => agent.name), ["更新后的助手", "默认模型助手"]);
  assert.ok(subagents.every(agent => !("systemPrompt" in agent)));

  const stalePatch = await item.PATCH(api(`/${subagent.id}`, "PATCH", { ...input, updatedAt: subagent.updatedAt }), context);
  assert.equal(stalePatch.status, 409);
  assert.deepEqual(readStored(), changed);
  const invalid = await collection.POST(api("", "POST", { ...input, model: null, skillIds: ["a".repeat(64)] }));
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "invalidSkill" });
  assert.equal((await collection.POST(api("", "POST", { ...input, name: " " }))).status, 400);
  assert.equal((await collection.POST(api("", "POST", input, "https://other.invalid"))).status, 403);
  assert.equal((await item.GET(api("/invalid"), { params: Promise.resolve({ id: "../auth" }) })).status, 404);

  const reset = await item.PATCH(api(`/${subagent.id}`, "PATCH", { ...input, model: null, thinkingLevel: null, connectorIds: [], updatedAt: changed.updatedAt }), context);
  assert.equal(reset.status, 200);
  const { subagent: resetProfile } = await reset.json();
  assert.equal(resetProfile.thinkingLevel, null);
  assert.deepEqual(resetProfile.connectorIds, []);
});

test("subagent presets and uploaded avatars persist without putting image data in the profile API", async t => {
  const root = mkdtempSync(join(tmpdir(), "eureka-subagent-avatars-"));
  const oldDirectory = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  t.after(() => {
    if (oldDirectory === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldDirectory;
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
    rmSync(root, { recursive: true, force: true });
  });

  assert.deepEqual(readdirSync(resolve("public/icons/bot-avatars")).filter(name => name.endsWith(".svg")).sort(),
    SUBAGENT_AVATAR_PRESETS.map(id => `${id}.svg`));
  const input = { name: "Avatar fixture", description: "Pick an image", systemPrompt: "Answer clearly", model: null, skillIds: [] };
  const preset = { kind: "preset", id: SUBAGENT_AVATAR_PRESETS[0] };
  assert.equal((await collection.POST(api("", "POST", { ...input, avatar: { kind: "preset", id: "../other" } }))).status, 400);
  const { subagent } = await (await collection.POST(api("", "POST", { ...input, avatar: preset }))).json();
  assert.deepEqual(subagent.avatar, preset);
  const context = { params: Promise.resolve({ id: subagent.id }) };
  const path = `/${subagent.id}`;
  const patch = (checkpoint, newFields) => item.PATCH(api(path, "PATCH", { ...input, ...newFields, updatedAt: checkpoint.updatedAt }), context);

  function chunk(type, data) {
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length, 0);
    chunk.write(type, 4, "ascii");
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, chunk.length - 4)), chunk.length - 4);
    return chunk;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr.set([8, 6], 8);
  const image = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([0, 90, 93, 107, 255]))), chunk("IEND", Buffer.alloc(0))]);
  const invalid = await patch(subagent, { avatar: { kind: "upload", data: Buffer.from("<svg/>").toString("base64") } });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "invalidAvatar" });
  const response = await patch(subagent, { avatar: { kind: "upload", data: image.toString("base64") } });
  assert.equal(response.status, 200);
  const { subagent: uploaded } = await response.json();
  assert.equal(uploaded.avatar.kind, "upload");
  assert.match(uploaded.avatar.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(uploaded.avatar).sort(), ["kind", "revision"]);
  const list = await (await collection.GET(api())).json();
  assert.deepEqual(list.subagents[0].avatar, uploaded.avatar);
  const assetUrl = `${path}/avatar?v=${uploaded.avatar.revision}`;
  const asset = await avatarFile.GET(api(assetUrl), context);
  assert.equal(asset.headers.get("content-type"), "image/png");
  assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), image);
  assert.equal((await avatarFile.GET(api(assetUrl, "GET", undefined, "https://other.invalid"), context)).status, 403);
  assert.equal((await patch(subagent, { avatar: null })).status, 409);
  const { subagent: retained } = await (await patch(uploaded, { description: "Updated by an older client" })).json();
  assert.deepEqual(retained.avatar, uploaded.avatar);
  const { subagent: reset } = await (await patch(retained, { avatar: null })).json();
  assert.equal(reset.avatar, undefined);
  assert.equal((await avatarFile.GET(api(assetUrl), context)).status, 404);
});
