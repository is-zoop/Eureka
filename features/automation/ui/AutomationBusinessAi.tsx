"use client";
import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { AutomationAppDetail, AutomationAppIndex } from "@/features/automation/shared/automation-app";
import { DEFAULT_BUSINESS_AI, parseBusinessAi, type BusinessAiSettings } from "@/features/automation/runtime/automation-business-ai";
import { SettingsModelPicker, SettingsReasoningPicker, type ModelPickerCatalog } from "@/components/ModelPickers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function AutomationBusinessAi({ detail, index, disabled }: { detail: AutomationAppDetail; index: AutomationAppIndex; disabled: boolean }) {
  const { t } = useI18n(), [draft, setDraft] = useState<BusinessAiSettings>(DEFAULT_BUSINESS_AI), [revision, setRevision] = useState<number | null>(null);
  const [models, setModels] = useState<ModelPickerCatalog>();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [saved, setSaved] = useState(false), [reload, setReload] = useState(0);
  const [classifiers, setClassifiers] = useState<ModelPickerCatalog["modelList"]>();
  const [classifierError, setClassifierError] = useState(false);
  const endpoint = `/api/automation/apps/${detail.install.id}/ai`;
  useEffect(() => {
    const controller = new AbortController(); setRevision(null); setError("");
    setClassifiers(undefined); setClassifierError(false);
    void fetch("/api/automation/classifier-models", { signal: controller.signal, cache: "no-store" }).then(async response => { if (!response.ok) throw new Error(); const data = await response.json(); if (!controller.signal.aborted) setClassifiers(data.models); }).catch(() => { if (!controller.signal.aborted) setClassifierError(true); });
    void (async () => { try {
      const responses = await Promise.all([fetch(endpoint, { signal: controller.signal, cache: "no-store" }), fetch("/api/models", { signal: controller.signal })]);
      const [config, catalog] = await Promise.all(responses.map(r => r.json()));
      if (!responses.every(r => r.ok)) throw new Error(config.error || catalog.error || t("automationSettings.requestFailed"));
      if (!controller.signal.aborted) { setDraft(parseBusinessAi(config.settings)); setRevision(config.revision); setModels(catalog); }
    } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); } })();
    return () => controller.abort();
  }, [endpoint, reload, t]);
  const locked = disabled || busy || revision === null;
  function change(next: BusinessAiSettings) { setDraft(next); setSaved(false); }
  async function save() {
    setBusy(true); setError(""); try {
      const settings = parseBusinessAi(draft), response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ownerKey: index.ownerKey, runtimeId: index.runtimeId, revision: detail.install.revision, configRevision: revision, settings }), signal: AbortSignal.timeout(15000) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error); setDraft(result.settings); setRevision(result.revision); setSaved(true);
    } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }
  return <div className="space-y-4 py-3">
    <p className="text-xs text-[var(--text-muted)]">{t("automationUi.businessAiHint")}</p>
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <div className="flex min-w-0 flex-col gap-2">
        <label className="text-sm font-medium" htmlFor="business-ai-model">{t("automationUi.businessAiModel")}</label>
        <SettingsModelPicker id="business-ai-model" models={models?.modelList} value={draft.model}
          defaultLabel={t("automationSettings.aiDefaultModel")} disabled={locked}
          onChange={model => change({ ...draft, model, thinkingLevel: null })} />
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <label className="text-sm font-medium" htmlFor="business-ai-thinking">{t("chat.reasoningEffort")}</label>
        <SettingsReasoningPicker id="business-ai-thinking" catalog={models} model={draft.model} value={draft.thinkingLevel}
          disabled={locked} onChange={thinkingLevel => change({ ...draft, thinkingLevel })} />
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <label className="text-sm font-medium" htmlFor="business-ai-classifier">{t("automationUi.classifierModel")}</label>
        <SettingsModelPicker id="business-ai-classifier" models={classifiers} value={draft.classifierModel ?? null}
          defaultLabel={t("automationUi.classifierDisabled")} disabled={locked}
          onChange={classifierModel => change({ ...draft, classifierModel })} />
        {classifierError && <span role="status" className="text-xs text-[var(--text-muted)]">{t("automationUi.classifierLoadError")}</span>}
      </div>
    </div>
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><label className="flex min-w-0 flex-col gap-2">{t("automationSettings.aiTimeout")}<Input type="number" min={10} max={1800} value={draft.timeoutMs / 1000} disabled={locked} onChange={e => change({ ...draft, timeoutMs: Number(e.target.value) * 1000 })}/></label><label className="flex min-w-0 flex-col gap-2">{t("automationSettings.aiTokens")}<Input type="number" min={256} max={128000} value={draft.maxTokens} disabled={locked} onChange={e => change({ ...draft, maxTokens: Number(e.target.value) })}/></label></div>
    {error && <p role="alert" className="text-xs text-[var(--danger)]">{error}</p>}<div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => { setSaved(false); setReload(n => n + 1); }}>{t("automationSettings.aiReload")}</Button><Button disabled={locked} onClick={() => void save()}>{t(saved ? "automationUi.saved" : "automationUi.saveConfig")}</Button></div>
  </div>;
}
