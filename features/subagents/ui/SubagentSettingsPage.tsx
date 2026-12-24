"use client";

import { type FormEventHandler, type ReactNode, useId } from "react";
import { SettingsLayout } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "@/hooks/useI18n";
import { cn } from "@/lib/utils";

const sections = [
  { id: "basics", label: "subagents.configBasics" },
  { id: "model", label: "subagents.model" },
  { id: "skills", label: "extensions.skills" },
  { id: "connectors", label: "extensions.mcp" },
  { id: "plugins", label: "subagents.capabilityPlugins" },
  { id: "knowledge", label: "subagents.configKnowledge" },
] as const;

export function SubagentSettingsPage({ section, onSectionChange, onSubmit, onCancel, saving, busy, children }: {
  section: string;
  onSectionChange: (section: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onCancel: () => void;
  saving: boolean;
  busy: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const formId = useId();
  const scrollInChildren = section === "skills" || section === "connectors" || section === "plugins" || section === "knowledge";
  return <SettingsLayout
    scrollKey={section}
    scrollInChildren={scrollInChildren}
    navigation={<Tabs value={section} onValueChange={onSectionChange}>
      <TabsList aria-label={t("subagents.configTypes")} className="h-auto max-w-full flex-wrap justify-start">
        {sections.map(({ id, label }) => <TabsTrigger key={id} value={id} id={`subagent-${id}-tab`} aria-controls={`subagent-${id}-settings`}>{t(label)}</TabsTrigger>)}
      </TabsList>
    </Tabs>}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" onClick={onCancel} disabled={saving || busy}>{t("chat.cancel")}</Button>
      <Button type="submit" form={formId} disabled={saving || busy}>{t(saving ? "subagents.saving" : "subagents.save")}</Button>
    </div>}
  >
    <form id={formId} className={cn("flex flex-col gap-5", scrollInChildren && "min-h-0 flex-1")} noValidate onSubmit={onSubmit}>{children}</form>
  </SettingsLayout>;
}
