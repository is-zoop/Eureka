export interface DeviceStorageCategories {
  sessions: number;
  worktrees: number;
  media: number;
  automation: number;
  other: number;
}

export interface DeviceStorageProjectItem {
  key: string;
  name: string;
  path: string;
  sessionCount: number;
  bytes: number;
  isSubagent: boolean;
}

export interface DeviceStorageWorktreeItem {
  id: string;
  projectName: string;
  projectRoot: string;
  branch: string | null;
  path: string;
  bytes: number;
  dirty: boolean;
}

export interface DeviceStorageOldSessionItem {
  id: string;
  title: string;
  projectName: string;
  kind: "session" | "subagent";
  bytes: number;
  lastActiveAt: string;
  archived: boolean;
}

export interface DeviceStorageRetainedAppItem {
  id: string;
  displayName: string;
  bytes: number;
}

export interface DeviceStorageCleanableItems {
  generatedImages: { count: number; bytes: number };
  recordings: { count: number; bytes: number };
  retainedApps: DeviceStorageRetainedAppItem[];
  automationOwnerKey: string;
  automationRuntimeId: string;
}

export type DeviceStorageFolderKind = "agentDir" | "appDataDir" | "worktreesRoot";

export interface DeviceStorageFolderItem {
  id: string;
  kind: DeviceStorageFolderKind;
  name: string;
  path: string;
  bytes: number;
  exists: boolean;
}

export interface DeviceStorageSnapshot {
  scannedAt: number;
  totalBytes: number;
  categories: DeviceStorageCategories;
  projects: DeviceStorageProjectItem[];
  worktrees: DeviceStorageWorktreeItem[];
  archived: { count: number; bytes: number };
  oldSessions: DeviceStorageOldSessionItem[];
  cleanable: DeviceStorageCleanableItems;
  folders: DeviceStorageFolderItem[];
}

export type DeviceStorageMediaTarget = "generatedImages" | "recordings";

export function formatStorageBytes(bytes: number): string {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (value === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let scaled = value;
  let unitIndex = 0;
  while (scaled >= 1024 && unitIndex < units.length - 1) {
    scaled /= 1024;
    unitIndex++;
  }
  if (unitIndex === 0) return `${Math.round(scaled)} B`;
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${Number(scaled.toFixed(digits))} ${units[unitIndex]}`;
}
