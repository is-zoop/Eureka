import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, extname, isAbsolute, join } from "node:path";
import type { ScriptRuntime } from "../shared/subagent-capabilities";

const SCRIPT_TYPES: Record<string, ScriptRuntime> = {
  ".js": "node", ".mjs": "node", ".cjs": "node", ".py": "python", ".ps1": "powershell", ".sh": "bash",
};
const commands: Record<ScriptRuntime, string[]> = {
  node: ["node"], python: ["python3", "python"], powershell: ["pwsh", "powershell"], bash: ["bash"],
};
const flags: Record<ScriptRuntime, string[]> = {
  node: [], python: ["-E"], powershell: ["-NoProfile", "-NonInteractive", "-File"], bash: ["--noprofile", "--norc", "--"],
};

export function scriptRuntime(name: string): ScriptRuntime | undefined {
  return SCRIPT_TYPES[extname(name).toLowerCase()];
}

export function findScriptInterpreter(runtime: ScriptRuntime) {
  const windows = process.platform === "win32";
  const path = (process.env.PATH ?? "").split(delimiter).map(dir => dir.replace(/^"(.*)"$/, "$1")).filter(isAbsolute);
  const candidates = runtime === "node" ? [process.execPath] : commands[runtime].flatMap(name => path.map(dir => join(dir, windows ? name + ".exe" : name)));
  if (windows && runtime === "bash") {
    for (const dir of path) {
      if (basename(dir).toLowerCase() === "cmd") {
        try { if (statSync(join(dir, "git.exe")).isFile()) candidates.push(join(dir, "..", "bin", "bash.exe")); } catch {}
      }
    }
    if (process.env.ProgramFiles) candidates.push(join(process.env.ProgramFiles, "Git", "bin", "bash.exe"));
  }
  for (const location of candidates) {
    // System Bash is a WSL launcher. It cannot consume the native script path.
    if (windows && runtime === "bash" && /[\\/](?:system32|syswow64)[\\/]/i.test(location)) continue;
    if (windows && /[\\/]WindowsApps[\\/]/i.test(location)) continue;
    try {
      if (statSync(location).isFile()) {
        accessSync(location, constants.X_OK);
        return location;
      }
    } catch { /* Check the next executable on PATH. */ }
  }
}

const MAX_OUTPUT = 64 * 1024;
export function runApprovedSubagentScript(options: {
  runtime: ScriptRuntime;
  interpreter: string;
  path: string;
  cwd: string;
  args: string[];
  input: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}) {
  options.signal?.throwIfAborted();
  const windows = process.platform === "win32";
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(?:path|systemroot|windir|temp|tmp|tmpdir|lang|lc_all)$/i.test(name))),
  };
  return new Promise<{ stdout: string; stderr: string; exitCode: number | null; truncated: boolean }>((resolve, reject) => {
    const child = spawn(options.interpreter, [...flags[options.runtime], options.path, ...options.args], {
      cwd: options.cwd, env, shell: false, windowsHide: true, detached: !windows, stdio: "pipe",
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let captured = 0, truncated = false, stopped: Error | undefined;
    function capture(stream: Buffer[], chunk: Buffer) {
      const length = Math.min(chunk.length, MAX_OUTPUT - captured);
      if (length) stream.push(chunk.subarray(0, length));
      captured += length;
      truncated ||= length < chunk.length;
    }
    function stop(error: Error) {
      if (stopped) return;
      stopped = error;
      if (!child.pid) return;
      if (windows) {
        const system = process.env.SystemRoot || "C:\\Windows";
        const killer = spawn(join(system, "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        killer.on("error", () => child.kill());
        killer.on("exit", code => { if (code !== 0) child.kill(); });
      } else {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }
    }
    const abort = () => stop(new Error("脚本运行已取消。"));
    const timeout = setTimeout(() => stop(new Error("脚本运行超时。")), options.timeoutMs ?? 60_000);
    function cleanup() {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
    }
    child.stdout.on("data", chunk => capture(stdout, chunk));
    child.stderr.on("data", chunk => capture(stderr, chunk));
    child.stdin.on("error", () => {});
    child.on("error", () => { cleanup(); reject(new Error("无法启动解释器，请检查本机运行环境。")); });
    child.on("close", exitCode => {
      cleanup();
      if (stopped) reject(stopped);
      else resolve({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), exitCode, truncated });
    });
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    else child.stdin.end(options.input);
  });
}
