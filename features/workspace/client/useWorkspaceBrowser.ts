"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { WORKSPACE_BROWSER_SESSION_ID, type BrowserAction, type BrowserEvent, type BrowserState, type BrowserTab } from "../platform/browser-types";
import { recentBrowserPage, rememberPage } from "../shared/right-panel-recents";

const EMPTY_TABS: BrowserTab[] = [];

async function command(action: BrowserAction) {
  const response = await fetch("/api/browser", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...action, sessionId: WORKSPACE_BROWSER_SESSION_ID }),
  });
  const result: { state: BrowserState; tabId?: string; error?: string } = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

export function useWorkspaceBrowser(identity: string | null, panelOpen: boolean, historyKey: string | null) {
  const [snapshot, setSnapshot] = useState<{ identity: string; tabs: BrowserTab[] } | null>(null);
  const tabs = snapshot?.identity === identity ? snapshot?.tabs ?? EMPTY_TABS : EMPTY_TABS;
  const shouldWatch = panelOpen || tabs.length > 0;
  const activeIdentity = useRef(identity);
  const historyKeyRef = useRef(historyKey);
  const lastPage = useRef<{ identity: string; tabId: string; url: string; title: string } | null>(null);
  const pending = useRef(new Map<string, Promise<string | null>>());
  useEffect(() => { activeIdentity.current = identity; historyKeyRef.current = historyKey; }, [historyKey, identity]);

  useEffect(() => {
    if (!identity || !shouldWatch) return;
    const source = new EventSource(`/api/browser/events?sessionId=${encodeURIComponent(WORKSPACE_BROWSER_SESSION_ID)}&frames=0`);
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as BrowserEvent;
      if (event.type !== "state") return;
      setSnapshot({ identity, tabs: event.state.tabs });
      const tab = event.state.tabs.find((item) => item.id === event.state.activeTabId);
      const page = recentBrowserPage(tab);
      if (!tab || !page) return;
      const previous = lastPage.current;
      if (previous?.identity === identity && previous.tabId === tab.id && previous.url === page.url && previous.title === page.title) return;
      lastPage.current = { identity, tabId: tab.id, ...page };
      rememberPage(historyKeyRef.current, page);
    };
    return () => source.close();
  }, [identity, shouldWatch]);

  const open = useCallback((url: string) => {
    if (!identity) return Promise.resolve(null);
    const requestKey = JSON.stringify([identity, url]);
    const inFlight = pending.current.get(requestKey);
    if (inFlight) return inFlight;
    const existing = tabs.find((tab) => tab.url === url);
    const launchHistoryKey = historyKeyRef.current;
    if (existing) {
      const page = recentBrowserPage(existing);
      if (page) rememberPage(launchHistoryKey, page);
      return Promise.resolve(existing.id);
    }

    const promise = (async () => {
      const created = await command({ action: "new-tab" });
      const tabId = created.tabId;
      if (!tabId || activeIdentity.current !== identity) return null;
      try {
        const result = await command({ action: "navigate", tabId, url });
        if (activeIdentity.current !== identity) return null;
        const tab = result.state.tabs.find((candidate) => candidate.id === tabId);
        if (!tab) return null;
        const page = recentBrowserPage(tab);
        if (page) rememberPage(launchHistoryKey, page);
        setSnapshot((current) => {
          const previous = current?.identity === identity ? current.tabs : EMPTY_TABS;
          const existing = previous.find((item) => item.id === tabId);
          if (existing && /^https?:\/\//i.test(existing.url) && !existing.loading) return current;
          return { identity, tabs: existing ? previous.map((item) => item.id === tabId ? tab : item) : [...previous, tab] };
        });
        return tabId;
      } catch (error) {
        if (activeIdentity.current === identity) await command({ action: "close-tab", tabId }).catch(() => {});
        throw error;
      }
    })().finally(() => { pending.current.delete(requestKey); });
    pending.current.set(requestKey, promise);
    return promise;
  }, [identity, tabs]);

  const close = useCallback(async (tabId: string) => {
    await command({ action: "close-tab", tabId });
    setSnapshot((current) => current?.identity === identity ? { ...current, tabs: current.tabs.filter((tab) => tab.id !== tabId) } : current);
  }, [identity]);

  return { tabs, open, close };
}
