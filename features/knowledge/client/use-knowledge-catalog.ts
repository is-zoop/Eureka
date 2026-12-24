"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { haze, KnowledgeError, type KnowledgeInfo, type Library } from "./haze";

export const knowledgeGroups = ["owned", "shared"] as const;
export type KnowledgeGroup = typeof knowledgeGroups[number];
export type KnowledgeCatalogData = { info: KnowledgeInfo; libraries: Library[]; account: string };

export function useKnowledgeCatalog(activeKey: string | null) {
  const lastAccount = useRef<string | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const [catalog, setCatalog] = useState<KnowledgeCatalogData>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [choice, setChoice] = useState<{ group: KnowledgeGroup; id?: number }>();
  const [revision, setRevision] = useState(0);

  const refresh = useCallback(async () => {
    if (!activeKey) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setLoading(true);
    try {
      const [context, available] = await Promise.all([
        haze<KnowledgeInfo>("knowledge/context-info", undefined, { signal }),
        haze<Library[]>("knowledge-bases/available", undefined, { signal }),
      ]);
      if (signal.aborted) return;
      if (context.account !== available.account) throw new KnowledgeError("changed");
      if (lastAccount.current !== context.account) {
        setChoice(undefined);
        lastAccount.current = context.account;
      }
      setCatalog({ info: context.data, libraries: available.data, account: context.account });
      setError("");
    } catch (cause) {
      if (signal.aborted) return;
      setCatalog(undefined);
      const code = cause instanceof KnowledgeError ? cause.code : "unavailable";
      if (code === "login" || code === "changed") window.dispatchEvent(new Event("eureka:cloud-session-changed"));
      setError(code);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [activeKey]);

  useEffect(() => {
    if (!activeKey) {
      request.current?.abort();
      setCatalog(undefined);
      setError("");
      setLoading(false);
      setChoice(undefined);
      lastAccount.current = undefined;
      return;
    }
    void refresh();
    const focus = () => { void refresh(); };
    window.addEventListener("focus", focus);
    return () => {
      request.current?.abort();
      window.removeEventListener("focus", focus);
    };
  }, [activeKey, refresh]);

  const group: KnowledgeGroup = choice?.group
    ?? knowledgeGroups.find(value => catalog?.libraries.some(item => item.sources.includes(value)))
    ?? "owned";

  const ownedItems = useMemo(
    () => catalog?.libraries.filter(item => item.sources.includes("owned")) ?? [],
    [catalog],
  );
  const sharedItems = useMemo(
    () => catalog?.libraries.filter(item => item.sources.includes("shared")) ?? [],
    [catalog],
  );
  const items = group === "owned" ? ownedItems : sharedItems;
  const ownedCount = ownedItems.length;
  const sharedCount = sharedItems.length;
  const selected = useMemo(
    () => items.find(item => item.id === choice?.id) ?? items[0],
    [choice?.id, items],
  );

  const expiry = selected?.share_expires_at;
  useEffect(() => {
    if (!expiry || !activeKey) return;
    const delay = Date.parse(expiry) - Date.now();
    if (!Number.isFinite(delay)) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = Date.parse(expiry) - Date.now();
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2147483647));
      else { setCatalog(undefined); void refresh(); }
    };
    timer = setTimeout(check, Math.max(1000, Math.min(delay, 2147483647)));
    return () => clearTimeout(timer);
  }, [activeKey, expiry, refresh]);

  const selectGroup = useCallback((nextGroup: KnowledgeGroup, id?: number) => {
    setChoice({ group: nextGroup, id });
  }, []);

  const select = useCallback((id: number) => {
    setChoice(current => ({ group: current?.group ?? group, id }));
  }, [group]);

  const reload = useCallback(() => {
    setRevision(value => value + 1);
    return refresh();
  }, [refresh]);

  return {
    catalog,
    error,
    loading: loading && !catalog,
    refreshing: loading,
    group,
    items,
    ownedItems,
    sharedItems,
    ownedCount,
    sharedCount,
    selected,
    revision,
    selectGroup,
    select,
    refresh,
    reload,
  };
}

export type KnowledgeCatalogState = ReturnType<typeof useKnowledgeCatalog>;
