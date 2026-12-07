"use client";

import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { SettingsCard, SettingsSection } from "@/components/SettingsLayout";
import { RadioGroup } from "@/components/ui/radio-group";
import { useTheme, type ResolvedTheme } from "@/features/workspace/client/useTheme";
import { useI18n } from "@/hooks/useI18n";
import { SettingsPreferenceOption } from "./SettingsPreferenceOption";
import styles from "./SettingsPreference.module.css";

const themeOptions = [
  { value: "light", Icon: SunIcon },
  { value: "dark", Icon: MoonIcon },
  { value: "auto", Icon: MonitorIcon },
] as const;

function ThemeWindow({ theme, split = false }: { theme: ResolvedTheme; split?: boolean }) {
  return (
    <span className={styles.themeWindow} data-theme={theme} data-split={split || undefined}>
      <span className={styles.windowSidebar}><span /><span /><span /><span /></span>
      <span className={styles.windowChat}><span /><span /><span /><span /></span>
    </span>
  );
}

export function AppearanceSettings() {
  const { preference, setPreference } = useTheme();
  const { t } = useI18n();

  return (
    <SettingsSection title={t("settings.appearance")} titleId="appearance-label">
      <SettingsCard className={styles.card}>
        <RadioGroup
          value={preference}
          onValueChange={(value) => {
            const option = themeOptions.find((option) => option.value === value);
            if (option) setPreference(option.value);
          }}
          aria-labelledby="appearance-label"
          className={styles.options}
        >
          {themeOptions.map(({ value, Icon }) => (
            <SettingsPreferenceOption
              key={value}
              value={value}
              label={t(`settings.theme.${value}`)}
              icon={<Icon size={13} strokeWidth={1.75} aria-hidden="true" />}
            >
              <span className={styles.themeSwatch}>
                <ThemeWindow theme={value === "dark" ? "dark" : "light"} />
                {value === "auto" && <ThemeWindow theme="dark" split />}
              </span>
            </SettingsPreferenceOption>
          ))}
        </RadioGroup>
      </SettingsCard>
    </SettingsSection>
  );
}
