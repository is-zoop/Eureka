"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { getModelReasoning, SettingsModelPicker, SettingsReasoningPicker } from "@/components/ModelPickers";
import { getCachedGlobalModelCatalog, loadGlobalModelCatalog, MODEL_CATALOG_UPDATED_EVENT } from "@/features/chat/client/model-catalog-cache";
import { useI18n } from "@/hooks/useI18n";
import type { SubagentInput } from "../shared/subagent";

type Preferences = Pick<SubagentInput, "model" | "thinkingLevel">;

export function SubagentModelSettings({ model, thinkingLevel, disabled, onChange }: Preferences & {
  disabled: boolean;
  onChange: (preferences: Preferences) => void;
}) {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState(getCachedGlobalModelCatalog);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = 0;
    let mounted = true;
    const refresh = (force = false) => {
      const request = ++current;
      void loadGlobalModelCatalog(force).then(data => {
        if (mounted && request === current) {
          setCatalog(data);
          setFailed(false);
        }
      }).catch(() => { if (mounted && request === current) setFailed(true); });
    };
    const revalidate = () => refresh();
    const onVisible = () => { if (document.visibilityState === "visible") revalidate(); };
    refresh(attempt > 0);
    window.addEventListener(MODEL_CATALOG_UPDATED_EVENT, revalidate);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted = false;
      window.removeEventListener(MODEL_CATALOG_UPDATED_EVENT, revalidate);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [attempt]);

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-2">
        <label className="text-sm font-medium" htmlFor="subagent-model">{t("subagents.model")}</label>
        <SettingsModelPicker id="subagent-model" models={catalog?.modelList} value={model}
          defaultLabel={t("subagents.defaultModel")} disabled={disabled}
          onChange={next => {
            const { levels } = getModelReasoning(catalog, next);
            onChange({ model: next, thinkingLevel: thinkingLevel && levels.includes(thinkingLevel) ? thinkingLevel : null });
          }} />
        {!catalog && !failed && <p role="status" className="text-xs text-[var(--text-muted)]">{t("subagents.loadingModels")}</p>}
        {failed && <>
          <p role="alert" className="text-xs text-[var(--danger)]">{t("subagents.modelsError")}</p>
          <Button type="button" size="sm" variant="outline" className="justify-self-start" disabled={disabled} onClick={() => {
            setFailed(false);
            setAttempt(value => value + 1);
          }}>{t("subagents.retry")}</Button>
        </>}
      </div>
      <div className="grid gap-2">
        <label className="text-sm font-medium" htmlFor="subagent-thinking-level">{t("chat.reasoningEffort")}</label>
        <SettingsReasoningPicker id="subagent-thinking-level" catalog={catalog} model={model} value={thinkingLevel} disabled={disabled}
          onChange={level => onChange({ model, thinkingLevel: level })} />
      </div>
    </div>
  );
}
