import "server-only";
import { desktopLoopbackOrigin } from "../desktop-loopback";

export type AuthConfig = {
  provider: "haze-oidc";
  issuer: string;
  clientId: string;
  redirectUri: string;
  sessionSecret: string;
};

function required(name: string): string | null {
  const value = process.env[name]?.trim();
  return value || null;
}

export function getAuthConfig(): AuthConfig | null {
  const provider = required("EUREKA_AUTH_PROVIDER") ?? "haze-oidc";
  const issuer = required("EUREKA_AUTH_HAZE_ISSUER");
  const clientId = required("EUREKA_AUTH_CLIENT_ID");
  let redirectUri = required("EUREKA_AUTH_REDIRECT_URI");
  const sessionSecret = required("EUREKA_AUTH_SESSION_SECRET");
  if (!issuer || !clientId || !redirectUri || !sessionSecret || sessionSecret.length < 32 || provider !== "haze-oidc") return null;
  if (process.env.EUREKA_DESKTOP_PORT !== undefined) {
    const origin = desktopLoopbackOrigin();
    const callback = URL.canParse(redirectUri) ? new URL(redirectUri) : null;
    if (!origin || !callback || callback.protocol !== "http:" || callback.hostname !== "127.0.0.1"
      || callback.pathname !== "/api/marketplace-auth/callback/haze" || callback.username || callback.password
      || callback.href.includes("?") || callback.href.includes("#")) return null;
    redirectUri = new URL(callback.pathname, origin).href;
  }
  return { provider, issuer: issuer.replace(/\/$/, ""), clientId, redirectUri, sessionSecret };
}

export const AUTH_SESSION_COOKIE = "eureka_marketplace_session";
export const AUTH_TRANSACTION_COOKIE = "eureka_marketplace_oauth";
export const MARKETPLACE_PERMISSION = "page.marketplace";
