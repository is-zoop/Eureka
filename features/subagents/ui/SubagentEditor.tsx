"use client";

import { type FormEvent, type Ref, useCallback, useImperativeHandle, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/hooks/useI18n";
import { notify } from "@/features/workspace/shared/notification-store";
import { matchesSubagentModel, SUBAGENT_LIMITS, type SubagentDefinition, type SubagentInput } from "../shared/subagent";
import type { SubagentAvatarInput } from "../shared/subagent-avatar";
import { SubagentAvatarPicker } from "./SubagentAvatarPicker";
import { SubagentKnowledge } from "./SubagentKnowledge";
import { SubagentCapabilities } from "./SubagentCapabilities";
import { SubagentSettingsPage } from "./SubagentSettingsPage";
import { SubagentModelSettings } from "./SubagentModelSettings";

const saveErrors = new Set(["accessDenied", "editConflict", "invalidInput", "invalidModel", "invalidThinkingLevel", "invalidSkill", "invalidConnector", "invalidCapability", "invalidAvatar", "modelsError", "notFound", "storageError"]);

export interface SubagentEditorHandle {
  requestLeave: (next: () => void) => void;
}

export function SubagentEditor({ ref, initial, onCancel, onSaved }: {
  ref: Ref<SubagentEditorHandle>;
  initial?: SubagentDefinition;
  onCancel: () => void;
  onSaved: (subagent: SubagentDefinition) => void;
}) {
  const { t } = useI18n();
  const [original] = useState<SubagentInput>(() => ({
    name: initial?.name ?? "", description: initial?.description ?? "", systemPrompt: initial?.systemPrompt ?? "",
    model: initial?.model ?? null, thinkingLevel: initial?.thinkingLevel ?? null, skillIds: initial?.skills.map(skill => skill.id) ?? [],
    capabilities: initial?.capabilities ?? [],
    connectorIds: initial ? initial.connectorIds : [],
  }));
  const [form, setForm] = useState(original);
  const [section, setSection] = useState("basics");
  const [saving, setSaving] = useState(false);
  const [knowledgeBusy, setKnowledgeBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const inFlight = useRef(false);
  const isDirty = form.avatar !== undefined || form.name !== original.name || form.description !== original.description || form.systemPrompt !== original.systemPrompt
    || !matchesSubagentModel(form.model, original.model) || form.thinkingLevel !== original.thinkingLevel || JSON.stringify(form.skillIds) !== JSON.stringify(original.skillIds)
    || JSON.stringify(form.capabilities) !== JSON.stringify(original.capabilities)
    || JSON.stringify(form.connectorIds) !== JSON.stringify(original.connectorIds);

  const requestLeave = useCallback((next: () => void) => {
    if (inFlight.current || knowledgeBusy || avatarBusy) return;
    if (isDirty) setDiscardAction(() => next);
    else next();
  }, [isDirty, knowledgeBusy, avatarBusy]);
  useImperativeHandle(ref, () => ({ requestLeave }), [requestLeave]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || knowledgeBusy || avatarBusy) return;
    if (!form.name.trim() || !form.description.trim() || !form.systemPrompt.trim()) {
      setSection("basics");
      notify({ type: "error", message: t("subagents.invalidInput") });
      return;
    }
    inFlight.current = true;
    setSaving(true);
    try {
      const response = await fetch(initial ? `/api/subagents/${initial.id}` : "/api/subagents", {
        method: initial ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, updatedAt: initial?.updatedAt }),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.subagent) {
        notify({ type: "success", message: t("subagents.saved", { name: data.subagent.name }) });
        onSaved(data.subagent);
      } else {
        const error = saveErrors.has(data?.error) ? data.error : "saveError";
        notify({ type: "error", message: t(`subagents.${error}`) });
      }
    } catch {
      notify({ type: "error", message: t("subagents.saveError") });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function changeAvatar(avatar: SubagentAvatarInput) {
    const saved = initial?.avatar;
    const unchanged = avatar === null ? !saved : avatar.kind === "preset" && saved?.kind === "preset" && avatar.id === saved.id;
    setForm(current => ({ ...current, avatar: unchanged ? undefined : avatar }));
  }

  return (
    <>
      <SubagentSettingsPage section={section} onSectionChange={setSection} onSubmit={save} onCancel={() => requestLeave(onCancel)}
        saving={saving} busy={knowledgeBusy || avatarBusy}>
        <div role="tabpanel" id="subagent-basics-settings" aria-labelledby="subagent-basics-tab" hidden={section !== "basics"}>
          <div className="flex flex-col gap-5">
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="subagent-name">{t("subagents.name")}</label>
              <div className="flex min-h-10 items-center rounded-[var(--radius-control)] border border-[var(--border)] pl-1.5 transition-[border-color,box-shadow] has-[input:focus-visible]:border-[var(--input-focus-border)] has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-[var(--input-focus-ring)]">
                <SubagentAvatarPicker initial={initial} draft={form.avatar} disabled={saving} onChange={changeAvatar} onBusyChange={setAvatarBusy} />
                <Input id="subagent-name" className="h-9 min-w-0 border-0 px-2.5 focus-visible:ring-0" value={form.name} disabled={saving} required maxLength={SUBAGENT_LIMITS.name} onChange={event => setForm({ ...form, name: event.target.value })} />
              </div>
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="subagent-description">{t("subagents.description")}</label>
              <Input id="subagent-description" value={form.description} disabled={saving} required maxLength={SUBAGENT_LIMITS.description} placeholder={t("subagents.descriptionPlaceholder")} onChange={event => setForm({ ...form, description: event.target.value })} />
            </div>
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor="subagent-prompt">{t("subagents.systemPrompt")}</label>
              <Textarea id="subagent-prompt" rows={6} value={form.systemPrompt} disabled={saving} required maxLength={SUBAGENT_LIMITS.systemPrompt} placeholder={t("subagents.promptPlaceholder")} onChange={event => setForm({ ...form, systemPrompt: event.target.value })} />
            </div>
          </div>
        </div>
        <div role="tabpanel" id="subagent-model-settings" aria-labelledby="subagent-model-tab" hidden={section !== "model"}>
          <SubagentModelSettings model={form.model} thinkingLevel={form.thinkingLevel} disabled={saving}
            onChange={preferences => setForm(current => ({ ...current, ...preferences }))} />
        </div>
        <SubagentCapabilities section={section} grants={form.capabilities ?? []} skillIds={form.skillIds} connectorIds={form.connectorIds} savedSkills={initial?.skills} disabled={saving}
          onChange={capabilities => setForm(current => ({ ...current, capabilities }))}
          onConnectorIdsChange={connectorIds => setForm(current => ({ ...current, connectorIds }))}
          onSkillIdsChange={skillIds => setForm(current => ({ ...current, skillIds }))} />
        <div role="tabpanel" id="subagent-knowledge-settings" aria-labelledby="subagent-knowledge-tab" hidden={section !== "knowledge"}>
          <SubagentKnowledge subagentId={initial?.id} disabled={saving} onBusyChange={setKnowledgeBusy} />
        </div>
      </SubagentSettingsPage>
      <AlertDialog open={discardAction !== null} onOpenChange={open => { if (!open) setDiscardAction(null); }}>
        <AlertDialogContent className="gap-3 p-5">
          <AlertDialogTitle>{t("subagents.discardTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("subagents.discardDescription")}</AlertDialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel>{t("subagents.keepEditing")}</AlertDialogCancel>
            <Button type="button" size="sm" variant="destructive" onClick={() => {
              setDiscardAction(null);
              discardAction?.();
            }}>{t("subagents.discard")}</Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
