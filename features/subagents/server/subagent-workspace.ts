import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { SubagentError } from "./subagent-store";

export function subagentWorkspacePath(agentDir: string): string {
  return join(agentDir, "eureka-subagent-workspace");
}

export function ensureSubagentWorkspace(agentDir: string): string {
  const cwd = subagentWorkspacePath(agentDir);
  try {
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    if (lstatSync(cwd).isDirectory()) return cwd;
  } catch { /* Report a local storage error without exposing its path. */ }
  throw new SubagentError("chatDirectoryUnavailable", 500);
}
