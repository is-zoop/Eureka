export type BrowserPreferences = Record<string, string | null>;

export const BROWSER_PREFERENCE_COOKIE = "eureka_browser_preferences";
export const BROWSER_PREFERENCE_ENDPOINT = "/api/settings/browser-preferences";
export const BROWSER_PREFERENCE_PENDING = "eureka:pending-browser-preferences";
export const BROWSER_PREFERENCE_BATCH_SIZE = 48 * 1024;
export const BROWSER_PREFERENCE_MAX_REQUEST = 512 * 1024;

const keys = new Set([
  "pi-locale", "pi-font-size", "pi-sound-enabled", "eureka-clarification-enabled",
  "eureka-default-tool-preset", "pi-web:sidebar-panel", "pi-sidebar-width",
  "pi-right-panel-width", "pi-organization-extension-width", "pi-pinned-sessions",
  "pi-web:unread-session-ids", "pi-web:last-open-by-workspace", "pi-web:last-selected-project",
  "eureka-organization-extensions-view",
]);

const prefixes = [
  "eureka:right-panel-recents:", "eureka:browser:zoom:", "eureka-plugin-selection:",
  "eureka:git-message:", "eureka:app-form:", "eureka:app-function:",
  "eureka:automation-app-usage:", "eureka-package-read:",
];

export function isBrowserPreference(key: string): boolean {
  return key.length <= 2048 && (keys.has(key) || prefixes.some((prefix) => key.startsWith(prefix) && key.length > prefix.length));
}

export function browserPreferenceEntries(input: unknown): [string, string | null][] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  return Object.entries(input).filter((entry): entry is [string, string | null] =>
    isBrowserPreference(entry[0]) && (entry[1] === null || typeof entry[1] === "string"));
}
