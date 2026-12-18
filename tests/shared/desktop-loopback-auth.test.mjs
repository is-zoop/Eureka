import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  tsconfigPaths: true,
  alias: { "server-only": resolve("node_modules/next/dist/compiled/server-only/empty.js") },
});
const { getAuthConfig } = await jiti.import("../../lib/auth/config.ts");
const { hazeOidcProvider } = await jiti.import("../../lib/auth/haze-oidc.ts");
const { isRemoteDesktopRequest } = await jiti.import("../../features/remote-access/server/request.ts");

test("bundled authorization and code exchange use the same selected loopback port", async (t) => {
  const baseline = "http://127.0.0.1:8080/api/marketplace-auth/callback/haze";
  const selected = baseline.replace(":8080/", ":18080/");
  const adminToken = "a".repeat(64);
  const env = {
    EUREKA_AUTH_PROVIDER: "haze-oidc",
    EUREKA_AUTH_HAZE_ISSUER: "https://haze.example",
    EUREKA_AUTH_CLIENT_ID: "fixture-desktop",
    EUREKA_AUTH_SESSION_SECRET: "fixture-secret-with-at-least-32-characters",
    EUREKA_AUTH_REDIRECT_URI: baseline,
    EUREKA_DESKTOP_PORT: "18080",
    EUREKA_REMOTE_ACCESS_ADMIN: adminToken,
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    process.env[key] = value;
  }

  const authorization = new URL(hazeOidcProvider.authorizationUrl({ state: "fixture", codeChallenge: "pkce-challenge" }));
  assert.equal(authorization.searchParams.get("redirect_uri"), selected);
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ access_token: "access-fixture", refresh_token: "refresh-fixture", expires_in: 300 }));
  await hazeOidcProvider.exchangeCode({ code: "code-fixture", verifier: "verifier-fixture" });
  const [, options] = fetch.mock.calls[0].arguments;
  assert.equal(options.body.get("redirect_uri"), selected);
  assert.equal(options.body.get("code_verifier"), "verifier-fixture");

  const remoteRequest = (host) => new Request(`http://${host}/api/remote-access/desktop`, {
    method: "POST", headers: { host, "x-eureka-remote-admin": adminToken },
  });
  assert.equal(isRemoteDesktopRequest(remoteRequest("127.0.0.1:18080")), true);
  assert.equal(isRemoteDesktopRequest(remoteRequest("127.0.0.1:8080")), false);
  process.env.EUREKA_DESKTOP_PORT = "65536";
  assert.equal(getAuthConfig(), null);
  process.env.EUREKA_DESKTOP_PORT = "18080";
  process.env.EUREKA_AUTH_REDIRECT_URI = baseline.replace("127.0.0.1", "other.example");
  assert.equal(getAuthConfig(), null);
  process.env.EUREKA_AUTH_REDIRECT_URI = baseline;
  delete process.env.EUREKA_DESKTOP_PORT;
  assert.equal(getAuthConfig().redirectUri, baseline);
});
