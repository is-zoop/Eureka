import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { crc32 } from "node:zlib";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { AutomationAppError } from "@/features/automation/runtime/automation-app-package";
import { isPathWithinRoots } from "@/lib/path-security";

const MAX_SKILL_FILES = 500;
const MAX_SKILL_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024;
const SKIPPED_NAMES = new Set([".git", "node_modules", "__pycache__", ".DS_Store", "Thumbs.db"]);
const RESERVED_WIN_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export interface LocalSkillBundle {
  realFilePath: string;
  archive: Buffer;
  digest: string;
  files: Map<string, Buffer>;
  skillName: string;
  description: string;
  quickStart: string;
  readme: string;
  changelog: string;
}

function validateZipEntryPath(relPath: string): string {
  const normalized = relPath.split(sep).join("/").replace(/^\.\//, "").replace(/\/$/, "");
  if (!normalized || normalized.includes("\\")) {
    throw new AutomationAppError(`技能包路径不合法：${relPath}`);
  }
  const parts = normalized.split("/");
  for (const part of parts) {
    if (
      !part
      || part === "."
      || part === ".."
      || /[\x00-\x1f<>:"|?*]/.test(part)
      || /[. ]$/.test(part)
      || RESERVED_WIN_NAME.test(part)
    ) {
      throw new AutomationAppError(`技能包包含不安全的文件名：${normalized}`);
    }
  }
  return normalized;
}

export function buildDeterministicZip(entries: [string, Buffer][]): Buffer {
  const sorted = [...entries].sort(([a], [b]) => a.localeCompare(b));
  const chunks: Buffer[] = [];
  const indices: Buffer[] = [];
  let offset = 0;

  for (const [entryPath, data] of sorted) {
    const name = Buffer.from(entryPath, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    const index = Buffer.alloc(46);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);

    index.writeUInt32LE(0x02014b50, 0);
    index.writeUInt16LE(0x0314, 4);
    index.writeUInt16LE(20, 6);
    index.writeUInt16LE(0x0800, 8);
    index.writeUInt16LE(0, 10);
    index.writeUInt32LE(crc, 16);
    index.writeUInt32LE(data.length, 20);
    index.writeUInt32LE(data.length, 24);
    index.writeUInt16LE(name.length, 28);
    index.writeUInt32LE((0x81a4 * 65536) >>> 0, 38);
    index.writeUInt32LE(offset, 42);

    chunks.push(local, name, data);
    indices.push(index, name);
    offset += local.length + name.length + data.length;
  }

  const directory = Buffer.concat(indices);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}

function readUtf8Checked(bytes: Buffer, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AutomationAppError(`${label} 必须是有效的 UTF-8 文本文件`);
  }
}

export function bundleLocalSkill(skillFilePath: string, fallbackName: string): LocalSkillBundle {
  let fileStat;
  try {
    fileStat = lstatSync(skillFilePath);
  } catch {
    throw new AutomationAppError("找不到本地技能文件", 404);
  }
  if (!fileStat.isFile()) throw new AutomationAppError("技能路径不是常规文件", 400);

  const realFilePath = realpathSync(skillFilePath);
  const fileName = basename(realFilePath);
  const isDirectorySkill = fileName.toLowerCase() === "skill.md";
  const files = new Map<string, Buffer>();
  const seenLower = new Set<string>();
  let totalBytes = 0;

  const addFile = (zipPath: string, bytes: Buffer) => {
    if (files.size >= MAX_SKILL_FILES) {
      throw new AutomationAppError(`技能目录文件数超过上限（最多 ${MAX_SKILL_FILES} 个）`);
    }
    if (bytes.length > MAX_SINGLE_FILE_BYTES) {
      throw new AutomationAppError(`文件 ${zipPath} 超过单文件大小限制`);
    }
    totalBytes += bytes.length;
    if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
      throw new AutomationAppError("技能包总大小超过限制");
    }
    const lower = zipPath.toLowerCase();
    if (seenLower.has(lower)) {
      throw new AutomationAppError(`技能包存在重名文件（不区分大小写）：${zipPath}`);
    }
    seenLower.add(lower);
    files.set(zipPath, bytes);
  };

  if (!isDirectorySkill) {
    const raw = readFileSync(realFilePath);
    addFile("SKILL.md", raw);
  } else {
    const rootDir = realpathSync(dirname(realFilePath));
    const rootSet = new Set([rootDir]);
    const walk = (dir: string) => {
      const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (SKIPPED_NAMES.has(entry.name) || entry.name === ".env" || entry.name.startsWith(".env.")) continue;
        const full = join(dir, entry.name);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) continue;
        const resolved = realpathSync(full);
        if (!isPathWithinRoots(resolved, rootSet)) continue;
        if (st.isDirectory()) {
          walk(resolved);
          continue;
        }
        if (!st.isFile()) continue;
        const rel = relative(rootDir, resolved);
        const zipPath = validateZipEntryPath(rel);
        const canonicalPath = zipPath.toLowerCase() === "skill.md" ? "SKILL.md" : zipPath;
        addFile(canonicalPath, readFileSync(resolved));
      }
    };
    walk(rootDir);
  }

  const skillBytes = files.get("SKILL.md");
  if (!skillBytes) throw new AutomationAppError("技能包根目录缺少 SKILL.md");
  const skillSource = readUtf8Checked(skillBytes, "SKILL.md");
  const parsed = parseFrontmatter(skillSource);
  const fm = parsed.frontmatter as Record<string, unknown>;
  const skillName = typeof fm.name === "string" && fm.name.trim() ? fm.name.trim() : fallbackName;
  const description = typeof fm.description === "string" && fm.description.trim() ? fm.description.trim() : "";

  const optionalText = (candidates: string[]) => {
    for (const candidate of candidates) {
      for (const [key, bytes] of files) {
        if (key.toLowerCase() === candidate.toLowerCase()) {
          try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
          catch { return ""; }
        }
      }
    }
    return "";
  };

  const quickStart = optionalText(["quick_start.md"]);
  const readme = optionalText(["README.md"]) || parsed.body.trim() || skillSource;
  const changelog = optionalText(["CHANGELOG.md"]);

  // Ensure no file/directory path conflict before writing ZIP
  const allLower = new Set([...files.keys()].map(name => name.toLowerCase()));
  for (const name of allLower) {
    const parts = name.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      if (allLower.has(parts.slice(0, index).join("/"))) {
        throw new AutomationAppError(`技能包路径冲突：${name}`);
      }
    }
  }

  const archive = buildDeterministicZip([...files.entries()]);
  const digest = createHash("sha256").update(archive).digest("hex");

  return {
    realFilePath,
    archive,
    digest,
    files,
    skillName,
    description,
    quickStart,
    readme,
    changelog,
  };
}
