"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircleIcon, SparklesIcon } from "lucide-react";
import type { AutomationAppEditValues } from "@/features/automation/shared/automation-app";
import { PUBLICATION_AI_MAX_TIMEOUT_MS } from "@/features/automation/publication/automation-publication-ai-settings";
import { AutomationAppMetadataFields } from "@/features/automation/ui/AutomationAppMetadataFields";
import { AutomationPublicationDocument } from "@/features/automation/ui/AutomationPublicationDocument";
import { NotificationNotice } from "@/features/workspace/ui/Notifications";
import { notify } from "@/features/workspace/shared/notification-store";
import { useI18n } from "@/hooks/useI18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { SkillPublicationAction, SkillPublicationDraft, SkillPublicationView } from "../shared/local-skill-publication";

interface Props {
  cwd: string;
  filePath: string;
  active: boolean;
  initialView: SkillPublicationView | null;
  onClose: () => void;
}

const publicationActionClassName = "border border-transparent bg-black text-white hover:bg-black hover:opacity-100 dark:bg-white dark:text-black dark:hover:bg-white";

export async function loadSkillPublicationView(cwd: string, filePath: string): Promise<SkillPublicationView> {
  const query = new URLSearchParams({ cwd, filePath });
  const response = await fetch(`/api/skills/publication?${query}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(45000),
  });
  const data = await response.json().catch(() => null) as (SkillPublicationView & { error?: string }) | null;
  if (!response.ok || !data) {
    throw new Error(data?.error ?? "Unable to load skill publication data");
  }
  return data;
}

export function LocalSkillPublishDialog({ initialView, ...props }: Props) {
  return initialView ? <SkillPublicationDialog {...props} initialView={initialView} /> : null;
}

function SkillPublicationDialog({
  cwd,
  filePath,
  active,
  initialView,
  onClose,
}: Omit<Props, "initialView"> & { initialView: SkillPublicationView }) {
  const { t, locale } = useI18n();
  const [view, setView] = useState(initialView);
  const [draft, setDraft] = useState<SkillPublicationDraft>(initialView.draft);
  const [tags, setTags] = useState(initialView.draft.tags.join(", "));
  const [busy, setBusy] = useState(false);
  const [readingIcon, setReadingIcon] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [allowLive, setAllowLive] = useState(false);
  const [tab, setTab] = useState<"basic" | "quickStart" | "readme">("basic");
  const alive = useRef(true);
  const operation = useRef(false);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);

  function accept(data: SkillPublicationView) {
    if (alive.current) {
      setView(data);
      setDraft(data.draft);
      setTags(data.draft.tags.join(", "));
      setAllowLive(false);
    }
  }

  async function act(action: SkillPublicationAction | "refresh") {
    if (operation.current || busy || readingIcon || !active) return;
    operation.current = true;
    setBusy(true);
    setGenerating(action === "generate");
    const abort = new AbortController();
    controller.current = abort;
    try {
      if (action === "refresh") {
        const data = await loadSkillPublicationView(cwd, filePath);
        if (alive.current) {
          accept(data);
          notify({ type: "success", message: t("publication.done.refresh") });
        }
        return;
      }
      const response = await fetch("/api/skills/publication", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          filePath,
          cloudSessionId: view.cloudSessionId,
          action,
          draft,
          digest: view.digest,
          locale,
          allowLiveMetadata: allowLive,
        }),
        signal: AbortSignal.any([
          abort.signal,
          AbortSignal.timeout(action === "generate" ? PUBLICATION_AI_MAX_TIMEOUT_MS + 60000 : 180000),
        ]),
      });
      const data = await response.json().catch(() => null) as (SkillPublicationView & { error?: string }) | null;
      if (!response.ok || !data) throw new Error(data?.error ?? t("publication.failed"));
      if (!alive.current) return;
      accept(data);
      notify({ type: "success", message: t("publication.done." + action) });
    } catch (error) {
      if (alive.current) {
        notify({
          type: "error",
          message: error instanceof Error && error.name !== "TimeoutError" ? error.message : t("publication.failed"),
        });
        try {
          const data = await loadSkillPublicationView(cwd, filePath);
          if (alive.current) accept(data);
        } catch {
          // Keep original error visible
        }
      }
    } finally {
      operation.current = false;
      if (alive.current) {
        setBusy(false);
        setGenerating(false);
      }
    }
  }

  const dirty = JSON.stringify(view.draft) !== JSON.stringify(draft);
  const locked = busy || readingIcon || !active || view.retryPending;
  const remote = view.remote;
  const status = remote?.pending_status ?? remote?.status;
  const canEdit = !status || ["draft", "rejected", "published", "offline"].includes(status);
  const versionLocked = locked || !canEdit || Boolean(remote && (remote.pending_version || !remote.published_version));

  const metadata: AutomationAppEditValues = {
    displayName: draft.name,
    description: draft.description,
    categoryId: draft.categoryId,
    tags: draft.tags,
    icon: draft.icon ?? null,
  };

  function change<K extends keyof SkillPublicationDraft>(key: K, value: SkillPublicationDraft[K]) {
    setDraft(old => ({ ...old, [key]: value }));
  }

  function changeMetadata(patch: Partial<AutomationAppEditValues>) {
    setDraft(old => ({
      ...old,
      ...(patch.displayName !== undefined ? { name: patch.displayName } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...("icon" in patch ? { icon: patch.icon ?? undefined } : {}),
    }));
  }

  const star = <span className="text-[var(--danger)]" aria-hidden="true">*</span>;
  const needsHigherVersion = Boolean(
    remote?.published_version
    && !remote.pending_version
    && !view.canPublish
    && draft.version === remote.published_version
    && !allowLive,
  );

  return (
    <Dialog open disablePointerDismissal onOpenChange={open => { if (!open && !busy && !readingIcon) onClose(); }}>
      <DialogContent className="h-[min(720px,85dvh)]">
        <DialogHeader>
          <DialogTitle>{t("publication.skillDialogTitle")}</DialogTitle>
        </DialogHeader>

        <NotificationNotice
          message={view.retryPending ? t("publication.pending") : null}
          type="warning"
          action={{ label: t("publication.retry"), onClick: () => { void act("retry"); } }}
        />
        <NotificationNotice message={remote?.review_comment} type="warning" />
        <NotificationNotice message={needsHigherVersion ? t("publication.bumpSkillVersion") : null} type="info" />

        <Tabs value={tab} onValueChange={value => setTab(value as typeof tab)} className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3">
            <TabsList>
              <TabsTrigger value="basic" disabled={readingIcon}>{t("publication.basicInfo")}</TabsTrigger>
              <TabsTrigger value="quickStart" disabled={readingIcon}>{t("publication.quickStart")}</TabsTrigger>
              <TabsTrigger value="readme" disabled={readingIcon}>{t("publication.readme")}</TabsTrigger>
            </TabsList>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto min-w-28 gap-1.5"
              disabled={locked || !canEdit}
              aria-busy={generating}
              onClick={() => void act("generate")}
            >
              {generating ? <LoaderCircleIcon size={14} className="animate-spin" aria-hidden="true" /> : <SparklesIcon size={14} aria-hidden="true" />}
              {t(generating ? "publication.generating" : "publication.generate")}
            </Button>
          </div>

          <DialogBody className={tab === "basic" ? undefined : "flex flex-col overflow-hidden"}>
            <TabsContent value="basic">
              <FieldGroup>
                <AutomationAppMetadataFields
                  values={metadata}
                  tags={tags}
                  categories={view.context.categories}
                  disabled={locked || !canEdit}
                  idPrefix="skill-publish"
                  layout="publish"
                  iconMaxBytes={view.context.uploads.icon_max_bytes}
                  onChange={changeMetadata}
                  onTagsChange={value => {
                    setTags(value);
                    change("tags", value.split(/[,，]/));
                  }}
                  onError={message => { if (message) notify({ type: "error", message }); }}
                  onReadingIcon={setReadingIcon}
                  nameAside={
                    <Field>
                      <FieldLabel htmlFor="skill-publish-code">{t("publication.code")}{star}</FieldLabel>
                      <Input
                        id="skill-publish-code"
                        required
                        minLength={3}
                        maxLength={50}
                        value={draft.code}
                        disabled={locked || !canEdit || Boolean(remote)}
                        onChange={e => change("code", e.target.value)}
                      />
                    </Field>
                  }
                  nameEnd={
                    <Field>
                      <FieldLabel htmlFor="skill-publish-version">{t("automationUi.version")}{star}</FieldLabel>
                      <Input
                        id="skill-publish-version"
                        required
                        maxLength={40}
                        placeholder="1.0.0"
                        value={draft.version}
                        disabled={versionLocked}
                        onChange={e => change("version", e.target.value)}
                      />
                    </Field>
                  }
                />

                {remote?.published_version && (
                  <Field>
                    <FieldLabel htmlFor="skill-publish-changelog">
                      {t("publication.changelog")}{draft.version !== remote.published_version && star}
                    </FieldLabel>
                    <Textarea
                      id="skill-publish-changelog"
                      required={draft.version !== remote.published_version}
                      rows={3}
                      maxLength={5000}
                      value={draft.changelog}
                      disabled={locked || !canEdit}
                      onChange={e => change("changelog", e.target.value)}
                    />
                  </Field>
                )}

                {(status || view.retryPending) && (
                  <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                    <span>{status ? t("publication.status." + status) : ""}</span>
                    <div className="flex gap-2">
                      {view.retryPending && (
                        <Button type="button" size="sm" variant="outline" disabled={busy || !active} onClick={() => void act("retry")}>
                          {t("publication.retry")}
                        </Button>
                      )}
                      <Button type="button" size="sm" variant="ghost" disabled={busy || readingIcon || !active} onClick={() => void act("refresh")}>
                        {t("publication.refresh")}
                      </Button>
                    </div>
                  </div>
                )}

                {remote?.is_listed && canEdit && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={allowLive}
                      disabled={locked}
                      onChange={e => setAllowLive(e.target.checked)}
                    />
                    <span>{t("publication.liveMetadata")}</span>
                  </label>
                )}
              </FieldGroup>
            </TabsContent>

            <TabsContent value="quickStart" className="flex min-h-0 flex-1 flex-col">
              <AutomationPublicationDocument
                id="skill-publish-quickStart"
                title={t("publication.quickStart")}
                value={draft.quickStart}
                maxLength={100000}
                disabled={locked || !canEdit}
                onChange={value => change("quickStart", value)}
              />
            </TabsContent>

            <TabsContent value="readme" className="flex min-h-0 flex-1 flex-col">
              <AutomationPublicationDocument
                id="skill-publish-readme"
                title={t("publication.readme")}
                value={draft.readme}
                maxLength={200000}
                disabled={locked || !canEdit}
                onChange={value => change("readme", value)}
              />
            </TabsContent>
          </DialogBody>
        </Tabs>

        <DialogFooter className="flex-wrap items-center [&>button]:box-border [&>button]:h-10">
          <Button variant="outline" disabled={busy || readingIcon} onClick={onClose}>
            {t("automationUi.cancel")}
          </Button>
          {view.canOffline && (
            <Button variant="destructive" disabled={locked} onClick={() => void act("offline")}>
              {t("publication.offline")}
            </Button>
          )}
          <Button variant="outline" disabled={locked || !dirty || !canEdit} onClick={() => void act("draft")}>
            {t("publication.localDraft")}
          </Button>
          <Button
            className={publicationActionClassName}
            disabled={locked || !canEdit || !(view.canSave || (allowLive && view.context.actions.update && view.context.actions.create))}
            onClick={() => void act("save")}
          >
            {t("publication.saveSkill")}
          </Button>
          {view.canSubmit && (
            <Button className={publicationActionClassName} disabled={locked || dirty} onClick={() => void act("submit-review")}>
              {t("publication.submit")}
            </Button>
          )}
          {view.canPublish && (
            <Button className={publicationActionClassName} disabled={locked || dirty} onClick={() => void act("publish")}>
              {t("publication.publishSkill")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
