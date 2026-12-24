"use client";

import { useEffect, useId, useRef, useState, type Ref } from "react";
import { AlertCircleIcon, CheckCircle2Icon, CheckIcon, DownloadIcon, LoaderCircleIcon } from "lucide-react";
import { useDesktopUpdater } from "@/features/workspace/client/useDesktopUpdater";
import { useI18n } from "@/hooks/useI18n";
import { DESKTOP_UPDATE_OPEN_EVENT, desktopUpdateController, hasDesktopUpdate, updateBusy, updateErrorKey, type UpdateView } from "@/features/workspace/platform/desktop-update-controller";
import { APP_VERSION } from "@/server/desktop/app-update";
import { LabelTooltip } from "./LabelTooltip";
import { MarkdownBody } from "../../../components/content/MarkdownBody";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import styles from "./DesktopUpdateButton.module.css";

function formatBytes(bytes: number, locale: string) {
  const unit = bytes >= 1024 ** 3 ? "GB" : bytes >= 1024 ** 2 ? "MB" : "KB";
  const divisor = unit === "GB" ? 1024 ** 3 : unit === "MB" ? 1024 ** 2 : 1024;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / divisor)} ${unit}`;
}

function InstallUpdate({ version, confirmInstall }: { version: string; confirmInstall: (version: string) => void }) {
  const { t } = useI18n();
  const cancelRef = useRef<HTMLButtonElement>(null);
  return <AlertDialog>
    <AlertDialogTrigger render={<Button size="sm" />}>{t("updates.install")}</AlertDialogTrigger>
    <AlertDialogContent initialFocus={cancelRef} className="w-[min(380px,calc(100vw-32px))] max-h-[90dvh] gap-3 overflow-y-auto p-5">
      <AlertDialogTitle>{t("updates.confirmTitle", { version })}</AlertDialogTitle>
      <AlertDialogDescription>{t("updates.confirmBody")}</AlertDialogDescription>
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        <AlertDialogCancel ref={cancelRef} className="flex-none">{t("i18n.cancel")}</AlertDialogCancel>
        <Button size="sm" onClick={() => confirmInstall(version)}>{t("updates.confirmAction")}</Button>
      </div>
    </AlertDialogContent>
  </AlertDialog>;
}

export function DesktopUpdateContent({ view, run, confirmInstall, close }: {
  view: UpdateView;
  run: (action: "check" | "download") => void;
  confirmInstall: (version: string) => void;
  close: () => void;
}) {
  const { t, locale } = useI18n();
  const notesTitleId = useId();
  const { state, pending, error, loading } = view;
  const busy = updateBusy(view);
  const disabled = state?.enabled === false;
  const phase = pending === "check" ? "checking" : pending === "download" ? "downloading" : pending === "install" ? "installing" : state?.phase ?? "idle";
  const version = hasDesktopUpdate(view) ? state?.version : null;
  const ready = Boolean(version && state?.readyToInstall);
  const downloading = phase === "downloading";
  const available = version && !busy && !ready && !error;
  const percent = state?.totalBytes ? Math.max(0, Math.min(100, Math.floor(state.downloadedBytes / state.totalBytes * 100))) : null;
  const heading = disabled ? "updates.disabledTitle" : loading ? "updates.loading" : error ? "updates.failed"
    : phase === "checking" ? "updates.checking" : phase === "installing" ? "updates.installing" : downloading ? "updates.downloading"
    : ready ? "updates.ready" : version ? "updates.available" : phase === "upToDate" ? "updates.upToDate" : "updates.welcome";
  const description = disabled ? "updates.disabled" : phase === "installing" ? "updates.installingDescription"
    : state?.retryAttempt && (phase === "checking" || downloading) ? (downloading ? "updates.retryingDownload" : "updates.retryingCheck")
    : downloading ? "updates.downloadDescription" : null;
  const actionLabel = version ? (error ? "updates.retryDownload" : "updates.download")
    : error ? "updates.retry" : phase === "upToDate" ? "updates.recheck" : "updates.check";
  return <>
    <DialogHeader className="mx-[23px] flex items-center gap-[10px] px-0 pb-4 pr-6 pt-[22px]">
      <div className={styles.logo} aria-hidden="true" />
      <div>
        <DialogTitle className="text-[17px] font-semibold">{t("updates.title")}</DialogTitle>
        <DialogDescription className="mt-0 text-[12px]">{t("updates.current", { version: state?.currentVersion ?? APP_VERSION })}</DialogDescription>
      </div>
    </DialogHeader>
    <DialogBody className="flex-auto px-[23px] py-[18px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={styles.headline} role="status" aria-live="polite">
          {busy ? <LoaderCircleIcon size={17} aria-hidden="true" className={styles.spin} />
            : error ? <AlertCircleIcon size={17} aria-hidden="true" className="text-[var(--danger)]" />
            : ready || phase === "upToDate" ? <CheckCircle2Icon size={17} aria-hidden="true" className="text-[var(--status-success)]" /> : null}
          {t(heading, { version: version ?? "" })}
        </h3>
        {available && state?.publishedAtMs != null && <span className="text-[12px] text-[var(--text-muted)]">
          {new Date(state.publishedAtMs).toLocaleDateString(locale, { dateStyle: "long", timeZone: "Asia/Shanghai" })}
        </span>}
      </div>
      {error ? <div role="alert" className={styles.error}>{t(updateErrorKey(error))}</div>
        : description && <p className={styles.description} role="status">{t(description, { attempt: state?.retryAttempt ?? 0 })}</p>}
      {downloading && <div>
        <div className={styles.progress} role="progressbar" aria-label={t("updates.downloadProgress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}><div className={`${styles.fill}${percent === null ? ` ${styles.indeterminate}` : ""}`} style={percent === null ? undefined : { width: `${percent}%` }} /></div>
        <div className={styles.size}><span>{formatBytes(state?.downloadedBytes ?? 0, locale)}{state?.totalBytes ? ` / ${formatBytes(state.totalBytes, locale)}` : ""}</span><span>{percent === null ? t("updates.connecting") : `${percent}%`}</span></div>
      </div>}
      {available && state?.notes?.trim() && <section className={styles.notes}>
        <h4 id={notesTitleId} className={styles.notesTitle}>{t("updates.notes")}</h4>
        <div className={styles.notesScroll} role="region" aria-labelledby={notesTitleId} tabIndex={0}>
          <MarkdownBody className={styles.notesBody} isStreaming={false}>{state.notes}</MarkdownBody>
        </div>
      </section>}
    </DialogBody>
    {!disabled && (!busy || downloading) && <DialogFooter className="flex-wrap border-0 px-[23px] pb-[22px] pt-1">
      {(version || downloading) && <Button size="sm" variant="outline" onClick={close}>{t(downloading ? "updates.background" : "updates.later")}</Button>}
      {!busy && (ready && version
        ? <InstallUpdate key={version} version={version} confirmInstall={confirmInstall} />
        : <Button size="sm" variant={phase === "upToDate" ? "outline" : "default"} onClick={() => run(version ? "download" : "check")}>{t(actionLabel)}</Button>)}
    </DialogFooter>}
  </>;
}

export function DesktopUpdateTrigger({ view, onClick, buttonRef }: { view: UpdateView; onClick: () => void; buttonRef?: Ref<HTMLButtonElement> }) {
  const { t } = useI18n();
  if (!hasDesktopUpdate(view)) return null;
  const busy = updateBusy(view);
  const ready = Boolean(view.state?.readyToInstall);
  const phase = view.pending === "install" ? "installing" : view.pending === "download" ? "downloading" : view.state?.phase;
  const percent = view.state?.totalBytes ? Math.max(0, Math.min(100, Math.floor(view.state.downloadedBytes / view.state.totalBytes * 100))) : null;
  const tooltip = busy ? phase === "downloading" ? `${t("updates.downloading")}${percent === null ? "" : ` ${percent}%`}` : t(phase === "installing" ? "updates.installing" : "updates.inProgress") : t("updates.viewVersion", { version: view.state!.version! });
  return <LabelTooltip content={tooltip} side="right"><button ref={buttonRef} type="button" className={styles.trigger} aria-label={tooltip} aria-busy={busy} data-desktop-update-trigger onClick={onClick}>
    <span className={styles.badge} aria-hidden="true">{busy ? <LoaderCircleIcon size={14} className={styles.spin} /> : ready ? <CheckIcon size={14} strokeWidth={2} /> : <DownloadIcon size={14} strokeWidth={2} />}</span>
    {!busy && <span className={styles.dot} aria-hidden="true" />}
  </button></LabelTooltip>;
}

export function DesktopUpdateButton() {
  const view = useDesktopUpdater();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const openFromHelp = () => { setOpen(true); desktopUpdateController.requestCheck(); };
    window.addEventListener(DESKTOP_UPDATE_OPEN_EVENT, openFromHelp);
    return () => window.removeEventListener(DESKTOP_UPDATE_OPEN_EVENT, openFromHelp);
  }, []);

  const popup = useRef<HTMLDivElement>(null);
  if (!view.host) return null;
  return <Dialog open={open} onOpenChange={setOpen}>
    <DesktopUpdateTrigger view={view} buttonRef={trigger} onClick={() => setOpen(true)} />
    <DialogContent ref={popup} initialFocus={popup} className="w-[min(456px,calc(100vw-32px))] max-h-[calc(100dvh-32px)] overflow-y-auto" finalFocus={hasDesktopUpdate(view) ? trigger : undefined}>
      <DesktopUpdateContent view={view} run={view.run} confirmInstall={view.confirmInstall} close={() => setOpen(false)} />
    </DialogContent>
  </Dialog>;
}
