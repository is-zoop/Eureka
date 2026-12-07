"use client";

import { useFontSize } from "@/features/workspace/client/useFontSize";
import { useI18n } from "@/hooks/useI18n";
import { FONT_SIZE_OPTIONS, isFontSize } from "@/features/settings/shared/font-size-preference";
import { RadioGroup } from "../../../components/ui/radio-group";
import { SettingsCard, SettingsSection } from "../../../components/SettingsLayout";
import { SettingsPreferenceOption } from "./SettingsPreferenceOption";
import styles from "./SettingsPreference.module.css";

const previewSizes = { small: 13, medium: 14, large: 16 };

export function FontSizeSettings() {
  const { fontSize, setFontSize } = useFontSize();
  const { t } = useI18n();

  return (
    <SettingsSection title={t("settings.fontSize")} titleId="font-size-label" description={t("settings.fontSizeDescription")} descriptionId="font-size-description">
      <SettingsCard className={styles.card}>
        <RadioGroup
          value={fontSize}
          onValueChange={(value) => { if (isFontSize(value)) setFontSize(value); }}
          aria-labelledby="font-size-label"
          aria-describedby="font-size-description"
          className={styles.options}
        >
          {FONT_SIZE_OPTIONS.map((size) => (
            <SettingsPreferenceOption
              key={size}
              id={`font-size-${size}`}
              value={size}
              label={t(`settings.fontSize.${size}`)}
              detail={<span className={styles.sizeValue}>{previewSizes[size]} px</span>}
            >
              <span className={styles.sizeGlyph} data-size={size}>Aa</span>
            </SettingsPreferenceOption>
          ))}
        </RadioGroup>
      </SettingsCard>
      <div className={styles.readingPreview} role="group" aria-label={t("settings.fontSizePreviewLabel")}>
        <div className="markdown-body">
          <h3>{t("settings.fontSizePreviewTitle")}</h3>
          <p>{t("settings.fontSizePreviewText")}</p>
        </div>
      </div>
    </SettingsSection>
  );
}
