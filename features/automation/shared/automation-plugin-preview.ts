import type { AutomationAppDetail, AutomationAppIndex } from "./automation-app";

export type AutomationAppIdentity = Pick<AutomationAppIndex, "ownerKey" | "runtimeId">;

export type AutomationAppEditorDetail = Pick<AutomationAppDetail, "install"> & {
  manifest: Pick<AutomationAppDetail["manifest"], "name" | "displayName" | "description" | "version">;
};

export interface AutomationPluginPreview extends AutomationAppEditorDetail, AutomationAppIdentity {
  publication: {
    name: string;
    description: string;
    category: string | null;
    tags: string[];
    quickStart: string;
    readme: string;
    changelog: string;
    fromDraft: boolean;
    icon?: { type: "image/png" | "image/jpeg" | "image/webp"; data: string };
  };
}
