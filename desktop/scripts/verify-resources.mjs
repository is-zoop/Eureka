import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomBytes } from "node:crypto";
import { selectLoopbackPort } from "./loopback-port.mjs";
import { withoutSigningSecrets } from "./runtime-config.mjs";

/** Verify the actual packaged server without logging in or running a task. */
export async function verifyStandaloneResources(appDirectory, nodeExecutable, timeoutMs = 30000) {
  const port = await selectLoopbackPort();
  const startupId = randomBytes(16).toString("hex");
  const startupProof = createHash("sha256").update(startupId).digest("hex");
  const accessToken = randomBytes(32).toString("hex");
  const child = spawn(nodeExecutable, ["server.js"], {
    cwd: appDirectory, windowsHide: true,
    env: { ...withoutSigningSecrets(process.env), EUREKA_AUTH_SESSION_SECRET: randomBytes(32).toString("hex"), EUREKA_DESKTOP_STARTUP_ID: startupId, EUREKA_DESKTOP_ACCESS_TOKEN: accessToken, EUREKA_DESKTOP_PORT: String(port), NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), PI_WEB_NO_OPEN: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "", startupError;
  const collect = data => { output = (output + data.toString()).slice(-12000); };
  child.stdout.on("data", collect); child.stderr.on("data", collect);
  child.on("error", error => { startupError = error; });
  const closed = new Promise(resolve => child.once("close", resolve));
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + timeoutMs;
    let ready;
    while (Date.now() < deadline) {
      if (startupError) throw startupError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error("Packaged server exited before it was ready.");
      try { ready = await fetch(`${base}/api/desktop-startup`, { redirect: "manual", signal: AbortSignal.timeout(Math.min(timeoutMs, 3000)), headers: { "X-Eureka-Desktop-Startup-Proof": startupProof } }); break; }
      catch { await delay(100); }
    }
    if (!ready) throw new Error("Packaged server startup timed out.");
    await ready.arrayBuffer();
    if (ready.status !== 204 || ready.headers.get("x-eureka-startup-id") !== startupId) {
      throw new Error(`Packaged readiness probe returned HTTP ${ready.status} without the expected startup identity.`);
    }
    const options = { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) };
    const browser = await fetch(base, options);
    await browser.arrayBuffer();
    if (browser.status !== 403) throw new Error(`Packaged homepage allowed a browser without desktop access (HTTP ${browser.status}).`);
    const desktop = { ...options, headers: { Cookie: `eureka_desktop_access=${accessToken}` } };
    const login = await fetch(`${base}/login`, desktop);
    await login.arrayBuffer();
    if (login.status !== 200) throw new Error(`Packaged login page returned HTTP ${login.status}.`);
    const root = await fetch(base, desktop);
    await root.arrayBuffer();
    if (![200, 307, 308].includes(root.status)) throw new Error(`Packaged homepage returned HTTP ${root.status}.`);

    // Match the desktop host: keep schedulers deferred until the service and pages work.
    child.stdin.end();
    const schedulerDeadline = Date.now() + timeoutMs;
    while (!output.includes(" schedulers_ready duration_ms=")) {
      if (startupError) throw startupError;
      if (output.includes(" schedulers_failed duration_ms=") || output.includes(" scheduler_gate_failed")) {
        throw new Error("Packaged schedulers failed to start after page verification.");
      }
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= schedulerDeadline) {
        throw new Error("Packaged schedulers did not start after page verification.");
      }
      await delay(100);
    }
  } catch (error) {
    throw new Error(`Desktop resource verification failed: ${error.message}\n${output}`, { cause: error });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}
