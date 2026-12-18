import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { SessionInfo } from "../../../lib/types";
import { samePath } from "../../../lib/paths";
import { getSessionDisplayTitle } from "../../sessions/shared/session-display-title";
import { listAllSessions } from "../../sessions/server/session-reader";
import { readSessionArchives } from "../../sessions/server/session-archives";
import { listWorktrees, type WorktreeInfo } from "../../sessions/server/worktree";
import { getRunningRpcSessionIds } from "../../../server/agent/rpc-session-registry";
import { LocalAutomationAppStore } from "../../automation/runtime/automation-local-store";
import { localAutomationPath } from "../../automation/runtime/automation-local-context";
import { SUBAGENT_KNOWLEDGE_DIRECTORY } from "../../subagents/shared/subagent-knowledge";
import type {
  DeviceStorageFolderItem,
  DeviceStorageMediaTarget,
  DeviceStorageOldSessionItem,
  DeviceStorageProjectItem,
  DeviceStorageRetainedAppItem,
  DeviceStorageSnapshot,
  DeviceStorageWorktreeItem,
} from "../shared/device-storage";

const execFileAsync = promisify(execFile);

const MAX_SCAN_DEPTH = 32;
const WORKTREE_SCAN_CONCURRENCY = 2;
const STORAGE_CACHE_TTL_MS = 30_000;

declare global {
  var __eurekaDeviceStorageCache: { snapshot: DeviceStorageSnapshot; expiresAt: number } | undefined;
}

export function invalidateDeviceStorageCache(): void {
  globalThis.__eurekaDeviceStorageCache = undefined;
}

const AUTOMATION_TOP_LEVEL_ENTRIES = new Set([
  "app-data",
  "eureka-subagents",
  "eureka-subagent-workspace",
  "eureka-subagent-chats",
  "eureka-subagent-greetings",
  SUBAGENT_KNOWLEDGE_DIRECTORY,
  "eureka-subagent-schedules",
]);

const GENERATED_IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|avif)$/i;

export class DeviceStorageError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface MeasureResult {
  bytes: number;
  fileCount: number;
  imageCount: number;
  recordingCount: number;
}

/**
 * Safely measure total byte size of a file or directory without following
 * symlinks or Windows junctions. Bounded by depth so cyclic trees or huge
 * hierarchies cannot hang or blow the stack.
 */
export async function measurePath(targetPath: string, maxDepth = MAX_SCAN_DEPTH, signal?: AbortSignal): Promise<MeasureResult> {
  const result: MeasureResult = { bytes: 0, fileCount: 0, imageCount: 0, recordingCount: 0 };
  if (signal?.aborted) return result;
  let rootStat;
  try {
    rootStat = await lstat(targetPath);
  } catch {
    return result;
  }
  if (rootStat.isSymbolicLink()) return result;
  if (rootStat.isFile()) {
    result.bytes = rootStat.size;
    result.fileCount = 1;
    if (GENERATED_IMAGE_EXT.test(targetPath)) result.imageCount = 1;
    return result;
  }
  if (!rootStat.isDirectory()) return result;

  const stack: Array<{ dir: string; depth: number }> = [{ dir: targetPath, depth: 0 }];
  while (stack.length > 0) {
    if (signal?.aborted) return result;
    const current = stack.pop()!;
    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.endsWith(".archive")) result.recordingCount += 1;
        if (current.depth < maxDepth) {
          stack.push({ dir: fullPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (entry.isFile()) {
        try {
          const info = await lstat(fullPath);
          if (info.isSymbolicLink() || !info.isFile()) continue;
          result.bytes += info.size;
          result.fileCount += 1;
          if (GENERATED_IMAGE_EXT.test(entry.name)) result.imageCount += 1;
          else if (entry.name.endsWith(".json") && current.depth === 1) result.recordingCount += 1;
        } catch {
          // Ignore files removed or locked concurrently during scan.
        }
      }
    }
  }
  return result;
}

function pathKey(value: string): string {
  const normalized = resolve(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function folderHashId(prefix: string, fullPath: string): string {
  return `${prefix}:${createHash("sha256").update(pathKey(fullPath)).digest("hex").slice(0, 16)}`;
}

function displayFolderName(fullPath: string): string {
  const trimmed = fullPath.replace(/[\\/]+$/, "");
  return basename(trimmed) || trimmed;
}

async function isWorktreeDirty(worktreePath: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", worktreePath, "status", "--porcelain"], {
      timeout: 8_000,
      maxBuffer: 512 * 1024,
      env: { ...process.env, LC_ALL: "C" },
    });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (nextIndex < items.length) {
        const current = nextIndex++;
        results[current] = await worker(items[current]);
      }
    }),
  );
  return results;
}

async function measureSessionFileBytes(filePath: string): Promise<number> {
  if (!filePath) return 0;
  let total = 0;
  for (const candidate of [filePath, `${filePath}.context-usage.json`]) {
    try {
      const info = await lstat(candidate);
      if (!info.isSymbolicLink() && info.isFile()) total += info.size;
    } catch {
      // Optional or concurrently removed file.
    }
  }
  return total;
}

export interface ScanDeviceStorageDeps {
  agentDir?: string;
  force?: boolean;
  signal?: AbortSignal;
  listSessions?: () => Promise<SessionInfo[]>;
  getArchives?: () => Map<string, { archivedAt: string }>;
  getRunningIds?: () => string[];
  listRepoWorktrees?: (projectRoot: string) => Promise<WorktreeInfo[]>;
  checkWorktreeDirty?: (worktreePath: string) => Promise<boolean>;
  loadRetainedApps?: (agentDir: string) => Promise<{
    ownerKey: string;
    runtimeId: string;
    retainedApps: DeviceStorageRetainedAppItem[];
  }>;
}

async function defaultLoadRetainedApps(agentDir: string): Promise<{
  ownerKey: string;
  runtimeId: string;
  retainedApps: DeviceStorageRetainedAppItem[];
}> {
  try {
    const { automationAccess } = await import("../../automation/runtime/automation-access");
    const auth = await automationAccess();
    const store = new LocalAutomationAppStore(agentDir, auth.ownerKey, auth.assertIdentity);
    const listed = await store.list();
    const uninstalled = listed.data.filter((item) => !item.installed);
    const retainedApps = await runWithConcurrency(uninstalled, 4, async (item) => {
      let bytes = 0;
      try {
        const dir = store.dataDirectory(item.id);
        bytes = (await measurePath(dir)).bytes;
      } catch {
        bytes = 0;
      }
      return {
        id: item.id,
        displayName: item.displayName || item.id,
        bytes,
      };
    });
    retainedApps.sort((a, b) => b.bytes - a.bytes || a.displayName.localeCompare(b.displayName));
    return {
      ownerKey: auth.ownerKey,
      runtimeId: auth.runtimeId,
      retainedApps,
    };
  } catch {
    return { ownerKey: "", runtimeId: "", retainedApps: [] };
  }
}

export async function scanDeviceStorage(deps: ScanDeviceStorageDeps = {}): Promise<DeviceStorageSnapshot> {
  const useDefaultCache = !deps.agentDir && !deps.listSessions && !deps.getArchives && !deps.getRunningIds && !deps.listRepoWorktrees && !deps.checkWorktreeDirty && !deps.loadRetainedApps;
  if (useDefaultCache && !deps.force) {
    const cached = globalThis.__eurekaDeviceStorageCache;
    if (cached && cached.expiresAt > Date.now()) return cached.snapshot;
  }
  const signal = deps.signal;
  const agentDir = resolve(deps.agentDir ?? getAgentDir());
  const listSessions = deps.listSessions ?? (() => listAllSessions({ force: Boolean(deps.force) }));
  const getArchives = deps.getArchives ?? (() => readSessionArchives());
  const getRunningIds = deps.getRunningIds ?? getRunningRpcSessionIds;
  const listRepoWorktrees = deps.listRepoWorktrees ?? listWorktrees;
  const checkWorktreeDirty = deps.checkWorktreeDirty ?? isWorktreeDirty;
  const loadRetainedApps = deps.loadRetainedApps ?? defaultLoadRetainedApps;

  const categories = {
    sessions: 0,
    worktrees: 0,
    media: 0,
    automation: 0,
    other: 0,
  };

  let generatedImages = { count: 0, bytes: 0 };
  let recordings = { count: 0, bytes: 0 };
  let appDataBytes = 0;
  let appDataExists = false;
  let agentDirExists = false;

  // 1. Scan top-level entries inside agentDir once, partitioning cleanly into categories.
  try {
    const rootStat = await lstat(agentDir);
    if (!rootStat.isSymbolicLink() && rootStat.isDirectory()) {
      agentDirExists = true;
      const entries = await readdir(agentDir, { withFileTypes: true });
      await runWithConcurrency(entries, 3, async (entry) => {
        if (signal?.aborted || entry.isSymbolicLink()) return;
        const fullPath = join(agentDir, entry.name);
        const measured = await measurePath(fullPath, MAX_SCAN_DEPTH, signal);

        if (entry.name === "sessions" || entry.name === "eureka-session-archives.json") {
          categories.sessions += measured.bytes;
        } else if (entry.name === "generated-images") {
          categories.media += measured.bytes;
          generatedImages = { count: measured.imageCount, bytes: measured.bytes };
        } else if (entry.name === "browser-recordings") {
          categories.media += measured.bytes;
          recordings = { count: measured.recordingCount, bytes: measured.bytes };
        } else if (AUTOMATION_TOP_LEVEL_ENTRIES.has(entry.name)) {
          categories.automation += measured.bytes;
          if (entry.name === "app-data") {
            appDataBytes = measured.bytes;
            appDataExists = true;
          }
        } else {
          categories.other += measured.bytes;
        }
      });
    }
  } catch {
    // Missing agentDir returns zeroed snapshot cleanly.
  }

  // 2. Sessions breakdown by project, archived count/bytes, and cleanable old sessions.
  const [sessions, retainedResult] = await Promise.all([
    listSessions().catch(() => [] as SessionInfo[]),
    loadRetainedApps(agentDir),
  ]);
  const archives = getArchives();
  const runningIds = new Set(getRunningIds());

  const projectMap = new Map<string, DeviceStorageProjectItem>();
  const oldSessions: DeviceStorageOldSessionItem[] = [];
  const archived = { count: 0, bytes: 0 };
  const candidateProjectRoots = new Map<string, string>();

  const sessionSizes = await runWithConcurrency(sessions, 8, (session) => measureSessionFileBytes(session.path));

  for (let i = 0; i < sessions.length; i++) {
    const session = sessions[i];
    const bytes = sessionSizes[i] ?? 0;
    const isSubagent = Boolean(session.subagent);
    const projectPath = session.projectRoot || session.cwd || "";
    const projectKey = isSubagent ? "__subagent__" : (projectPath ? pathKey(projectPath) : "__unknown__");
    const projectName = isSubagent
      ? (session.subagent?.name || "")
      : (projectPath ? displayFolderName(projectPath) : "");

    const existing = projectMap.get(projectKey);
    if (existing) {
      existing.sessionCount += 1;
      existing.bytes += bytes;
    } else {
      projectMap.set(projectKey, {
        key: projectKey,
        name: isSubagent ? "__subagent__" : (projectName || projectPath || "—"),
        path: projectPath,
        sessionCount: 1,
        bytes,
        isSubagent,
      });
    }

    const isArchived = archives.has(session.id);
    if (isArchived) {
      archived.count += 1;
      archived.bytes += bytes;
    }

    if (!runningIds.has(session.id) && !session.transient && session.path) {
      oldSessions.push({
        id: session.id,
        title: getSessionDisplayTitle(session, session.id.slice(0, 8), 120),
        projectName: projectName || "—",
        kind: isSubagent ? "subagent" : "session",
        bytes,
        lastActiveAt: session.modified || session.created,
        archived: isArchived,
      });
    }

    if (!isSubagent && projectPath && existsSync(projectPath)) {
      const normalizedKey = pathKey(projectPath);
      if (!candidateProjectRoots.has(normalizedKey)) {
        candidateProjectRoots.set(normalizedKey, projectPath);
      }
    }
  }

  const projects = [...projectMap.values()].sort((a, b) => b.bytes - a.bytes || b.sessionCount - a.sessionCount);
  oldSessions.sort((a, b) => b.bytes - a.bytes || a.lastActiveAt.localeCompare(b.lastActiveAt));

  // 3. Discover linked Git worktrees across known project roots.
  const discoveredWorktrees: Array<{ projectRoot: string; info: WorktreeInfo }> = [];
  const seenWorktreePaths = new Set<string>();
  const worktreeRootsMap = new Map<string, { path: string; bytes: number; exists: boolean }>();

  await runWithConcurrency([...candidateProjectRoots.values()], WORKTREE_SCAN_CONCURRENCY, async (projectRoot) => {
    let listed: WorktreeInfo[] = [];
    try {
      listed = await listRepoWorktrees(projectRoot);
    } catch {
      return;
    }
    for (const wt of listed) {
      if (wt.isMain) continue;
      const key = pathKey(wt.path);
      if (seenWorktreePaths.has(key)) continue;
      seenWorktreePaths.add(key);
      discoveredWorktrees.push({ projectRoot, info: wt });
    }
    const defaultRoot = `${resolve(projectRoot)}-worktrees`;
    if (existsSync(defaultRoot)) {
      const key = pathKey(defaultRoot);
      if (!worktreeRootsMap.has(key)) {
        worktreeRootsMap.set(key, { path: defaultRoot, bytes: 0, exists: true });
      }
    }
  });

  const worktrees: DeviceStorageWorktreeItem[] = await runWithConcurrency(
    discoveredWorktrees,
    WORKTREE_SCAN_CONCURRENCY,
    async ({ projectRoot, info }) => {
      const [measured, dirty] = await Promise.all([
        measurePath(info.path, MAX_SCAN_DEPTH, signal),
        signal?.aborted ? Promise.resolve(false) : checkWorktreeDirty(info.path),
      ]);
      const parent = dirname(resolve(info.path));
      if (parent.endsWith("-worktrees")) {
        const rootKey = pathKey(parent);
        const existingRoot = worktreeRootsMap.get(rootKey);
        if (existingRoot) {
          existingRoot.bytes += measured.bytes;
        } else {
          worktreeRootsMap.set(rootKey, { path: parent, bytes: measured.bytes, exists: true });
        }
      }
      return {
        id: folderHashId("wt", info.path),
        projectName: displayFolderName(projectRoot),
        projectRoot,
        branch: info.branch,
        path: info.path,
        bytes: measured.bytes,
        dirty,
      };
    },
  );
  worktrees.sort((a, b) => b.bytes - a.bytes || a.projectName.localeCompare(b.projectName));
  categories.worktrees = worktrees.reduce((sum, wt) => sum + wt.bytes, 0);

  // Also measure any existing *-worktrees root that had 0 active git worktrees (e.g. leftover folders).
  for (const entry of worktreeRootsMap.values()) {
    if (entry.bytes === 0 && entry.exists) {
      entry.bytes = (await measurePath(entry.path)).bytes;
    }
  }

  // 4. Build allowlisted folders list.
  const agentDirTotal = categories.sessions + categories.media + categories.automation + categories.other;
  const folders: DeviceStorageFolderItem[] = [
    {
      id: "agentDir",
      kind: "agentDir",
      name: displayFolderName(agentDir),
      path: agentDir,
      bytes: agentDirTotal,
      exists: agentDirExists,
    },
    {
      id: "appDataDir",
      kind: "appDataDir",
      name: "app-data",
      path: join(agentDir, "app-data"),
      bytes: appDataBytes,
      exists: appDataExists,
    },
    ...[...worktreeRootsMap.values()]
      .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
      .map((root): DeviceStorageFolderItem => ({
        id: folderHashId("worktrees", root.path),
        kind: "worktreesRoot",
        name: displayFolderName(root.path),
        path: root.path,
        bytes: root.bytes,
        exists: root.exists,
      })),
  ];

  const totalBytes = agentDirTotal + categories.worktrees;

  const snapshot: DeviceStorageSnapshot = {
    scannedAt: Date.now(),
    totalBytes,
    categories,
    projects,
    worktrees,
    archived,
    oldSessions,
    cleanable: {
      generatedImages,
      recordings,
      retainedApps: retainedResult.retainedApps,
      automationOwnerKey: retainedResult.ownerKey,
      automationRuntimeId: retainedResult.runtimeId,
    },
    folders,
  };
  if (useDefaultCache && !signal?.aborted) {
    globalThis.__eurekaDeviceStorageCache = { snapshot, expiresAt: Date.now() + STORAGE_CACHE_TTL_MS };
  }
  return snapshot;
}

export interface OpenFolderDeps {
  agentDir?: string;
  listSessions?: () => Promise<SessionInfo[]>;
  listRepoWorktrees?: (projectRoot: string) => Promise<WorktreeInfo[]>;
  launch?: typeof spawn;
  platform?: NodeJS.Platform;
}

/** Resolve an allowlisted folder ID on the server; never open client-supplied paths. */
async function resolveAllowedFolderPath(folderId: string, deps: OpenFolderDeps): Promise<string | null> {
  const agentDir = resolve(deps.agentDir ?? getAgentDir());
  if (folderId === "agentDir") return agentDir;
  if (folderId === "appDataDir") return localAutomationPath(agentDir, join(agentDir, "app-data"));
  if (!folderId.startsWith("worktrees:")) return null;

  const listSessions = deps.listSessions ?? (() => listAllSessions());
  const listRepoWorktrees = deps.listRepoWorktrees ?? listWorktrees;
  const sessions = await listSessions().catch(() => [] as SessionInfo[]);
  const candidateRoots = new Set<string>();
  const projectRoots = new Map<string, string>();
  for (const s of sessions) {
    if (s.subagent) continue;
    const root = s.projectRoot || s.cwd;
    if (root && existsSync(root)) {
      projectRoots.set(pathKey(root), root);
      const wtRoot = `${resolve(root)}-worktrees`;
      if (existsSync(wtRoot)) candidateRoots.add(wtRoot);
    }
  }
  for (const projectRoot of projectRoots.values()) {
    try {
      const listed = await listRepoWorktrees(projectRoot);
      for (const wt of listed) {
        if (wt.isMain) continue;
        const parent = dirname(resolve(wt.path));
        if (parent.endsWith("-worktrees") && existsSync(parent)) {
          candidateRoots.add(parent);
        }
      }
    } catch {
      // Non-git project root.
    }
  }
  for (const root of candidateRoots) {
    if (folderHashId("worktrees", root) === folderId) {
      return root;
    }
  }
  return null;
}

export async function openDeviceStorageFolder(folderId: string, deps: OpenFolderDeps = {}): Promise<{ path: string }> {
  if (typeof folderId !== "string" || !folderId.trim()) {
    throw new DeviceStorageError("Folder ID is required", 400);
  }
  const targetPath = await resolveAllowedFolderPath(folderId.trim(), deps);
  if (!targetPath) {
    throw new DeviceStorageError("Folder is not in the allowed storage locations", 403);
  }
  let info;
  try {
    info = await lstat(targetPath);
  } catch {
    throw new DeviceStorageError("Folder does not exist", 404);
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new DeviceStorageError("Target is not a valid directory", 400);
  }

  const platform = deps.platform ?? process.platform;
  const launch = deps.launch ?? spawn;
  const command = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open";
  const args = [targetPath];

  await new Promise<void>((resolvePromise, reject) => {
    const child = launch(command, args, { shell: false, detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      // explorer.exe on Windows often exits non-zero even when opening succeeds.
      if (platform === "win32") resolvePromise();
    });
    if (platform !== "win32") {
      child.once("exit", (code) => {
        if (code === 0) resolvePromise();
        else reject(new DeviceStorageError("Could not open folder in file manager", 500));
      });
    }
  });

  return { path: targetPath };
}

export interface CleanMediaDeps {
  agentDir?: string;
  getRunningIds?: () => string[];
}

export interface CleanMediaResult {
  removedBytes: number;
  skippedActive: number;
}

async function clearDirectoryChildren(
  agentDir: string,
  subDirName: "generated-images" | "browser-recordings",
  shouldSkipChild: (childName: string) => boolean,
): Promise<CleanMediaResult> {
  const targetDir = localAutomationPath(agentDir, join(agentDir, subDirName));
  let rootStat;
  try {
    rootStat = await lstat(targetDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { removedBytes: 0, skippedActive: 0 };
    }
    throw error;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new DeviceStorageError(`Invalid storage directory: ${subDirName}`, 409);
  }

  let removedBytes = 0;
  let skippedActive = 0;
  const entries = await readdir(targetDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (shouldSkipChild(entry.name)) {
      skippedActive += 1;
      continue;
    }
    const childPath = localAutomationPath(agentDir, join(targetDir, entry.name));
    const before = await measurePath(childPath);
    await rm(childPath, { recursive: true, force: true });
    removedBytes += before.bytes;
  }
  return { removedBytes, skippedActive };
}

export async function cleanDeviceStorageMedia(
  targets: readonly DeviceStorageMediaTarget[],
  deps: CleanMediaDeps = {},
): Promise<CleanMediaResult> {
  const uniqueTargets = [...new Set(targets)];
  if (uniqueTargets.length === 0) {
    throw new DeviceStorageError("At least one cleanup target is required", 400);
  }
  for (const target of uniqueTargets) {
    if (target !== "generatedImages" && target !== "recordings") {
      throw new DeviceStorageError(`Invalid cleanup target: ${String(target)}`, 400);
    }
  }

  const agentDir = resolve(deps.agentDir ?? getAgentDir());
  const runningIds = new Set((deps.getRunningIds ?? getRunningRpcSessionIds)());
  const activeImageOwners = globalThis.__eurekaImageGenerationLocks ?? new Set<string>();

  let removedBytes = 0;
  let skippedActive = 0;

  for (const target of uniqueTargets) {
    if (target === "generatedImages") {
      const res = await clearDirectoryChildren(agentDir, "generated-images", (ownerName) =>
        activeImageOwners.has(ownerName),
      );
      removedBytes += res.removedBytes;
      skippedActive += res.skippedActive;
    } else if (target === "recordings") {
      const res = await clearDirectoryChildren(agentDir, "browser-recordings", (sessionId) =>
        runningIds.has(sessionId),
      );
      removedBytes += res.removedBytes;
      skippedActive += res.skippedActive;
    }
  }

  return { removedBytes, skippedActive };
}

export function isSameStoragePath(a: string, b: string): boolean {
  return samePath(a, b);
}
