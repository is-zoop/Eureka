import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
import test from "node:test";
import { selectLoopbackPort } from "./loopback-port.mjs";

async function occupyPort(t) {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

test("a busy preferred port falls back to the next available candidate", async t => {
  const occupied = await occupyPort(t);
  const fallback = await selectLoopbackPort();
  assert.equal(await selectLoopbackPort([fallback, occupied]), fallback);
  assert.equal(await selectLoopbackPort([occupied, fallback]), fallback);
});

test("the operating system supplies an available port when both candidates are busy", async t => {
  const occupied = [await occupyPort(t), await occupyPort(t)];
  const port = await selectLoopbackPort(occupied);
  assert.ok(port > 0);
  assert.ok(!occupied.includes(port));
});
