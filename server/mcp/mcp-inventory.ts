import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readSessionHeader, resolveSessionPath } from "../../features/sessions/server/session-reader";
import { getProjectTrustStatus } from "../../lib/project-trust";
import type { McpConfiguredServer } from "../../lib/api-types";
import { listConfiguredHazeMcpServers } from "./haze-mcp-runtime";
import { loadNativeMcpConfig, mcpServerKey, SESSION_MCP_ENTRY, sessionMcpPreferences, type SessionMcpPreferenceEntry } from "./session-mcp";

const preferenceCache = new Map<string, { signature: string; value: Promise<ReadonlyMap<string, boolean>> }>();

async function readPreferences(path: string, sessionId: string) {
  const info = await stat(path);
  const signature = `${sessionId}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  const cached = preferenceCache.get(path);
  if (cached?.signature === signature) return cached.value;
  const value = (async () => {
    const entries: SessionMcpPreferenceEntry[] = [];
    const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes(`"${SESSION_MCP_ENTRY}"`)) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.type === "custom" && entry.customType === SESSION_MCP_ENTRY) entries.push(entry);
      } catch { /* A partial append will be read again after the file changes. */ }
    }
    return sessionMcpPreferences({ getSessionId: () => sessionId, getEntries: () => entries });
  })();
  if (preferenceCache.size >= 32) preferenceCache.delete(preferenceCache.keys().next().value!);
  preferenceCache.set(path, { signature, value });
  try {
    return await value;
  } catch (error) {
    if (preferenceCache.get(path)?.value === value) preferenceCache.delete(path);
    throw error;
  }
}

export async function listConfiguredMcpServers(cwd: string, preferences: ReadonlyMap<string, boolean> = new Map()): Promise<McpConfiguredServer[]> {
  const projectTrusted = getProjectTrustStatus(cwd, getAgentDir()).trusted;
  const configured = loadNativeMcpConfig(cwd, projectTrusted).servers;
  const servers = new Map<string, McpConfiguredServer>(configured.map(({ name, config }) => [
    mcpServerKey(name), { name, label: name, enabled: preferences.get(name) ?? (config.enabled !== false) },
  ]));
  for (const server of await listConfiguredHazeMcpServers(cwd, projectTrusted)) {
    const key = mcpServerKey(server.name);
    if (!servers.has(key)) servers.set(key, {
      ...server,
      enabled: server.enabled && preferences.get(server.name) !== false,
      ...(!server.enabled ? { sessionLocked: true } : {}),
    });
  }
  return [...servers.values()];
}

/** Inspect a saved session without constructing an AgentSession or migrating its file. */
export async function listDormantSessionMcpServers(sessionId: string): Promise<McpConfiguredServer[] | null> {
  const path = await resolveSessionPath(sessionId);
  if (!path) return null;
  const header = readSessionHeader(path);
  if (header?.id !== sessionId || !header.cwd) return null;
  return listConfiguredMcpServers(header.cwd, await readPreferences(path, sessionId));
}
