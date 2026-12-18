import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack");
const source = await readFile(new URL("../../instrumentation.ts", import.meta.url), "utf8");

for (const [runtime, mode] of [["edge", "web"], ["nodejs", "web"], ["nodejs", "desktop"]]) {
  test(`instrumentation dependency loading (${runtime}, ${mode})`, { timeout: 15_000 }, async (t) => {
    const cache = resolve(".cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "instrumentation-"));
    const originalCalls = globalThis.__eurekaInstrumentationFixtureCalls;
    t.after(async () => {
      if (originalCalls === undefined) delete globalThis.__eurekaInstrumentationFixtureCalls;
      else globalThis.__eurekaInstrumentationFixtureCalls = originalCalls;
      assert.equal(dirname(directory), cache);
      await rm(directory, { recursive: true, force: true });
    });
    await writeFile(join(directory, "entry.mjs"), ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText);
    // A real Node-only dependency makes an accidental Edge import fail exactly
    // as undici does, without loading providers or changing the HTTP dispatcher.
    await writeFile(join(directory, "node-only.mjs"), `
      import { Console } from "node:console";
      export function configureHttpDispatcher() {
        globalThis.__eurekaInstrumentationFixtureCalls.push("dispatcher_ready");
        return Console;
      }
    `);
    await writeFile(join(directory, "automation.mjs"), `
      globalThis.__eurekaInstrumentationFixtureCalls.push("automation_imported");
      export function startAutomationScheduler() {
        globalThis.__eurekaInstrumentationFixtureCalls.push("automation_started");
      }
    `);
    await writeFile(join(directory, "subagent.mjs"), `
      globalThis.__eurekaInstrumentationFixtureCalls.push("subagent_imported");
      export function startSubagentScheduler() {
        globalThis.__eurekaInstrumentationFixtureCalls.push("subagent_started");
      }
    `);
    const startupId = "a".repeat(32);
    const compiler = webpack({
      mode: "development",
      target: runtime === "nodejs" ? "node" : "webworker",
      context: directory,
      entry: "./entry.mjs",
      devtool: false,
      output: { path: join(directory, "out"), filename: "entry.cjs", library: { type: "commonjs2" } },
      resolve: { alias: {
        "@/lib/http-dispatcher$": join(directory, "node-only.mjs"),
        "@/features/automation/runtime/automation-scheduler$": join(directory, "automation.mjs"),
        "@/features/subagents/server/subagent-schedule-runtime$": join(directory, "subagent.mjs"),
      } },
      plugins: [new webpack.DefinePlugin({
        "process.env.NEXT_RUNTIME": JSON.stringify(runtime),
        "process.env.NEXT_PHASE": "undefined",
        "process.env.EUREKA_REMOTE_ACCESS_ADMIN": "undefined",
        "process.env.EUREKA_DESKTOP_STARTUP_ID": mode === "desktop" ? JSON.stringify(startupId) : "undefined",
      })],
    });
    const stats = await new Promise((resolveStats, reject) => {
      compiler.run((error, result) => {
        compiler.close(closeError => {
          if (error || closeError) reject(error || closeError);
          else resolveStats(result);
        });
      });
    });
    assert.equal(stats.hasErrors(), false, stats.toString({ all: false, errors: true }));
    const nodeOnlyIncluded = [...stats.compilation.modules].some(module => module.resource === join(directory, "node-only.mjs"));
    assert.equal(nodeOnlyIncluded, runtime === "nodejs");
    const calls = globalThis.__eurekaInstrumentationFixtureCalls = [];
    const { register } = require(join(directory, "out", "entry.cjs"));
    const expected = ["dispatcher_ready", "automation_imported", "automation_started", "subagent_imported", "subagent_started"];
    if (mode === "desktop") {
      const stdin = new PassThrough();
      t.mock.getter(process, "stdin", () => stdin);
      const events = [];
      const schedulersReady = new Promise(resolve => {
        t.mock.method(console, "info", line => {
          events.push(line);
          if (line.includes(" schedulers_ready ")) resolve();
        });
      });
      await register();
      assert.deepEqual(calls, ["dispatcher_ready"]);
      assert.match(events.at(-1), / instrumentation_ready duration_ms=\d+$/);
      stdin.end();
      await schedulersReady;
      assert.deepEqual(calls, expected);
      assert.ok(events.every(line => line.includes(` startup=${startupId} node_pid=${process.pid} elapsed_ms=`)));
      assert.deepEqual(events.slice(-6).map(line => line.split(" ")[4]), [
        "scheduler_gate_released", "automation_scheduler_started", "automation_scheduler_ready",
        "subagent_scheduler_started", "subagent_scheduler_ready", "schedulers_ready",
      ]);
    } else {
      await register();
      assert.deepEqual(calls, runtime === "nodejs" ? expected : []);
    }
  });
}
