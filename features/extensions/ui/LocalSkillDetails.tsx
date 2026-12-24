"use client";

import { useEffect, useState } from "react";
import { DownloadIcon, LayersIcon, MoreHorizontalIcon, Trash2Icon } from "lucide-react";
import type { SkillInfo } from "@/lib/api-types";
import type { LocalSkillContent } from "@/features/extensions/shared/local-skill-content";
import { getFileName } from "@/features/files/shared/file-paths";
import { saveFileAs } from "@/features/files/shared/save-file";
import { useI18n } from "@/hooks/useI18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { LabelTooltip } from "@/components/ui/tooltip";
import { InstalledCapabilityHeader } from "./InstalledCapabilityHeader";
import { InstalledCapabilityResources } from "./InstalledCapabilityResources";
import { ExtensionNotice } from "./ExtensionNotice";
import { LocalSkillPublishDialog, loadSkillPublicationView } from "./LocalSkillPublishDialog";
import type { SkillPublicationView } from "../shared/local-skill-publication";

export function LocalSkillDetails({ skill, cwd, active, busy, saveError, uninstallError, onToggle, onSaved, onUninstall }: {
  skill: SkillInfo;
  cwd: string;
  active: boolean;
  busy: boolean;
  saveError?: string | null;
  uninstallError?: string | null;
  onToggle: () => void;
  onSaved: () => void;
  onUninstall?: () => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [content, setContent] = useState<LocalSkillContent | null>(null);
  const [dialog, setDialog] = useState<"edit" | "uninstall" | null>(null);
  const [publicationView, setPublicationView] = useState<SkillPublicationView | null>(null);
  const [publishBusy, setPublishBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftRevision, setDraftRevision] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [contentError, setContentError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const fileName = getFileName(skill.filePath);
  const url = `/api/skills/content?${new URLSearchParams({ cwd, filePath: skill.filePath })}`;
  useEffect(() => {
    if (!active) { setDialog(null); setPublicationView(null); return; }
    const abort = new AbortController();
    setContentError("");
    setLoading(true);
    void fetch(url, { cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]) }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json() as LocalSkillContent;
      if (!abort.signal.aborted) setContent(data);
    }).catch(() => { if (!abort.signal.aborted) setContentError(t("extensions.contentFailed")); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [active, url, revision, skill.disableModelInvocation, t]);

  async function save() {
    if (!content || saving || !active) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "text/plain;charset=utf-8", "If-Match": draftRevision }, body: draft });
      if (response.status === 409) {
        setRevision(value => value + 1);
        throw new Error(t("extensions.localSkillFileChanged"));
      }
      if (!response.ok) throw new Error(t("extensions.localSkillSaveFailed"));
      setContent(await response.json() as LocalSkillContent);
      setDialog(null);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("extensions.localSkillSaveFailed"));
    } finally { setSaving(false); }
  }

  async function openPublication() {
    if (publishBusy || !active) return;
    setPublishBusy(true);
    setError("");
    try {
      const view = await loadSkillPublicationView(cwd, skill.filePath);
      setPublicationView(view);
    } catch (cause) {
      setError(cause instanceof Error && cause.name !== "TimeoutError" ? cause.message : t("publication.failed"));
    } finally {
      setPublishBusy(false);
    }
  }

  function exportSource() {
    if (!content || !active) return;
    setError("");
    void saveFileAs(fileName, async () => new Blob([content.source], { type: "text/markdown;charset=utf-8" }))
      .catch(cause => setError(cause instanceof Error ? cause.message : t("extensions.contentFailed")));
  }

  const scope = skill.install?.scope ?? skill.sourceInfo.scope ?? skill.sourceInfo.source;
  const autoInvocation = t("extensions.marketAutoInvocation");
  return <article data-installed-management className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-[var(--text)]">
    <header className="max-h-[55%] shrink-0 overflow-y-auto overscroll-contain">
      <InstalledCapabilityHeader name={skill.name} kind="Skill" tags={[]} icon={<span className="grid size-12 shrink-0 place-items-center rounded-[var(--radius-control)] bg-[var(--bg-hover)]"><LayersIcon size={26} strokeWidth={1.75} aria-hidden="true" /></span>} actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={!content || !active || busy || saving || publishBusy || loading || Boolean(contentError)} onClick={() => {
            if (!content) return;
            setDraft(content.source); setDraftRevision(content.revision); setError(""); setDialog("edit");
          }}>{t("extensions.editLocalSkill")}</Button>
          <Button size="sm" disabled={!content || !active || busy || saving || publishBusy || loading || Boolean(contentError)} onClick={() => void openPublication()}>
            {t("extensions.publishToHaze")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger disabled={!active || busy || saving || publishBusy} render={<Button variant="outline" size="icon" className="size-8" aria-label={t("automationUi.moreActions", { name: skill.name })} />}>
              <MoreHorizontalIcon size={16} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuItem disabled={!content || loading || Boolean(contentError)} onClick={exportSource}><DownloadIcon size={15} aria-hidden="true" />{t("extensions.exportLocalSkill")}</DropdownMenuItem>
              {onUninstall && <><DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => { setError(""); setDialog("uninstall"); }}><Trash2Icon size={15} aria-hidden="true" />{t("extensions.uninstall")}</DropdownMenuItem>
              </>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      } />
      <p data-capability-description className="mt-5 whitespace-pre-wrap break-words text-sm leading-6 text-[var(--text-muted)]">{skill.description || t("extensions.marketNoDescription")}</p>
      <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--text-muted)]">
        <div className="inline-flex gap-1.5"><dt>{t("extensions.installScope")}</dt><dd>{t(scope === "project" ? "extensions.project" : scope === "global" || scope === "user" ? "extensions.global" : "extensions.installedSourcePath")}</dd></div>
        <div className="inline-flex min-w-0 gap-1.5"><dt className="shrink-0">{t("extensions.marketSkillFile")}</dt><dd className="break-all font-mono">{skill.filePath}</dd></div>
        {skill.install?.versionHash && <div className="inline-flex gap-1.5"><dt>{t("extensions.marketVersionHash")}</dt><LabelTooltip content={skill.install.versionHash}><dd className="font-mono">{skill.install.versionHash.slice(0, 8)}</dd></LabelTooltip></div>}
      </dl>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4 text-sm">
        <h3 className="font-semibold">{t("extensions.documentation")}</h3>
        <label className="flex items-center gap-2"><span>{autoInvocation}</span><Switch aria-label={autoInvocation} checked={!skill.disableModelInvocation} disabled={!active || busy || saving} onCheckedChange={onToggle} /></label>
      </div>
      {skill.disableModelInvocation && <p className="mt-2 text-xs text-[var(--text-muted)]">{t("i18n.hiddenButInvocable")}</p>}
      <ExtensionNotice message={saveError} type="error" />
      {dialog !== "edit" && <ExtensionNotice message={contentError || error} type="error" action={contentError ? { label: t("context.retry"), onClick: () => setRevision(value => value + 1) } : undefined} />}
    </header>
    {content ? <InstalledCapabilityResources fillAvailableHeight item={{ id: skill.filePath, versionHistory: [] }}
      documents={content.documents} historyDocument={content.changelog} defaultTab={content.documents.quickStart.trim() ? "quickStart" : "readme"} />
      : loading && <p role="status" className="mt-4 text-sm text-[var(--text-muted)]">{t("extensions.contentLoading")}</p>}
    {active && dialog === "edit" && <Dialog open onOpenChange={open => { if (!open && !saving) setDialog(null); }}>
      <DialogContent className="h-[min(680px,85dvh)]">
        <DialogHeader><DialogTitle>{t("extensions.editLocalSkill")}</DialogTitle></DialogHeader>
        <DialogBody className="flex min-h-0 flex-col gap-3 overflow-hidden">
          <label htmlFor="local-skill-source" className="text-sm font-medium">{fileName}</label>
          <Textarea id="local-skill-source" className="min-h-0 flex-1 resize-none overflow-y-auto font-mono text-sm" value={draft} disabled={saving} onChange={event => setDraft(event.target.value)} spellCheck={false} />
          <ExtensionNotice message={error} type="error" />
        </DialogBody>
        <DialogFooter><Button variant="outline" disabled={saving} onClick={() => setDialog(null)}>{t("i18n.cancel")}</Button><Button disabled={saving || !draft.trim() || draft === content?.source} onClick={() => void save()}>{t(saving ? "i18n.saving" : "i18n.save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
    {active && publicationView && (
      <LocalSkillPublishDialog
        cwd={cwd}
        filePath={skill.filePath}
        active={active}
        initialView={publicationView}
        onClose={() => setPublicationView(null)}
      />
    )}
    {active && dialog === "uninstall" && onUninstall && <Dialog open onOpenChange={open => { if (!open && !busy) setDialog(null); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{t("automationUi.confirmUninstall")}</DialogTitle></DialogHeader>
        <DialogBody><p className="text-sm">{t("automationUi.uninstallPrompt", { name: skill.name })}</p><ExtensionNotice message={uninstallError} type="error" /></DialogBody>
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setDialog(null)}>{t("i18n.cancel")}</Button>
          <Button variant="destructive" disabled={busy} onClick={() => { void onUninstall().then(success => { if (success) setDialog(null); }); }}>{t("extensions.uninstall")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
  </article>;
}
