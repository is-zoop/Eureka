import { ArrowUpRightIcon, XIcon } from "lucide-react";
import { AlertDialogCancel, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useI18n } from "@/hooks/useI18n";
import packageInfo from "@/package.json";
import styles from "./DesktopMenus.module.css";

const repository = packageInfo.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
// GitHub publication dates in Beijing, independent of the installer build date.
const releaseDates: Record<string, string> = { "0.9.1": "2026-11-30" };

export function DesktopAboutDetails() {
  const { t, locale } = useI18n();
  const date = releaseDates[packageInfo.version];

  return <>
    <AlertDialogCancel aria-label={t("i18n.close")} className="absolute right-3 top-3 size-7 flex-none border-0 bg-transparent p-0 text-[var(--text-muted)] hover:text-[var(--text)]">
      <XIcon size={16} aria-hidden="true" />
    </AlertDialogCancel>
    <div className="flex items-center gap-[10px] pr-5">
      <div className={styles.aboutLogo} aria-hidden="true" />
      <div>
        <AlertDialogTitle className="text-[17px] leading-6">
          {t("desktop.about")} <span className="ml-1 text-[13px] font-medium text-[var(--text-muted)] tabular-nums">v{packageInfo.version}</span>
        </AlertDialogTitle>
        {date && <AlertDialogDescription className="text-[12px]">
          <time dateTime={date}>{t("desktop.releasedOn", {
            date: new Date(date).toLocaleDateString(locale, { dateStyle: "long", timeZone: "UTC" }),
          })}</time>
        </AlertDialogDescription>}
      </div>
    </div>
    <dl className="mt-4 border-y border-[var(--border)] py-2 text-[13px]">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <dt className="text-[var(--text-muted)]">{t("desktop.piVersion")}</dt>
        <dd className="font-medium tabular-nums">{packageInfo.dependencies["@earendil-works/pi-coding-agent"]}</dd>
      </div>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2">
        <dt className="text-[var(--text-muted)]">GitHub</dt>
        <dd className="min-w-0">
          <a href={repository} target="_blank" rel="noopener noreferrer"
            className="flex items-center gap-1 font-medium [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
            {repository.replace(/^https:\/\//, "")}
            <ArrowUpRightIcon size={14} className="shrink-0" aria-hidden="true" />
          </a>
        </dd>
      </div>
    </dl>
    <div className="mt-3 text-center text-[12px] text-[var(--text-muted)]">© 2026 is-zoop</div>
  </>;
}
