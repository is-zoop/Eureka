import { createHash, randomUUID } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/features/files/server/file-access";
import { skillOrigin } from "@/features/extensions/shared/installed-capabilities";
import { MAX_SKILL_CONTENT_BYTES, type LocalSkillContent } from "@/features/extensions/shared/local-skill-content";
import { samePath } from "@/lib/paths";
import { isApiRequestAllowed } from "@/lib/request-security";
import { loadSkillsWithInstallInfo } from "@/server/extensions/skills-service";

export const dynamic = "force-dynamic";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

function readDocument(file: string, directory: string, optional = false): string {
  let candidate: string;
  try {
    if (!lstatSync(file).isFile()) throw new Error("Invalid skill document");
    candidate = realpathSync(file);
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
  if (!samePath(dirname(candidate), directory)) throw new Error("Invalid skill document");
  const fd = openSync(candidate, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_SKILL_CONTENT_BYTES) throw new Error("Skill document exceeds the content limit");
    const buffer = Buffer.alloc(MAX_SKILL_CONTENT_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = readSync(fd, buffer, size, buffer.length - size, null);
      if (!read) break;
      size += read;
    }
    if (size > MAX_SKILL_CONTENT_BYTES) throw new Error("Skill document exceeds the content limit");
    return buffer.subarray(0, size).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

async function locate(request: Request) {
  if (!isApiRequestAllowed(request)) return reply({ error: "Access denied" }, 403);
  const params = new URL(request.url).searchParams;
  const cwd = params.get("cwd"), filePath = params.get("filePath");
  if (!cwd || !filePath) return reply({ error: "cwd and filePath are required" }, 400);
  const roots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(cwd, roots)) return reply({ error: "Access denied" }, 403);
  const skillRoots = new Set([...roots, join(getAgentDir(), "skills"), join(homedir(), ".agents", "skills")]);
  if (!isExistingFilePathAllowed(filePath, skillRoots)) return reply({ error: "Access denied" }, 403);
  const inventory = await loadSkillsWithInstallInfo(cwd);
  const skill = (inventory.installedSkills ?? inventory.skills).find(item => samePath(item.filePath, filePath) &&
    !item.managedPlugin && !item.organizationCapability && skillOrigin(item) === "local");
  if (!skill || !lstatSync(skill.filePath).isFile()) return reply({ error: "Local skill not found" }, 404);
  if (!isExistingFilePathAllowed(skill.filePath, skillRoots)) return reply({ error: "Access denied" }, 403);
  return realpathSync(skill.filePath);
}

function content(file: string): LocalSkillContent {
  const directory = dirname(file);
  const source = readDocument(file, directory);
  const body = parseFrontmatter(source).body;
  const companion = (name: string) => {
    try { return readDocument(join(directory, name), directory, true); }
    catch { return ""; }
  };
  return {
    source,
    revision: digest(source),
    documents: {
      quickStart: companion("quick_start.md"),
      readme: companion("README.md") || body,
    },
    changelog: companion("CHANGELOG.md"),
  };
}

export async function GET(request: Request) {
  try {
    const file = await locate(request);
    return typeof file === "string" ? reply(content(file)) : file;
  } catch {
    return reply({ error: "Unable to read the skill documents" }, 422);
  }
}

export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) return reply({ error: "Access denied" }, 403);
  const revision = request.headers.get("if-match");
  if (request.headers.get("content-type")?.split(";")[0] !== "text/plain" || !revision || !/^[a-f0-9]{64}$/.test(revision))
    return reply({ error: "Invalid skill content request" }, 400);
  try {
    const reader = request.body?.getReader();
    if (!reader) return reply({ error: "Invalid skill content" }, 400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_SKILL_CONTENT_BYTES) {
          await reader.cancel();
          return reply({ error: "Skill document exceeds the content limit" }, 413);
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    const { description } = parseFrontmatter(source).frontmatter;
    if (typeof description !== "string" || !description.trim()) return reply({ error: "The skill description is required" }, 422);
    const file = await locate(request);
    if (typeof file !== "string") return file;
    const directory = dirname(file), original = readDocument(file, directory);
    if (digest(original) !== revision) return reply({ error: "Skill file changed on disk" }, 409);
    const temporary = join(directory, `.skill-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, source, { flag: "wx", mode: lstatSync(file).mode });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
    return reply(content(file));
  } catch {
    return reply({ error: "Unable to save the skill file" }, 422);
  }
}
