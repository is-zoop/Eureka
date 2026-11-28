"use client";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/useI18n";

export default function RemoteError() {
  const { t } = useI18n();
  return <main className="grid h-full min-h-0 place-items-center bg-[var(--chat-bg)] px-5 text-[var(--text)]">
    <div role="alert" className="flex max-w-sm flex-col items-center gap-3 text-center text-sm text-[var(--text-muted)]">
      {t("remote.unavailable")}
      <Button type="button" variant="outline" size="sm" onClick={() => location.reload()}>{t("remote.retry")}</Button>
    </div>
  </main>;
}
