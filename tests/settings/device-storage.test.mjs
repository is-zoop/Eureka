import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

async function loadSubject(path) {
  try {
    const { createJiti } = await import("jiti");
    return createJiti(import.meta.url, { alias: { "@": repoRoot } }).import(path);
  } catch {
    return import(path);
  }
}

const { formatStorageBytes } = await loadSubject("../../features/settings/shared/device-storage.ts");
const {
  cleanDeviceStorageMedia,
  DeviceStorageError,
  openDeviceStorageFolder,
  scanDeviceStorage,
} = await loadSubject("../../features/settings/server/device-storage.ts");

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeSizedFile(filePath, sizeBytes) {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, Buffer.alloc(sizeBytes, 65));
}

test("formatStorageBytes formats zero, bytes, KB, MB, and GB cleanly", () => {
  assert.equal(formatStorageBytes(0), "0 B");
  assert.equal(formatStorageBytes(-10), "0 B");
  assert.equal(formatStorageBytes(512), "512 B");
  assert.equal(formatStorageBytes(1536), "1.5 KB");
  assert.equal(formatStorageBytes(50 * 1024 * 1024), "50 MB");
  assert.equal(formatStorageBytes(1.5 * 1024 * 1024 * 1024), "1.5 GB");
});

test("scanDeviceStorage partitions agentDir cleanly, excludes running sessions, and ignores symlinks", async () => {
  const root = makeTempDir("eureka-storage-test-");
  const agentDir = join(root, "agent");
  const repoRoot = join(root, "demo-repo");
  const wtRoot = `${repoRoot}-worktrees`;
  const linkedWt = join(wtRoot, "feat-x");
  const outsideFile = join(root, "outside.bin");

  try {
    mkdirSync(repoRoot, { recursive: true });
    writeSizedFile(outsideFile, 9999);

    const s1Path = join(agentDir, "sessions", "proj-a", "s1.jsonl");
    const s2Path = join(agentDir, "sessions", "proj-a", "s2.jsonl");
    const s3Path = join(agentDir, "sessions", "subagent", "s3.jsonl");
    writeSizedFile(s1Path, 1000);
    writeSizedFile(`${s1Path}.context-usage.json`, 200);
    writeSizedFile(s2Path, 3000);
    writeSizedFile(s3Path, 500);
    writeSizedFile(join(agentDir, "eureka-session-archives.json"), 100);

    const ownerHash = "a".repeat(64);
    writeSizedFile(join(agentDir, "generated-images", ownerHash, "11111111-1111-4111-8111-111111111111.png"), 2048);
    writeSizedFile(join(agentDir, "generated-images", ownerHash, "11111111-1111-4111-8111-111111111111.json"), 128);
    writeSizedFile(join(agentDir, "browser-recordings", "s2", "rec-1.archive", "run.json"), 400);
    writeSizedFile(join(agentDir, "app-data", ownerHash, "app-1", "data.bin"), 700);
    writeSizedFile(join(agentDir, "eureka-subagents", "sub.json"), 300);
    writeSizedFile(join(agentDir, "models.json"), 250);
    writeSizedFile(join(linkedWt, "src.txt"), 4096);

    try {
      symlinkSync(outsideFile, join(agentDir, "linked-outside.bin"));
    } catch {
      // Symlink creation may require developer mode on some Windows environments.
    }

    const sessions = [
      {
        id: "s1",
        path: s1Path,
        cwd: repoRoot,
        projectRoot: repoRoot,
        name: "Running Session",
        created: "2026-01-01T00:00:00.000Z",
        modified: "2026-01-10T00:00:00.000Z",
        messageCount: 4,
        firstMessage: "hi",
        transient: false,
      },
      {
        id: "s2",
        path: s2Path,
        cwd: repoRoot,
        projectRoot: repoRoot,
        name: "Archived Old Session",
        created: "2025-10-01T00:00:00.000Z",
        modified: "2025-10-02T00:00:00.000Z",
        messageCount: 12,
        firstMessage: "old",
        transient: false,
      },
      {
        id: "s3",
        path: s3Path,
        cwd: join(agentDir, "eureka-subagent-workspace"),
        projectRoot: join(agentDir, "eureka-subagent-workspace"),
        subagent: { id: "sub-1", name: "Daily Helper" },
        created: "2025-11-01T00:00:00.000Z",
        modified: "2025-11-05T00:00:00.000Z",
        messageCount: 2,
        firstMessage: "report",
        transient: false,
      },
    ];

    const snapshot = await scanDeviceStorage({
      agentDir,
      listSessions: async () => sessions,
      getArchives: () => new Map([["s2", { archivedAt: "2025-10-03T00:00:00.000Z" }]]),
      getRunningIds: () => ["s1"],
      listRepoWorktrees: async () => [
        { path: repoRoot, branch: "main", isMain: true },
        { path: linkedWt, branch: "feat/x", isMain: false },
      ],
      checkWorktreeDirty: async () => true,
      loadRetainedApps: async () => ({
        ownerKey: ownerHash,
        runtimeId: "rt-1",
        retainedApps: [{ id: "app-old", displayName: "Old App", bytes: 700 }],
      }),
    });

    assert.equal(snapshot.categories.sessions, 1000 + 200 + 3000 + 500 + 100);
    assert.equal(snapshot.categories.media, 2048 + 128 + 400);
    assert.equal(snapshot.categories.automation, 700 + 300);
    assert.equal(snapshot.categories.other, 250);
    assert.equal(snapshot.categories.worktrees, 4096);
    assert.equal(
      snapshot.totalBytes,
      snapshot.categories.sessions +
        snapshot.categories.media +
        snapshot.categories.automation +
        snapshot.categories.other +
        snapshot.categories.worktrees,
    );

    // Running session s1 is excluded from oldSessions; s2 & s3 are included.
    assert.deepEqual(
      snapshot.oldSessions.map((s) => s.id),
      ["s2", "s3"],
    );
    assert.equal(snapshot.oldSessions[0].archived, true);
    assert.equal(snapshot.oldSessions[1].kind, "subagent");

    // Archived summary matches s2.
    assert.deepEqual(snapshot.archived, { count: 1, bytes: 3000 });

    // Cleanable media counts and retained apps.
    assert.deepEqual(snapshot.cleanable.generatedImages, { count: 1, bytes: 2048 + 128 });
    assert.deepEqual(snapshot.cleanable.recordings, { count: 1, bytes: 400 });
    assert.equal(snapshot.cleanable.retainedApps.length, 1);

    // Worktree discovered with dirty flag.
    assert.equal(snapshot.worktrees.length, 1);
    assert.equal(snapshot.worktrees[0].branch, "feat/x");
    assert.equal(snapshot.worktrees[0].dirty, true);
    assert.equal(snapshot.worktrees[0].bytes, 4096);

    // Folders include agentDir, appDataDir, and the worktrees root.
    assert.deepEqual(
      snapshot.folders.map((f) => f.kind),
      ["agentDir", "appDataDir", "worktreesRoot"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cleanDeviceStorageMedia cleans selected targets while skipping active session recordings", async () => {
  const root = makeTempDir("eureka-storage-clean-");
  const agentDir = join(root, "agent");
  try {
    const ownerHash = "b".repeat(64);
    const imgPath = join(agentDir, "generated-images", ownerHash, "22222222-2222-4222-8222-222222222222.png");
    const idleRecPath = join(agentDir, "browser-recordings", "idle-session", "a.archive", "run.json");
    const runningRecPath = join(agentDir, "browser-recordings", "active-session", "b.archive", "run.json");
    writeSizedFile(imgPath, 1024);
    writeSizedFile(idleRecPath, 512);
    writeSizedFile(runningRecPath, 256);

    const res = await cleanDeviceStorageMedia(["generatedImages", "recordings"], {
      agentDir,
      getRunningIds: () => ["active-session"],
    });

    assert.equal(res.removedBytes, 1024 + 512);
    assert.equal(res.skippedActive, 1);
    assert.equal(existsSync(imgPath), false);
    assert.equal(existsSync(idleRecPath), false);
    assert.equal(existsSync(runningRecPath), true);

    await assert.rejects(
      () => cleanDeviceStorageMedia([], { agentDir }),
      (err) => err instanceof DeviceStorageError && err.status === 400,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("openDeviceStorageFolder only launches allowlisted folders and rejects arbitrary paths", async () => {
  const root = makeTempDir("eureka-storage-open-");
  const agentDir = join(root, "agent");
  mkdirSync(agentDir, { recursive: true });

  try {
    await assert.rejects(
      () => openDeviceStorageFolder("C:\\Windows\\System32", { agentDir }),
      (err) => err instanceof DeviceStorageError && err.status === 403,
    );

    const launched = [];
    const mockSpawn = (command, args, opts) => {
      launched.push({ command, args, opts });
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => {
        child.emit("spawn");
        child.emit("exit", 0);
      });
      return child;
    };

    const result = await openDeviceStorageFolder("agentDir", {
      agentDir,
      launch: mockSpawn,
      platform: "win32",
    });
    assert.equal(result.path, agentDir);
    assert.equal(launched.length, 1);
    assert.equal(launched[0].command, "explorer.exe");
    assert.deepEqual(launched[0].args, [agentDir]);
    assert.equal(launched[0].opts.shell, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("storage i18n keys used by DeviceStorageSettings exist in both zh-CN and en", () => {
  const uiSource = readFileSync(new URL("../../features/settings/ui/DeviceStorageSettings.tsx", import.meta.url), "utf8");
  const zhSource = readFileSync(new URL("../../lib/i18n/messages/zh-CN.ts", import.meta.url), "utf8");
  const enSource = readFileSync(new URL("../../lib/i18n/messages/en.ts", import.meta.url), "utf8");

  const usedKeys = new Set();
  for (const match of uiSource.matchAll(/["'](storage\.[a-zA-Z0-9]+)["']/g)) {
    usedKeys.add(match[1]);
  }
  assert.ok(usedKeys.size > 30, "Expected storage.* keys in DeviceStorageSettings.tsx");

  for (const key of usedKeys) {
    assert.ok(zhSource.includes(`"${key}":`), `Missing zh-CN key: ${key}`);
    assert.ok(enSource.includes(`"${key}":`), `Missing en key: ${key}`);
  }
});
