"use client";
import { CacheWarmingSettings } from "./CacheWarmingSettings";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { ArchiveIcon, ArrowLeftIcon, CatIcon, ChartLineIcon, CpuIcon, DatabaseIcon, GlobeIcon, SettingsIcon as GearIcon, SmartphoneIcon, TrendingUpIcon, UploadIcon, WorkflowIcon } from "lucide-react";
import { ModelsConfig } from "@/features/settings/ui/ModelsConfig";
import { SubscriptionQuotasPage } from "@/features/settings/ui/SubscriptionQuotas";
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
import { AutomationPublicationAiSettings } from "@/features/automation/ui/AutomationPublicationAiSettings";
import { BrowserSettings } from "./BrowserSettings";
import { SessionArchiveSettings, type SessionArchiveSettingsActions } from "./SessionArchiveSettings";
import { DeviceStorageSettings } from "./DeviceStorageSettings";
import { SettingsLayout, SettingsSection as SettingsGroup, SettingsCard, SettingsRow } from "../../../components/SettingsLayout";
import { RemoteAccessSettings } from "@/features/remote-access/ui/RemoteAccessSettings";
import { isDesktopBrowserHost } from "@/features/workspace/platform/native-browser";
import { useDesktopPetVisibility } from "@/features/pets/client/desktop-pet-visibility";
import { PetSettings } from "@/features/pets/ui/PetSettings";

export type SettingsSection = "system" | "models" | "browser" | "automation" | "publication" | "remote" | "usage" | "subscription" | "storage" | "data" | "pet";

const subscribeDesktop = () => () => {};

function SettingsIcon({ section }: { section: SettingsSection }) {
  const props = { size: 16, strokeWidth: 1.75, className: "shrink-0", "aria-hidden": true as const };
  if (section === "browser") return <GlobeIcon {...props} />;
  if (section === "automation") return <WorkflowIcon {...props} />;
  if (section === "publication") return <UploadIcon {...props} />;
  if (section === "remote") return <SmartphoneIcon {...props} />;
  if (section === "subscription") return <ChartLineIcon {...props} />;
  if (section === "storage") return <DatabaseIcon {...props} />;
  if (section === "data") return <ArchiveIcon {...props} />;
  if (section === "pet") return <CatIcon {...props} />;
  if (section === "system") return <GearIcon {...props} />;
  if (section === "models") return <CpuIcon {...props} />;
  return <TrendingUpIcon {...props} />;
}

export function SettingsPage({ onBack, initialSection = "system", onRestoreArchive, onSessionDeleted }: SessionArchiveSettingsActions & { onBack?: () => void; initialSection?: SettingsSection }) {
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktopBrowserHost, () => false);
  const petAvailable = useDesktopPetVisibility() !== null;
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const activeSection = section === "remote" && !desktop ? "system" : section;
  const sectionGroups: { id: string; label: string; items: { id: SettingsSection; label: string }[] }[] = [
    {
      id: "user",
      label: t("settings.groupUser"),
      items: [
        { id: "models", label: t("settings.models") },
        { id: "usage", label: t("settings.usage") },
        { id: "subscription", label: t("subscriptions.title") },
      ],
    },
    {
      id: "app",
      label: t("settings.groupApp"),
      items: [
        { id: "system", label: t("settings.system") },
        { id: "browser", label: t("settings.browser") },
        { id: "automation", label: t("settings.automation") },
        { id: "publication", label: t("settings.publication") },
        ...(desktop ? [{ id: "remote" as const, label: t("remote.title") }] : []),
        ...(petAvailable ? [{ id: "pet" as const, label: t("settings.pets") }] : []),
      ],
    },
    {
      id: "data",
      label: t("settings.groupData"),
      items: [
        { id: "data", label: t("archive.settings") },
        { id: "storage", label: t("storage.title") },
      ],
    },
  ];

  return (
    <main className="eureka-settings-page flex h-full min-h-0 bg-[var(--chat-bg)] text-[var(--text)]">
      <aside className="eureka-settings-sidebar flex w-60 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] p-3 max-sm:w-48">
        {onBack ? (
          <button type="button" onClick={onBack} className="mb-5 inline-flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border-0 bg-transparent px-2 text-sm text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
            <ArrowLeftIcon size={16} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />{t("settings.backToApp")}
          </button>
        ) : (
          <Link href="/" className="mb-5 inline-flex h-8 shrink-0 items-center gap-2 rounded-[var(--radius-control)] px-2 text-sm text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text)]">
            <ArrowLeftIcon size={16} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />{t("settings.backToApp")}
          </Link>
        )}
        <nav className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto" aria-label={t("settings.title")}>
          {sectionGroups.map((group) => (
            <div key={group.id}>
              <p className="mb-1.5 px-2.5 text-xs font-medium text-[var(--text-muted)]">{group.label}</p>
              <div className="flex flex-col gap-0.5">
                {group.items.map((item) => {
                  const active = activeSection === item.id;
                  return <button key={item.id} type="button" aria-current={active ? "page" : undefined} onClick={() => setSection(item.id)} className={`flex h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-left text-sm transition-[color,background-color,transform] duration-150 active:scale-[0.985] motion-reduce:active:scale-100 ${active ? "bg-[var(--bg-selected)] font-medium text-[var(--text)]" : "bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"}`}><SettingsIcon section={item.id} />{item.label}</button>;
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>
      <section data-notification-boundary="20" className="eureka-settings-main min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--chat-bg)]">
        <div key={activeSection} className="eureka-settings-section-pane h-full min-h-0 min-w-0">
          {activeSection === "system" ? (
            <SettingsLayout title={t("settings.system")} description={t("settings.systemDescription")}>
                <AppearanceSettings />
                <FontSizeSettings />
                <SettingsGroup title={t("settings.general")}>
                  <SettingsCard className="divide-y divide-[var(--border)] px-4">
                    <SettingsRow label={t("settings.displayLanguage")}>
                      <SettingsSelect label={t("settings.displayLanguage")} value={locale} options={supportedLocales.map((plugin) => ({ value: plugin.id, label: plugin.label }))} onValueChange={(value) => { const nextLocale = supportedLocales.find((plugin) => plugin.id === value); if (nextLocale) setLocale(nextLocale.id as typeof locale); }} />
                    </SettingsRow>
                    <DefaultToolPermissionsSettings />
                    <CommandEnvironmentSettings />
                    <CacheWarmingSettings />
                    <ClarificationSettings />
                    <CompletionSoundSettings />
                  </SettingsCard>
                </SettingsGroup>
            </SettingsLayout>
          ) : activeSection === "publication" ? (
            <SettingsLayout title={t("settings.publication")} description={t("automationSettings.aiDescription")}>
              <AutomationPublicationAiSettings />
            </SettingsLayout>
          ) : activeSection === "pet" ? <PetSettings /> : activeSection === "models" ? <ModelsConfig embedded onClose={() => setSection("system")} /> : activeSection === "browser" ? <BrowserSettings /> : activeSection === "automation" ? <AutomationSettings /> : activeSection === "remote" ? <RemoteAccessSettings /> : activeSection === "subscription" ? <SubscriptionQuotasPage /> : activeSection === "storage" ? <DeviceStorageSettings onOpenArchive={() => setSection("data")} onSessionDeleted={onSessionDeleted} /> : activeSection === "data" ? <SessionArchiveSettings onRestoreArchive={onRestoreArchive} onSessionDeleted={onSessionDeleted} /> : <UsageStatisticsPage />}
        </div>
      </section>
    </main>
  );
}
