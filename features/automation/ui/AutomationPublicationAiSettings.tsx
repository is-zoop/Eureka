"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { DEFAULT_PUBLICATION_AI_SETTINGS, parsePublicationAiSettings, PUBLICATION_AI_MAX_TIMEOUT_MS, PUBLICATION_AI_MAX_OUTPUT_TOKENS, type PublicationAiSettings } from "@/features/automation/publication/automation-publication-ai-settings";
import { SettingsCard, SettingsRow, SettingsSection } from "../../../components/SettingsLayout";
import { SettingsModelPicker, SettingsReasoningPicker, type ModelPickerCatalog } from "@/components/ModelPickers";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

type View = { ownerKey: string; runtimeId: string; publicationAi: PublicationAiSettings };

export function AutomationPublicationAiSettings() {
  const { t } = useI18n();
  const [view, setView] = useState<View | null>(null), [models, setModels] = useState<ModelPickerCatalog | null>(null);
  const [draft, setDraft] = useState<PublicationAiSettings>(DEFAULT_PUBLICATION_AI_SETTINGS);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false), [reload, setReload] = useState(0);
  const saving = useRef(false), controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    setView(null); setError(""); setSaved(false);
    void (async () => {
      try {
        const responses = await Promise.all([fetch("/api/automation/settings", { cache: "no-store", signal }), fetch("/api/models?scope=global", { signal })]);
        const [settings, catalog] = await Promise.all(responses.map(response => response.json()));
        if (!responses[0].ok || !responses[1].ok || !settings.ownerKey || !settings.runtimeId || !settings.publicationAi || !Array.isArray(catalog.modelList) || catalog.error) throw new Error(settings.error || catalog.error || t("automationSettings.requestFailed"));
        if (!abort.signal.aborted) { setView(settings); setDraft(parsePublicationAiSettings(settings.publicationAi)); setModels(catalog); }
      } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : t("automationSettings.requestFailed")); }
    })();
    return () => { abort.abort(); controller.current?.abort(); };
  }, [t, reload]);

  const validLimits = Number.isSafeInteger(draft.timeoutMs) && draft.timeoutMs >= 10000 && draft.timeoutMs <= PUBLICATION_AI_MAX_TIMEOUT_MS && draft.timeoutMs % 1000 === 0 && Number.isSafeInteger(draft.maxTokens) && draft.maxTokens >= 256 && draft.maxTokens <= PUBLICATION_AI_MAX_OUTPUT_TOKENS;
  function change(value: PublicationAiSettings) { setDraft(value); setSaved(false); setError(""); }
  async function save() {
    if (!view || saving.current) return;
    saving.current = true; setBusy(true); setError(""); setSaved(false);
    const abort = new AbortController(); controller.current = abort;
    try {
      const response = await fetch("/api/automation/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ownerKey: view.ownerKey, runtimeId: view.runtimeId, publicationAi: draft }), signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t("automationSettings.requestFailed"));
      if (!abort.signal.aborted) { setView(data); setDraft(data.publicationAi); setSaved(true); }
    } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : t("automationSettings.requestFailed")); }
    finally { saving.current = false; if (!abort.signal.aborted) setBusy(false); }
  }
  return <SettingsSection title={t("automationSettings.aiTitle")}>
    <SettingsCard className="divide-y divide-[var(--border)] px-4">
      <SettingsRow label={t("automationSettings.aiModel")} htmlFor="publication-ai-model" description={t("automationSettings.aiModelDescription")}>
        <div className="w-[220px] max-w-full">
          <SettingsModelPicker id="publication-ai-model" models={models?.modelList} value={draft.model}
            defaultLabel={t("automationSettings.aiDefaultModel")} disabled={!view || busy}
            onChange={model => change({ ...draft, model, thinkingLevel: null })} />
        </div>
      </SettingsRow>
      <SettingsRow label={t("automationSettings.aiThinking")} htmlFor="publication-ai-thinking" description={t("automationSettings.aiThinkingDescription")}>
        <div className="w-[220px] max-w-full">
          <SettingsReasoningPicker id="publication-ai-thinking" catalog={models} model={draft.model} value={draft.thinkingLevel}
            disabled={!view || busy} onChange={thinkingLevel => change({ ...draft, thinkingLevel })} />
        </div>
      </SettingsRow>
      <SettingsRow label={t("automationSettings.aiTimeout")} htmlFor="publication-ai-timeout"
        description={t("automationSettings.aiTimeoutHint")} descriptionId="publication-ai-timeout-hint">
        <Input id="publication-ai-timeout" className="w-[220px] max-w-full tabular-nums" aria-describedby="publication-ai-timeout-hint"
          type="number" min={10} max={PUBLICATION_AI_MAX_TIMEOUT_MS / 1000} step={1} value={draft.timeoutMs / 1000 || ""}
          disabled={!view || busy} onChange={event => change({ ...draft, timeoutMs: Number(event.target.value) * 1000 })} />
      </SettingsRow>
      <SettingsRow label={t("automationSettings.aiTokens")} htmlFor="publication-ai-tokens"
        description={t("automationSettings.aiTokensHint")} descriptionId="publication-ai-tokens-hint">
        <Input id="publication-ai-tokens" className="w-[220px] max-w-full tabular-nums" aria-describedby="publication-ai-tokens-hint"
          type="number" min={256} max={PUBLICATION_AI_MAX_OUTPUT_TOKENS} step={1} value={draft.maxTokens || ""}
          disabled={!view || busy} onChange={event => change({ ...draft, maxTokens: Number(event.target.value) })} />
      </SettingsRow>
      <div className="flex flex-wrap items-center justify-between gap-3 py-[14px]">
        <span role="status" className="text-xs text-[var(--text-muted)]">{saved ? t("automationSettings.aiSaved") : null}</span>
        <div className="flex gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={() => setReload(value => value + 1)}>{t("automationSettings.aiReload")}</Button><Button size="sm" disabled={!view || busy || !validLimits} onClick={() => void save()}>{t(busy ? "automationSettings.aiSaving" : "automationSettings.aiSave")}</Button></div>
      </div>
    </SettingsCard>
    {error && <p role="alert" className="mt-2 text-xs text-[var(--danger)]">{error}</p>}
  </SettingsSection>;
}
