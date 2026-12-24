import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { allowedKnowledgePath } from "../../features/knowledge/server/paths.ts";
import { readFileSync } from "node:fs";

test("a successful partner save commits the displayed scopes before dropping the draft", () => {
  const editor = readFileSync("features/subagents/ui/SubagentEditor.tsx", "utf8");
  const picker = readFileSync("features/subagents/ui/HazeLibraryBindings.tsx", "utf8");
  assert.match(editor, /<HazeLibraryBindings ref=\{bindingsRef\}/);
  assert.match(editor, /if \(response.ok && data\?\.subagent\) \{[^}]*bindingsRef.current\?\.commit\(knowledge\);\s*setKnowledge\(undefined\)/);
  assert.match(picker, /if \(catalog.account === account\) setCatalog\(\{ \.\.\.catalog, scopes \}\)/);
  assert.match(picker, /const expected = active\?\.expected \?\? catalog.scopes/);
});

test("the subagent empty state opens the existing owned-library dialog for the same account", () => {
  const picker = readFileSync("features/subagents/ui/HazeLibraryBindings.tsx", "utf8");
  const center = readFileSync("features/knowledge/ui/KnowledgeCenter.tsx", "utf8");
  const extensions = readFileSync("features/extensions/ui/ExtensionsCenter.tsx", "utf8");
  assert.match(picker, /!term && source === "owned" && catalog.canCreate/);
  assert.match(picker, /type="button"[^>]*onClick=\{\(\) => onCreate\(catalog.account\)/);
  assert.match(picker, /!term && source === "subscribed" && onSubscribe/);
  assert.match(picker, /type="button"[^>]*onClick=\{\(\) => onSubscribe\(\)/);
  assert.match(center, /selectGroup\("owned"\);\s*setModal\(\{ mode: "create", account: createFor \}\)/);
  assert.match(center, /modal.account === catalog.account[\s\S]*?catalog.info.permissions.can_create/);
  assert.match(extensions, /organizationKnowledgeRequest[\s\S]*?setGroup\("organization"\);\s*setShowKnowledge\(true\);\s*setView\("market"\)/);
});

test("knowledge is disabled without a signed-in workspace and has no login action", () => {
  const client = readFileSync("features/knowledge/client/haze.ts", "utf8");
  const center = readFileSync("features/knowledge/ui/KnowledgeCenter.tsx", "utf8");
  assert.doesNotMatch(client + center, /loginInBrowser|marketplace-auth\/start|kb\.grantWrite|kb\.authorize/);
  assert.doesNotMatch(center, /\/login\?|kb\.signIn|window\.location/);
  const extensions = readFileSync("features/extensions/ui/ExtensionsCenter.tsx", "utf8");
  const sidebar = readFileSync("features/extensions/ui/InstalledCapabilitiesSidebar.tsx", "utf8");
  assert.match(extensions, /knowledgeEnabled = !guest && Boolean\(workspaceIdentity\)/);
  assert.match(extensions, /knowledgeOpen = knowledgeEnabled &&/);
  assert.match(extensions, /onKnowledge=\{knowledgeEnabled \?/);
  assert.match(sidebar, /disabled=\{!onKnowledge\}/);
});

test("marketplace exposes only published lists, versioned documents, favorites and subscriptions", () => {
  const allowed = (method, path) => allowedKnowledgePath(method, path.split("/"));
  for (const path of ["marketplace/knowledge-bases", "marketplace/knowledge-bases/5/documents", "marketplace/knowledge-bases/5/documents/27"]) {
    assert.equal(allowed("GET", path), true);
    assert.equal(allowed("DELETE", path), false);
  }
  assert.equal(allowed("POST", "marketplace/knowledge-bases/5/favorite"), true);
  assert.equal(allowed("DELETE", "marketplace/knowledge-bases/5/favorite"), false);
  assert.equal(allowed("POST", "knowledge-bases/5/subscribe"), true);
  assert.equal(allowed("DELETE", "knowledge-bases/5/subscribe"), true);
  assert.equal(allowed("POST", "knowledge-bases/0/subscribe"), false);
  assert.equal(allowed("GET", "marketplace/knowledge-bases/5/drafts"), false);
});

test("only named Haze operations with positive IDs are forwarded", () => {
  for (const [method, path] of [["GET", "knowledge/context-info"], ["GET", "knowledge-bases/available"],
    ["POST", "knowledge-bases/12/documents"], ["PATCH", "knowledge-documents/35"],
    ["GET", "knowledge-shares/received/3/documents/1"], ["POST", "knowledge/search"], ["POST", "knowledge/context"]]) {
    assert.equal(allowedKnowledgePath(method, path.split("/")), true);
  }
  for (const path of ["knowledge-reviews", "oauth/token", "knowledge-bases/0", "knowledge-bases/../oauth",
    "knowledge-bases/1?x", "knowledge-bases/1%2fdocuments", "knowledge-bases/1/shares/9"]) {
    assert.equal(allowedKnowledgePath("GET", path.split("/")), false);
  }
  assert.equal(allowedKnowledgePath("DELETE", ["knowledge-shares", "received", "1", "documents", "2"]), false);
  assert.equal(allowedKnowledgePath("GET", ["knowledge-bases/available"]), false);
});

test("source operations are restricted to profile management and named sync actions", () => {
  const allowed = (method, path) => allowedKnowledgePath(method, path.split("/"));
  for (const [method, path] of [["GET", "knowledge-source-profiles"], ["POST", "knowledge-source-profiles"],
    ["GET", "knowledge-source-profiles/A_b-9/bindings"], ["POST", "knowledge-source-profiles/A_b-9/revoke"],
    ["PATCH", "knowledge-source-profiles/A_b-9"], ["DELETE", "knowledge-source-profiles/A_b-9"],
    ["GET", "knowledge-bases/1/sources"], ["PATCH", "knowledge-sources/2"], ["DELETE", "knowledge-sources/2"],
    ["GET", "knowledge-sources/2/runs"], ["POST", "knowledge-sources/2/sync"], ["POST", "knowledge-sources/2/restore"]]) {
    assert.equal(allowed(method, path), true, path);
  }
  for (const op of ["browse", "test", "create"]) assert.equal(allowed("POST", "knowledge-bases/1/sources/setup/" + op), true);
  for (const path of ["knowledge-sources/feishu/events", "knowledge-sources/0/sync", "knowledge-sources/profiles/save",
    "knowledge-source-profiles/../revoke", "knowledge-bases/2/sources/setup/credentials"]) assert.equal(allowed("POST", path), false);
  assert.equal(allowed("PUT", "knowledge-sources/2/credentials"), false);
});

test("imports verify each platform scope before creation and stop if the login changes", async t => {
  const { importScope, profileChange } = await createJiti(import.meta.url).import("../../features/knowledge/client/sources.ts");
  assert.deepEqual(profileChange({ profile: { version: 5 }, items: [{ id: 1, linked: true }, { id: 2, linked: false }] }),
    { version: 5, linked: [1] });
  const calls = [];
  let account = "A";
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(init.headers.get("x-knowledge-account"), "A");
    assert.equal(init.method, "POST");
    calls.push([path, JSON.parse(init.body)]);
    return Response.json({ account, data: path.endsWith("/test") ? null : { id: 42 } });
  });
  const { signal } = new AbortController();
  for (const [provider, scope] of [["feishu", "doc:123:node"], ["notion", "page:" + "a".repeat(32)], ["dingtalk", "Node_42"]]) {
    const result = await importScope("A", 7, { id: "p", provider, app_id: "unused", name: "unused" }, scope, 0, signal);
    assert.equal(result.data.id, 42);
    const body = { profile_id: "p", provider, scope, interval_minutes: 0 };
    assert.deepEqual(calls.splice(0), ["test", "create"].map(action => ["/api/haze-knowledge/knowledge-bases/7/sources/setup/" + action, body]));
  }
  account = "B";
  await assert.rejects(importScope("A", 7, { id: "p", provider: "dingtalk" }, "Node_42", 60, signal), { code: "changed" });
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /setup\/test$/);
});

test("owners can manage publication and sharing but cannot perform Haze reviewer actions", () => {
  const allowed = (method, suffix) => allowedKnowledgePath(method, ("knowledge-bases/9/" + suffix).split("/"));
  for (const op of ["publication", "shares", "shares/users"]) assert.equal(allowed("GET", op), true);
  for (const op of ["submit-review", "withdraw-review", "unpublish", "shares", "shares/revoke"]) {
    assert.equal(allowed("POST", op), true);
    assert.equal(allowed("DELETE", op), false);
  }
  for (const method of ["PATCH", "DELETE"]) {
    assert.equal(allowed(method, "shares/1"), true);
    assert.equal(allowed(method, "shares/0"), false);
    assert.equal(allowed(method, "shares/users"), false);
  }
  assert.equal(allowed("POST", "shares/users"), false);
  assert.equal(allowed("POST", "publication"), false);
  assert.equal(allowedKnowledgePath("POST", ["knowledge-reviews", "7"]), false);
});

test("publication uses revision matches and Haze version IDs, and guards stale or pending submissions", async () => {
  const { publicationState, publicationChange } = await createJiti(import.meta.url).import("../../features/knowledge/client/management.ts");
  const pub = { can_submit: true, snapshot: "snap", published_id: 103, published_number: 8,
    ready_document_ids: [9, 10], published_matched_ids: [9], published_exact_ids: [], reviewing_document_ids: [] };
  assert.equal(publicationState(pub).earlier(9), true);
  assert.deepEqual(publicationChange(pub, "submit-review"), { snapshot: "snap" });
  assert.deepEqual(publicationChange(pub, "submit-review", [10]), { mode: "add", document_ids: [10] });
  assert.equal(publicationChange(pub, "submit-review", [9]), undefined);
  assert.equal(publicationChange(pub, "submit-review", [99]), undefined);
  assert.deepEqual(publicationChange(pub, "unpublish", [9]), { version_id: 103, document_ids: [9] });
  assert.deepEqual(publicationChange(pub, "unpublish"), { version_id: 103 });
  const pending = { ...pub, has_reviewing: true, reviewing_document_ids: [10] };
  assert.equal(publicationChange(pending, "submit-review"), undefined);
  assert.deepEqual(publicationChange(pending, "withdraw-review"), {});
  assert.deepEqual(publicationChange(pending, "withdraw-review", [10]), { document_ids: [10] });
  assert.equal(publicationChange(pending, "withdraw-review", [9]), undefined);
});

test("shares follow all pages and use share IDs, not recipient IDs, for scoped revocation", async t => {
  const { readMembers, revokeMembers, shareExpiry } = await createJiti(import.meta.url).import("../../features/knowledge/client/management.ts");
  const rows = [{ id: 6, recipient_id: 77, scope: "selected", document_ids: [3], status: "active" },
    { id: 8, recipient_id: 78, scope: "all", status: "active" }];
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(init.headers.get("x-knowledge-account"), "owner");
    calls.push(path);
    return Response.json({ account: "owner", data: { items: [rows[calls.length - 1]], next_after: calls.length === 1 ? 6 : null } });
  });
  const path = "knowledge-bases/1/shares";
  assert.deepEqual(await readMembers(path, "owner", new AbortController().signal), rows);
  assert.deepEqual(calls, [0, 6].map(after => "/api/haze-knowledge/" + path + "?after=" + after));
  assert.deepEqual(revokeMembers(rows), { share_ids: [6, 8] });
  assert.deepEqual(revokeMembers([rows[0]], 3), { share_ids: [6], document_id: 3 });
  assert.equal(revokeMembers(rows, 3), undefined);
  assert.equal(revokeMembers([rows[0]], 99), undefined);
  assert.equal(shareExpiry("custom", "2000-01-01"), undefined);
  assert.deepEqual(shareExpiry("7d", ""), { period: "7d" });
  assert.equal(new Date(shareExpiry("custom", "2099-01-01").expires_at).getHours(), 23);
});

test("business categories forwarding is read-only", () => {
  assert.equal(allowedKnowledgePath("GET", ["business-categories"]), true);
  assert.equal(allowedKnowledgePath("POST", ["business-categories"]), false);
  assert.equal(allowedKnowledgePath("PATCH", ["business-categories", "1"]), false);
  assert.equal(allowedKnowledgePath("DELETE", ["business-categories", "1"]), false);
});

test("local folder sync uploads, updates revision IDs, preserves cloud docs on local delete, catches up after outage and isolates accounts", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const mod = await createJiti(import.meta.url, { alias: { "@": process.cwd() } }).import("../../features/knowledge/server/folder-sync.ts");
  const {
    bindSyncFolder, listSyncPlans, scanSyncPlan, updateSyncPlan, unbindSyncPlan,
    syncStorageKey, disposeAllSyncWatchers, FolderSyncError,
  } = mod;

  const root = mkdtempSync(path.join(tmpdir(), "eureka-kb-sync-"));
  const agentDir = path.join(root, "agent");
  const folder = path.join(root, "docs");
  mkdirSync(path.join(folder, "ops"), { recursive: true });
  mkdirSync(path.join(folder, ".git"), { recursive: true });
  writeFileSync(path.join(folder, "guide.md"), "# Guide v1\n", "utf8");
  writeFileSync(path.join(folder, "ops", "sop.txt"), "Step 1\n", "utf8");
  writeFileSync(path.join(folder, ".git", "HEAD.md"), "ignored", "utf8");
  writeFileSync(path.join(folder, "~$temp.docx"), "ignored", "utf8");
  writeFileSync(path.join(folder, "empty.md"), "", "utf8");
  writeFileSync(path.join(folder, "photo.png"), "binary", "utf8");

  let nextId = 100;
  let offline = false;
  const calls = [];
  const transport = {
    async checkWritable() {
      if (offline) throw new FolderSyncError("unavailable", 503);
      return { uploadExtensions: [".md", ".txt", ".docx"], maxFileBytes: 1024 * 1024, maxTitleLength: 255 };
    },
    async uploadDocument(baseId, title) {
      if (offline) throw new FolderSyncError("unavailable", 503);
      const id = ++nextId;
      calls.push({ op: "upload", baseId, title, id });
      return { id, revision: 1 };
    },
    async updateDocument(documentId, title) {
      if (offline) throw new FolderSyncError("unavailable", 503);
      const id = ++nextId;
      calls.push({ op: "update", oldId: documentId, title, id });
      return { id, revision: 2 };
    },
  };

  try {
    const keyA = syncStorageKey("https://haze.example", "user-a");
    const keyB = syncStorageKey("https://haze.example", "user-b");

    // 1. Bind & initial upload (ignores .git, ~$temp, empty, unsupported png)
    const plan = await bindSyncFolder(agentDir, keyA, 7, folder, transport, { watchChanges: false });
    assert.equal(plan.status, "idle");
    assert.equal(plan.summary.uploaded, 2);
    assert.equal(plan.summary.syncedFiles, 2);
    assert.deepEqual(plan.files.map(f => f.title), ["guide.md", "ops/sop.txt"]);
    const guideId1 = plan.files.find(f => f.title === "guide.md").documentId;

    // Account isolation: user B cannot see user A's plan
    assert.deepEqual(listSyncPlans(agentDir, keyB, 7), []);
    assert.equal(listSyncPlans(agentDir, keyA, 7).length, 1);

    // Duplicate bind rejected
    await assert.rejects(bindSyncFolder(agentDir, keyA, 7, folder, transport, { watchChanges: false }), { code: "folderDuplicate" });

    // 2. Modify file -> PATCH updates documentId to new revision ID
    writeFileSync(path.join(folder, "guide.md"), "# Guide v2 updated\n", "utf8");
    const afterUpdate = await scanSyncPlan(agentDir, keyA, plan.id, transport);
    assert.equal(afterUpdate.summary.updated, 1);
    assert.equal(afterUpdate.summary.uploaded, 0);
    const guideEntry2 = Object.values(afterUpdate.files).find(f => f.title === "guide.md");
    assert.notEqual(guideEntry2.documentId, guideId1);
    assert.equal(guideEntry2.revision, 2);

    // 3. Local deletion -> unlinks local mapping ONLY, never deletes cloud document
    unlinkSync(path.join(folder, "ops", "sop.txt"));
    const callsBeforeDelete = calls.length;
    const afterDelete = await scanSyncPlan(agentDir, keyA, plan.id, transport);
    assert.equal(afterDelete.summary.unlinked, 1);
    assert.equal(afterDelete.summary.syncedFiles, 1);
    assert.equal(calls.length, callsBeforeDelete);

    // 4. Offline outage -> preserves plan in error state, then catches up when back online
    offline = true;
    writeFileSync(path.join(folder, "new-while-offline.md"), "offline content", "utf8");
    const duringOutage = await scanSyncPlan(agentDir, keyA, plan.id, transport);
    assert.equal(duringOutage.status, "error");
    assert.equal(duringOutage.lastError, "unavailable");

    offline = false;
    const recovered = await updateSyncPlan(agentDir, keyA, plan.id, "scan", transport, { watchChanges: false });
    assert.equal(recovered.status, "idle");
    assert.equal(recovered.lastError, undefined);
    assert.equal(recovered.summary.uploaded, 1);
    assert.equal(recovered.summary.syncedFiles, 2);

    // 5. Pause & resume & unbind
    const paused = await updateSyncPlan(agentDir, keyA, plan.id, "pause", transport, { watchChanges: false });
    assert.equal(paused.paused, true);
    assert.equal(paused.status, "paused");

    const resumed = await updateSyncPlan(agentDir, keyA, plan.id, "resume", transport, { watchChanges: false });
    assert.equal(resumed.paused, false);
    assert.equal(resumed.status, "idle");

    assert.equal(unbindSyncPlan(agentDir, keyA, plan.id), true);
    assert.deepEqual(listSyncPlans(agentDir, keyA, 7), []);
  } finally {
    disposeAllSyncWatchers();
    rmSync(root, { recursive: true, force: true });
  }
});
