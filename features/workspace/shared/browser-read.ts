export type BrowserReadReply = { ok: true; title: string; url: string; text: string; limitations: string[] } | { error: string };

export function parseBrowserRead(value: unknown): BrowserReadReply {
  const invalid = { error: "无法读取当前网页内容。" };
  if (!value || typeof value !== "object") return invalid;
  const page = value as Record<string, unknown>;
  if (typeof page.error === "string") return { error: page.error.slice(0, 240) };
  if (typeof page.text !== "string" || page.text.length > 36000 ||
      typeof page.title !== "string" || page.title.length > 200 ||
      typeof page.url !== "string" || page.url.length > 16384 ||
      !Array.isArray(page.limitations) || page.limitations.length > 16 ||
      !page.limitations.every(item => typeof item === "string" && item.length <= 80)) return invalid;
  let url: URL;
  try { url = new URL(page.url); } catch { return invalid; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return invalid;
  return { ok: true, title: page.title, url: url.origin + url.pathname, text: page.text, limitations: page.limitations };
}
