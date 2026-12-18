import { NextResponse, type NextRequest } from "next/server";
import {
  isApiRequestAllowed,
  isApiRequestHostAllowed,
} from "@/lib/request-security";
import { AUTH_SESSION_COOKIE } from "@/lib/auth/config";
import { readAuthSessionValue } from "@/lib/auth/session-value";
import { GUEST_SESSION_COOKIE, isGuestSessionValue } from "@/lib/auth/guest";
import { desktopAccessEnabled, hasDesktopStartupProof, isDesktopServiceRequest, isDesktopWindowRequest } from "./lib/auth/desktop-access";
import {
  isRemoteDesktopRequest, isReservedRemoteHost, remoteServeRequest,
  REMOTE_API_PREFIX, REMOTE_DESKTOP_PATH, REMOTE_PAGE_PATH,
} from "./features/remote-access/server/request";

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const isApiRequest = pathname === "/api"
    || pathname.startsWith("/api/");
  const isImageOptimizer = pathname === "/_next/image";
  const desktopOnly = desktopAccessEnabled();
  const remoteApi = pathname.startsWith(REMOTE_API_PREFIX);
  if (pathname === REMOTE_DESKTOP_PATH) {
    return isRemoteDesktopRequest(request) ? NextResponse.next() : new NextResponse(null, { status: 403 });
  }
  if (remoteApi || pathname === REMOTE_PAGE_PATH || isReservedRemoteHost(request)) {
    const remote = remoteServeRequest(request);
    if (!remote) return new NextResponse(null, { status: 403 });
    const navigation = request.method === "GET" || request.method === "HEAD";
    if (navigation && (pathname === "/" || pathname === "/login")) {
      return NextResponse.redirect(new URL(REMOTE_PAGE_PATH, remote.origin), { headers: { "Cache-Control": "no-store" } });
    }
    if (remoteApi || (navigation && (pathname === REMOTE_PAGE_PATH || pathname === "/offline.html" || isImageOptimizer))) {
      return NextResponse.next();
    }
    return new NextResponse(null, { status: 403 });
  }
  // Extra Tailscale-host matching below covers files with image-like suffixes.
  // Unenrolled hosts keep the original static-route exclusions.
  if (!desktopOnly && isImageOptimizer) return NextResponse.next();
  if (!desktopOnly && isApiRequest && /\.(?:png|jpg|jpeg|gif|svg|ico|webp)$/.test(pathname)
    && !pathname.startsWith("/api/organization-extensions/")) return NextResponse.next();
  // OAuth redirects are necessarily cross-site. The callback verifies its
  // encrypted, short-lived state cookie and PKCE code verifier itself, so only
  // this exact navigation may bypass the generic Origin/Sec-Fetch-Site check.
  const isOAuthNavigation = pathname === "/api/marketplace-auth/callback/haze"
    || pathname === "/api/marketplace-auth/start";
  const isTrustedRequest = isOAuthNavigation
    ? isApiRequestHostAllowed(request)
    : isApiRequest
      ? isApiRequestAllowed(request)
    : isApiRequestHostAllowed(request);

  if (!isTrustedRequest) {
    console.warn("[request-security] Rejected request", {
      pathname,
      host: request.headers.get("host"),
      fetchSite: request.headers.get("sec-fetch-site"),
      oauthNavigation: isOAuthNavigation,
    });
    if (!isApiRequest) {
      return new NextResponse("Untrusted request", { status: 403 });
    }
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const isPublicPage = pathname === "/login" || isImageOptimizer;
  // The native gate consumes a one-use exact-payload ticket, never a browser cookie.
  const isNativeBrowserGate = pathname === "/api/automation/browser-ticket" && request.method === "POST" && /^[a-f0-9]{64}$/.test(request.headers.get("x-eureka-browser-ticket") ?? "");
  const isNativeUpdateGate = pathname === "/api/desktop-update" && request.method === "POST" && /^[a-f0-9]{32}$/.test(request.headers.get("x-eureka-update-token") ?? "");
  const isDesktopStartupProbe = pathname === "/api/desktop-startup" && request.method === "GET"
    && (!desktopOnly || hasDesktopStartupProof(request));
  // Two exact synthetic fixtures are accessible from the independent WebView
  // profile during development. Host/origin checks above still apply.
  const isDevelopmentResearchFixture = process.env.NODE_ENV === "development"
    && (pathname === "/automation-research-demo.html" || pathname === "/api/automation/research-demo" || pathname === "/automation-app-demo.html");
  if (desktopOnly && !isDesktopWindowRequest(request)) {
    const desktopOAuth = isOAuthNavigation && request.method === "GET"
      && (pathname.endsWith("/callback/haze") || request.nextUrl.searchParams.has("desktopRequest"));
    if (!isDesktopServiceRequest(request) || !(desktopOAuth || isNativeBrowserGate || isNativeUpdateGate
      || isDesktopStartupProbe || isDevelopmentResearchFixture)) {
      const headers = { "Cache-Control": "no-store" };
      const message = "Open Eureka in the desktop application. 请在 Eureka 桌面应用中打开工作区。";
      return isApiRequest ? NextResponse.json({ error: message }, { status: 403, headers })
        : new NextResponse(message, { status: 403, headers });
    }
  }
  const isMarketplaceAuthRoute = pathname.startsWith("/api/marketplace-auth/");
  if (!isPublicPage && !isMarketplaceAuthRoute && !isDevelopmentResearchFixture && !isNativeBrowserGate && !isNativeUpdateGate && !isDesktopStartupProbe) {
    const guest = isGuestSessionValue(request.cookies.get(GUEST_SESSION_COOKIE)?.value);
    if (guest && pathname !== "/api/organization-extensions/composer" && (pathname === "/api/organization-extensions" || pathname.startsWith("/api/organization-extensions/"))) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }
    const session = readAuthSessionValue(request.cookies.get(AUTH_SESSION_COOKIE)?.value);
    if (!session && !guest) {
      if (isApiRequest) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("returnTo", `${pathname}${request.nextUrl.search}`);
      return NextResponse.redirect(loginUrl);
    }
  }

  return NextResponse.next();
}

export const config = { matcher: [
  "/api/:path*",
  "/_next/image",
  "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icons/|sw.js|workbox-|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp)$).*)",
] };
