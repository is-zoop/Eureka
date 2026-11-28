"use client";

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/useI18n";
import { RemoteClientError, remoteRequest } from "./remote-client";

const PairedWorkspace = lazy(() => import("./RemotePairedWorkspace"));

type PairResult = { connected?: boolean; pending?: boolean; verification?: string; expiresAt?: number };
type Connection = { type: "loading" | "unpaired" | "ready" | "unavailable" } | { type: "waiting"; verification: string; expiresAt: number };

function pairingResult(result: PairResult): Connection {
  if (result.connected) return { type: "ready" };
  if (result.verification && result.expiresAt) return { type: "waiting", verification: result.verification, expiresAt: result.expiresAt };
  return { type: "unpaired" };
}

export function RemoteConnecting() {
  const { t } = useI18n();
  return <main className="grid h-full min-h-0 place-items-center bg-[var(--chat-bg)] px-5 text-[var(--text)]">
    <p role="status" className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
      <span aria-hidden="true" className="size-3 animate-spin rounded-full border border-current border-r-transparent" />
      {t("remote.connecting")}
    </p>
  </main>;
}

export function RemoteWorkspace() {
  const { t } = useI18n();
  const [connection, setConnection] = useState<Connection>({ type: "loading" });
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const initial = useRef<{ attempt: number; request: Promise<Connection> } | null>(null);
  const claimCode = useRef<string | null>(null);

  useEffect(() => {
    let disposed = false;
    if (initial.current?.attempt !== retry) {
      const code = new URLSearchParams(location.hash.slice(1)).get("pair");
      if (code) {
        claimCode.current = code;
        history.replaceState(history.state, "", location.pathname + location.search);
      }
      initial.current = {
        attempt: retry,
        request: (async () => {
          if (!code) {
            const device = await remoteRequest<PairResult>("/pair");
            if (device.connected) return { type: "ready" };
            if (device.pending) {
              try {
                const result = await remoteRequest<PairResult>("/pair", { action: "poll" });
                claimCode.current = null;
                return pairingResult(result);
              } catch (reason) {
                if (!(reason instanceof RemoteClientError) || reason.status !== 410) throw reason;
              }
            }
          }
          if (!claimCode.current) return { type: "unpaired" };
          const result = await remoteRequest<PairResult>("/pair", { action: "claim", code: claimCode.current });
          claimCode.current = null;
          return pairingResult(result);
        })(),
      };
    }
    void initial.current.request.then(next => {
      if (!disposed) setConnection(next);
    }).catch(reason => {
      if (disposed) return;
      const expired = reason instanceof RemoteClientError && reason.status === 410;
      if (expired) claimCode.current = null;
      setConnection({ type: expired ? "unpaired" : "unavailable" });
      setError(expired ? "remote.expired" : "remote.unavailable");
    });
    const scanAgain = () => {
      if (!new URLSearchParams(location.hash.slice(1)).get("pair")) return;
      setConnection({ type: "loading" });
      setError("");
      setRetry(value => value + 1);
    };
    window.addEventListener("hashchange", scanAgain);
    return () => { disposed = true; window.removeEventListener("hashchange", scanAgain); };
  }, [retry]);

  useEffect(() => {
    if (connection.type !== "waiting") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (Date.now() >= connection.expiresAt) {
        setConnection({ type: "unpaired" });
        setError("remote.expired");
        return;
      }
      try {
        const response = await remoteRequest<PairResult>("/pair", { action: "poll" }, controller.signal);
        if (!controller.signal.aborted && response.connected) {
          setConnection({ type: "ready" });
          setError("");
          return;
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        if ((reason instanceof RemoteClientError && reason.status === 410) || Date.now() >= connection.expiresAt) {
          setConnection({ type: "unpaired" });
          setError("remote.expired");
          return;
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 1_000);
    };
    timer = setTimeout(poll, 1_000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [connection]);

  const unauthorized = useCallback(() => {
    setConnection({ type: "unpaired" });
    setError("remote.revoked");
  }, []);
  if (connection.type === "loading") return <RemoteConnecting />;
  if (connection.type === "ready") return <Suspense fallback={<RemoteConnecting />}><PairedWorkspace unauthorized={unauthorized} /></Suspense>;

  return <main className="flex h-full min-h-0 items-center justify-center overflow-y-auto bg-[var(--chat-bg)] px-5 py-8 text-[var(--text)]">
    <section className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-6 shadow-sm">
      <h1 className="text-xl font-semibold">{t(connection.type === "waiting" ? "remote.waiting" : connection.type === "unavailable" ? "remote.title" : "remote.login")}</h1>
      {connection.type !== "unavailable" && <p className="mt-2 text-sm text-[var(--text-muted)]">
        {t(connection.type === "waiting" ? "remote.waitingHint" : "remote.loginHint")}
      </p>}
      {connection.type === "waiting" && <p className="mt-4 text-2xl font-semibold tracking-[.22em] tabular-nums" role="status">{connection.verification}</p>}
      {error && <p className="mt-4 text-sm text-[var(--text-muted)]" role="alert">{t(error)}</p>}
      {error === "remote.unavailable" && <Button className="mt-4" variant="outline" onClick={() => {
        setConnection({ type: "loading" });
        setError("");
        setRetry(value => value + 1);
      }}>{t("remote.retry")}</Button>}
    </section>
  </main>;
}
