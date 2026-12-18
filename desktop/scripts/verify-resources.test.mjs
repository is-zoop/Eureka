import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { copyStandaloneServerAssets } from "./standalone-resources.mjs";
import { verifyStandaloneResources } from "./verify-resources.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "eureka-startup-test-"));
  return { root, write(name, content) { const path = join(root, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }, cleanup() { assert.equal(dirname(root), resolve(tmpdir())); assert.ok(root.startsWith(join(tmpdir(), "eureka-startup-test-"))); rmSync(root, { recursive: true, force: true }); } };
}

const guard = `if (req.headers.cookie !== "eureka_desktop_access=" + process.env.EUREKA_DESKTOP_ACCESS_TOKEN) {
  res.writeHead(403).end(); return;
}`;

test("packaging retains server chunks omitted from the standalone trace and rejects mixed builds", () => {
  const f = fixture();
  try {
    f.write("build/BUILD_ID", "same-build"); f.write("app/.next/BUILD_ID", "same-build");
    f.write("build/server/chunks/5573.js", "transitive startup dependency");
    f.write("build/server/instrumentation.js", "instrumentation entry");
    copyStandaloneServerAssets(join(f.root, "build"), join(f.root, "app"));
    assert.equal(readFileSync(join(f.root, "app/.next/server/chunks/5573.js"), "utf8"), "transitive startup dependency");
    f.write("build/BUILD_ID", "different-build");
    assert.throws(() => copyStandaloneServerAssets(join(f.root, "build"), join(f.root, "app")), /different Next build/);
  } finally { f.cleanup(); }
});

test("resource check accepts the bundled startup identity, login page and homepage redirect", async () => {
  const f = fixture();
  try {
    f.write("server.js", `let checkedRoot = false;
    if (process.env.EUREKA_DESKTOP_PORT !== process.env.PORT) throw new Error("Inconsistent desktop port");
    process.stdin.once("end", () => console.log(checkedRoot ? "fixture schedulers_ready duration_ms=1" : "fixture schedulers_failed duration_ms=1"));
    process.stdin.resume();
    require("node:http").createServer((req, res) => {
      if (req.url === "/api/desktop-startup") {
        res.writeHead(204, { "X-Eureka-Startup-Id": process.env.EUREKA_DESKTOP_STARTUP_ID });
      } else {
        ${guard}
        if (req.url !== "/login") {
          checkedRoot = true;
          res.writeHead(307, { location: "/login" });
        }
      }
      res.end();
    }).listen(Number(process.env.PORT), "127.0.0.1");`);
    await verifyStandaloneResources(f.root, process.execPath, 5000);
  } finally { f.cleanup(); }
});

test("resource check rejects a deferred scheduler failure after the pages work", async () => {
  const f = fixture();
  try {
    f.write("server.js", `process.stdin.once("end", () => console.log("fixture schedulers_failed duration_ms=1"));
    process.stdin.resume();
    require("node:http").createServer((req, res) => {
      if (req.url === "/api/desktop-startup") res.writeHead(204, { "X-Eureka-Startup-Id": process.env.EUREKA_DESKTOP_STARTUP_ID });
      else { ${guard} }
      res.end();
    }).listen(Number(process.env.PORT), "127.0.0.1");`);
    await assert.rejects(verifyStandaloneResources(f.root, process.execPath, 5000), /schedulers failed to start/);
  } finally { f.cleanup(); }
});

test("resource check rejects a healthy login page with a mismatched startup identity", async () => {
  const f = fixture();
  try {
    f.write("server.js", `require("node:http").createServer((req, res) => {
      if (req.url === "/api/desktop-startup") res.writeHead(204, { "X-Eureka-Startup-Id": "0".repeat(32) });
      res.end();
    }).listen(Number(process.env.PORT), "127.0.0.1");`);
    await assert.rejects(verifyStandaloneResources(f.root, process.execPath, 5000), /expected startup identity/);
  } finally { f.cleanup(); }
});

test("resource check fails packaging for an HTTP 500 even when the server is listening", async () => {
  const f = fixture();
  try {
    f.write("server.js", `require("node:http").createServer((req,res)=>{
      if (req.url === "/api/desktop-startup") { res.writeHead(204, { "X-Eureka-Startup-Id": process.env.EUREKA_DESKTOP_STARTUP_ID }).end(); return; }
      ${guard}
      res.writeHead(500).end("Internal Server Error");
    }).listen(Number(process.env.PORT),"127.0.0.1");`);
    await assert.rejects(verifyStandaloneResources(f.root, process.execPath, 5000), /login page returned HTTP 500/);
  } finally { f.cleanup(); }
});
