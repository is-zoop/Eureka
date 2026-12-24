import { useCallback, useEffect, useRef, useState } from "react";
import { haze, KnowledgeError } from "./haze";

export type Listing = {
  id: number; name: string; description: string | null; tags: string[] | null;
  category_id: number | null; category: string | null; author: string; department: string | null;
  version: number; published_at: string | null; subscription_count: number;
  owned: boolean; subscribed: boolean; is_favorite: boolean;
};
type Catalog = { identity: string; account: string; items: Listing[]; canSubscribe: boolean };
type Page = { items: Listing[]; has_more: boolean };
const errorCode = (cause: unknown) => cause instanceof KnowledgeError ? cause.code : "unavailable";

async function loadMarket(identity: string, signal: AbortSignal): Promise<Catalog> {
  const { data, account } = await haze<{ permissions: { can_view_marketplace: boolean; can_subscribe: boolean } }>(
    "knowledge/context-info", undefined, { signal });
  if (!data.permissions.can_view_marketplace) throw new KnowledgeError("denied");
  const items = new Map<number, Listing>();
  for (let page = 1; ; page++) {
    const result = await haze<Page>("marketplace/knowledge-bases?page=" + page, account, { signal });
    for (const row of result.data.items) items.set(row.id, row);
    if (!result.data.has_more) break;
  }
  return { identity, account, items: [...items.values()], canSubscribe: data.permissions.can_subscribe };
}

export function useKnowledgeMarket(identity?: string | null) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [selectedId, select] = useState<number>();
  const [openedId, openSubscribed] = useState<number>();
  const request = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);

  const refresh = useCallback(async (notice = "") => {
    if (!identity || mutation.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(notice);
    try {
      const next = await loadMarket(identity, controller.signal);
      if (!controller.signal.aborted) {
        setCatalog(next);
        select(id => next.items.some(item => item.id === id) ? id : undefined);
        openSubscribed(id => next.items.some(item => item.id === id && item.subscribed) ? id : undefined);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setCatalog(undefined);
      select(undefined);
      openSubscribed(undefined);
      setError(errorCode(cause));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [identity]);

  useEffect(() => {
    setCatalog(undefined);
    setPending(false);
    select(undefined);
    openSubscribed(undefined);
    if (!identity) return;
    const reload = () => { void refresh(); };
    reload();
    window.addEventListener("focus", reload);
    return () => {
      window.removeEventListener("focus", reload);
      request.current?.abort();
      mutation.current?.abort();
      mutation.current = null;
    };
  }, [identity, refresh]);

  const current = catalog?.identity === identity ? catalog : undefined;
  const items = current?.items ?? [];
  async function change(item: Listing, action: "favorite" | "subscribe") {
    if (!current || mutation.current || loading) return;
    if (action === "subscribe" && (item.owned || (!item.subscribed && !current.canSubscribe))) return;
    const controller = new AbortController();
    mutation.current = controller;
    setPending(true);
    let notice = "";
    try {
      const favorite = action === "favorite";
      const path = favorite ? "marketplace/knowledge-bases/" + item.id + "/favorite" : "knowledge-bases/" + item.id + "/subscribe";
      await haze(path, current.account, { method: !favorite && item.subscribed ? "DELETE" : "POST", signal: controller.signal });
    } catch (cause) {
      notice = errorCode(cause);
    } finally {
      if (mutation.current === controller) {
        mutation.current = null;
        setPending(false);
        // Re-read the server state, including after an ambiguous favorite toggle.
        void refresh(notice);
      }
    }
  }

  return {
    items,
    account: current?.account,
    canSubscribe: current?.canSubscribe,
    loading,
    error,
    pending,
    refresh,
    change,
    selected: items.find(item => item.id === selectedId),
    select,
    opened: items.find(item => item.id === openedId && item.subscribed),
    openSubscribed,
  };
}

export type KnowledgeMarketState = ReturnType<typeof useKnowledgeMarket>;
