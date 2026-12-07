"use client";
import { CacheWarmingSettings } from "./CacheWarmingSettings";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeftIcon, CpuIcon, DatabaseIcon, SettingsIcon as GearIcon, TrendingUpIcon, WorkflowIcon } from "lucide-react";
import { ModelsConfig } from "@/features/settings/ui/ModelsConfig";
import { UsageStatisticsPage } from "@/features/settings/ui/UsageStatistics";
import { SettingsSelect } from "./SettingsSelect";
import { useI18n } from "@/hooks/useI18n";
import { AppearanceSettings } from "./AppearanceSettings";
import { FontSizeSettings } from "./FontSizeSettings";
import { DefaultToolPermissionsSettings } from "../../chat/ui/ToolPermissions";
import { CommandEnvironmentSettings } from "./CommandEnvironmentSettings";
import { ClarificationSettings } from "./ClarificationSettings";
import { CompletionSoundSettings } from "./CompletionSoundSettings";
import { AutomationSettings } from "./AutomationSettings";
import { SessionArchiveSettings, type SessionArchiveSettingsActions } from "./SessionArchiveSettings";
import { SettingsLayout, SettingsSection as SettingsGroup, SettingsCard, SettingsRow } from "../../../components/SettingsLayout";
import { RemoteAccessSettings } from "@/features/remote-access/ui/RemoteAccessSettings";

export type SettingsSection = "system" | "models" | "browser" | "automation" | "usage" | "subscription" | "data";

function SettingsIcon({ section }: { section: SettingsSection }) {
  const props = { size: 16, strokeWidth: 1.75, className: "shrink-0", "aria-hidden": true as const };
  if (section === "automation") return <WorkflowIcon {...props} />;
  if (section === "data") return <DatabaseIcon {...props} />;
  if (section === "system") return <GearIcon {...props} />;
  if (section === "models") return <CpuIcon {...props} />;
  return <TrendingUpIcon {...props} />;
}

export function SettingsPage({ onBack, initialSection = "system", onRestoreArchive, onSessionDeleted }: SessionArchiveSettingsActions & { onBack?: () => void; initialSection?: SettingsSection }) {
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const [section, setSection] = useState<SettingsSection>(initialSection === "browser" ? "automation" : initialSection);
  const sections: { id: SettingsSection; label: string }[] = [
    { id: "system", label: t("settings.system") },
    { id: "models", label: t("settings.models") },
    { id: "automation", label: t("settings.automation") },
    { id: "usage", label: t("settings.usage") },
    { id: "data", label: t("archive.settings") },
  ];

  return (
    <main className="eureka-settings-page flex h-full min-h-0 bg-[var(--chat-bg)] text-[var(--text)]">
      <aside className="eureka-settings-sidebar flex w-60 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] p-3 max-sm:w-48">
        {onBack ? (
          <button type="button" onClick={onBack} className="mb-6 inline-flex h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border-0 bg-transparent px-2 text-sm text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
            <ArrowLeftIcon size={16} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />{t("settings.backToApp")}
          </button>
        ) : (
          <Link href="/" className="mb-6 inline-flex h-8 items-center gap-2 rounded-[var(--radius-control)] px-2 text-sm text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
            <ArrowLeftIcon size={16} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />{t("settings.backToApp")}
          </Link>
        )}
        <p className="mb-2 px-2 text-xs font-medium text-[var(--text-muted)]">{t("settings.personal")}</p>
        <nav className="flex flex-col gap-1" aria-label={t("settings.title")}>
          {sections.map((item) => {
            const active = section === item.id || (section === "subscription" && item.id === "usage");
            return <button key={item.id} type="button" aria-current={active ? "page" : undefined} onClick={() => setSection(item.id)} className={`flex h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-left text-sm transition-[color,background-color,transform] duration-150 active:scale-[0.985] motion-reduce:active:scale-100 ${active ? "bg-[var(--bg-selected)] font-medium text-[var(--text)]" : "bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"}`}><SettingsIcon section={item.id} />{item.label}</button>;
          })}
        </nav>
      </aside>
      <section data-notification-boundary="20" className="eureka-settings-main min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--chat-bg)]">
        <div key={section} className="eureka-settings-section-pane h-full min-h-0 min-w-0">
          {section === "system" ? (
            <SettingsLayout title={t("settings.system")} description={t("settings.systemDescription")}>
                <AppearanceSettings />
                <FontSizeSettings />
                <SettingsGroup title={t("settings.general")}>
                  <SettingsCard className="divide-y divide-[var(--border)] px-4">
                    <SettingsRow label={t("settings.displayLanguage")} description={t("settings.languageDescription")}>
                      <SettingsSelect label={t("settings.displayLanguage")} value={locale} options={supportedLocales.map((plugin) => ({ value: plugin.id, label: plugin.label }))} onValueChange={(value) => { const nextLocale = supportedLocales.find((plugin) => plugin.id === value); if (nextLocale) setLocale(nextLocale.id as typeof locale); }} />
                    </SettingsRow>
                    <DefaultToolPermissionsSettings />
                    <CommandEnvironmentSettings />
                    <CacheWarmingSettings />
                    <ClarificationSettings />
                    <CompletionSoundSettings />
                  </SettingsCard>
                </SettingsGroup>
                <RemoteAccessSettings />
            </SettingsLayout>
          ) : section === "models" ? <ModelsConfig embedded onClose={() => setSection("system")} /> : section === "browser" || section === "automation" ? <AutomationSettings /> : section === "data" ? <SessionArchiveSettings onRestoreArchive={onRestoreArchive} onSessionDeleted={onSessionDeleted} /> : <UsageStatisticsPage initialView={section === "subscription" ? "subscription" : "local"} />}
        </div>
      </section>
    </main>
  );
}
