"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ArrowUpRightIcon, DownloadIcon, MoreHorizontalIcon, Trash2Icon } from "lucide-react";
import { AutomationAppIcon } from "@/features/automation/ui/AutomationAppIcon";
import { AutomationAppEdit } from "@/features/automation/ui/AutomationAppEdit";
import { AutomationAppPublish } from "@/features/automation/ui/AutomationAppPublish";
import { loadPublicationView } from "@/features/automation/publication/automation-publication-client";
import type { PublicationView } from "@/features/automation/publication/automation-publication";
import type { AutomationPluginPreview } from "@/features/automation/shared/automation-plugin-preview";
import { readAutomationResponse } from "@/features/automation/shared/automation-response";
import type { LocalAutomationPluginTarget } from "@/features/extensions/shared/installed-capabilities";
import { saveFileAs } from "@/features/files/shared/save-file";
import { notify } from "@/features/workspace/shared/notification-store";
import { useI18n } from "@/hooks/useI18n";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InstalledCapabilityHeader } from "./InstalledCapabilityHeader";
import { InstalledCapabilityResources } from "./InstalledCapabilityResources";
import { ExtensionNotice } from "./ExtensionNotice";
import { RemovalDialog } from "./RemovalDialog";

export function LocalAutomationPluginDetails({ name, disabled, target, active, onChanged, onUninstalled }: {
  name: string;
  disabled: boolean;
  target: LocalAutomationPluginTarget;
  active: boolean;
  onChanged: () => void;
  onUninstalled: () => void;
}) {
  const { t } = useI18n();
  const { app, identity } = target;
  const { ownerKey, runtimeId } = identity;
  const [preview, setPreview] = useState<AutomationPluginPreview | null>(null);
  const [dialog, setDialog] = useState<"edit" | "uninstall" | null>(null);
  const [publicationView, setPublicationView] = useState<PublicationView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const pending = useRef(false);
  const alive = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!active) {
      setDialog(null);
      setPublicationView(null);
      return;
    }
    const abort = new AbortController();
    const query = new URLSearchParams({ ownerKey, runtimeId });
    setLoading(true);
    setPreviewError("");
    void (async () => {
      try {
        const response = await fetch(`/api/automation/apps/${encodeURIComponent(app.id)}/preview?${query}`, {
          cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
        });
        const fallback = t("extensions.contentFailed");
        const data = await readAutomationResponse<AutomationPluginPreview>(response, fallback, fallback);
        if (data.ownerKey !== ownerKey || data.runtimeId !== runtimeId || data.install.id !== app.id) throw new Error(t("automationUi.identityChanged"));
        if (!abort.signal.aborted) setPreview(data);
      } catch (cause) {
        if (!abort.signal.aborted) setPreviewError(cause instanceof Error && cause.name !== "TimeoutError" ? cause.message : t("extensions.contentFailed"));
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    })();
    return () => abort.abort();
  }, [active, app.id, app.revision, ownerKey, runtimeId, refresh, t]);

  const isCurrent = () => alive.current && activeRef.current;
  async function work(operation: () => Promise<void>, reportInDialog = false) {
    if (!isCurrent() || pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
      return true;
    } catch (cause) {
      if (!isCurrent()) return false;
      const message = cause instanceof Error && cause.name !== "TimeoutError" ? cause.message : t("automationUi.retryOperation");
      if (reportInDialog) throw new Error(message);
      setError(message);
      return false;
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }

  function openPublication() {
    void work(async () => {
      const query = new URLSearchParams({ ...identity, metadata: "latest" });
      const view = await loadPublicationView(`/api/automation/apps/${encodeURIComponent(app.id)}/publication?${query}`);
      if (view.ownerKey !== ownerKey || view.runtimeId !== runtimeId) throw new Error(t("automationUi.identityChanged"));
      if (isCurrent()) setPublicationView(view);
    });
  }

  function exportPackage() {
    if (!preview) return;
    const { name: packageName, version } = preview.manifest;
    const query = new URLSearchParams({ ...identity, id: app.id, version });
    void work(async () => {
      await saveFileAs(`${packageName}-${version}.zip`, async () => {
        const response = await fetch(`/api/automation/apps/package?${query}`, { cache: "no-store", signal: AbortSignal.timeout(30000) });
        if (!response.ok) {
          const fallback = t("automationUi.retryOperation");
          await readAutomationResponse(response, fallback, fallback);
        }
        return response.blob();
      }, isCurrent);
    });
  }

  function uninstall() {
    if (!preview) return Promise.resolve(false);
    return work(async () => {
      const response = await fetch("/api/automation/apps", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...identity, action: "uninstall", id: app.id, revision: preview.install.revision }),
        signal: AbortSignal.timeout(30000),
      });
      const fallback = t("automationUi.retryOperation");
      const result = await readAutomationResponse<{ ok?: boolean; warning?: string }>(response, fallback, fallback);
      if (!result.ok) throw new Error(fallback);
      onChanged();
      if (isCurrent()) onUninstalled();
      notify({ type: result.warning ? "warning" : "success", message: result.warning ?? t("extensions.automationPluginUninstalled") });
    }, true);
  }

  const publication = preview?.publication;
  const version = preview?.manifest.version ?? app.activeVersion;
  const versionHistory = publication?.changelog.trim() && preview
    ? [{ version, createdAt: preview.install.versions.find(entry => entry.version === version)?.installedAt ?? preview.install.updatedAt, changelog: publication.changelog }]
    : [];
  const actionsDisabled = !active || busy || loading || !preview || Boolean(previewError);
  const fallbackIcon = <AutomationAppIcon app={app} identity={identity} size={48} className="rounded-[var(--radius-control)] bg-[var(--bg-hover)] text-[var(--text-muted)]" />;
  const icon = publication?.icon ? <Image unoptimized src={`data:${publication.icon.type};base64,${publication.icon.data}`} alt="" width={48} height={48}
    className="h-12 w-12 shrink-0 rounded-[var(--radius-control)] bg-[var(--bg-hover)] object-contain" /> : fallbackIcon;

  return <div className="flex h-full min-h-0 flex-col overflow-hidden px-4 pb-6 pt-4 sm:px-8">
    <article data-installed-management className="flex min-h-0 min-w-0 flex-1 flex-col text-[var(--text)]">
      <header className="max-h-[55%] shrink-0 overflow-y-auto overscroll-contain">
        <InstalledCapabilityHeader name={publication?.name || name} icon={icon} kind="Plugin" tags={publication?.tags ?? []} actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={actionsDisabled} onClick={() => setDialog("edit")}>{t("automationUi.editInfo")}</Button>
            <Button size="sm" disabled={actionsDisabled} onClick={openPublication}>{t("extensions.publishToHaze")}</Button>
            <DropdownMenu>
              <DropdownMenuTrigger disabled={!active || busy} render={<Button variant="outline" size="icon" className="size-8" aria-label={t("automationUi.moreActions", { name })} />}>
                <MoreHorizontalIcon size={16} aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-44">
                <DropdownMenuItem onClick={() => window.dispatchEvent(new CustomEvent("eureka:open-automation-app", { detail: { id: app.id } }))}>
                  <ArrowUpRightIcon size={15} aria-hidden="true" />{t("extensions.openInAutomation")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={actionsDisabled} onClick={exportPackage}><DownloadIcon size={15} aria-hidden="true" />{t("extensions.exportAutomationPlugin")}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={actionsDisabled} onClick={() => setDialog("uninstall")}><Trash2Icon size={15} aria-hidden="true" />{t("extensions.uninstall")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        } />
        <p data-capability-description className="mt-5 whitespace-pre-wrap break-words text-sm leading-6 text-[var(--text-muted)]">
          {publication?.description || app.description || t("extensions.marketNoDescription")}
        </p>
        {publication?.category && <dl data-capability-attribution className="mt-3 flex gap-1.5 text-xs text-[var(--text-muted)]">
          <dt>{t("extensions.businessCategory")}</dt><dd>{publication.category}</dd>
        </dl>}
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-[var(--border)] pt-4 text-sm">
          <h3 className="font-semibold">{t("extensions.publicationPreview")}</h3>
          <span className="tabular-nums">V{version.replace(/^v/i, "")}</span>
          <span className="text-[var(--text-muted)]">{t(disabled ? "automationUi.disabled" : "automationUi.enabled")}</span>
          {publication && !publication.fromDraft && <span className="text-xs text-[var(--text-muted)]">{t("extensions.previewLocalMetadata")}</span>}
        </div>
        <ExtensionNotice message={error || previewError} type="error" action={previewError ? { label: t("context.retry"), onClick: () => setRefresh(value => value + 1) } : undefined} />
      </header>
      {preview ? <InstalledCapabilityResources fillAvailableHeight item={{ id: app.id, versionHistory }} documents={{ quickStart: preview.publication.quickStart, readme: preview.publication.readme }} />
        : loading && <p role="status" className="mt-4 text-sm text-[var(--text-muted)]">{t("extensions.contentLoading")}</p>}
    </article>
    {active && preview && dialog === "edit" && <AutomationAppEdit detail={preview} index={identity} active={active} onSaved={() => { onChanged(); setRefresh(value => value + 1); }} onClose={() => setDialog(null)} />}
    {active && publicationView && <AutomationAppPublish appId={app.id} index={identity} active={active} initialView={publicationView}
      onClose={() => { setPublicationView(null); setRefresh(value => value + 1); }} />}
    {active && <RemovalDialog open={dialog === "uninstall"} name={name} busy={busy} onClose={() => setDialog(null)} onConfirm={uninstall} />}
  </div>;
}
