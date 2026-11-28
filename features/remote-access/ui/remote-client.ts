export const API = "/api/remote-access";

export class RemoteClientError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export function isRemoteUnauthorized(error: unknown) {
  return error instanceof RemoteClientError && error.status === 401;
}

export async function remoteRead<T>(path: string, read: (response: Response) => Promise<T>, body?: object, signal?: AbortSignal, timeout = 15_000): Promise<T> {
  const deadline = new AbortController();
  const abort = () => deadline.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetch(`${API}${path}`, {
      cache: "no-store",
      signal: deadline.signal,
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new RemoteClientError(response.status, typeof payload?.error === "string" ? payload.error : "unavailable");
    }
    return await read(response);
  } catch (error) {
    if (signal?.aborted || error instanceof RemoteClientError) throw error;
    throw new RemoteClientError(0, deadline.signal.aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export function remoteRequest<T>(path: string, body?: object, signal?: AbortSignal, timeout?: number): Promise<T> {
  return remoteRead(path, response => response.json(), body, signal, timeout);
}
