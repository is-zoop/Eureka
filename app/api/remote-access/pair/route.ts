import type { NextRequest } from "next/server";
import { cookieOptions, DEVICE_COOKIE, PAIRING_COOKIE, remoteBody, remoteFailure, remoteJson, requireServe } from "@/features/remote-access/server/http";
import { RemoteAccessError } from "@/features/remote-access/server/store";

function browserLabel(ua: string) {
  const device = /iPhone/i.test(ua) ? "iPhone" : /iPad/i.test(ua) ? "iPad" : /Android/i.test(ua) ? "Android" : "Browser";
  const browser = /CriOS|Chrome/i.test(ua) ? "Chrome" : /FxiOS|Firefox/i.test(ua) ? "Firefox" : /Safari/i.test(ua) ? "Safari" : null;
  return browser ? `${device} · ${browser}` : device;
}

export function GET(request: NextRequest) {
  try {
    const { store, tailnetUser } = requireServe(request);
    const connected = Boolean(store.authenticate(request.cookies.get(DEVICE_COOKIE)?.value, tailnetUser));
    return remoteJson({ connected, pending: !connected && Boolean(request.cookies.get(PAIRING_COOKIE)?.value) });
  } catch (error) {
    return remoteFailure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { store, tailnetUser } = requireServe(request);
    const body = await remoteBody(request);
    if (body.action === "claim") {
      const { claim, verification, expiresAt } = store.claim(body.code, tailnetUser, browserLabel(request.headers.get("user-agent") ?? ""));
      const response = remoteJson({ verification, expiresAt });
      response.cookies.set(PAIRING_COOKIE, claim, cookieOptions(expiresAt));
      return response;
    }
    if (body.action !== "poll") throw new RemoteAccessError(400, "invalid_request");
    const result = store.poll(request.cookies.get(PAIRING_COOKIE)?.value ?? "", tailnetUser);
    if (!result.value) return remoteJson(result);
    const response = remoteJson({ connected: true });
    response.cookies.set(DEVICE_COOKIE, result.value, cookieOptions(result.expiresAt));
    response.cookies.set(PAIRING_COOKIE, "", cookieOptions(0));
    return response;
  } catch (error) {
    return remoteFailure(error);
  }
}
