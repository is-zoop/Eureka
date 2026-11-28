import { dirname, join } from "node:path";
import { getAgentDir, type LoadedMcpConfig } from "@earendil-works/pi-coding-agent";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

type Manager = Pick<SessionManager, "getSessionId" | "getEntries" | "appendCustomEntry">;
export const SESSION_MCP_ENTRY = "eureka_session_mcp";
export type SessionMcpPreferenceEntry = { type: string; customType?: string; data?: unknown };
let sdkLoadConfig: ((options: { agentDir: string; cwd: string; projectTrusted: boolean }) => LoadedMcpConfig) | undefined;

export function mcpServerKey(name: string): string {
  return name.replace(/-/g, "_");
}

export function loadNativeMcpConfig(cwd: string, projectTrusted: boolean): LoadedMcpConfig {
  if (!sdkLoadConfig) {
    // SDK 1.5 exposes the loadConfig hook but not its default loader. Use the
    // installed loader so validation, trust, and file precedence stay native.
    // Resolve through Node at runtime. Webpack cannot rewrite createRequire
    // with this computed base path and otherwise emits an undefined require.
    const { createRequire, findPackageJSON } = process.getBuiltinModule("node:module") as typeof import("node:module");
    const from = join(process.cwd(), "package.json");
    const pkg = findPackageJSON("@earendil-works/pi-coding-agent", from);
    if (!pkg) throw new Error("Pi SDK MCP config loader is unavailable.");
    const require = createRequire(from);
    sdkLoadConfig = require(join(dirname(pkg), "dist", "extensions", "mcp", "config.js")).loadMcpConfig;
    if (!sdkLoadConfig) throw new Error("Pi SDK MCP config loader is unavailable.");
  }
  return sdkLoadConfig({ agentDir: getAgentDir(), cwd, projectTrusted });
}

export function sessionMcpPreferences(manager: {
  getSessionId(): string;
  getEntries(): readonly SessionMcpPreferenceEntry[];
}): Map<string, boolean> {
  const preferences = new Map<string, boolean>();
  const sessionId = manager.getSessionId();
  for (const entry of manager.getEntries()) {
    if (entry.type !== "custom" || entry.customType !== SESSION_MCP_ENTRY) continue;
    const data = entry.data as { sessionId?: unknown; name?: unknown; enabled?: unknown } | null;
    if (data?.sessionId !== sessionId || typeof data.name !== "string") continue;
    if (data.enabled === null) preferences.delete(data.name);
    else if (typeof data.enabled === "boolean") preferences.set(data.name, data.enabled);
  }
  return preferences;
}

export function saveSessionMcpPreference(manager: Manager, name: string, enabled: boolean | null): void {
  manager.appendCustomEntry(SESSION_MCP_ENTRY, { sessionId: manager.getSessionId(), name, enabled });
}
