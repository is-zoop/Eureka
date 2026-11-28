import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { getProjectTrustStatus } from "../../../lib/project-trust";
import { localAutomationPath } from "../../automation/runtime/automation-local-context";
import type { RecordingArtifact } from "./recording-store";
import { browserReady } from "../../../server/browser/browser-runtime";

const DEMO_PAGE = "http://127.0.0.1:8080/automation-research-demo.html";
const DEMO_PATH = "/api/automation/research-demo";
export const RECORDING_PRODUCT_QUERY = "eureka_query_recorded_product";

export function demoRecordingMode(record: RecordingArtifact): "api" | "browser" | null {
  if (record.truncated || record.startUrl !== DEMO_PAGE) return null;
  const request = record.requests[0];
  if (record.requests.length === 1
    && request?.method === "GET" && (!request.origin || request.origin === new URL(DEMO_PAGE).origin)
    && request.path === DEMO_PATH && request.parameters.length === 1
    && request.parameters[0].location === "query" && request.parameters[0].name === "itemId" && Boolean(request.parameters[0].source)
    && record.verification?.status === "passed" && record.verification.response?.status === 200) return "api";
  const [fill, click] = record.steps;
  if (!record.requests.length && !record.verification && record.pageResult && /^DEMO-00[12]$/.test(record.pageResult.id) && record.steps.length === 2
    && fill.kind === "fill" && fill.locator.css === "#item-id" && click.kind === "click" && click.locator.css === "#search-product") return "browser";
  return null;
}

export async function createDemoRecordingSkill(record: RecordingArtifact, title: string, cwd: string, agentDir: string) {
  const mode = demoRecordingMode(record);
  if (!mode) throw new Error("当前记录没有可导出的本地商品查询。请先读取记录，选择有执行能力的 Skill 方案。");
  title = title.trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u.test(title)) throw new Error("Skill 名称需使用文字、数字、空格或连字符。");
  if (!getProjectTrustStatus(cwd, agentDir).trusted) throw new Error("请先在 Eureka 确认信任当前项目，再保存项目 Skill。");
  if (mode === "browser" && !await browserReady()) throw new Error("网页 Skill 需要 Eureka 的 Chromium 浏览器运行环境。");
  const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(title) ? title
    : title === "商品查询" ? "product-lookup" : `recorded-query-${createHash("sha256").update(title).digest("hex").slice(0, 12)}`;
  const root = resolve(cwd);
  const target = localAutomationPath(root, join(root, ".agents", "skills", slug, "SKILL.md"));
  await mkdir(join(root, ".agents", "skills", slug), { recursive: true });
  const content = ["---", `name: ${slug}`, `description: ${JSON.stringify(`${title}。按用户提供的商品编号运行 Eureka 本地商品查询并获取模拟库存。`)}`, "---", "", `# ${title}`, "",
    "1. 获取用户要查询的商品编号。示例数据支持 DEMO-001 和 DEMO-002。", `2. 调用 \`${RECORDING_PRODUCT_QUERY}\`，传入 \`itemId\` 和 \`mode: ${mode}\`。${mode === "browser" ? "宿主在本地演示页填写 `#item-id`，点击 `#search-product`，然后读取页面结果。" : "宿主发送已验证的本地 GET 请求。"}`,
    "3. 展示返回的商品编号、名称和库存。保留数值 0。查询报错时说明实际错误。", "", "该 Skill 使用 Eureka 桌面开发服务中的本地模拟商品接口。", ""].join("\n");
  try { await writeFile(localAutomationPath(root, target), content, { flag: "wx", mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("同名项目 Skill 已存在，原文件已保留。"); throw error; }
  return { title, name: slug, filePath: target };
}

export async function queryRecordedDemoProduct(itemId: string, signal?: AbortSignal, request: typeof fetch = fetch) {
  if (!/^DEMO-00[12]$/.test(itemId)) throw new Error("请输入 DEMO-001 或 DEMO-002。");
  const url = new URL(DEMO_PATH, DEMO_PAGE);
  url.searchParams.set("itemId", itemId);
  const deadline = AbortSignal.timeout(5000);
  const response = await request(url, { redirect: "error", signal: signal ? AbortSignal.any([signal, deadline]) : deadline, cache: "no-store" });
  if (!response.ok) throw new Error(`本地商品查询返回 HTTP ${response.status}。`);
  const result = await response.json() as { ok?: boolean; product?: { id?: string; name?: string; stock?: number } };
  const product = result.product;
  if (result.ok !== true || product?.id !== itemId || typeof product.name !== "string" || typeof product.stock !== "number" || !Number.isInteger(product.stock)) throw new Error("商品查询响应格式无效。");
  return { id: product.id, name: product.name, stock: product.stock };
}
