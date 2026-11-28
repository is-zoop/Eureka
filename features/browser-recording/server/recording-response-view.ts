const INLINE_RESPONSE_BYTES = 16 * 1024;

function responseSize(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value) ?? "");
}

function describe(value: unknown) {
  if (Array.isArray(value)) return { kind: "array", count: value.length };
  if (value !== null && typeof value === "object") return { kind: "object", count: Object.keys(value).length };
  if (typeof value === "string") return { kind: "text", length: value.length };
  return { kind: value === null ? "null" : typeof value };
}

export function viewRecordedResponse(body: unknown, responsePath: (string | number)[] = [], offset = 0) {
  let value = body;
  for (const key of responsePath) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) {
      return { responsePath, readNotice: "这份响应中没有此字段。" };
    }
    value = (value as Record<string, unknown>)[key];
  }
  if (value === "[已省略]" || value === "[已截断]") {
    return { responsePath, body: value, readNotice: "这份记录只保存了省略标记。可以用新版回放原查询重新采集。" };
  }
  if (offset === 0 && responseSize(value) <= INLINE_RESPONSE_BYTES) return { responsePath, body: value };
  if (typeof value === "string") {
    const end = Math.min(offset + 3000, value.length);
    return { responsePath, bodyText: value.slice(offset, end), length: value.length,
      ...(end < value.length ? { nextOffset: end } : {}) };
  }
  if (Array.isArray(value)) {
    const page = value.slice(offset, offset + 8);
    return { responsePath, count: value.length, items: page.map((item, index) => ({
      index: offset + index,
      ...(responseSize(item) <= 1600 ? { value: item } : describe(item)),
    })), ...(offset + page.length < value.length ? { nextOffset: offset + page.length } : {}) };
  }
  if (value !== null && typeof value === "object") {
    const fields = Object.entries(value);
    const page = fields.slice(offset, offset + 16);
    return { responsePath, fields: page.map(([key, item]) => ({ key: key.slice(0, 160), ...describe(item) })),
      ...(offset + page.length < fields.length ? { nextOffset: offset + page.length } : {}) };
  }
  return { responsePath, body: value };
}
