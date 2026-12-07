import { join } from "node:path";
import { appFailure, appJson, automationAppAccess } from "@/features/automation/runtime/automation-app-server";
import { DraftIdentityError, hazeAutomationAccess } from "@/features/automation/runtime/automation-access";
import { isAppId, isLocalAutomationApp } from "@/features/automation/shared/automation-app";
import type { AutomationPluginPreview } from "@/features/automation/shared/automation-plugin-preview";
import { PublicationStore } from "@/features/automation/publication/automation-publication-store";
import type { PublicationDraft } from "@/features/automation/publication/automation-publication";

export const dynamic = "force-dynamic";

function previewIcon(icon: PublicationDraft["icon"]): AutomationPluginPreview["publication"]["icon"] {
  if (!icon || icon.type !== "image/png" && icon.type !== "image/jpeg" && icon.type !== "image/webp" ||
    typeof icon.data !== "string" || icon.data.length > 4_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(icon.data)) return undefined;
  return { type: icon.type, data: icon.data };
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!isAppId(id)) return appJson({ error: "应用 ID 无效" }, 400);
    const query = new URL(request.url).searchParams;
    const auth = await automationAppAccess(request, { ownerKey: query.get("ownerKey"), runtimeId: query.get("runtimeId") });
    const registration = await auth.store.find(id);
    if (!registration) return appJson({ error: "应用未安装" }, 404);
    if (!isLocalAutomationApp(registration)) return appJson({ error: "此应用由组织插件管理" }, 403);
    const { install, manifest, readme } = await auth.store.detail(id);
    if (!isLocalAutomationApp(install)) return appJson({ error: "此应用由组织插件管理" }, 403);
    let cloud;
    try { cloud = await hazeAutomationAccess(); }
    catch (error) { if (!(error instanceof DraftIdentityError)) throw error; }
    const record = cloud ? await new PublicationStore(auth.store.base, cloud.ownerKey, id, cloud.issuer, cloud.subject, cloud.assertIdentity).read().catch(() => null) : null;
    const draft = record?.draft;
    const presentation = install.presentation;
    const draftMetadata = !presentation || record?.metadataRevision === presentation.revision ? draft : undefined;
    const categoryId = draftMetadata ? draftMetadata.categoryId : presentation?.categoryId;
    let category: string | null = null;
    if (categoryId != null) {
      category = `#${categoryId}`;
      try {
        const entries = JSON.parse((await auth.store.privateBytes(join(auth.store.registryDirectory, "business-categories.json"), 256000)).toString("utf8"));
        const match = Array.isArray(entries) ? entries.find(entry => entry?.id === categoryId && typeof entry.name === "string") : undefined;
        if (match) category = match.name;
      } catch { /* The cache is optional for a local preview. */ }
    }
    const { name, displayName, description, version } = manifest;
    const publication: AutomationPluginPreview["publication"] = {
      name: typeof draftMetadata?.name === "string" ? draftMetadata.name : displayName,
      description: typeof draftMetadata?.description === "string" ? draftMetadata.description : description,
      category,
      tags: Array.isArray(draftMetadata?.tags) ? draftMetadata.tags.filter(tag => typeof tag === "string") : presentation?.tags ?? ["自动化"],
      quickStart: typeof draft?.quickStart === "string" ? draft.quickStart : "",
      readme: typeof draft?.readme === "string" ? draft.readme : readme,
      changelog: typeof draft?.changelog === "string" ? draft.changelog : "",
      fromDraft: Boolean(draft),
      icon: previewIcon(draftMetadata?.icon),
    };
    auth.assertIdentity();
    cloud?.assertIdentity();
    return appJson({ install, manifest: { name, displayName, description, version }, publication, ownerKey: auth.ownerKey, runtimeId: auth.runtimeId } satisfies AutomationPluginPreview);
  } catch (error) { return appFailure(error); }
}
