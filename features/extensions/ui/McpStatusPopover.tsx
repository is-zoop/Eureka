"use client";

import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { useEffect, useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { Switch } from "@/components/ui/switch";
import type { McpConfiguredServer, McpRuntimeServerStatus, McpRuntimeStatus, McpServerRuntimeState } from "@/lib/api-types";

const stateColor = (state: McpServerRuntimeState) => state === "connected" ? "#22c55e" : state === "failed" || state === "needs-auth" ? "#ef4444" : state === "cached" ? "#eab308" : "var(--text-dim)";
const actionStyle = { border: "1px solid var(--border)", borderRadius: 5, background: "transparent", color: "var(--text-muted)", padding: "3px 8px", cursor: "pointer", fontSize: 12 } as const;

export function McpStatusDetails({ status, configured, hasRuntime, onToggle, locked }: {
  status: McpRuntimeStatus | null;
  configured?: McpConfiguredServer[] | null;
  hasRuntime?: boolean;
  onToggle?: (name: string, enabled: boolean) => void;
  locked?: boolean;
}) {
  const { t } = useI18n();
  if (!status && !configured) return <p style={{ margin: 0, color: "var(--text-muted)" }}>{t("mcpStatus.noSnapshot")}</p>;
  const live = status?.servers ?? [];
  const liveNames = new Set(live.map(({ name }) => name));
  const labels = new Map(configured?.map(({ name, label }) => [name, label]));
  const unreported = configured?.filter(({ name }) => !liveNames.has(name)) ?? [];
  if (!live.length && !unreported.length) return <p className="px-2 py-1 text-[var(--text-muted)]">{t("mcpStatus.emptyInventory")}</p>;
  return <div className="divide-y divide-[var(--border)]">
    {live.map((server) => <McpStatusRow key={server.name} server={server} label={labels.get(server.name)} onToggle={onToggle} locked={locked} />)}
    {unreported.map(({ name, label, enabled }) => (
      <div key={name} className="flex min-h-9 items-center gap-2 px-2">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[var(--text-dim)]" />
        <span className="min-w-0 flex-1 break-all text-[13px] font-medium">{label}</span>
        <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
          {t(!enabled ? "mcpStatus.state.disabled" : hasRuntime ? "mcpStatus.awaitingStatus" : "mcpStatus.state.not-connected")}
        </span>
      </div>
    ))}
  </div>;
}

function McpStatusRow({ server, label = server.name, onToggle, locked }: {
  server: McpRuntimeServerStatus;
  label?: string;
  onToggle?: (name: string, enabled: boolean) => void;
  locked?: boolean;
}) {
  const { t } = useI18n();
  const state = server.disabled ? "disabled" : server.state;
  return <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
    <details className="group min-w-0">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md px-2 hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ background: stateColor(state) }} />
        <strong className="min-w-0 flex-1 break-all text-[13px] font-medium">{label}</strong>
        <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{t(`mcpStatus.state.${state}`)}</span>
        <ChevronDownIcon size={12} aria-hidden="true" className="shrink-0 text-[var(--text-dim)] group-open:rotate-180" />
      </summary>
      <div className="pb-2 pl-6 text-[11px] text-[var(--text-muted)]">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <span>{t("mcpStatus.tools")}: {server.toolCount}</span>
          <span>{t("mcpStatus.directTools")}: {server.directToolCount ?? "—"}</span>
          <span>{t("mcpStatus.resources")}: {server.resourceCount ?? "—"}</span>
          {server.listenState && <span>{t("mcpStatus.listen")}: {t(`mcpStatus.listen.${server.listenState}`)}</span>}
          {server.failedAgoSeconds !== undefined && <span>{t("mcpStatus.failureAge", { seconds: server.failedAgoSeconds })}</span>}
        </div>
        {state !== "connected" && <p className="mt-1.5">{t(`mcpStatus.hint.${state}`)}</p>}
        {server.catalogStale && <p className="mt-1.5 text-amber-700 dark:text-amber-400">{t("mcpStatus.catalogStale")}</p>}
      </div>
    </details>
    {onToggle && <Switch
      className="mt-2"
      aria-label={t("mcpStatus.sessionSwitch", { name: label })}
      checked={state !== "disabled"}
      disabled={locked}
      onCheckedChange={(enabled) => onToggle(server.name, enabled)}
    />}
  </div>;
}

export function McpStatusPopover({ sessionId, cwd, busy = false }: {
  sessionId?: string | null;
  cwd?: string | null;
  busy?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<McpRuntimeStatus | null>(null);
  const [hasRuntime, setHasRuntime] = useState<boolean | null>(null);
  const [configuredServers, setConfiguredServers] = useState<McpConfiguredServer[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [refreshFeedback, setRefreshFeedback] = useState<"idle" | "refreshing" | "refreshed" | "failed">("idle");
  const manualRefreshRef = useRef(false);

  useEffect(() => {
    if (refreshFeedback !== "refreshed" && refreshFeedback !== "failed") return;
    const timer = setTimeout(() => setRefreshFeedback("idle"), 1800);
    return () => clearTimeout(timer);
  }, [refreshFeedback]);

  const query = sessionId ? `sessionId=${encodeURIComponent(sessionId)}` : cwd ? `cwd=${encodeURIComponent(cwd)}` : null;
  useEffect(() => {
    if (!query || changing) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const load = async () => {
      if (disposed || document.hidden) return;
      const request = new AbortController();
      controller = request;
      setLoading(true);
      try {
        const response = await fetch(`/api/mcp/status?${query}`, { cache: "no-store", signal: request.signal });
        if (!response.ok) throw new Error("status unavailable");
        const payload = await response.json() as { status: McpRuntimeStatus | null; hasRuntime: boolean; configuredServers?: McpConfiguredServer[] | null };
        if (payload.status && payload.status.sessionId !== sessionId) throw new Error("session mismatch");
        if (!disposed && !request.signal.aborted) {
          setStatus(payload.status);
          setHasRuntime(payload.hasRuntime);
          setConfiguredServers(payload.configuredServers ?? null);
          setError(false);
          if (manualRefreshRef.current) { manualRefreshRef.current = false; setRefreshFeedback("refreshed"); }
        }
      } catch {
        if (!disposed && !request.signal.aborted) {
          setStatus(null);
          setError(true);
          if (manualRefreshRef.current) { manualRefreshRef.current = false; setRefreshFeedback("failed"); }
        }
      } finally {
        if (!disposed && !request.signal.aborted) { setLoading(false); timer = setTimeout(load, open ? 3000 : 5000); }
      }
    };
    const visibility = () => {
      clearTimeout(timer);
      controller?.abort();
      if (!document.hidden) void load();
    };
    void load();
    document.addEventListener("visibilitychange", visibility);
    return () => { disposed = true; clearTimeout(timer); controller?.abort(); document.removeEventListener("visibilitychange", visibility); };
  }, [changing, open, query, sessionId, refresh]);

  async function toggleServer(name: string, enabled: boolean) {
    if (!sessionId || busy || changing) return;
    setChanging(true);
    setChangeError(false);
    try {
      const response = await fetch("/api/mcp/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, name, enabled }),
      });
      if (!response.ok) throw new Error("MCP setting unavailable");
      const payload = await response.json() as { status: McpRuntimeStatus | null };
      if (payload.status?.sessionId !== sessionId) throw new Error("session mismatch");
      setStatus(payload.status);
      setError(false);
    } catch {
      setChangeError(true);
    } finally {
      setChanging(false);
    }
  }

  const sessionStatus = status?.sessionId === sessionId ? status : null;
  if (!sessionStatus?.servers.length && !configuredServers?.length) return null;

  const connected = sessionStatus && (sessionStatus.connectedCount
    ?? sessionStatus.servers.filter((server) => server.state === "connected" && !server.disabled).length);
  const enabledCount = configuredServers?.filter(({ enabled }) => enabled).length ?? 0;
  const statusText = connected !== null ? t("mcpStatus.footer.connected", { count: connected })
    : t(enabledCount === 1 ? "mcpStatus.footer.enabledOne" : "mcpStatus.footer.enabledMany", { count: enabledCount });

  return <Popover.Root open={open} onOpenChange={(value) => { setOpen(value); manualRefreshRef.current = false; setRefreshFeedback("idle"); }}>
    <LabelTooltip content={t("mcpStatus.open")}><Popover.Trigger
      aria-label={t("mcpStatus.open")}
      data-mcp-status-trigger
      className="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
    >
      <span aria-hidden="true" className="size-1.5 rounded-full" style={{ background: stateColor(connected ? "connected" : "not-connected") }} />
      <span className="font-medium text-[var(--text)]">{t("mcpStatus.label")}</span>
      <span aria-live="polite">{statusText}</span>
      <ChevronDownIcon size={13} aria-hidden="true" />
    </Popover.Trigger></LabelTooltip>
    <Popover.Portal>
      <Popover.Positioner side="bottom" align="end" sideOffset={8} style={{ zIndex: 150 }}>
        <Popover.Popup style={{ width: "min(330px, calc(100vw - 24px))", maxHeight: "min(480px, 75dvh)", display: "flex", flexDirection: "column", overflow: "hidden", border: "1px solid var(--border)", borderRadius: 10, background: "var(--bg-panel)", color: "var(--text)", boxShadow: "var(--shadow-overlay)", fontSize: 12 }}>
          <header style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--border)" }}>
            <Popover.Title style={{ margin: 0, flex: 1, fontSize: 14, fontWeight: 600 }}>{t("mcpStatus.sessionTitle")}</Popover.Title>
            {query && <button type="button" style={{ ...actionStyle, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4, color: refreshFeedback === "refreshed" ? "#16a34a" : refreshFeedback === "failed" ? "#ef4444" : actionStyle.color, cursor: loading ? "default" : "pointer" }} disabled={loading || changing} aria-busy={refreshFeedback === "refreshing"} onClick={() => { manualRefreshRef.current = true; setRefreshFeedback("refreshing"); setRefresh((value) => value + 1); }}>
              {refreshFeedback === "refreshed" ? <CheckIcon size={12} aria-hidden="true" /> : refreshFeedback === "failed" ? <AlertCircleIcon size={12} aria-hidden="true" /> : <RefreshCwIcon size={12} aria-hidden="true" className={refreshFeedback === "refreshing" ? "animate-spin" : undefined} />}
              <span aria-live="polite">{t(refreshFeedback === "refreshing" ? "mcpStatus.refreshing" : refreshFeedback === "refreshed" ? "mcpStatus.refreshed" : refreshFeedback === "failed" ? "mcpStatus.refreshFailed" : "mcpStatus.refresh")}</span>
            </button>}
            <Popover.Close aria-label={t("mcpStatus.close")} className="rounded-md p-1 hover:bg-[var(--bg-hover)]"><XIcon size={14} /></Popover.Close>
          </header>
          <div aria-busy={changing} style={{ padding: "4px 8px", minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" }}>
            {changeError && <p role="alert" className="px-2 py-1 text-red-500">{t("mcpStatus.changeError")}</p>}
            {busy && sessionStatus?.servers.length ? <p className="px-2 py-1 text-[var(--text-muted)]">{t("mcpStatus.busy")}</p> : null}
            {error && <p role="alert" className="px-2 py-1 text-red-500">{t("mcpStatus.loadError")}</p>}
            <McpStatusDetails status={sessionStatus} configured={configuredServers} hasRuntime={hasRuntime === true} onToggle={toggleServer} locked={busy || changing} />
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
