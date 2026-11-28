import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const configUrl = new URL("../../next.config.ts", import.meta.url);
const source = await readFile(configUrl, "utf8");

test("resolves config paths without CommonJS globals", async () => {
  assert.doesNotMatch(source, /\b__dirname\b/);
  assert.match(source, /dirname\(fileURLToPath\(import\.meta\.url\)\)/);

  const config = await import(`${configUrl.href}?esm-test`);
  assert.equal(typeof config.default.env.NEXT_PUBLIC_APP_VERSION, "string");
});

test("retains routes longer between dev requests while keeping production defaults", async () => {
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "development";
    const dev = (await import(`${configUrl.href}?retention-dev`)).default;
    assert.deepEqual(dev.onDemandEntries, { maxInactiveAge: 5 * 60 * 1000 });

    process.env.NODE_ENV = "production";
    const production = (await import(`${configUrl.href}?retention-production`)).default;
    assert.equal(production.onDemandEntries, undefined);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});
