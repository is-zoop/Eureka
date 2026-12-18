"use client";

import { QRCodeCanvas } from "@rc-component/qrcode";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SettingsCard, SettingsLayout, SettingsRow, SettingsSection } from "@/components/SettingsLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useI18n } from "@/hooks/useI18n";
import { isDesktopBrowserHost } from "@/features/workspace/platform/native-browser";
import type { RemoteDesktopAction, RemoteDesktopStatus } from "../shared/types";

type DesktopResult = { status: RemoteDesktopStatus; qr?: { url: string; expiresAt: number } };
type Discovery = "idle" | "checking" | "verified" | "suggested" | "missing";
const subscribeDesktop = () => () => {};

function localServiceError(reason: unknown) {
  const message = typeof reason === "string" ? reason : reason instanceof Error ? reason.message : "";
  return /desktop_remote_access.*(?:not found|not allowed|not defined|denied)/i.test(message)
    ? "remote.nativeOutdated" : "remote.localServiceUnavailable";
}

export function RemoteAccessSettings({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useI18n();
  const desktop = useSyncExternalStore(subscribeDesktop, isDesktopBrowserHost, () => false);
  const [status, setStatus] = useState<RemoteDesktopStatus | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [origin, setOrigin] = useState("");
  const [qr, setQr] = useState<DesktopResult["qr"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [discovery, setDiscovery] = useState<Discovery>("idle");
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [confirm, setConfirm] = useState<{ action: "disable" } | { action: "revoke"; id: string }>();
  const [now, setNow] = useState(0);
  const revision = useRef(0);
  const mutating = useRef(false);
  const suggestedOrigin = useRef("");
  const lastStatus = useRef<RemoteDesktopStatus | null>(null);

  const applyStatus = useCallback((next: RemoteDesktopStatus) => {
    const previous = lastStatus.current;
    lastStatus.current = next;
    setStatus(next);
    setNow(Date.now());
    if (previous?.pairing?.approved && !next.pairing
      && next.devices.some(device => !previous.devices.some(existing => existing.id === device.id))) {
      setPairingOpen(false);
    }
  }, []);

  const detectAddress = useCallback(async () => {
    setDiscovery("checking");
    try {
      const result = await invoke<{ origin: string | null; verified: boolean }>("desktop_remote_access", { payload: { action: "discover" } });
      if (result.origin) {
        const previous = suggestedOrigin.current;
        suggestedOrigin.current = result.origin;
        setOrigin(value => !value || value === previous ? result.origin! : value);
      }
      setDiscovery(result.origin ? (result.verified ? "verified" : "suggested") : "missing");
    } catch {
      setDiscovery("missing");
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    let initial = true;
    const refresh = async () => {
      const current = revision.current;
      let delay = 1_000;
      try {
        if (!mutating.current) {
          const result = await invoke<DesktopResult>("desktop_remote_access", { payload: { action: "status" } });
          if (closed || current !== revision.current) return;
          applyStatus(result.status);
          setConnectionError("");
          if (initial) {
            initial = false;
            if (result.status.origin) setOrigin(value => value || result.status.origin!);
            else void detectAddress();
          }
        }
      } catch (reason) {
        delay = 3_000;
        if (!closed && current === revision.current) setConnectionError(localServiceError(reason));
      } finally {
        if (!closed) timer = setTimeout(refresh, delay);
      }
    };
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [desktop, detectAddress, statusAttempt, applyStatus]);

  async function run(action: RemoteDesktopAction) {
    if (mutating.current) return;
    mutating.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    try {
      if (action.action === "start" && !status?.enabled) {
        const configured = await invoke<DesktopResult>("desktop_remote_access", {
          payload: { action: "configure", origin },
        });
        applyStatus(configured.status);
        setOrigin(configured.status.origin ?? "");
      }
      const result = await invoke<DesktopResult>("desktop_remote_access", { payload: action });
      applyStatus(result.status);
      setConnectionError("");
      setQr(result.qr);
      setConfirm(undefined);
      if (action.action === "cancel") setPairingOpen(false);
    } catch (reason) {
      if (action.action === "cancel" && reason === "pairing_unavailable") {
        setQr(undefined);
        setPairingOpen(false);
      } else {
        setError(typeof reason === "string" ? reason : "unavailable");
      }
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  if (!desktop) return null;
  const removal = confirm?.action === "revoke" ? confirm : undefined;
  const pairing = status?.pairing;
  const pending = pairing?.request;
  const approved = pairing?.approved === true;
  const currentQr = pairing && qr && qr.expiresAt === pairing.expiresAt && qr.expiresAt > now ? qr : undefined;
  const seconds = currentQr ? Math.ceil((currentQr.expiresAt - now) / 1000) : 0;
  const errorMessage = error === "invalid_origin" ? t("remote.invalidOrigin")
    : error === "device_limit" ? t("remote.deviceLimit")
    : error === "pairing_unavailable" ? t("remote.expired") : t("remote.localServiceUnavailable");
  const addressDescription = discovery === "checking" ? "remote.detectingAddress" :
    discovery === "verified" ? "remote.serveFound" : discovery === "suggested" ? "remote.suggestedAddress" :
    discovery === "missing" ? "remote.serveNotDetected" : "remote.addressHint";
  const addressHint = status?.enabled ? status.origin ?? "" : t(addressDescription);
  const localPort = window.location.port || "8080";
  const addressHelp = status?.enabled ? undefined : t("remote.addressHelp", { port: localPort });
  function closePairing() {
    if (mutating.current) return;
    if (pairing) {
      void run({ action: "cancel", id: pairing.id });
    } else {
      setPairingOpen(false);
      setError("");
    }
  }

  function openPairing() {
    if (mutating.current) return;
    setError("");
    setPairingOpen(true);
    if (!pending && !currentQr) void run({ action: "start" });
  }

  const card = <SettingsCard className="divide-y divide-[var(--border)] px-4">
          {status && <>
            <SettingsRow label={t("remote.address")} description={addressHint} help={addressHelp} htmlFor={status.enabled ? undefined : "remote-serve-address"}>
              {status.enabled ? <span className="text-xs text-[var(--text-muted)]">{t("remote.enabled")}</span>
                : <div className="flex max-w-full flex-wrap items-center gap-2">
                  <Input id="remote-serve-address" className="h-8 w-[240px] max-w-full text-xs"
                      value={origin} onChange={event => setOrigin(event.target.value)} placeholder="https://computer.tailnet.ts.net"
                      autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={260} disabled={busy} />
                  <Button size="sm" variant="outline" disabled={busy || discovery === "checking"} onClick={() => void detectAddress()}>{t("remote.detectAgain")}</Button>
                </div>}
            </SettingsRow>
            <SettingsRow label={t("remote.phoneAccess")} description={pending && !pairingOpen && !approved
              ? t("remote.approval", { device: pending.label }) : t("remote.phoneAccessHint")}>
              <DialogTrigger render={<Button type="button" size="sm" disabled={busy || (!status.enabled && !origin.trim())} />}>
                {t("remote.connect")}
              </DialogTrigger>
            </SettingsRow>
            {status.devices.map(device => {
              const [name, browser] = device.label.split(" · ", 2);
              const label = browser ? (
                <span className="inline-flex items-baseline gap-2">
                  <span>{name}</span>
                  <span className="text-[11px] font-normal text-[var(--text-muted)]">{browser}</span>
                </span>
              ) : name;
              return <SettingsRow key={device.id} label={label} description={t("remote.paired")}>
                <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => {
                  setError("");
                  setConfirm({ action: "revoke", id: device.id });
                }}>{t("remote.remove")}</Button>
              </SettingsRow>;
            })}
            {status.enabled && <div className="flex justify-end py-3">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirm({ action: "disable" })}>{t("remote.disable")}</Button>
            </div>}
            {confirm?.action === "disable" && <SettingsRow label={t("remote.disable")} description={t("remote.disableHint")}>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm(undefined)}>{t("remote.cancel")}</Button>
                <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run(confirm)}>{t("remote.confirm")}</Button>
              </div>
            </SettingsRow>}
          </>}
          {!status && !connectionError && <p role="status" className="py-4 text-sm text-[var(--text-muted)]">{t("remote.loading")}</p>}
          {connectionError && <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <p role="alert" className="text-sm text-[var(--text-muted)]">{t(connectionError)}</p>
            <Button size="sm" variant="outline" onClick={() => setStatusAttempt(attempt => attempt + 1)}>{t("remote.retry")}</Button>
          </div>}
          {error && !pairingOpen && !removal && <p role="alert" className="py-3 text-sm text-[var(--text-muted)]">{errorMessage}</p>}
        </SettingsCard>;

  return <>
    <Dialog open={pairingOpen} disablePointerDismissal onOpenChange={(open, details) => {
      if (open) {
        openPairing();
      } else {
        details.cancel();
        closePairing();
      }
    }}>
      {embedded ? (
        <SettingsSection title={t("remote.title")} description={t("remote.settingsDescription")}>{card}</SettingsSection>
      ) : (
        <SettingsLayout title={t("remote.title")} description={t("remote.settingsDescription")}>{card}</SettingsLayout>
      )}
      <DialogContent className="max-w-sm" aria-busy={busy}>
        <DialogHeader>
          <DialogTitle>{approved ? t("remote.approved")
            : pending ? t("remote.approval", { device: pending.label }) : t("remote.connect")}</DialogTitle>
          <DialogDescription>{t(approved ? "remote.approvedHint" : pending ? "remote.verify" : "remote.scan")}</DialogDescription>
        </DialogHeader>
        {(!approved || error) && <DialogBody className="flex flex-col items-center gap-3 text-center">
          {pending && !approved ? <p className="text-3xl font-semibold tracking-[.22em] tabular-nums" role="status">{pending.verification}</p>
            : currentQr && !approved ? <>
              <QRCodeCanvas value={currentQr.url} marginSize={4} size={192} aria-label={t("remote.qrLabel")} className="max-w-full rounded-md" />
              <p className="text-xs tabular-nums text-[var(--text-muted)]">{t("remote.expiresIn", { seconds })}</p>
            </> : !approved && !error ? <p role="status" className="text-sm text-[var(--text-muted)]">
              {t(busy ? "remote.generating" : "remote.expired")}
            </p> : null}
          {error && <p role="alert" className="text-sm text-[var(--danger)]">{errorMessage}</p>}
        </DialogBody>}
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={closePairing}>
            {t(pending && !approved ? "remote.deny" : "remote.cancel")}
          </Button>
          {pairing && pending && !approved ? <Button type="button" size="sm" disabled={busy}
            onClick={() => void run({ action: "approve", id: pairing.id })}>{t("remote.allow")}</Button>
            : !approved && !currentQr && !busy ? <Button type="button" size="sm"
              onClick={() => void run({ action: "start" })}>{t("remote.regenerate")}</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(removal)} onOpenChange={(open, details) => {
      if (open) return;
      if (mutating.current) {
        details.cancel();
        return;
      }
      setConfirm(undefined);
      setError("");
    }}>
      <DialogContent className="max-w-sm" aria-busy={busy}>
        <DialogHeader>
          <DialogTitle>{t("remote.remove")}</DialogTitle>
          <DialogDescription>{t("remote.removeHint")}</DialogDescription>
        </DialogHeader>
        {error && <DialogBody>
          <p role="alert" className="text-sm text-[var(--danger)]">{errorMessage}</p>
        </DialogBody>}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" size="sm" disabled={busy} />}>
            {t("remote.cancel")}
          </DialogClose>
          <Button type="button" variant="destructive" size="sm" disabled={busy || !removal}
            onClick={() => removal && void run(removal)}>{t("remote.confirm")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
