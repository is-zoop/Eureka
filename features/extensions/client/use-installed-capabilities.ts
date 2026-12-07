"use client";

import { useEffect, useState } from "react";
import type { McpServersResponse, PluginsResponse, SkillsResponse } from "@/lib/api-types";
import { defaultLocalSkillScope, mergeInstalledCapabilities, type InstalledCapability, type ManagedCapabilityInstall } from "../shared/installed-capabilities";

export type InstalledCapabilitiesDirectory = {
  items: InstalledCapability[];
  loading: boolean;
  failed: boolean;
  skillsFailed: boolean;
  pluginsFailed: boolean;
  localSkillScope: "global" | "project";
};

export function useInstalledCapabilities(cwd: string, sessionId: string | null, active: boolean, revision: number): InstalledCapabilitiesDirectory {
  const [directory, setDirectory] = useState<InstalledCapabilitiesDirectory>({
    items: [], loading: true, failed: false, skillsFailed: false, pluginsFailed: false, localSkillScope: "global",
  });

  useEffect(() => {
    if (!active) return;
    let pending: AbortController | undefined;
    const load = async () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      setDirectory(current => ({ ...current, loading: true }));
      const read = async <T,>(url: string): Promise<T> => {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<T>;
      };
      const params = new URLSearchParams({ cwd });
      const results = await Promise.allSettled([
        read<SkillsResponse>(`/api/skills?${params}`),
        read<PluginsResponse>(`/api/plugins?${params}`),
        read<McpServersResponse>(`/api/mcp/servers?${params}&scope=global`),
        read<McpServersResponse>(`/api/mcp/servers?${params}&scope=project`),
        ...(["global", "project"] as const).flatMap(scope => (["skill", "plugin", "mcp"] as const).map(type =>
          read<{ items: ManagedCapabilityInstall[] }>(`/api/organization-extensions/installations?${new URLSearchParams({ cwd, scope, type, ...(sessionId ? { sessionId } : {}) })}`))),
      ]);
      if (controller.signal.aborted) return;
      const [skills, plugins, globalMcp, projectMcp, ...managed] = results;
      const items = mergeInstalledCapabilities({
        skills: skills.status === "fulfilled" ? skills.value.installedSkills ?? skills.value.skills ?? [] : [],
        packages: plugins.status === "fulfilled" ? plugins.value.packages ?? [] : [],
        mcp: [globalMcp, projectMcp].flatMap(result => result.status === "fulfilled" ? [result.value as McpServersResponse] : []),
        managed: managed.flatMap(result => result.status === "fulfilled" ? (result.value as { items?: ManagedCapabilityInstall[] }).items ?? [] : []),
      });
      setDirectory(current => ({
        items,
        loading: false,
        failed: results.some(result => result.status === "rejected"),
        skillsFailed: skills.status === "rejected",
        pluginsFailed: plugins.status === "rejected",
        localSkillScope: skills.status === "fulfilled" ? defaultLocalSkillScope(items) : current.localSkillScope,
      }));
    };
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    void load();
    window.addEventListener("focus", refresh);
    return () => { pending?.abort(); window.removeEventListener("focus", refresh); };
  }, [active, cwd, sessionId, revision]);

  return directory;
}
