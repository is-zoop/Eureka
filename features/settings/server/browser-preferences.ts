import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { AUTH_SESSION_COOKIE } from "@/lib/auth/config";
import { GUEST_SESSION_COOKIE, isGuestSessionValue } from "@/lib/auth/guest";
import { readAuthSessionValue } from "@/lib/auth/session-value";
import { desktopLoopbackOrigin } from "@/lib/desktop-loopback";
import { BROWSER_PREFERENCE_PENDING, browserPreferenceEntries, type BrowserPreferences } from "../shared/browser-preference-keys";

type CookieReader = { get(name: string): { value: string } | undefined };
const MAX_STORE_BYTES = 2 * 1024 * 1024;

export function localPreferenceOrigin(headers: Pick<Headers, "get" | "has">): string | null {
  const base = desktopLoopbackOrigin();
  if (!base || headers.has("tailscale-user-login")) return null;
  const url = new URL(base);
  const host = headers.get("host");
  if (host === url.host) return url.origin;
  if (host === (url.port ? `localhost:${url.port}` : "localhost")) return `http://${host}`;
  return null;
}

export function canReadBrowserPreferences(cookies: CookieReader): boolean {
  return isGuestSessionValue(cookies.get(GUEST_SESSION_COOKIE)?.value)
    || Boolean(readAuthSessionValue(cookies.get(AUTH_SESSION_COOKIE)?.value));
}

export function browserPreferenceId(value?: string): string | null {
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

function preferencePath(id: string, agentDir: string): string {
  if (!browserPreferenceId(id)) throw new Error("Invalid browser preference identifier");
  return join(agentDir, "eureka-browser-preferences", `${id}.json`);
}

export async function readBrowserPreferences(id: string, agentDir = getAgentDir()): Promise<BrowserPreferences> {
  try {
    const bytes = await readFile(preferencePath(id, agentDir));
    if (bytes.length > MAX_STORE_BYTES) throw new Error("Browser preferences exceed the storage limit");
    return Object.fromEntries(browserPreferenceEntries(JSON.parse(bytes.toString("utf8"))));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function updateBrowserPreferences(id: string, seed: unknown, changes: unknown, agentDir = getAgentDir()): Promise<void> {
  const file = preferencePath(id, agentDir);
  await mkdir(join(agentDir, "eureka-browser-preferences"), { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(file, { realpath: false, retries: { retries: 6, minTimeout: 30, maxTimeout: 300 } });
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const preferences = await readBrowserPreferences(id, agentDir);
    for (const [key, value] of browserPreferenceEntries(seed)) {
      if (value !== null && !Object.hasOwn(preferences, key)) preferences[key] = value;
    }
    for (const [key, value] of browserPreferenceEntries(changes)) preferences[key] = value;
    const payload = JSON.stringify(preferences);
    if (Buffer.byteLength(payload) > MAX_STORE_BYTES) throw new Error("Browser preferences exceed the storage limit");
    await writeFile(temporary, payload, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    try { await rm(temporary, { force: true }); } finally { await release(); }
  }
}

export function browserPreferencesBootstrap(preferences: BrowserPreferences) {
  // Escape '<' so values from drafts and local paths cannot end the script tag.
  const payload = JSON.stringify(preferences).replace(/</g, "\\u003c");
  return `(() => {
    window.__EUREKA_BROWSER_PREFERENCES__ = ${payload};
    let pending;
    try { pending = JSON.parse(localStorage.getItem(${JSON.stringify(BROWSER_PREFERENCE_PENDING)}) || "{}"); } catch {}
    try {
      for (const [key, value] of Object.entries(window.__EUREKA_BROWSER_PREFERENCES__)) {
        if (Object.hasOwn(pending ?? {}, key)) continue;
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    } catch {}
  })();`;
}
