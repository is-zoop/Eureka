import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import { syncVersions } from "../../scripts/sync-version.mjs";
import { selectLoopbackPort } from "./loopback-port.mjs";

syncVersions();

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rootDir = resolve(desktopDir, "..");
const nextBin = join(rootDir, "node_modules", "next", "dist", "bin", "next");
const tauriBin = join(desktopDir, "node_modules", "@tauri-apps", "cli", "tauri.js");

if (!existsSync(nextBin) || !existsSync(tauriBin)) {
  throw new Error("Install root and desktop dependencies before starting Eureka development.");
}

const port = await selectLoopbackPort([8080, 18080]);
const origin = `http://127.0.0.1:${port}`;
const env = {
  ...process.env,
  EUREKA_DEV_URL: origin,
  EUREKA_DESKTOP_PORT: String(port),
  EUREKA_DESKTOP_ACCESS_TOKEN: randomBytes(32).toString("hex"),
  EUREKA_DESKTOP_DEV_STARTUP_ID: randomBytes(16).toString("hex"),
  EUREKA_REMOTE_ACCESS_ADMIN: randomBytes(32).toString("hex"),
  EUREKA_REMOTE_ACCESS_FILE: join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "com.eureka.desktop.dev", "remote-access.json"),
};
console.log(`Eureka desktop development service: ${origin}`);

// Match the root dev scripts to avoid the observed Turbopack/PostCSS worker
// communication timeout on Windows.
const web = spawn(process.execPath, [nextBin, "dev", "--webpack", "-H", "127.0.0.1", "-p", String(port)], {
  cwd: rootDir,
  env,
  stdio: "inherit",
});
// Development must not share the production identifier: the single-instance
// plugin would otherwise focus an installed Eureka release instead of opening
// the freshly compiled dev window.
const tauri = spawn(process.execPath, [tauriBin, "dev", "--config", "src-tauri/tauri.dev.conf.json"], {
  cwd: desktopDir,
  env,
  stdio: "inherit",
});

let stopping = false;
function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of [web, tauri]) {
    if (!child.killed) child.kill();
  }
  process.exitCode = exitCode;
}

process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
tauri.on("exit", (code) => stop(code ?? 1));
web.on("exit", (code) => {
  if (!stopping) stop(code ?? 1);
});
