import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse } from "node:path";
import { isPathWithinRoots } from "../../../lib/path-security";
import { samePath } from "../../../lib/paths";
import { getImageMime, IMAGE_PREVIEW_MAX_BYTES, TEXT_PREVIEW_MAX_BYTES } from "../../files/shared/file-types";
import { SUBAGENT_KNOWLEDGE_DIRECTORY } from "../../subagents/shared/subagent-knowledge";
import type { RemoteFileEntry } from "../shared/types";
import { RemoteAccessError } from "./store";

const privateNames = new Set([".git", ".pi", ".codex", ".ssh", ".aws", ".gnupg", ".netrc", ".npmrc", ".pypirc", ".git-credentials", "node_modules", SUBAGENT_KNOWLEDGE_DIRECTORY]);

function allowedName(name: string) {
  const lower = name.toLowerCase();
  return name.length > 0 && name !== "." && name !== ".." && !/[\\/:\x00-\x1f]/.test(name)
    && (process.platform !== "win32" || !/[. ]$/.test(name))
    && !privateNames.has(lower) && !/^\.env(?:$|\.)/.test(lower) && !/\.(?:pem|key|p12|pfx)$/.test(lower);
}

async function privateRuntimeRoots() {
  const agentDir = getAgentDir();
  // Raw session transcripts may contain private knowledge excerpts, including
  // when the user has configured the agent directory outside the usual .pi.
  const paths = [join(agentDir, SUBAGENT_KNOWLEDGE_DIRECTORY), join(agentDir, "sessions")];
  const resolved = await Promise.all(paths.map(path => realpath(path).catch(() => path)));
  return new Set([...paths, ...resolved]);
}

async function projectPath(root: string, relativePath: string) {
  if (relativePath.length > 4096) throw new RemoteAccessError(404, "file_missing");
  const parts = relativePath ? relativePath.split("/") : [];
  if (!parts.every(allowedName)) throw new RemoteAccessError(404, "file_missing");
  try {
    const realRoot = await realpath(root);
    const home = await realpath(homedir()).catch(() => homedir());
    if (samePath(realRoot, parse(realRoot).root) || samePath(realRoot, home)) throw new Error();
    const roots = new Set([realRoot]);
    let current = realRoot;
    for (const part of parts) {
      current = join(current, part);
      if ((await lstat(current)).isSymbolicLink()) throw new Error();
    }
    const resolved = await realpath(current);
    if (!isPathWithinRoots(resolved, roots) || !samePath(current, resolved)) throw new Error();
    if (isPathWithinRoots(resolved, await privateRuntimeRoots())) throw new Error();
    return resolved;
  } catch {
    throw new RemoteAccessError(404, "file_missing");
  }
}

export async function listProjectFiles(root: string, relativePath: string) {
  const target = await projectPath(root, relativePath);
  const entries: RemoteFileEntry[] = [];
  try {
    const hiddenRoots = await privateRuntimeRoots();
    const directory = await opendir(target);
    for await (const entry of directory) {
      if (!allowedName(entry.name) || (!entry.isDirectory() && !entry.isFile())) continue;
      if (isPathWithinRoots(join(target, entry.name), hiddenRoots)) continue;
      entries.push({ name: entry.name, directory: entry.isDirectory() });
    }
    if (!samePath(target, await projectPath(root, relativePath))) throw new Error();
  } catch {
    throw new RemoteAccessError(404, "file_missing");
  }
  return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export async function previewProjectFile(root: string, relativePath: string) {
  const target = await projectPath(root, relativePath);
  const image = getImageMime(target);
  const mime = image && image !== "image/svg+xml" ? image : /\.pdf$/i.test(target) ? "application/pdf" : null;
  const limit = mime ? IMAGE_PREVIEW_MAX_BYTES : TEXT_PREVIEW_MAX_BYTES;
  try {
    // Check the open handle as well as the current directory entry. A replaced
    // path or a special file must never be read through the preview endpoint.
    if (!(await lstat(target)).isFile()) throw new Error();
    const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      const selected = await projectPath(root, relativePath);
      const current = await lstat(selected);
      if (!info.isFile() || !current.isFile() || info.dev !== current.dev || info.ino !== current.ino) throw new Error();
      if (info.size > limit) throw new RemoteAccessError(413, "file_too_large");
      const bytes = new Uint8Array(info.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const chunk = await handle.read(bytes, length, bytes.length - length, length);
        if (!chunk.bytesRead) break;
        length += chunk.bytesRead;
      }
      if (length > info.size) throw new RemoteAccessError(409, "file_changed");
      const content = bytes.subarray(0, length);
      if (mime === "application/pdf" && String.fromCharCode(...content.subarray(0, 5)) !== "%PDF-") {
        throw new RemoteAccessError(415, "file_unsupported");
      }
      if (mime) return { mime, content };
      let text: string;
      try {
        if (content.includes(0)) throw new Error();
        text = new TextDecoder("utf-8", { fatal: true }).decode(content);
      } catch {
        throw new RemoteAccessError(415, "file_unsupported");
      }
      return { mime: null, text };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (RemoteAccessError.is(error)) throw error;
    throw new RemoteAccessError(404, "file_missing");
  }
}
