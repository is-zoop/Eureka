import { NextResponse, type NextRequest } from "next/server";
import { hasJsonContentType, isApiRequestOriginAllowed } from "../../../lib/request-security";
import { remoteServeRequest } from "./request";
import { RemoteAccessError } from "./store";

export const DEVICE_COOKIE = "__Host-eureka-remote";
export const PAIRING_COOKIE = "__Host-eureka-pairing";

export function remoteJson(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function remoteFailure(error: unknown) {
  if (RemoteAccessError.is(error)) return remoteJson({ error: error.code }, error.status);
  return remoteJson({ error: "unavailable" }, 500);
}

export function cookieOptions(expiresAt: number) {
  return { httpOnly: true, secure: true, sameSite: "strict" as const, path: "/", expires: new Date(expiresAt) };
}

export function requireServe(request: Request) {
  const authorization = remoteServeRequest(request);
  if (!authorization || !isApiRequestOriginAllowed(request)
    || (request.method === "POST" && request.headers.get("origin") !== authorization.origin)) {
    throw new RemoteAccessError(403, "untrusted_request");
  }
  return authorization;
}

export function requireDevice(request: NextRequest) {
  const { store, tailnetUser } = requireServe(request);
  const token = request.cookies.get(DEVICE_COOKIE)?.value;
  const device = store.authenticate(token, tailnetUser);
  if (!device) throw new RemoteAccessError(401, "pairing_required");
  const assertDevice = () => {
    if (!store.authenticate(token, tailnetUser)) throw new RemoteAccessError(401, "pairing_required");
  };
  return { store, device, assertDevice };
}

export async function remoteBody(request: Request, limit = 1024): Promise<Record<string, unknown>> {
  if (!hasJsonContentType(request)) throw new RemoteAccessError(415, "invalid_request");
  if (Number(request.headers.get("content-length")) > limit) throw new RemoteAccessError(413, "request_too_large");
  const reader = request.body?.getReader();
  if (!reader) throw new RemoteAccessError(400, "invalid_request");
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > limit) {
        void reader.cancel().catch(() => {});
        throw new RemoteAccessError(413, "request_too_large");
      }
      bytes.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Malformed request. */ }
  throw new RemoteAccessError(400, "invalid_request");
}
