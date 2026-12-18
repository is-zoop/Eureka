export interface CompactUrlParts {
  host: string;
  pathSummary: string;
}

const HTTP_URL_RE = /^https?:\/\//i;
const MAX_PATH_SUMMARY_LENGTH = 26;

function safeDecode(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function stripTrailingSlash(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

/**
 * Determine whether a Markdown link is a bare / auto-linked HTTP(S) URL
 * (as opposed to a named Markdown link like `[Docs](https://...)`).
 */
export function isBareHttpUrlLink(href: string | undefined, childrenText: string | null): boolean {
  if (!href || !HTTP_URL_RE.test(href) || !childrenText) return false;
  const trimmed = childrenText.trim();
  if (!trimmed) return false;

  if (stripTrailingSlash(trimmed) === stripTrailingSlash(href)) return true;
  if (stripTrailingSlash(safeDecode(trimmed)) === stripTrailingSlash(safeDecode(href))) return true;

  const candidate = HTTP_URL_RE.test(trimmed)
    ? trimmed
    : /^www\./i.test(trimmed)
      ? `https://${trimmed}`
      : null;
  if (!candidate) return false;

  try {
    const a = new URL(href);
    const b = new URL(candidate);
    return (
      a.origin.toLowerCase() === b.origin.toLowerCase()
      && stripTrailingSlash(safeDecode(a.pathname)) === stripTrailingSlash(safeDecode(b.pathname))
      && a.search === b.search
    );
  } catch {
    return false;
  }
}

/**
 * Format an HTTP(S) URL into a concise, readable host + path summary for an
 * inline link pill, hiding protocol boilerplate and noisy query strings.
 */
export function formatCompactUrl(href: string): CompactUrlParts | null {
  if (!HTTP_URL_RE.test(href)) return null;
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const host = parsed.host.replace(/^www\./i, "");
  const cleanPath = stripTrailingSlash(safeDecode(parsed.pathname));
  const hasQuery = parsed.search.length > 1;
  const cleanHash = parsed.hash.length > 1 ? safeDecode(parsed.hash) : "";

  if (!cleanPath || cleanPath === "/") {
    if (hasQuery) return { host, pathSummary: "/?…" };
    if (cleanHash) {
      return {
        host,
        pathSummary: cleanHash.length <= 18 ? cleanHash : `${cleanHash.slice(0, 17)}…`,
      };
    }
    return { host, pathSummary: "" };
  }

  let pathSummary: string;
  if (cleanPath.length <= MAX_PATH_SUMMARY_LENGTH) {
    pathSummary = cleanPath;
  } else {
    const segments = cleanPath.split("/").filter(Boolean);
    if (segments.length >= 3) {
      const first = segments[0];
      const last = segments[segments.length - 1];
      const compact = `/${first}/…/${last}`;
      pathSummary = compact.length <= MAX_PATH_SUMMARY_LENGTH + 4
        ? compact
        : `/${first}/…/${last.slice(0, 12)}…`;
    } else {
      pathSummary = `${cleanPath.slice(0, MAX_PATH_SUMMARY_LENGTH - 1)}…`;
    }
  }

  if (hasQuery && !pathSummary.endsWith("…")) {
    pathSummary = `${pathSummary}?…`;
  }

  return { host, pathSummary };
}
