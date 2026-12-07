"use client";

import { useEffect, useState } from "react";
import { fetchLocalRead } from "@/features/files/server/local-read";
import type { CommandRequestCache } from "../shared/command-request-cache";

export const COMMAND_DIRECTORY_CHANGED_EVENT = "eureka:command-directory-changed";

export function useCommandDirectory<T>(cache: CommandRequestCache<T>, url: string | null, active: boolean, open: boolean, scope = "", unauthorized?: T) {
  const key = url === null ? null : `${scope}\0${url}`;
  const [result, setResult] = useState<{ key: string; failed: boolean }>();

  useEffect(() => {
    if (!active || !url || !key) return;
    let cancelled = false;
    cache.load(key, async () => {
      const response = await fetchLocalRead(url, { timeoutMs: 15_000 });
      if (response.status === 401 && unauthorized !== undefined) return unauthorized;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json() as T;
    }).then(
      () => { if (!cancelled) setResult({ key, failed: false }); },
      () => { if (!cancelled) setResult({ key, failed: true }); },
    );
    // Another composer or an opening menu can reuse the in-flight request.
    return () => { cancelled = true; };
  }, [active, cache, key, open, unauthorized, url]);

  const data = key === null ? undefined : cache.peek(key);
  return { data, failed: data === undefined && result?.key === key && result.failed };
}
