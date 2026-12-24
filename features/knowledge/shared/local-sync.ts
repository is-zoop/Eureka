export type LocalSyncStatus = "idle" | "syncing" | "paused" | "error";

export type LocalSyncSummary = {
  totalFiles: number;
  syncedFiles: number;
  uploaded: number;
  updated: number;
  unlinked: number;
  skipped: number;
  failed: number;
};

export type LocalSyncFileItem = {
  relativePath: string;
  documentId: number;
  title: string;
  size: number;
  revision?: number;
  syncedAt: string;
  lastError?: string;
};

export type LocalSyncPlanView = {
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
  files: LocalSyncFileItem[];
};
