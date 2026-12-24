"use client";

import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";
import { useEffect, useId, useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronDownIcon, RefreshCwIcon } from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { McpConfiguredServer, McpRuntimeServerStatus, McpRuntimeStatus, McpServerRuntimeState } from "@/lib/api-types";

const stateColor = (state: McpServerRuntimeState) => state === "connected" ? "#22c55e" : state === "failed" || state === "needs-auth" ? "#ef4444" : state === "cached" ? "#eab308" : "var(--text-dim)";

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
  const byName = new Map(configured?.map((server) => [server.name, server]));
  const unreported = configured?.filter(({ name }) => !liveNames.has(name)) ?? [];
  if (!live.length && !unreported.length) return <p className="px-2 py-1 text-[var(--text-muted)]">{t("mcpStatus.emptyInventory")}</p>;
  return <div className="divide-y divide-[var(--border)]">
    {live.map((server) => <McpStatusRow key={server.name} name={server.name} server={server} configured={byName.get(server.name)} onToggle={onToggle} locked={locked} />)}
    {unreported.map((server) => <McpStatusRow key={server.name} name={server.name} configured={server} hasRuntime={hasRuntime} onToggle={onToggle} locked={locked} />)}
  </div>;
}

function McpStatusRow({ name, server, configured, hasRuntime, onToggle, locked }: {
  name: string;
  server?: McpRuntimeServerStatus;
  configured?: McpConfiguredServer;
  hasRuntime?: boolean;
  onToggle?: (name: string, enabled: boolean) => void;
  locked?: boolean;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const label = configured?.label ?? name;
  const enabled = server ? !server.disabled && server.state !== "disabled" : configured?.enabled === true;
  const state = enabled ? server?.state ?? "not-connected" : "disabled";
  const statusText = t(!server && enabled && hasRuntime ? "mcpStatus.awaitingStatus" : `mcpStatus.state.${state}`);
  const showResources = server?.supportsResources ?? ((server?.resourceCount ?? 0) > 0);
  return <div>
    <div className="flex min-h-9 items-center gap-2 px-2">
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ background: stateColor(state) }} />
      <span className="min-w-0 flex-1 break-all text-[13px] font-medium">{label}</span>
      {onToggle && <Switch aria-label={t("mcpStatus.sessionSwitch", { name: label })}
        className="h-3.5 w-6 px-px py-0 [&>[data-slot=switch-thumb]]:size-2.5 [&>[data-slot=switch-thumb][data-state=checked]]:translate-x-2.5"
        checked={enabled} disabled={locked || configured?.sessionLocked}
        onCheckedChange={(value) => onToggle(name, value)} />}
      {server ? (
        <button type="button" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}
          className="group flex min-h-7 shrink-0 cursor-pointer items-center gap-1 rounded px-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]">
          {statusText}<ChevronDownIcon size={12} aria-hidden="true" className="shrink-0 text-[var(--text-dim)] group-aria-expanded:rotate-180" />
        </button>
      ) : <span className="shrink-0 px-1 text-[11px] text-[var(--text-muted)]">{statusText}</span>}
    </div>
    {server && <div id={detailsId} hidden={!expanded} className="pb-2 pl-6 text-[11px] text-[var(--text-muted)]">
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        <span>{t("mcpStatus.tools")}: {server.toolCount}</span>
        <span>{t("mcpStatus.directTools")}: {server.directToolCount ?? "—"}</span>
        {showResources && <LabelTooltip content={t("mcpStatus.resourceHint")}><span>{t("mcpStatus.resources")}: {server.resourceCount ?? "—"}</span></LabelTooltip>}
        {server.listenState && <span>{t("mcpStatus.listen")}: {t(`mcpStatus.listen.${server.listenState}`)}</span>}
        {server.failedAgoSeconds !== undefined && <span>{t("mcpStatus.failureAge", { seconds: server.failedAgoSeconds })}</span>}
      </div>
      {state !== "connected" && <p className="mt-1.5">{t(`mcpStatus.hint.${state}`)}</p>}
      {server.catalogStale && <p className="mt-1.5 text-amber-700 dark:text-amber-400">{t("mcpStatus.catalogStale")}</p>}
    </div>}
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
      if (payload.status && payload.status.sessionId !== sessionId) throw new Error("session mismatch");
      setStatus(payload.status);
      setConfiguredServers((servers) => servers?.map((server) => server.name === name ? { ...server, enabled } : server) ?? null);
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
  const refreshing = refreshFeedback === "refreshing";
  const refreshLabel = t("mcpStatus.refresh");
  const refreshMessage = refreshFeedback === "idle" ? "" : t(refreshing ? "mcpStatus.refreshing" : refreshFeedback === "refreshed" ? "mcpStatus.refreshed" : "mcpStatus.refreshFailed");

  return <Popover.Root open={open} onOpenChange={(value) => { setOpen(value); manualRefreshRef.current = false; setRefreshFeedback("idle"); }}>
    <LabelTooltip content={statusText} side="bottom" disabled={open} contentClassName="tabular-nums"><Popover.Trigger
      aria-label={t("mcpStatus.open")}
      aria-description={statusText}
      data-mcp-status-trigger
      className="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
    >
      <span aria-hidden="true" className="size-1.5 rounded-full" style={{ background: stateColor(connected ? "connected" : "not-connected") }} />
      <span className="font-medium text-[var(--text)]">{t("mcpStatus.label")}</span>
      <ChevronDownIcon size={13} aria-hidden="true" />
    </Popover.Trigger></LabelTooltip>
    <Popover.Portal>
      <Popover.Positioner side="bottom" align="end" sideOffset={8} style={{ zIndex: 150 }}>
        <Popover.Popup className="origin-[var(--transform-origin)] transition-[opacity,transform] duration-150 ease-out data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 motion-reduce:transition-none" style={{ width: "min(330px, calc(100vw - 24px))", maxHeight: "min(480px, 75dvh)", display: "flex", flexDirection: "column", overflow: "hidden", border: "1px solid var(--border)", borderRadius: "var(--radius-popover)", background: "var(--bg-panel)", color: "var(--text)", boxShadow: "var(--shadow-overlay)", fontSize: 12 }}>
          <header style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid var(--border)" }}>
            <Popover.Title style={{ margin: 0, flex: 1, fontSize: 14, fontWeight: 600 }}>{t("mcpStatus.sessionTitle")}</Popover.Title>
            {query && <>
              <LabelTooltip content={refreshMessage || refreshLabel}>
                <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-[var(--text-muted)]"
                  aria-label={refreshLabel} aria-busy={refreshing} disabled={loading || changing || refreshing}
                  onClick={() => { manualRefreshRef.current = true; setRefreshFeedback("refreshing"); setRefresh((value) => value + 1); }}>
                  <RefreshCwIcon size={14} aria-hidden="true" className={refreshing ? "motion-safe:animate-spin" : undefined} />
                </Button>
              </LabelTooltip>
              <span className="sr-only" role="status">{refreshMessage}</span>
            </>}
          </header>
          <div aria-busy={changing} style={{ padding: "4px 8px", minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" }}>
            {changeError && <p role="alert" className="px-2 py-1 text-red-500">{t("mcpStatus.changeError")}</p>}
            {busy && sessionStatus?.servers.length ? <p className="px-2 py-1 text-[var(--text-muted)]">{t("mcpStatus.busy")}</p> : null}
            {error && <p role="alert" className="px-2 py-1 text-red-500">{t("mcpStatus.loadError")}</p>}
            <McpStatusDetails status={sessionStatus} configured={configuredServers} hasRuntime={hasRuntime === true} onToggle={sessionId ? toggleServer : undefined} locked={busy || changing} />
          </div>
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
