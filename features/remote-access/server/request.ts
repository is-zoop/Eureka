import { timingSafeEqual } from "node:crypto";
import { isApiRequestOriginAllowed } from "../../../lib/request-security";
import { desktopLoopbackOrigin } from "../../../lib/desktop-loopback";
import { remoteAccessStore, remoteAdminToken, remoteOrigin } from "./store";

export const REMOTE_DESKTOP_PATH = "/api/remote-access/desktop";
export const REMOTE_API_PREFIX = "/api/remote-access/";
export const REMOTE_PAGE_PATH = "/remote";

export function isReservedRemoteHost(request: Request) {
  const authority = request.headers.get("host")?.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!authority?.endsWith(".ts.net")) return false;
  return remoteAccessStore()?.origin === `https://${authority}`;
}

// Serve strips incoming identity headers. The bundled service listens on
// loopback and device authorization still requires a separate Eureka cookie.
export function remoteServeRequest(request: Request) {
  const store = remoteAccessStore();
  const authority = request.headers.get("host");
  const forwarded = request.headers.get("x-forwarded-host");
  const tailnetUser = request.headers.get("tailscale-user-login");
  const origin = store?.origin;
  if (!store?.enabled || !origin || !authority || !forwarded
    || remoteOrigin(authority) !== origin || remoteOrigin(forwarded) !== origin
    || new URL(request.url).protocol !== "https:" || request.headers.get("x-forwarded-proto") !== "https"
    || request.headers.has("tailscale-funnel-request") || !tailnetUser || tailnetUser.length > 512) return null;
  return { store, origin, tailnetUser };
}

export function isRemoteDesktopRequest(request: Request) {
  const token = request.headers.get("x-eureka-remote-admin") ?? "";
  const expected = remoteAdminToken();
  const origin = desktopLoopbackOrigin();
  return origin !== null && request.method === "POST" && request.headers.get("host") === new URL(origin).host
    && new URL(request.url).protocol === "http:" && !request.headers.has("tailscale-user-login")
    && isApiRequestOriginAllowed(request) && /^[a-f0-9]{64}$/.test(token) && expected !== null
    && timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}
