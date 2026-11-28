import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrustStatus } from "../../../lib/project-trust";
import { localAutomationPath } from "../../automation/runtime/automation-local-context";
import type { ArchivePath } from "../shared/recording-archive";
import type { ArchiveRecipe } from "./recording-archive-replay";
import type { ArchivePageRecipe } from "./recording-archive-page";

const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

async function locations(cwd: string, name: string) {
  if (name.length > 80 || !skillName.test(name)) throw new Error("Skill 标识请使用小写字母、数字和连字符。");
  const root = await realpath(cwd);
  const agentDir = getAgentDir();
  if (!getProjectTrustStatus(root, agentDir).trusted) throw new Error("请先确认信任当前项目。");
  const skill = localAutomationPath(root, join(root, ".agents", "skills", name, "SKILL.md"));
  const key = createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root).digest("hex");
  const directory = localAutomationPath(agentDir, join(agentDir, "browser-recording-skills", key));
  const recipe = localAutomationPath(directory, join(directory, `${name}.json`));
  return { skill, directory, recipe };
}

export type PageInputBinding = { step: number; name: string };
type SavedRecipe = { resultPaths: ArchivePath[] } & (
  | { kind?: "api"; recipe: ArchiveRecipe }
  | { kind: "page"; recipe: ArchivePageRecipe; bindings: PageInputBinding[] }
);

export async function saveArchiveSkill(cwd: string, name: string, title: string, instructions: string, saved: SavedRecipe) {
  const paths = await locations(cwd, name);
  const names = saved.kind === "page" ? saved.bindings.map(binding => binding.name)
    : saved.recipe.plan.flatMap(step => step.edits.flatMap(edit => edit.operation === "input" ? [edit.input] : []));
  const inputs = [...new Set(names)];
  const markdown = ["---", `name: ${name}`, `description: ${JSON.stringify(title)}`, "---", "", `# ${title}`, "", instructions, "",
    `调用 \`eureka_run_recorded_query_skill\`，传入 \`name: ${name}\`。${inputs.length ? `在 inputs 提供 ${inputs.join("、")} 的实际值。` : "按用户明确要求执行查询。"}`,
    ...(saved.kind === "page" ? ["此流程会在侧栏回放网页操作。"] : []),
    "工具返回录制编号和结果字段位置。使用网页录制读取工具查看响应。", ""].join("\n");
  await mkdir(paths.directory, { recursive: true, mode: 0o700 });
  await mkdir(join(paths.skill, ".."), { recursive: true });
  await writeFile(paths.recipe, JSON.stringify(saved), { flag: "wx", mode: 0o600 });
  try { await writeFile(paths.skill, markdown, { flag: "wx", mode: 0o600 }); }
  catch (error) { await unlink(paths.recipe); throw error; }
  return { name, filePath: paths.skill, inputs };
}

export async function loadArchiveSkill(cwd: string, name: string): Promise<SavedRecipe> {
  const paths = await locations(cwd, name);
  await readFile(paths.skill, "utf8");
  return JSON.parse(await readFile(paths.recipe, "utf8")) as SavedRecipe;
}
