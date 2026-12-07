"use client";

import { LayersIcon, PlugIcon } from "lucide-react";
import type { InstalledCapability } from "@/features/extensions/shared/installed-capabilities";
import { useI18n } from "@/hooks/useI18n";

export function LocalExtensionEmptyState({ section, scope, items, loading, failed }: {
  section: "plugins" | "skills";
  scope: "global" | "project";
  items: readonly InstalledCapability[];
  loading: boolean;
  failed: boolean;
}) {
  const { t } = useI18n();
  const kind = section === "plugins" ? "Plugin" : "Skill";
  const Icon = kind === "Plugin" ? PlugIcon : LayersIcon;
  const matching = items.filter(item => item.kind === kind && item.origin === "local");
  const hasItems = matching.some(item => item.scope === scope);
  const alternate = scope === "project" ? "global" : "project";
  const empty = !hasItems && !loading && !failed;
  const title = hasItems ? t(`extensions.localEmpty.select.${section}`)
    : loading ? t("extensions.installedLoading")
    : failed ? t("extensions.installedLoadFailed")
    : t(`extensions.localEmpty.none.${section}.${scope}`);
  const description = hasItems ? t("extensions.localEmpty.selectHint")
    : empty && matching.some(item => item.scope === alternate)
      ? t("extensions.localEmpty.scopeHint", { scope: t(`extensions.${alternate}`) }) : null;
  return <div data-local-extension-empty className="grid h-full min-h-0 place-items-center overflow-y-auto px-6 py-8 text-center">
    <div role="status" className="flex min-w-0 flex-col items-center gap-3 sm:-translate-y-5">
      <span className="grid size-[52px] place-items-center rounded-[var(--radius-card)] bg-[var(--bg-hover)] text-[var(--text-muted)]">
        <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
      </span>
      <div className="max-w-sm space-y-1.5">
        <h2 className="text-base font-semibold text-[var(--text)]">{title}</h2>
        {description && <p className="text-sm text-[var(--text-muted)]">{description}</p>}
      </div>
    </div>
  </div>;
}
