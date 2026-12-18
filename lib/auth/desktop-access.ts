import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { desktopLoopbackOrigin } from "../desktop-loopback";

export const DESKTOP_ACCESS_COOKIE = "eureka_desktop_access";

export function desktopAccessEnabled(): boolean {
  return process.env.EUREKA_DESKTOP_ACCESS_TOKEN !== undefined;
}

export function isDesktopServiceRequest(request: Request): boolean {
  const origin = desktopLoopbackOrigin();
  return Boolean(origin && new URL(request.url).protocol === "http:"
    && request.headers.get("host") === new URL(origin).host
    && !request.headers.has("tailscale-user-login"));
}

export function isDesktopWindowRequest(request: NextRequest): boolean {
  const expected = process.env.EUREKA_DESKTOP_ACCESS_TOKEN;
  const token = request.cookies.get(DESKTOP_ACCESS_COOKIE)?.value;
  return Boolean(expected && token && /^[a-f0-9]{64}$/.test(expected) && /^[a-f0-9]{64}$/.test(token)
    && isDesktopServiceRequest(request) && timingSafeEqual(Buffer.from(expected), Buffer.from(token)));
}

export function hasDesktopStartupProof(request: Request): boolean {
  const startupId = process.env.EUREKA_DESKTOP_STARTUP_ID;
  const proof = request.headers.get("x-eureka-desktop-startup-proof");
  return Boolean(startupId && /^[a-f0-9]{32}$/.test(startupId) && proof && /^[a-f0-9]{64}$/.test(proof)
    && timingSafeEqual(createHash("sha256").update(startupId).digest(), Buffer.from(proof, "hex")));
}

export function desktopLoginResult(request: Request, success: boolean): NextResponse {
  const chinese = /^zh\b/i.test(request.headers.get("accept-language") ?? "");
  const title = chinese ? "Eureka 桌面登录" : "Eureka desktop sign-in";
  const message = success
    ? (chinese ? "授权完成，请返回 Eureka 桌面窗口。" : "Authorization complete. Return to the Eureka desktop window.")
    : (chinese ? "授权未完成，请返回 Eureka 桌面窗口重试。" : "Authorization could not be completed. Return to Eureka to retry.");
  const html = `<!doctype html><html lang="${chinese ? "zh-CN" : "en"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><main><h1>${title}</h1><p>${message}</p></main></html>`;
  return new NextResponse(html, {
    status: success ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
