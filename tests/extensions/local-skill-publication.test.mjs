import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { bundleLocalSkill } = await jiti.import("../../features/extensions/server/local-skill-bundle.ts");
const {
  LocalSkillPublication,
  SkillPublicationStore,
  skillPublicationKey,
} = await jiti.import("../../features/extensions/server/local-skill-publication.ts");
const { HazePublishError } = await jiti.import("../../server/extensions/haze-publishing.ts");

function readZipEntryNames(archive) {
  const names = [];
  let offset = 0;
  while (offset + 4 <= archive.length) {
    const sig = archive.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compSize = archive.readUInt32LE(offset + 18);
    const nameLen = archive.readUInt16LE(offset + 26);
    const extraLen = archive.readUInt16LE(offset + 28);
    const name = archive.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    names.push(name);
    offset += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

function makeContext(overrides = {}) {
  return {
    user: { id: 7, name: "Alice" },
    actions: { read: true, create: true, update: true, version: true, submit_review: true, publish: true },
    categories: [{ id: 10, name: "Ops" }, { id: 11, name: "Data" }],
    field_rules: {
      name: { maxLength: 100 },
      code: { maxLength: 50 },
      description: { maxLength: 300 },
      tags: { maxItems: 30 },
    },
    uploads: {
      package_max_bytes: 2 * 1024 * 1024,
      documentation_max_bytes: 2 * 1024 * 1024,
      icon_max_bytes: 512 * 1024,
      token_ttl_seconds: 600,
      icon_formats: ["image/png", "image/jpeg", "image/webp"],
    },
    ...overrides,
  };
}

function makeMockClient(initialRemote = null) {
  let remote = initialRemote;
  const uploads = [];
  const requests = [];
  let nextFail = null;

  const client = {
    uploads,
    requests,
    setRemote(next) { remote = next; },
    failNext(error) { nextFail = error; },
    async upload(kind, bytes, filename, mime, capabilityType) {
      uploads.push({ kind, bytes, filename, mime, capabilityType });
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const token = `${kind[0]}tok${String(uploads.length).padStart(28, "0")}`;
      return {
        upload_token: token,
        sha256,
        compatibility: kind === "package" ? { compatible: true } : undefined,
      };
    },
    async request(path, method = "GET", body, idempotencyKey) {
      requests.push({ path, method, body, idempotencyKey });
      if (nextFail) {
        const error = nextFail;
        nextFail = null;
        throw error;
      }
      if (method === "GET" && remote && path === `/api/developer/capabilities/${remote.id}`) {
        return remote;
      }
      if (method === "POST" && path === "/api/developer/capabilities") {
        const lastPkg = [...uploads].reverse().find(u => u.kind === "package");
        const lastDoc = [...uploads].reverse().find(u => u.kind === "documentation");
        remote = {
          id: 42,
          owner_id: 7,
          code: body.code,
          name: body.name,
          description: body.description,
          category_id: body.category_id,
          tags: body.tags,
          type: body.type,
          version: body.version,
          status: "draft",
          revision: 1,
          is_listed: false,
          published_version: null,
          pending_version: null,
          pending_status: null,
          review_comment: null,
          eureka_automation_id: null,
          package: lastPkg ? { sha256: createHash("sha256").update(lastPkg.bytes).digest("hex") } : null,
          documentation: lastDoc ? { sha256: createHash("sha256").update(lastDoc.bytes).digest("hex") } : null,
          icon: null,
        };
        return remote;
      }
      if (method === "PATCH" && remote && path === `/api/developer/capabilities/${remote.id}`) {
        const lastDoc = [...uploads].reverse().find(u => u.kind === "documentation");
        remote = {
          ...remote,
          name: body.name ?? remote.name,
          description: body.description ?? remote.description,
          category_id: body.category_id ?? remote.category_id,
          tags: body.tags ?? remote.tags,
          revision: remote.revision + 1,
          documentation: lastDoc ? { sha256: createHash("sha256").update(lastDoc.bytes).digest("hex") } : remote.documentation,
        };
        return remote;
      }
      if (method === "POST" && remote && path === `/api/developer/capabilities/${remote.id}/versions`) {
        const lastPkg = [...uploads].reverse().find(u => u.kind === "package");
        const lastDoc = [...uploads].reverse().find(u => u.kind === "documentation");
        remote = {
          ...remote,
          name: body.name ?? remote.name,
          description: body.description ?? remote.description,
          category_id: body.category_id ?? remote.category_id,
          tags: body.tags ?? remote.tags,
          version: body.version,
          pending_version: body.version,
          pending_status: "draft",
          revision: remote.revision + 1,
          package: lastPkg ? { sha256: createHash("sha256").update(lastPkg.bytes).digest("hex") } : remote.package,
          documentation: lastDoc ? { sha256: createHash("sha256").update(lastDoc.bytes).digest("hex") } : remote.documentation,
        };
        return remote;
      }
      if (method === "POST" && remote && path.startsWith(`/api/developer/capabilities/${remote.id}/submit-review`)) {
        remote = {
          ...remote,
          status: remote.published_version ? remote.status : "pending_review",
          pending_status: remote.pending_version ? "pending_review" : null,
          revision: remote.revision + 1,
        };
        return remote;
      }
      if (method === "POST" && remote && path.startsWith(`/api/developer/capabilities/${remote.id}/publish`)) {
        remote = {
          ...remote,
          status: "published",
          is_listed: true,
          published_version: remote.version,
          pending_version: null,
          pending_status: null,
          revision: remote.revision + 1,
        };
        return remote;
      }
      if (method === "POST" && remote && path.startsWith(`/api/developer/capabilities/${remote.id}/offline`)) {
        remote = {
          ...remote,
          status: "offline",
          is_listed: false,
          revision: remote.revision + 1,
        };
        return remote;
      }
      throw new HazePublishError(`Unexpected request: ${method} ${path}`, 404, 4042);
    },
  };
  return client;
}

test("bundleLocalSkill packs directory skill with nested files and skips ignored/symlink entries", () => {
  const root = mkdtempSync(join(tmpdir(), "eureka-skill-dir-"));
  try {
    const skillDir = join(root, "daily-brief");
    mkdirSync(join(skillDir, "scripts"), { recursive: true });
    mkdirSync(join(skillDir, ".git"), { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: Daily Brief\ndescription: Generate a morning briefing\n---\n\n# Daily Brief\n\nFollow the checklist.\n",
    );
    writeFileSync(join(skillDir, "scripts", "run.py"), "print('ok')\n");
    writeFileSync(join(skillDir, "README.md"), "# README\nDetailed usage.\n");
    writeFileSync(join(skillDir, "quick_start.md"), "# Quick Start\nStep 1.\n");
    writeFileSync(join(skillDir, "CHANGELOG.md"), "## 1.0.0\nInitial.\n");
    writeFileSync(join(skillDir, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(skillDir, ".env.local"), "SECRET=123\n");
    try {
      symlinkSync(join(skillDir, "README.md"), join(skillDir, "link.md"));
    } catch {
      // Symlinks may require elevated privileges on some Windows setups
    }

    const bundle = bundleLocalSkill(join(skillDir, "SKILL.md"), "fallback");
    assert.equal(bundle.skillName, "Daily Brief");
    assert.equal(bundle.description, "Generate a morning briefing");
    assert.match(bundle.readme, /Detailed usage/);
    assert.match(bundle.quickStart, /Step 1/);
    assert.match(bundle.changelog, /Initial/);

    const entries = readZipEntryNames(bundle.archive);
    assert.ok(entries.includes("SKILL.md"));
    assert.ok(entries.includes("scripts/run.py"));
    assert.ok(entries.includes("README.md"));
    assert.ok(!entries.some(name => name.startsWith(".git/")));
    assert.ok(!entries.includes(".env.local"));
    assert.ok(!entries.includes("link.md"));

    // Deterministic archive bytes & digest across calls
    const bundle2 = bundleLocalSkill(join(skillDir, "SKILL.md"), "fallback");
    assert.equal(bundle2.digest, bundle.digest);
    assert.ok(bundle2.archive.equals(bundle.archive));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bundleLocalSkill packs a standalone single-file .md skill as root SKILL.md without sibling files", () => {
  const root = mkdtempSync(join(tmpdir(), "eureka-skill-solo-"));
  try {
    const soloPath = join(root, "solo-skill.md");
    writeFileSync(soloPath, "---\nname: Solo Skill\ndescription: Single file skill\n---\n\nUse this carefully.\n");
    writeFileSync(join(root, "other-skill.md"), "# Unrelated skill\n");
    writeFileSync(join(root, "secret.txt"), "do not include\n");

    const bundle = bundleLocalSkill(soloPath, "solo-skill");
    assert.equal(bundle.skillName, "Solo Skill");
    assert.equal(bundle.description, "Single file skill");
    assert.equal(bundle.files.size, 1);
    assert.deepEqual(readZipEntryNames(bundle.archive), ["SKILL.md"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("LocalSkillPublication covers create, submit-review, publish, offline, live metadata, new version, and retry recovery", async () => {
  const root = mkdtempSync(join(tmpdir(), "eureka-skill-pub-"));
  const agentDir = join(root, "agent");
  const skillDir = join(root, "skills", "ops-helper");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(skillDir, { recursive: true });
  const skillFile = join(skillDir, "SKILL.md");
  writeFileSync(skillFile, "---\nname: Ops Helper\ndescription: Ops assistant\n---\n\n# Ops Helper\nHelp operators.\n");
  writeFileSync(join(skillDir, "quick_start.md"), "Run /ops-helper\n");

  try {
    const bundle = bundleLocalSkill(skillFile, "ops-helper");
    const ownerKey = createHash("sha256").update("owner:7").digest("hex");
    const skillKey = skillPublicationKey(bundle.realFilePath);
    const store = new SkillPublicationStore(agentDir, ownerKey, skillKey, "https://haze.example", "user-7", () => {});
    const client = makeMockClient();
    const context = makeContext();

    const makeService = (currentBundle = bundle) => new LocalSkillPublication({
      store,
      bundle: currentBundle,
      client,
      context,
      check: () => {},
      assertCurrent: async () => {},
    });

    // 1. Initial load (inside store.locked)
    const initial = await store.locked(() => makeService().load(), { wait: true });
    assert.equal(initial.draft.version, "1.0.0");
    assert.equal(initial.draft.name, "Ops Helper");
    assert.equal(initial.canSave, true);
    assert.equal(initial.canSubmit, false);
    assert.equal(initial.canPublish, false);
    assert.equal(initial.canOffline, false);

    // 2. Save remote creates type="skill" capability and uploads package with capabilityType="skill"
    const svc1 = makeService();
    await svc1.load();
    const created = await svc1.saveRemote({
      ...initial.draft,
      categoryId: 10,
      tags: ["ops"],
    }, false);
    assert.equal(created.remote?.type, "skill");
    assert.equal(created.remote?.status, "draft");
    assert.equal(created.saved, true);
    assert.equal(created.canSubmit, true);
    assert.equal(client.uploads.find(u => u.kind === "package")?.capabilityType, "skill");
    const createReq = client.requests.find(r => r.method === "POST" && r.path === "/api/developer/capabilities");
    assert.equal(createReq?.body.type, "skill");
    assert.equal(createReq?.body.target, "eureka");
    assert.ok(createReq?.idempotencyKey);

    // 3. Submit review
    const submitted = await svc1.transition("submit-review");
    assert.equal(submitted.remote?.status, "pending_review");
    assert.equal(submitted.canSubmit, false);

    // 4. Simulate Haze approval -> publish
    client.setRemote({ ...submitted.remote, status: "approved", revision: submitted.remote.revision + 1 });
    const svc2 = makeService();
    const approved = await svc2.load();
    assert.equal(approved.canPublish, true);
    const published = await svc2.transition("publish");
    assert.equal(published.remote?.status, "published");
    assert.equal(published.remote?.is_listed, true);
    assert.equal(published.canOffline, true);

    // 5. Same version rejected without allowLiveMetadata
    await assert.rejects(
      () => svc2.saveRemote({ ...published.draft, version: "1.0.0" }, false),
      /提高版本号/,
    );

    // 6. Live metadata update allowed when allowLiveMetadata=true and archive unchanged
    const metaUpdated = await svc2.saveRemote({
      ...published.draft,
      version: "1.0.0",
      description: "Updated live description",
    }, true);
    assert.equal(metaUpdated.remote?.description, "Updated live description");

    // 7. Offline then re-publish
    const offlined = await svc2.transition("offline");
    assert.equal(offlined.remote?.status, "offline");
    assert.equal(offlined.canOffline, false);
    assert.equal(offlined.canPublish, true);
    const republished = await svc2.transition("publish");
    assert.equal(republished.remote?.status, "published");

    // 8. Bump version + changelog with retry recovery after transient 503
    client.failNext(new HazePublishError("Upstream unavailable", 503));
    await assert.rejects(
      () => svc2.saveRemote({
        ...republished.draft,
        version: "1.0.1",
        changelog: "Added new checklist steps",
      }, false),
      /Upstream unavailable/,
    );
    const failedReq = client.requests.at(-1);
    assert.equal(failedReq?.path, "/api/developer/capabilities/42/versions");

    const svc3 = makeService();
    const pendingView = await svc3.load();
    assert.equal(pendingView.retryPending, true);
    assert.equal(pendingView.canSave, false);

    const recovered = await svc3.retry();
    assert.equal(recovered.retryPending, false);
    assert.equal(recovered.remote?.pending_version, "1.0.1");
    assert.equal(recovered.canSubmit, true);
    const retryReq = client.requests.findLast(r => r.path === "/api/developer/capabilities/42/versions");
    assert.equal(retryReq?.idempotencyKey, failedReq?.idempotencyKey);

    // 9. Reject remote capability whose type !== "skill"
    client.setRemote({ ...recovered.remote, type: "plugin" });
    await assert.rejects(() => makeService().load(), /归属、类型或修订号不一致/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("LocalSkillPublication.generate sends bounded skill sources to AI and updates draft without changing version or bound slug", async () => {
  const root = mkdtempSync(join(tmpdir(), "eureka-skill-ai-"));
  const agentDir = join(root, "agent");
  const skillDir = join(root, "skills", "code-reviewer");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(join(skillDir, "scripts"), { recursive: true });
  const skillFile = join(skillDir, "SKILL.md");
  writeFileSync(skillFile, "---\nname: Code Reviewer\ndescription: Review pull requests\n---\n\n# Code Reviewer\nCheck diffs.\n");
  writeFileSync(join(skillDir, "scripts", "lint.py"), "print('lint')\n");

  try {
    const bundle = bundleLocalSkill(skillFile, "code-reviewer");
    const ownerKey = createHash("sha256").update("owner:7").digest("hex");
    const skillKey = skillPublicationKey(bundle.realFilePath);
    const store = new SkillPublicationStore(agentDir, ownerKey, skillKey, "https://haze.example", "user-7", () => {});
    const client = makeMockClient();
    const context = makeContext();

    let capturedInput = null;
    const generateCopy = async (_spec, input) => {
      capturedInput = input;
      return {
        name: "代码审查助手",
        code: "code-reviewer-ai",
        description: "自动检查代码变更并输出改进建议",
        categoryId: 11,
        tags: ["代码审查", "效率"],
        quickStart: "## 快速开始\n输入 `/code-reviewer` 即可开始。",
        readme: "# 代码审查助手\n用于审查代码变更。",
        changelog: "首个版本发布。",
      };
    };

    const service = new LocalSkillPublication({
      store,
      bundle,
      client,
      context,
      check: () => {},
      assertCurrent: async () => {},
      generateCopy,
      readAiSettings: async () => ({ model: null, thinkingLevel: null, timeoutMs: 180000, maxTokens: 8000 }),
    });

    await store.locked(async () => {
      await service.load();
      await service.saveLocal({ ...(await service.load()).draft, version: "2.1.0" });
      const generated = await service.generate("zh-CN", new AbortController().signal);
      assert.equal(generated.draft.name, "代码审查助手");
      assert.equal(generated.draft.code, "code-reviewer-ai");
      assert.equal(generated.draft.version, "2.1.0");
      assert.equal(generated.draft.categoryId, 11);
      assert.deepEqual(generated.draft.tags, ["代码审查", "效率"]);
      assert.match(generated.draft.quickStart, /code-reviewer/);
      assert.match(generated.draft.readme, /代码审查助手/);
    });

    assert.equal(capturedInput.skill.sources[0].name, "SKILL.md");
    assert.ok(capturedInput.skill.sources.some(s => s.name === "scripts/lint.py"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
