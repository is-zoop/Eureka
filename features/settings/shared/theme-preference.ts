export type ThemePreference = "light" | "dark" | "auto";

const STORAGE_KEY = "pi-theme";
const COOKIE_NAME = "eureka-theme";
const COOKIE_OPTIONS = "; Path=/; Max-Age=31536000; SameSite=Strict";
const COOKIE_PATTERN = /(?:^|;\s*)eureka-theme=(light|dark|auto)(?=;|$)/;
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"];

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "dark" || value === "auto";
}

export function getLoopbackThemePreference(): ThemePreference | null {
  if (!LOOPBACK_HOSTS.includes(window.location.hostname)) return null;
  try {
    const value = document.cookie.match(COOKIE_PATTERN)?.[1];
    return isThemePreference(value) ? value : null;
  } catch {
    return null;
  }
}

export function getPageThemePreference(): ThemePreference {
  const value = document.documentElement.dataset.eurekaTheme;
  if (isThemePreference(value)) return value;
  const shared = getLoopbackThemePreference();
  if (shared) return shared;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isThemePreference(stored)) return stored;
  } catch {
    // A page without storage can still follow the system theme.
  }
  return "auto";
}

export function saveThemePreference(preference: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Cookies and the current page can still use the selection.
  }
  if (LOOPBACK_HOSTS.includes(window.location.hostname)) {
    try {
      document.cookie = COOKIE_NAME + "=" + preference + COOKIE_OPTIONS;
    } catch {
      // The current page still has the local preference when cookies are blocked.
    }
  }
}

// Set the preference read by the theme hook before the first paint.
export const THEME_BOOTSTRAP_SCRIPT = `(() => {
  const valid = value => value === "light" || value === "dark" || value === "auto";
  const loopback = ${JSON.stringify(LOOPBACK_HOSTS)}.includes(window.location.hostname);
  let shared;
  if (loopback) {
    try { shared = document.cookie.match(${COOKIE_PATTERN})?.[1]; } catch {}
  }
  const native = window.__EUREKA_DESKTOP_THEME__;
  let stored;
  try { stored = window.localStorage.getItem(${JSON.stringify(STORAGE_KEY)}); } catch {}
  const saved = shared ?? (valid(stored) ? stored : valid(native) ? native : null);
  if (loopback && !shared && saved) {
    try { document.cookie = ${JSON.stringify(COOKIE_NAME + "=")} + saved + ${JSON.stringify(COOKIE_OPTIONS)}; } catch {}
  }
  const preference = saved ?? "auto";
  const root = document.documentElement;
  root.dataset.eurekaTheme = preference;
  root.classList.toggle("dark", preference === "dark" ||
    (preference === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches));
})();`;
