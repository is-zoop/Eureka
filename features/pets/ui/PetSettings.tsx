"use client";

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SettingsCard, SettingsLayout, SettingsRow, SettingsSection } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsSelect } from "@/features/settings/ui/SettingsSelect";
import { useI18n } from "@/hooks/useI18n";

const builtInSkins = ["ragdoll", "ragdoll-mix", "maine-coon", "siberian", "orange-tabby", "black", "li-hua", "classic-tuxedo", "tuxedo"] as const;
const poofModes = ["quiet", "always", "off"] as const;
type Skin = (typeof builtInSkins)[number] | "custom";
type Poof = (typeof poofModes)[number];
type LocalizedText = string | Record<string, string>;
type Encounter = {
  id: string;
  name: LocalizedText;
  description: LocalizedText | null;
  author: string;
  enabled: boolean;
};

type DesktopPetSettings = {
  skin: Skin;
  poof: Poof;
  crab: boolean;
  paperBall: boolean;
  music: boolean;
  musicAvailable: boolean;
  customSkinName: string | null;
  encounters: Encounter[];
};

type Change =
  | { kind: "skin"; value: Skin }
  | { kind: "importSkin" | "importEncounter" | "removeEncounter"; value: string }
  | { kind: "poof"; value: Poof }
  | { kind: "enableEncounter"; value: { id: string; enabled: boolean } }
  | { kind: "crab" | "paperBall" | "music"; value: boolean };

type FileImport = { kind: "importSkin" | "importEncounter"; file: File };
const fileLimits = { importSkin: 512 * 1024, importEncounter: 128 * 1024 };
const settingsErrors = new Map([
  ["invalidSkin", "pets.skinInvalid"],
  ["invalidEncounter", "pets.encounterInvalid"],
  ["encounterLimit", "pets.encounterLimit"],
  ["musicUnavailable", "pets.musicUnavailable"],
  ["petHidden", "pets.previewHidden"],
]);

export function PetSettings() {
  const { t, locale } = useI18n();
  const [settings, setSettings] = useState<DesktopPetSettings | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const skinInput = useRef<HTMLInputElement>(null);
  const encounterInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void invoke<DesktopPetSettings>("desktop_pet_settings").then((initial) => {
      if (active) setSettings(initial);
    }).catch(() => {
      if (active) setError("pets.settingsLoadFailed");
    });
    return () => { active = false; };
  }, []);

  async function save(action: Change | FileImport | { previewEncounter: string }) {
    setPending(true);
    setError(null);
    try {
      if ("previewEncounter" in action) {
        await invoke("desktop_pet_settings", action);
      } else {
        let change: Change;
        if ("file" in action) {
          const errorCode = action.kind === "importSkin" ? "invalidSkin" : "invalidEncounter";
          if (action.file.size > fileLimits[action.kind]) throw new Error(errorCode);
          const value = await action.file.text().catch(() => { throw new Error(errorCode); });
          change = { kind: action.kind, value };
        } else change = action;
        setSettings(await invoke<DesktopPetSettings>("desktop_pet_settings", { change }));
      }
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
      setError(settingsErrors.get(code) ?? "pets.settingsSaveFailed");
    } finally {
      setPending(false);
    }
  }

  const skinOptions = builtInSkins.map((value) => ({ value: value as Skin, label: t(`pets.skin.${value}`) }));
  if (settings?.customSkinName) skinOptions.push({ value: "custom", label: settings.customSkinName });
  function localize(text: LocalizedText | null) {
    if (typeof text === "string") return text;
    return text ? text[locale] ?? text.en ?? Object.values(text)[0] ?? "" : "";
  }

  return (
    <SettingsLayout title={t("settings.pets")} description={t("pets.scope")}>
      {error && <p className="m-0 text-[13px] text-[var(--text-muted)]" role="alert">{t(error)}</p>}
      {settings && <>
        <SettingsSection title={t("pets.appearance")}>
          <SettingsCard className="divide-y divide-[var(--border)] px-4">
            <SettingsRow label={t("pets.skinLabel")} description={t("pets.skinDescription")}>
              <SettingsSelect label={t("pets.skinLabel")} value={settings.skin} options={skinOptions} disabled={pending} closeOnSelect onValueChange={(value) => void save({ kind: "skin", value: value as Skin })} />
            </SettingsRow>
            <SettingsRow label={t("pets.importSkin")} description={t("pets.importSkinDescription")}>
              <input ref={skinInput} type="file" accept=".meltycat,application/json" hidden onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void save({ kind: "importSkin", file });
              }} />
              <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => skinInput.current?.click()}>{t("pets.chooseFile")}</Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title={t("pets.encounters")}>
          <SettingsCard className="divide-y divide-[var(--border)] px-4">
            <SettingsRow label={t("pets.crab")} description={t("pets.crabDescription")} htmlFor="pet-crab" descriptionId="pet-crab-description">
              <Switch id="pet-crab" aria-describedby="pet-crab-description" checked={settings.crab} disabled={pending} onCheckedChange={(value) => void save({ kind: "crab", value })} />
            </SettingsRow>
            <SettingsRow label={t("pets.paperBall")} description={t("pets.paperBallDescription")} htmlFor="pet-paper-ball" descriptionId="pet-paper-ball-description">
              <div className="flex items-center gap-3">
                <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void save({ previewEncounter: "paper-ball" })}>{t("pets.previewEncounter")}</Button>
                <Switch id="pet-paper-ball" aria-describedby="pet-paper-ball-description" checked={settings.paperBall} disabled={pending} onCheckedChange={(value) => void save({ kind: "paperBall", value })} />
              </div>
            </SettingsRow>
            {(settings.encounters ?? []).map((encounter) => {
              const inputId = `pet-encounter-${encounter.id}`;
              const label = localize(encounter.name);
              const description = [localize(encounter.description), t("pets.encounterAuthor", { author: encounter.author })].filter(Boolean).join(" · ");
              return (
                <SettingsRow key={encounter.id} label={label} description={description} htmlFor={inputId} descriptionId={`${inputId}-description`}>
                  <div className="flex items-center gap-3">
                    <Button type="button" size="sm" variant="outline" disabled={pending} aria-label={t("pets.previewNamedEncounter", { name: label })} onClick={() => void save({ previewEncounter: encounter.id })}>{t("pets.previewEncounter")}</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={pending} aria-label={t("pets.removeNamedEncounter", { name: label })} onClick={() => void save({ kind: "removeEncounter", value: encounter.id })}>{t("pets.removeEncounter")}</Button>
                    <Switch id={inputId} aria-describedby={`${inputId}-description`} checked={encounter.enabled} disabled={pending} onCheckedChange={(enabled) => void save({ kind: "enableEncounter", value: { id: encounter.id, enabled } })} />
                  </div>
                </SettingsRow>
              );
            })}
            <SettingsRow label={t("pets.importEncounter")} description={t("pets.importEncounterDescription")}>
              <input ref={encounterInput} type="file" accept=".meltyencounter,application/json" hidden onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void save({ kind: "importEncounter", file });
              }} />
              <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => encounterInput.current?.click()}>{t("pets.chooseFile")}</Button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title={t("pets.effects")}>
          <SettingsCard className="divide-y divide-[var(--border)] px-4">
            <SettingsRow label={t("pets.poof")} description={t("pets.poofDescription")}>
              <SettingsSelect label={t("pets.poof")} value={settings.poof} options={poofModes.map((value) => ({ value, label: t(`pets.poof.${value}`) }))} disabled={pending} closeOnSelect onValueChange={(value) => void save({ kind: "poof", value: value as Poof })} />
            </SettingsRow>
            <SettingsRow label={t("pets.music")} description={t(settings.musicAvailable ? "pets.musicDescription" : "pets.musicUnavailable")} htmlFor="pet-music" descriptionId="pet-music-description">
              <Switch id="pet-music" aria-describedby="pet-music-description" checked={settings.music} disabled={pending || !settings.musicAvailable} onCheckedChange={(value) => void save({ kind: "music", value })} />
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      </>}
    </SettingsLayout>
  );
}
