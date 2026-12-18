import { browserPreferenceStorage } from "../../settings/client/browser-preference-storage";
export type RecentPage = { url: string; title: string };
export type RecentFile = { path: string; label: string };
type Recents = { pages: RecentPage[]; files: RecentFile[] };

export const RIGHT_PANEL_FILE_LIMIT = 5;
const RECENT_PAGE_LIMIT = 5;
const EMPTY: Recents = { pages: [], files: [] };

export function webAddress(input: string): URL | null {
  const value = input.trim();
  if (!value || value.length > 16_384 || /\s/.test(value)) return null;
  const explicit = /^https?:\/\//i.test(value);
  if (!explicit && !/^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|[\w-]+(?:\.[\w-]+)*\.(?:com|cn|org|net|io|dev|app|ai|edu|gov|co|info|biz|me|site|cloud|local))(?=[:/?#]|$)/i.test(value)) return null;
  try {
    const url = new URL(explicit ? value : `https://${value}`);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

export function recentPage(url: string, title?: string): RecentPage | null {
  if (!/^https?:\/\//i.test(url)) return null;
  const address = webAddress(url);
  if (!address) return null;
  address.search = "";
  address.hash = "";
  return { url: address.href, title: title?.trim().slice(0, 160) || address.hostname };
}

export function recentBrowserPage(page?: { url: string; title: string; loading: boolean }): RecentPage | null {
  return page && !page.loading ? recentPage(page.url, page.title) : null;
}

export function recentsKey(cwd: string | null, identity: string | null): string | null {
  if (!identity) return null;
  const path = cwd && /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd) ? cwd.replace(/\\/g, "/").toLowerCase() : cwd;
  return `eureka:right-panel-recents:${JSON.stringify([identity, path])}`;
}

export function readRightPanelRecents(key: string | null): Recents {
  if (!key) return EMPTY;
  try {
    const value = JSON.parse(browserPreferenceStorage.getItem(key) ?? "null");
    const pages = Array.isArray(value?.pages) ? value.pages.slice(0, RECENT_PAGE_LIMIT).flatMap((item: Partial<RecentPage> | null) => {
      if (typeof item?.url !== "string" || typeof item.title !== "string") return [];
      return recentPage(item.url, item.title) ?? [];
    }) : [];
    const files = Array.isArray(value?.files) ? value.files.slice(0, RIGHT_PANEL_FILE_LIMIT).filter((item: Partial<RecentFile> | null) =>
      typeof item?.path === "string" && typeof item.label === "string") : [];
    return { pages, files };
  } catch {
    return EMPTY;
  }
}

function updateRecents(key: string | null, update: (recents: Recents) => Recents) {
  if (!key) return;
  try { browserPreferenceStorage.setItem(key, JSON.stringify(update(readRightPanelRecents(key)))); } catch { /* Storage may be unavailable. */ }
}

export function rememberPage(key: string | null, page: RecentPage) {
  updateRecents(key, (recents) => ({ ...recents, pages: [page, ...recents.pages.filter((item) => item.url !== page.url)].slice(0, RECENT_PAGE_LIMIT) }));
}

export function rememberFile(key: string | null, file: RecentFile) {
  updateRecents(key, (recents) => ({ ...recents, files: [file, ...recents.files.filter((item) => item.path !== file.path)].slice(0, RIGHT_PANEL_FILE_LIMIT) }));
}
