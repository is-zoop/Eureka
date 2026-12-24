import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch,
  type FSWatcher,
} from "node:fs";
import path from "node:path";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { isExistingPathWithinRoots } from "@/lib/path-security";
import { samePath } from "@/lib/paths";
import type { LocalSyncPlanView, LocalSyncStatus, LocalSyncSummary } from "../shared/local-sync";

const STORE_DIR = "eureka-knowledge-sync";
const DEFAULT_EXTENSIONS = [".md", ".markdown", ".txt", ".docx", ".pdf", ".xlsx"];
const MAX_FILES_PER_PLAN = 500;
const MAX_PLANS_PER_ACCOUNT = 50;
const WATCH_DEBOUNCE_MS = 1200;
const OFFLINE_RETRY_MS = 60_000;
const IGNORED_DIRS = new Set([".git", "node_modules", ".next", ".venv", "__pycache__", ".idea", ".vscode"]);
const FATAL_CODES = new Set(["login", "relogin", "changed", "denied", "unavailable", "missing"]);

export class FolderSyncError extends Error {
  constructor(public code: string, public status = 400) {
    super(code);
  }
}

export type StoredSyncFile = {
  relativePath: string;
  documentId: number;
  title: string;
  size: number;
  mtimeMs: number;
  sha256: string;
  revision?: number;
  syncedAt: string;
  lastError?: string;
};

export type StoredSyncPlan = {
  id: string;
  baseId: number;
  folderPath: string;
  paused: boolean;
  status: LocalSyncStatus;
  createdAt: string;
  updatedAt: string;
  lastScanAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  summary: LocalSyncSummary;
  files: Record<string, StoredSyncFile>;
};

type StoredFileSchema = {
  version: 1;
  plans: StoredSyncPlan[];
};

export type FolderSyncLimits = {
  uploadExtensions: string[];
  maxFileBytes: number;
  maxTitleLength: number;
};

export interface FolderSyncTransport {
  checkWritable(baseId: number, signal: AbortSignal): Promise<FolderSyncLimits>;
  uploadDocument(baseId: number, title: string, fileName: string, bytes: Buffer, signal: AbortSignal): Promise<{ id: number; revision?: number }>;
  updateDocument(documentId: number, title: string, fileName: string, bytes: Buffer, signal: AbortSignal): Promise<{ id: number; revision?: number }>;
}

type WatcherEntry = {
  watcher: FSWatcher;
  folderPath: string;
  timer?: ReturnType<typeof setTimeout>;
};

type FolderSyncRuntime = {
  watchers: Map<string, WatcherEntry>;
  inFlight: Map<string, Promise<StoredSyncPlan>>;
  rescanQueued: Set<string>;
  bootScanned: Set<string>;
  retryTimers: Map<string, ReturnType<typeof setTimeout>>;
};

const globalKey = "__eurekaKnowledgeFolderSync";

function getRuntime(): FolderSyncRuntime {
  const host = globalThis as Record<string, unknown>;
  if (!host[globalKey]) {
    host[globalKey] = {
      watchers: new Map<string, WatcherEntry>(),
      inFlight: new Map<string, Promise<StoredSyncPlan>>(),
      rescanQueued: new Set<string>(),
      bootScanned: new Set<string>(),
      retryTimers: new Map<string, ReturnType<typeof setTimeout>>(),
    } satisfies FolderSyncRuntime;
  }
  return host[globalKey] as FolderSyncRuntime;
}

export function syncStorageKey(issuer: string, subject: string): string {
  return createHash("sha256").update(JSON.stringify([issuer, subject])).digest("hex");
}

function storePath(agentDir: string, storageKey: string): string {
  return path.join(agentDir, STORE_DIR, `${storageKey}.json`);
}

function emptySummary(): LocalSyncSummary {
  return { totalFiles: 0, syncedFiles: 0, uploaded: 0, updated: 0, unlinked: 0, skipped: 0, failed: 0 };
}

function readPlans(agentDir: string, storageKey: string): StoredSyncPlan[] {
  const file = storePath(agentDir, storageKey);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) return [];
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredFileSchema>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.plans)) return [];
    return parsed.plans.filter((item): item is StoredSyncPlan =>
      Boolean(item && typeof item.id === "string" && typeof item.baseId === "number"
        && typeof item.folderPath === "string" && item.files && typeof item.files === "object"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return [];
  }
}

function writePlans(agentDir: string, storageKey: string, plans: StoredSyncPlan[]) {
  const dir = path.join(agentDir, STORE_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const payload: StoredFileSchema = { version: 1, plans };
  writePrivateFileAtomicSync(storePath(agentDir, storageKey), JSON.stringify(payload, null, 2) + "\n");
}

function toPlanView(plan: StoredSyncPlan): LocalSyncPlanView {
  return {
    id: plan.id,
    baseId: plan.baseId,
    folderPath: plan.folderPath,
    paused: plan.paused,
    status: plan.status,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    lastScanAt: plan.lastScanAt,
    lastSuccessAt: plan.lastSuccessAt,
    lastError: plan.lastError,
    summary: { ...plan.summary },
    files: Object.values(plan.files)
      .map(file => ({
        relativePath: file.relativePath,
        documentId: file.documentId,
        title: file.title,
        size: file.size,
        revision: file.revision,
        syncedAt: file.syncedAt,
        ...(file.lastError ? { lastError: file.lastError } : {}),
      }))
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
  };
}

function runtimeKey(storageKey: string, planId: string) {
  return `${storageKey}:${planId}`;
}

function relativeFileKey(relativePath: string): string {
  const posix = relativePath.replace(/\\/g, "/");
  return process.platform === "win32" ? posix.toLowerCase() : posix;
}

function isIgnoredEntry(name: string): boolean {
  if (!name || name.startsWith(".") || name.startsWith("~$")) return true;
  if (IGNORED_DIRS.has(name)) return true;
  const lower = name.toLowerCase();
  return lower.endsWith(".tmp") || lower.endsWith(".part") || lower.endsWith(".swp") || lower.endsWith(".crdownload");
}

function formatDocumentTitle(relativePath: string, maxLength: number): string {
  const clean = relativePath.replace(/\\/g, "/").trim();
  if (clean.length <= maxLength) return clean;
  const ext = path.posix.extname(clean);
  const base = path.posix.basename(clean, ext);
  const hash = createHash("sha256").update(clean).digest("hex").slice(0, 8);
  const budget = Math.max(1, maxLength - ext.length - hash.length - 1);
  return `${base.slice(0, budget)}-${hash}${ext}`.slice(0, maxLength);
}

function normalizeExtensions(extensions: string[]): Set<string> {
  const set = new Set<string>();
  for (const ext of extensions) {
    const clean = ext.trim().toLowerCase();
    if (clean) set.add(clean.startsWith(".") ? clean : `.${clean}`);
  }
  return set.size ? set : new Set(DEFAULT_EXTENSIONS);
}

export function validateSyncFolder(folderPath: string): string {
  const trimmed = folderPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) throw new FolderSyncError("folderInvalid", 400);
  let real: string;
  try {
    real = realpathSync(trimmed);
  } catch {
    throw new FolderSyncError("folderMissing", 404);
  }
  let stat;
  try {
    stat = statSync(real);
  } catch {
    throw new FolderSyncError("folderMissing", 404);
  }
  if (!stat.isDirectory()) throw new FolderSyncError("folderInvalid", 400);
  if (path.dirname(real) === real) throw new FolderSyncError("folderRootForbidden", 400);
  return real;
}

type DiscoveredFile = {
  key: string;
  relativePath: string;
  fullPath: string;
  fileName: string;
  size: number;
  mtimeMs: number;
};

function discoverFiles(
  rootDir: string,
  allowedExtensions: Set<string>,
  maxFileBytes: number,
): { files: DiscoveredFile[]; skipped: number } {
  const realRoot = realpathSync(rootDir);
  const rootSet = new Set([realRoot]);
  const files: DiscoveredFile[] = [];
  let skipped = 0;

  const stack: { dir: string; prefix: string }[] = [{ dir: realRoot, prefix: "" }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      skipped += 1;
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (isIgnoredEntry(entry.name)) continue;
      if (entry.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      const fullPath = path.join(current.dir, entry.name);
      if (!isExistingPathWithinRoots(fullPath, rootSet)) {
        skipped += 1;
        continue;
      }
      const relativePath = current.prefix ? `${current.prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push({ dir: fullPath, prefix: relativePath });
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!allowedExtensions.has(ext)) continue;
      let fileStat;
      try {
        fileStat = statSync(fullPath);
      } catch {
        skipped += 1;
        continue;
      }
      if (fileStat.size <= 0 || fileStat.size > maxFileBytes) {
        skipped += 1;
        continue;
      }
      if (files.length >= MAX_FILES_PER_PLAN) {
        skipped += 1;
        continue;
      }
      files.push({
        key: relativeFileKey(relativePath),
        relativePath,
        fullPath,
        fileName: entry.name,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
      });
    }
  }
  return { files, skipped };
}

function stopWatcher(key: string) {
  const rt = getRuntime();
  const entry = rt.watchers.get(key);
  if (entry) {
    if (entry.timer) clearTimeout(entry.timer);
    try { entry.watcher.close(); } catch { /* ignore */ }
    rt.watchers.delete(key);
  }
  const retry = rt.retryTimers.get(key);
  if (retry) {
    clearTimeout(retry);
    rt.retryTimers.delete(key);
  }
  rt.rescanQueued.delete(key);
}

function scheduleOfflineRetry(
  agentDir: string,
  storageKey: string,
  planId: string,
  transportFactory: () => FolderSyncTransport,
) {
  const rt = getRuntime();
  const key = runtimeKey(storageKey, planId);
  if (rt.retryTimers.has(key)) return;
  const timer = setTimeout(() => {
    rt.retryTimers.delete(key);
    const plan = readPlans(agentDir, storageKey).find(p => p.id === planId);
    if (!plan || plan.paused || plan.status !== "error") return;
    try {
      const transport = transportFactory();
      void scanSyncPlan(agentDir, storageKey, planId, transport, { transportFactory }).catch(() => undefined);
    } catch {
      // Login may have expired; next active session visit will re-trigger catch-up.
    }
  }, OFFLINE_RETRY_MS);
  timer.unref?.();
  rt.retryTimers.set(key, timer);
}

function startWatcher(
  agentDir: string,
  storageKey: string,
  plan: StoredSyncPlan,
  transportFactory: () => FolderSyncTransport,
) {
  const rt = getRuntime();
  const key = runtimeKey(storageKey, plan.id);
  if (plan.paused) {
    stopWatcher(key);
    return;
  }
  const existing = rt.watchers.get(key);
  if (existing && samePath(existing.folderPath, plan.folderPath)) return;
  if (existing) stopWatcher(key);

  try {
    const watcher = watch(plan.folderPath, { recursive: true }, (_eventType, filename) => {
      if (typeof filename === "string" && filename.split(/[\\/]/).some(isIgnoredEntry)) return;
      const current = rt.watchers.get(key);
      if (!current) return;
      if (current.timer) clearTimeout(current.timer);
      current.timer = setTimeout(() => {
        current.timer = undefined;
        try {
          const transport = transportFactory();
          void scanSyncPlan(agentDir, storageKey, plan.id, transport, { transportFactory }).catch(() => undefined);
        } catch {
          // Session not active; catch-up scan will run on next active visit.
        }
      }, WATCH_DEBOUNCE_MS);
      current.timer.unref?.();
    });
    watcher.on("error", () => {
      stopWatcher(key);
    });
    watcher.unref?.();
    rt.watchers.set(key, { watcher, folderPath: plan.folderPath });
  } catch {
    // Directory temporarily unavailable (e.g. unmounted drive); scan will report folderMissing.
  }
}

export async function scanSyncPlan(
  agentDir: string,
  storageKey: string,
  planId: string,
  transport: FolderSyncTransport,
  options?: { signal?: AbortSignal; transportFactory?: () => FolderSyncTransport },
): Promise<StoredSyncPlan> {
  const rt = getRuntime();
  const key = runtimeKey(storageKey, planId);
  const running = rt.inFlight.get(key);
  if (running) {
    rt.rescanQueued.add(key);
    return running;
  }

  const run = (async () => {
    const controller = new AbortController();
    const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const plans = readPlans(agentDir, storageKey);
    const index = plans.findIndex(item => item.id === planId);
    if (index < 0) throw new FolderSyncError("missing", 404);
    const plan = plans[index];

    const nowIso = () => new Date().toISOString();
    const savePlan = (next: StoredSyncPlan) => {
      const latest = readPlans(agentDir, storageKey);
      const pos = latest.findIndex(item => item.id === planId);
      if (pos < 0) return next;
      latest[pos] = next;
      writePlans(agentDir, storageKey, latest);
      return next;
    };

    const summary: LocalSyncSummary = {
      totalFiles: 0,
      syncedFiles: Object.keys(plan.files).length,
      uploaded: 0,
      updated: 0,
      unlinked: 0,
      skipped: 0,
      failed: 0,
    };

    let current: StoredSyncPlan = savePlan({
      ...plan,
      status: "syncing",
      lastScanAt: nowIso(),
      updatedAt: nowIso(),
    });
    rt.bootScanned.add(key);

    try {
      const limits = await transport.checkWritable(plan.baseId, signal);
      let validatedRoot: string;
      try {
        validatedRoot = validateSyncFolder(plan.folderPath);
      } catch (err) {
        const code = err instanceof FolderSyncError ? err.code : "folderMissing";
        current = savePlan({
          ...current,
          status: "error",
          lastError: code,
          updatedAt: nowIso(),
        });
        return current;
      }

      const allowedExt = normalizeExtensions(limits.uploadExtensions);
      const { files: discovered, skipped } = discoverFiles(validatedRoot, allowedExt, limits.maxFileBytes);
      summary.totalFiles = discovered.length;
      summary.skipped = skipped;

      const discoveredKeys = new Set(discovered.map(item => item.key));
      const nextFiles: Record<string, StoredSyncFile> = { ...current.files };

      // Local deletion policy: unlink local mapping only; keep cloud document intact.
      for (const existingKey of Object.keys(nextFiles)) {
        if (!discoveredKeys.has(existingKey)) {
          delete nextFiles[existingKey];
          summary.unlinked += 1;
        }
      }

      let fatalError = "";
      for (const item of discovered) {
        if (signal.aborted) break;
        const existing = nextFiles[item.key];
        if (existing && !existing.lastError && existing.size === item.size && Math.abs(existing.mtimeMs - item.mtimeMs) < 1) {
          continue;
        }
        let bytes: Buffer;
        try {
          bytes = readFileSync(item.fullPath);
        } catch {
          summary.skipped += 1;
          continue;
        }
        if (bytes.byteLength <= 0 || bytes.byteLength > limits.maxFileBytes) {
          summary.skipped += 1;
          continue;
        }
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const title = formatDocumentTitle(item.relativePath, limits.maxTitleLength);

        if (existing && !existing.lastError && existing.sha256 === sha256 && existing.title === title) {
          nextFiles[item.key] = { ...existing, size: item.size, mtimeMs: item.mtimeMs };
          continue;
        }

        try {
          if (existing) {
            try {
              const updated = await transport.updateDocument(existing.documentId, title, item.fileName, bytes, signal);
              nextFiles[item.key] = {
                relativePath: item.relativePath,
                documentId: updated.id,
                title,
                size: item.size,
                mtimeMs: item.mtimeMs,
                sha256,
                revision: updated.revision,
                syncedAt: nowIso(),
              };
              summary.updated += 1;
            } catch (err) {
              if (err instanceof FolderSyncError && err.code === "missing") {
                const uploaded = await transport.uploadDocument(plan.baseId, title, item.fileName, bytes, signal);
                nextFiles[item.key] = {
                  relativePath: item.relativePath,
                  documentId: uploaded.id,
                  title,
                  size: item.size,
                  mtimeMs: item.mtimeMs,
                  sha256,
                  revision: uploaded.revision,
                  syncedAt: nowIso(),
                };
                summary.uploaded += 1;
              } else {
                throw err;
              }
            }
          } else {
            const uploaded = await transport.uploadDocument(plan.baseId, title, item.fileName, bytes, signal);
            nextFiles[item.key] = {
              relativePath: item.relativePath,
              documentId: uploaded.id,
              title,
              size: item.size,
              mtimeMs: item.mtimeMs,
              sha256,
              revision: uploaded.revision,
              syncedAt: nowIso(),
            };
            summary.uploaded += 1;
          }
        } catch (err) {
          const code = err instanceof FolderSyncError ? err.code : "unavailable";
          if (FATAL_CODES.has(code)) {
            fatalError = code;
            break;
          }
          summary.failed += 1;
          if (existing) {
            nextFiles[item.key] = { ...existing, lastError: code };
          }
        }
      }

      summary.syncedFiles = Object.values(nextFiles).filter(file => !file.lastError).length;
      const latestPlan = readPlans(agentDir, storageKey).find(p => p.id === planId);
      const isPaused = latestPlan?.paused ?? current.paused;
      const nextStatus: LocalSyncStatus = fatalError
        ? "error"
        : isPaused
          ? "paused"
          : summary.failed > 0
            ? "error"
            : "idle";

      current = savePlan({
        ...current,
        paused: isPaused,
        status: nextStatus,
        lastError: fatalError || (summary.failed > 0 ? "partialFailure" : undefined),
        lastSuccessAt: !fatalError && summary.failed === 0 ? nowIso() : current.lastSuccessAt,
        updatedAt: nowIso(),
        summary,
        files: nextFiles,
      });

      if (fatalError === "unavailable" && options?.transportFactory && !isPaused) {
        scheduleOfflineRetry(agentDir, storageKey, planId, options.transportFactory);
      } else {
        const retry = rt.retryTimers.get(key);
        if (retry) { clearTimeout(retry); rt.retryTimers.delete(key); }
      }
      return current;
    } catch (err) {
      const code = err instanceof FolderSyncError ? err.code : "unavailable";
      const latestPlan = readPlans(agentDir, storageKey).find(p => p.id === planId);
      const isPaused = latestPlan?.paused ?? current.paused;
      current = savePlan({
        ...current,
        paused: isPaused,
        status: "error",
        lastError: code,
        updatedAt: nowIso(),
      });
      if (code === "unavailable" && options?.transportFactory && !isPaused) {
        scheduleOfflineRetry(agentDir, storageKey, planId, options.transportFactory);
      }
      return current;
    } finally {
      rt.inFlight.delete(key);
      if (rt.rescanQueued.has(key)) {
        rt.rescanQueued.delete(key);
        const latestPlan = readPlans(agentDir, storageKey).find(p => p.id === planId);
        if (latestPlan && !latestPlan.paused && options?.transportFactory) {
          try {
            const nextTransport = options.transportFactory();
            void scanSyncPlan(agentDir, storageKey, planId, nextTransport, { transportFactory: options.transportFactory }).catch(() => undefined);
          } catch {
            // Session no longer active.
          }
        }
      }
    }
  })();

  rt.inFlight.set(key, run);
  return run;
}

export function listSyncPlans(
  agentDir: string,
  storageKey: string,
  baseId?: number,
  options?: { transportFactory?: () => FolderSyncTransport; triggerCatchUp?: boolean },
): LocalSyncPlanView[] {
  const plans = readPlans(agentDir, storageKey);
  const rt = getRuntime();
  if (options?.transportFactory) {
    for (const plan of plans) {
      if (plan.paused) continue;
      startWatcher(agentDir, storageKey, plan, options.transportFactory);
      const key = runtimeKey(storageKey, plan.id);
      const needsCatchUp = !rt.bootScanned.has(key) || (options.triggerCatchUp && plan.status === "error");
      if (needsCatchUp && !rt.inFlight.has(key)) {
        try {
          const transport = options.transportFactory();
          void scanSyncPlan(agentDir, storageKey, plan.id, transport, { transportFactory: options.transportFactory }).catch(() => undefined);
        } catch {
          // Ignore if session unavailable during background catch-up.
        }
      }
    }
  }
  const filtered = typeof baseId === "number" ? plans.filter(item => item.baseId === baseId) : plans;
  return filtered.map(toPlanView);
}

export async function bindSyncFolder(
  agentDir: string,
  storageKey: string,
  baseId: number,
  folderPath: string,
  transport: FolderSyncTransport,
  options?: { signal?: AbortSignal; transportFactory?: () => FolderSyncTransport; watchChanges?: boolean },
): Promise<LocalSyncPlanView> {
  if (!Number.isInteger(baseId) || baseId <= 0) throw new FolderSyncError("invalid", 400);
  const validatedPath = validateSyncFolder(folderPath);
  const plans = readPlans(agentDir, storageKey);
  if (plans.length >= MAX_PLANS_PER_ACCOUNT) throw new FolderSyncError("folderLimit", 400);
  if (plans.some(item => item.baseId === baseId && samePath(item.folderPath, validatedPath))) {
    throw new FolderSyncError("folderDuplicate", 409);
  }
  // Verify ownership and write permission before persisting the binding.
  await transport.checkWritable(baseId, options?.signal ?? new AbortController().signal);

  const now = new Date().toISOString();
  const created: StoredSyncPlan = {
    id: randomUUID(),
    baseId,
    folderPath: validatedPath,
    paused: false,
    status: "syncing",
    createdAt: now,
    updatedAt: now,
    summary: emptySummary(),
    files: {},
  };
  writePlans(agentDir, storageKey, [created, ...plans]);

  const scanned = await scanSyncPlan(agentDir, storageKey, created.id, transport, {
    signal: options?.signal,
    transportFactory: options?.transportFactory,
  });
  if (options?.watchChanges !== false && options?.transportFactory && !scanned.paused) {
    startWatcher(agentDir, storageKey, scanned, options.transportFactory);
  }
  return toPlanView(scanned);
}

export async function updateSyncPlan(
  agentDir: string,
  storageKey: string,
  planId: string,
  action: "scan" | "pause" | "resume",
  transport: FolderSyncTransport,
  options?: { signal?: AbortSignal; transportFactory?: () => FolderSyncTransport; watchChanges?: boolean },
): Promise<LocalSyncPlanView> {
  const plans = readPlans(agentDir, storageKey);
  const index = plans.findIndex(item => item.id === planId);
  if (index < 0) throw new FolderSyncError("missing", 404);
  const key = runtimeKey(storageKey, planId);

  if (action === "pause") {
    stopWatcher(key);
    const updated: StoredSyncPlan = {
      ...plans[index],
      paused: true,
      status: "paused",
      updatedAt: new Date().toISOString(),
    };
    plans[index] = updated;
    writePlans(agentDir, storageKey, plans);
    return toPlanView(updated);
  }

  if (action === "resume") {
    plans[index] = {
      ...plans[index],
      paused: false,
      status: "idle",
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    writePlans(agentDir, storageKey, plans);
  }

  const scanned = await scanSyncPlan(agentDir, storageKey, planId, transport, {
    signal: options?.signal,
    transportFactory: options?.transportFactory,
  });
  if (options?.watchChanges !== false && options?.transportFactory && !scanned.paused) {
    startWatcher(agentDir, storageKey, scanned, options.transportFactory);
  }
  return toPlanView(scanned);
}

export function unbindSyncPlan(agentDir: string, storageKey: string, planId: string): boolean {
  const plans = readPlans(agentDir, storageKey);
  const next = plans.filter(item => item.id !== planId);
  if (next.length === plans.length) return false;
  stopWatcher(runtimeKey(storageKey, planId));
  getRuntime().bootScanned.delete(runtimeKey(storageKey, planId));
  writePlans(agentDir, storageKey, next);
  return true;
}

export function disposeAllSyncWatchers() {
  const rt = getRuntime();
  for (const key of [...rt.watchers.keys()]) stopWatcher(key);
  for (const [key, timer] of rt.retryTimers) {
    clearTimeout(timer);
    rt.retryTimers.delete(key);
  }
  rt.bootScanned.clear();
  rt.rescanQueued.clear();
}
