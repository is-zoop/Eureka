"use client";

import { useEffect, useState } from "react";
import type { AutomationAppIndex } from "@/features/automation/shared/automation-app";
import { mergeInstalledCapabilities, type InstalledCapability } from "../shared/installed-capabilities";

export type LocalAutomationPlugins = {
  items: InstalledCapability[];
  loading: boolean;
  failed: boolean;
};

export function useLocalAutomationPlugins(active: boolean, revision: number): LocalAutomationPlugins {
  const [directory, setDirectory] = useState<LocalAutomationPlugins>({ items: [], loading: true, failed: false });

  useEffect(() => {
    if (!active) return;
    let pending: AbortController | undefined;
    const load = async () => {
      pending?.abort();
      const abort = new AbortController();
      pending = abort;
      setDirectory(current => ({ ...current, loading: true, failed: false }));
      try {
        const response = await fetch("/api/automation/apps", { cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]) });
        if (!response.ok) throw new Error(String(response.status));
        const index: AutomationAppIndex = await response.json();
        if (typeof index?.ownerKey !== "string" || typeof index.runtimeId !== "string" || !Array.isArray(index.apps)) throw new Error("Invalid automation app directory");
        if (!abort.signal.aborted) setDirectory({ items: mergeInstalledCapabilities({ automation: index }), loading: false, failed: false });
      } catch {
        if (!abort.signal.aborted) setDirectory(current => ({ ...current, loading: false, failed: true }));
      }
    };
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    void load();
    window.addEventListener("focus", refresh);
    return () => { pending?.abort(); window.removeEventListener("focus", refresh); };
  }, [active, revision]);

  return directory;
}
