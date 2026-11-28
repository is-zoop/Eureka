export interface RemoteDeviceInfo {
  id: string;
  label: string;
  createdAt: number;
  expiresAt: number;
}

export interface RemoteAccountProfile {
  name: string;
  email: string | null;
  avatarUrl: string | null;
}

export interface RemotePairingInfo {
  id: string;
  expiresAt: number;
  approved?: boolean;
  request?: { label: string; verification: string };
}

export interface RemoteDesktopStatus {
  origin: string | null;
  enabled: boolean;
  devices: RemoteDeviceInfo[];
  pairing: RemotePairingInfo | null;
}

export type RemoteDesktopAction =
  | { action: "status" | "discover" | "disable" | "start" }
  | { action: "configure"; origin: string }
  | { action: "approve" | "cancel" | "revoke"; id: string };

export interface RemoteSessionInfo {
  id: string;
  title: string;
  modified: string;
  running: boolean;
  archived: boolean;
  project?: string;
}

export interface RemoteProject {
  id: string;
  name: string;
  path: string;
}

export interface RemoteModel {
  provider: string;
  modelId: string;
}

export interface RemoteWorkspaceOptions {
  models: Array<RemoteModel & { name: string; thinkingLevels: string[]; thinkingLevelMap?: Record<string, string | null> }>;
  model: RemoteModel | null;
  thinkingLevel: string | null;
  commands: Array<{ name: string; description?: string }>;
}

export const REMOTE_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type RemoteThinkingLevel = typeof REMOTE_THINKING_LEVELS[number];

export function isRemoteThinkingLevel(value: unknown): value is RemoteThinkingLevel {
  return typeof value === "string" && REMOTE_THINKING_LEVELS.some(level => level === value);
}

export interface RemoteFileEntry {
  name: string;
  directory: boolean;
}

export interface RemoteMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
}

export interface RemoteSessionDetails {
  session: RemoteSessionInfo;
  messages: RemoteMessage[];
  before: string | null;
}

export interface RemoteProgress {
  running: boolean;
  text: string;
}

export interface RemoteProgressUpdate {
  running: boolean;
  text?: string;
  append?: string;
  refresh?: boolean;
  failed?: boolean;
}
