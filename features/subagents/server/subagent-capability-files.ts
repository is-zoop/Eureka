import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { isPathWithinRoots } from "@/lib/path-security";

export function capabilityDigest(...values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + canonicalJson(item)).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

/** Reject linked or special entries while staying within an already resolved root. */
export function capabilityFile(root: string, relative: string, limit = 1024 * 1024) {
  const parts = relative.split("/");
  if (isAbsolute(relative) || !parts.length || parts.some(part => !part || part === "." || part === ".." || /[\\:]/.test(part))) {
    throw new Error("Invalid capability file");
  }
  let path = root;
  for (const part of parts) {
    path = resolve(path, part);
    if (lstatSync(path).isSymbolicLink()) throw new Error("Linked capability file");
  }
  if (!path.startsWith(root + sep) || !isPathWithinRoots(realpathSync(path), new Set([root])) || !lstatSync(path).isFile()) {
    throw new Error("Invalid capability file");
  }
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(handle);
    if (!stat.isFile() || stat.size > limit) throw new Error("Capability file is too large");
    const bytes = Buffer.alloc(Math.min(stat.size, limit) + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(handle, bytes, size, bytes.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > stat.size || !isPathWithinRoots(realpathSync(path), new Set([root]))) throw new Error("Capability file changed");
    const data = bytes.subarray(0, size);
    return { path, data, digest: createHash("sha256").update(data).digest("hex") };
  } finally {
    closeSync(handle);
  }
}
