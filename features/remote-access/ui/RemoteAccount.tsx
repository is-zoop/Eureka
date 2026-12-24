"use client";

import { useEffect, useState } from "react";
import { ChartLineIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LabelTooltip } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SubscriptionQuotas } from "@/features/settings/shared/subscription-quotas";
import { QuotaWindow } from "@/features/settings/ui/SubscriptionQuotaWindow";
import sidebarStyles from "@/features/workspace/ui/Sidebar.module.css";
import { useI18n } from "@/hooks/useI18n";
import { GUEST_AVATAR_URL } from "@/lib/auth/guest";
import type { RemoteAccountProfile } from "../shared/types";
import { isRemoteUnauthorized, remoteRequest } from "./remote-client";
import styles from "./RemoteWorkspace.module.css";

export function RemoteAccount({ unauthorized }: { unauthorized: () => void }) {
  const { t } = useI18n();
  const [profile, setProfile] = useState<RemoteAccountProfile | null>();
  const [failedAvatar, setFailedAvatar] = useState<string>();
  const [profileFailed, setProfileFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [showQuotas, setShowQuotas] = useState(false);
  const [quotas, setQuotas] = useState<SubscriptionQuotas>();
  const [quotaError, setQuotaError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void remoteRequest<{ user: RemoteAccountProfile | null }>("/account", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setProfile(data.user);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (isRemoteUnauthorized(error)) unauthorized();
      else setProfileFailed(true);
    });
    return () => controller.abort();
  }, [unauthorized]);

  useEffect(() => {
    if (!open || !showQuotas) return;
    const controller = new AbortController();
    void remoteRequest<SubscriptionQuotas>("/account?view=quota", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setQuotas(data);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (isRemoteUnauthorized(error)) unauthorized();
      else setQuotaError(true);
    });
    return () => controller.abort();
  }, [open, showQuotas, retry, unauthorized]);

  const name = profile?.name || t(profile === null ? "account.guest" : profileFailed ? "remote.desktopAccount" : "account.loading");
  const status = profile === null ? t("account.notLoggedIn") : profile ? profile.email || t("account.emailUnavailable") : "";
  const avatar = profile === undefined ? null : (profile?.avatarUrl && profile.avatarUrl !== failedAvatar
    ? profile.avatarUrl : GUEST_AVATAR_URL);
  const identity = <>
    <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--bg-hover)]">
      {avatar
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={avatar} alt="" width={32} height={32} className="size-8 object-cover" referrerPolicy="no-referrer"
            onError={() => { if (avatar !== GUEST_AVATAR_URL) setFailedAvatar(avatar); }} />
        : null}
    </span>
    <span className="min-w-0 flex-1 text-start">
      <span className={`${sidebarStyles.accountName} block truncate`}>{name}</span>
      {status && <LabelTooltip content={profile?.email ?? null}><span className={`${sidebarStyles.accountEmail} block truncate`}>{status}</span></LabelTooltip>}
    </span>
  </>;

  return <footer className={`${styles.accountFooter} shrink-0 border-t`}>
    <Popover open={open} modal={false} onOpenChange={next => {
      setOpen(next);
      if (!next) { setShowQuotas(false); setQuotaError(false); }
    }}>
      <PopoverTrigger type="button" aria-label={t("remote.desktopAccount")}
        className="flex min-h-10 w-full items-center gap-2 rounded-md px-2 text-[var(--text)] hover:bg-[var(--bg-hover)]">
        {identity}
      </PopoverTrigger>
      <PopoverContent initialFocus={false} align="start" side="top" aria-label={t("remote.desktopAccount")}
        className={`${styles.surface} ${styles.anchorMenu} max-h-[var(--available-height)] overflow-y-auto p-2`}>
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-2 py-2">{identity}</div>
        <button type="button" aria-expanded={showQuotas}
          onClick={() => { setShowQuotas(value => !value); setQuotaError(false); }}
          className="mt-1 flex min-h-10 w-full items-center gap-2 rounded-md px-2 text-start text-[13px] hover:bg-[var(--bg-hover)]">
          <ChartLineIcon size={15} aria-hidden="true" />
          <span className="flex-1">{t("subscriptions.title")}</span>
          <span aria-hidden="true" className="text-[var(--text-muted)]">{showQuotas ? "⌄" : "›"}</span>
        </button>
        {showQuotas && <div className="min-w-0 border-t border-[var(--border)] px-2 py-2">
          {quotaError && <div role="alert" className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            {t("subscriptions.loadFailed")}
            <Button size="sm" type="button" variant="ghost" onClick={() => { setQuotaError(false); setRetry(value => value + 1); }}>{t("remote.retry")}</Button>
          </div>}
          {!quotas && !quotaError && <p role="status" className="text-xs text-[var(--text-muted)]">{t("subscriptions.loading")}</p>}
          {quotas?.accounts.length === 0 && <p className="text-xs text-[var(--text-muted)]">{t("subscriptions.empty")}</p>}
          {quotas?.accounts.map(account => <section key={account.id} className="space-y-2 border-b border-[var(--border)] py-2 last:border-b-0">
            <h3 className="text-[13px] font-medium">{account.name} {account.plan && <span className="text-xs font-normal text-[var(--text-muted)]">{account.plan}</span>}</h3>
            {account.status === "unavailable" && <p className="text-xs text-[var(--text-muted)]">{t("subscriptions.unavailable")}</p>}
            {account.windows.map(window => <QuotaWindow key={window.id} window={window} showGroup={Boolean(window.group)} />)}
          </section>)}
        </div>}
      </PopoverContent>
    </Popover>
  </footer>;
}
