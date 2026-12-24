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
  const title = success
    ? (chinese ? "Haze 授权已完成" : "Authorization complete")
    : (chinese ? "Haze 授权未完成" : "Haze authorization failed");
  const message = success
    ? (chinese ? "请返回 Eureka 桌面端，应用会自动继续。你可以关闭此浏览器页面。" : "Return to Eureka on your desktop to continue. You can close this tab.")
    : (chinese ? "请返回 Eureka 桌面端重新发起登录。你可以关闭此浏览器页面。" : "Return to Eureka on your desktop and sign in again. You can close this tab.");
  // The external browser cannot load the desktop workspace or its stylesheets.
  // Mirror the login page and CardHeader with self-contained styles.
  const html = `<!doctype html>
<html lang="${chinese ? "zh-CN" : "en"}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · Eureka</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f8f9fb; --bg-panel: #fff; --text: #0f172a; --text-muted: #556070;
      --border: rgb(15 23 42 / 6.8%);
      --shadow-soft: 0 1px 2px rgb(15 23 42 / 3.5%), 0 6px 20px rgb(15 23 42 / 5%);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #141416; --bg-panel: #202024; --text: #f0f0f2; --text-muted: #9c9ca6;
        --border: rgb(255 255 255 / 7.5%);
        --shadow-soft: 0 1px 2px rgb(0 0 0 / 32%), 0 6px 20px rgb(0 0 0 / 22%), inset 0 1px rgb(255 255 255 / 6%);
      }
    }
    body {
      margin: 0; box-sizing: border-box; min-height: 100vh; min-height: 100dvh; padding: 24px;
      display: grid; place-items: center; isolation: isolate; position: relative;
      background: var(--bg); color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    body::before {
      content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none;
      background: radial-gradient(circle, color-mix(in srgb, var(--text) 18%, transparent) .7px, transparent .8px) 0 0 / 8px 8px;
      mask-image: linear-gradient(to bottom, #000, transparent 65%);
    }
    main {
      box-sizing: border-box; width: min(100%, 384px); padding: 24px; overflow-wrap: anywhere;
      border: 1px solid var(--border); border-radius: 12px; background: var(--bg-panel); box-shadow: var(--shadow-soft);
    }
    h1 { margin: 0; font-size: 18px; line-height: 28px; font-weight: 600; letter-spacing: -.01em; }
    p { margin: 6px 0 0; font-size: 14px; line-height: 20px; color: var(--text-muted); }
  </style>
</head>
<body><main><h1>${title}</h1><p>${message}</p></main></body>
</html>`;
  return new NextResponse(html, {
    status: success ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
