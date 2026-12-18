import {
  BROWSER_PREFERENCE_BATCH_SIZE, BROWSER_PREFERENCE_ENDPOINT, BROWSER_PREFERENCE_MAX_REQUEST, BROWSER_PREFERENCE_PENDING,
  browserPreferenceEntries, isBrowserPreference, type BrowserPreferences,
} from "../shared/browser-preference-keys";

declare global {
  interface Window {
    __EUREKA_BROWSER_PREFERENCES__?: BrowserPreferences;
  }
}

type PreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Change = { value: string | null };
const changes = new Map<string, Change>();
const seeds = new Map<string, Change>();
let started = false;
let sending = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function persistChanges(): void {
  try {
    if (changes.size) window.localStorage.setItem(BROWSER_PREFERENCE_PENDING, JSON.stringify(Object.fromEntries(
      Array.from(changes, ([key, change]) => [key, change.value]),
    )));
    else window.localStorage.removeItem(BROWSER_PREFERENCE_PENDING);
  } catch { /* Pending values remain in memory if storage is unavailable. */ }
}

function schedule(delay = 0) {
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(() => { timer = undefined; void flush(); }, delay);
}

async function flush(): Promise<void> {
  if (sending || (!changes.size && !seeds.size)) return;
  const sendingChanges = new Map<string, Change>();
  const sendingSeeds = new Map<string, Change>();
  // Keep the normal batch small enough to finish while navigating away.
  let bytes = 32;
  let full = false;
  const encoder = new TextEncoder();
  for (const [source, target] of [[changes, sendingChanges], [seeds, sendingSeeds]] as const) {
    for (const [key, item] of source) {
      const size = encoder.encode(JSON.stringify([key, item.value])).byteLength + 2;
      if (size > BROWSER_PREFERENCE_MAX_REQUEST - 32) continue;
      if (bytes > 32 && bytes + size > BROWSER_PREFERENCE_BATCH_SIZE) { full = true; break; }
      target.set(key, item);
      bytes += size;
    }
    if (full) break;
  }
  if (!sendingChanges.size && !sendingSeeds.size) return;
  const payload = (items: Map<string, Change>) => Object.fromEntries(Array.from(items, ([key, item]) => [key, item.value]));
  const body = JSON.stringify({ changes: payload(sendingChanges), seed: payload(sendingSeeds) });
  sending = true;
  let retry = false;
  try {
    const response = await fetch(BROWSER_PREFERENCE_ENDPOINT, {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
      keepalive: bytes <= BROWSER_PREFERENCE_BATCH_SIZE,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) { retry = response.status >= 500; return; }
    for (const [source, sent] of [[changes, sendingChanges], [seeds, sendingSeeds]] as const) {
      for (const [key, item] of sent) if (source.get(key) === item) source.delete(key);
    }
    persistChanges();
  } catch { retry = true; }
  finally {
    sending = false;
    if (retry) schedule(5000);
  }
  if (changes.size || seeds.size) schedule();
}

export function startBrowserPreferenceSync(): void {
  const saved = window.__EUREKA_BROWSER_PREFERENCES__;
  if (started || saved === undefined) return;
  started = true;
  try {
    for (const [key, value] of browserPreferenceEntries(JSON.parse(window.localStorage.getItem(BROWSER_PREFERENCE_PENDING) ?? "{}"))) {
      changes.set(key, { value });
    }
  } catch { /* An invalid or unavailable pending queue does not block migration. */ }
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = window[name];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key || !isBrowserPreference(key) || Object.hasOwn(saved, key) || changes.has(key) || seeds.has(key)) continue;
        const value = storage.getItem(key);
        if (value !== null) seeds.set(key, { value });
      }
    } catch { /* The other storage area can still be available. */ }
  }
  window.addEventListener("online", () => schedule());
  window.addEventListener("focus", () => schedule());
  window.addEventListener("pagehide", () => { void flush(); });
  schedule();
}

function queue(key: string, value: string | null): void {
  if (typeof window === "undefined" || window.__EUREKA_BROWSER_PREFERENCES__ === undefined || !isBrowserPreference(key)) return;
  startBrowserPreferenceSync();
  seeds.delete(key);
  changes.set(key, { value });
  persistChanges();
  schedule();
}

function localPreferenceStorage(): Storage {
  return typeof window === "undefined" ? globalThis.localStorage : window.localStorage;
}

export const browserPreferenceStorage: PreferenceStorage = {
  getItem(key) { return localPreferenceStorage().getItem(key); },
  setItem(key, value) {
    localPreferenceStorage().setItem(key, value);
    queue(key, value);
  },
  removeItem(key) {
    localPreferenceStorage().removeItem(key);
    queue(key, null);
  },
};
