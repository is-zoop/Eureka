"use client";

import { useCallback, useRef, useState } from "react";
import type { BrowserTab } from "../platform/browser-types";
import { defaultNativeBrowserSpec, nativeBrowserCommand, WORKSPACE_NATIVE_BROWSER_PREFIX, type NativeBrowserSpec } from "../platform/native-browser";
import { recentPage, type RecentPage } from "../shared/right-panel-recents";

interface NativeTab extends BrowserTab {
  spec: NativeBrowserSpec;
}

export function useWorkspaceNativeBrowser() {
  const [tabs, setTabs] = useState<NativeTab[]>([]);
  const current = useRef<NativeTab[]>([]);
  const pending = useRef(new Map<string, Promise<string>>());

  const setCurrent = useCallback((next: NativeTab[]) => {
    current.current = next;
    setTabs(next);
  }, []);

  const open = useCallback((url: string) => {
    const address = new URL(url).href;
    const page = recentPage(address);
    if (!page) throw new Error("网页地址无效。");
    const inFlight = pending.current.get(address);
    if (inFlight) return inFlight;
    const existing = current.current.find(tab => tab.url === address || (tab.loading && tab.spec.websiteUrl === address));
    if (existing) return Promise.resolve(existing.id);

    const id = `${WORKSPACE_NATIVE_BROWSER_PREFIX}${crypto.randomUUID()}`;
    const created = defaultNativeBrowserSpec(id, address).then(spec => {
      setCurrent([...current.current, { ...page, id, spec, loading: true }]);
      return id;
    }).finally(() => pending.current.delete(address));
    pending.current.set(address, created);
    return created;
  }, [setCurrent]);

  const close = useCallback(async (id: string) => {
    const tab = current.current.find(item => item.id === id);
    if (!tab) return;
    setCurrent(current.current.filter(item => item !== tab));
    await nativeBrowserCommand(tab.spec, "close");
  }, [setCurrent]);

  const pageVisited = useCallback((page: RecentPage, spec: NativeBrowserSpec) => {
    const tab = current.current.find(item => item.spec === spec);
    if (!tab || (!tab.loading && tab.title === page.title && tab.url === page.url)) return;
    setCurrent(current.current.map(item => item === tab ? { ...tab, ...page, loading: false } : item));
  }, [setCurrent]);

  return { tabs, open, close, pageVisited };
}
