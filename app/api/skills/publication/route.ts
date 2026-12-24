import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { NextResponse } from "next/server";
import { appFailure, readAppRequest } from "@/features/automation/runtime/automation-app-server";
import { AutomationAppError } from "@/features/automation/runtime/automation-app-package";
import { DraftIdentityError, hazeAutomationAccess } from "@/features/automation/runtime/automation-access";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/features/files/server/file-access";
import { skillOrigin } from "@/features/extensions/shared/installed-capabilities";
import { bundleLocalSkill } from "@/features/extensions/server/local-skill-bundle";
import {
  LocalSkillPublication,
  SkillPublicationStore,
  skillPublicationKey,
} from "@/features/extensions/server/local-skill-publication";
import { hazePublishingClient, readPublishContext } from "@/server/extensions/haze-publishing";
import { loadSkillsWithInstallInfo } from "@/server/extensions/skills-service";
import { samePath } from "@/lib/paths";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 1860;

const okJson = (data: unknown) => NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });

async function locateLocalSkill(cwd: string, filePath: string) {
  const roots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(cwd, roots)) {
    throw new AutomationAppError("无权访问当前工作区目录", 403);
  }
  const skillRoots = new Set([...roots, join(getAgentDir(), "skills"), join(homedir(), ".agents", "skills")]);
  if (!isExistingFilePathAllowed(filePath, skillRoots)) {
    throw new AutomationAppError("无权访问该技能文件", 403);
  }
  const inventory = await loadSkillsWithInstallInfo(cwd);
  const skill = (inventory.installedSkills ?? inventory.skills).find(item =>
    samePath(item.filePath, filePath)
    && !item.managedPlugin
    && !item.organizationCapability
    && skillOrigin(item) === "local",
  );
  if (!skill) {
    throw new AutomationAppError("仅支持发布「我的扩展」中的本地技能", 403);
  }
  if (!lstatSync(skill.filePath).isFile() || !isExistingFilePathAllowed(skill.filePath, skillRoots)) {
    throw new AutomationAppError("找不到本地技能文件", 404);
  }
  return { skill, realFilePath: realpathSync(skill.filePath) };
}

async function access(
  request: Request,
  params: { cwd?: unknown; filePath?: unknown; cloudSessionId?: unknown },
) {
  if (!isApiRequestAllowed(request)) {
    throw new AutomationAppError("请求未通过安全验证", 403);
  }
  const cwd = typeof params.cwd === "string" ? params.cwd : "";
  const filePath = typeof params.filePath === "string" ? params.filePath : "";
  if (!cwd || !filePath) {
    throw new AutomationAppError("缺少工作区路径或技能文件路径", 400);
  }

  let cloud;
  try {
    cloud = await hazeAutomationAccess();
  } catch (error) {
    if (error instanceof DraftIdentityError) {
      throw new AutomationAppError("请先登录 Haze 账号后再发布技能", 401);
    }
    throw error;
  }
  if (request.method !== "GET" && params.cloudSessionId !== cloud.runtimeId) {
    throw new AutomationAppError("云端登录已变化，请重新打开发布窗口", 409);
  }

  const { skill, realFilePath } = await locateLocalSkill(cwd, filePath);
  const bundle = bundleLocalSkill(realFilePath, skill.name);
  const skillKey = skillPublicationKey(bundle.realFilePath);
  const client = await hazePublishingClient(cloud.issuer, cloud.subject, cloud.assertIdentity);
  const context = await readPublishContext(client);
  const store = new SkillPublicationStore(
    getAgentDir(),
    cloud.ownerKey,
    skillKey,
    cloud.issuer,
    cloud.subject,
    cloud.assertIdentity,
  );
  const service = new LocalSkillPublication({
    store,
    bundle,
    client,
    context,
    check: cloud.assertIdentity,
    assertCurrent: async () => {
      cloud.assertIdentity();
      const latest = await locateLocalSkill(cwd, filePath);
      const latestBundle = bundleLocalSkill(latest.realFilePath, latest.skill.name);
      if (latestBundle.digest !== bundle.digest) {
        throw new AutomationAppError("本地技能文件已变化，请刷新发布窗口", 409);
      }
    },
  });

  return { store, service, bundle, cloudSessionId: cloud.runtimeId };
}

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const { store, service, cloudSessionId } = await access(request, {
      cwd: query.get("cwd"),
      filePath: query.get("filePath"),
    });
    const view = await store.locked(() => service.load(), { wait: true });
    return okJson({ ...view, cloudSessionId });
  } catch (error) {
    return appFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!hasJsonContentType(request)) {
      throw new AutomationAppError("发布请求需要 JSON 格式", 400);
    }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse((await readAppRequest(request, 6 * 1024 * 1024)).toString("utf8")) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof AutomationAppError) throw error;
      throw new AutomationAppError("发布请求格式无效", 400);
    }
    const action = body?.action;
    if (typeof action !== "string" || !["draft", "generate", "save", "submit-review", "publish", "offline", "retry"].includes(action)) {
      throw new AutomationAppError("发布操作无效", 400);
    }
    const { store, service, bundle, cloudSessionId } = await access(request, body);
    const view = await store.locked(async () => {
      await service.load();
      if (action !== "retry" && body.digest !== bundle.digest) {
        throw new AutomationAppError("本地技能文件已变化，请刷新发布窗口", 409);
      }
      if (action === "draft") return service.saveLocal(body.draft);
      if (action === "generate") {
        await service.saveLocal(body.draft);
        return service.generate(body.locale === "en" ? "en" : "zh-CN", request.signal);
      }
      if (action === "save") return service.saveRemote(body.draft, body.allowLiveMetadata === true);
      if (action === "retry") return service.retry();
      return service.transition(action as "submit-review" | "publish" | "offline");
    });
    return okJson({ ...view, cloudSessionId });
  } catch (error) {
    return appFailure(error);
  }
}
