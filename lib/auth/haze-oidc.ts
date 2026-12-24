import "server-only";
import { hazeLoginScope } from "./knowledge-scope";

import { getAuthConfig } from "@/lib/auth/config";
import { IdentityProviderError, type IdentityProvider, type ProviderTokens } from "@/lib/auth/types";

type TokenPayload = { scope?: string; access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
type UserInfoPayload = { sub?: string; name?: string; phone?: string; email?: string | null; avatar_url?: string | null; permissions?: string[]; error?: string; error_description?: string };

function configOrThrow() {
  const config = getAuthConfig();
  if (!config) throw new Error("Marketplace identity provider is not configured");
  return config;
}

async function hazeFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) });
  } catch {
    throw new IdentityProviderError("haze_unavailable", "Haze could not be reached", true);
  }
}

function retryableResponseFailure(response: Response): boolean {
  // This also covers a successful status with an interrupted or malformed body.
  return response.ok || response.status === 408 || response.status === 429 || response.status >= 500;
}

async function tokenRequest(values: Record<string, string>): Promise<ProviderTokens> {
  const config = configOrThrow();
  const response = await hazeFetch(`${config.issuer}/api/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: config.clientId, ...values }),
  });
  const body = (await response.json().catch(() => null) ?? {}) as TokenPayload;
  const expiresIn = body.expires_in;
  if (!response.ok || !body.access_token || !body.refresh_token || typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new IdentityProviderError(body.error ?? "token_exchange_failed", body.error_description ?? "Haze token exchange failed", retryableResponseFailure(response));
  }
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresIn, scope: typeof body.scope === "string" ? body.scope : undefined };
}

export const hazeOidcProvider: IdentityProvider = {
  id: "haze-oidc",
  authorizationUrl({ state, codeChallenge }) {
    const config = configOrThrow();
    const url = new URL(`${config.issuer}/oauth/authorize`);
    // Eureka deliberately requires an explicit Haze credential check for each
    // new Eureka login instead of silently reusing the Haze SSO browser cookie.
    url.search = new URLSearchParams({ response_type: "code", client_id: config.clientId, redirect_uri: config.redirectUri, scope: hazeLoginScope, state, code_challenge: codeChallenge, code_challenge_method: "S256", prompt: "login" }).toString();
    return url.toString();
  },
  exchangeCode({ code, verifier }) {
    return tokenRequest({ grant_type: "authorization_code", code, redirect_uri: configOrThrow().redirectUri, code_verifier: verifier });
  },
  async revoke(token) {
    const config = configOrThrow();
    await hazeFetch(`${config.issuer}/api/oauth/revoke`, {
      method: "POST", redirect: "error", body: new URLSearchParams({ client_id: config.clientId, token }),
    });
  },
  refresh(refreshToken) {
    return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
  },
  async userInfo(accessToken) {
    const config = configOrThrow();
    const response = await hazeFetch(`${config.issuer}/api/oauth/userinfo`, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
    const body = (await response.json().catch(() => null) ?? {}) as UserInfoPayload;
    if (!response.ok || !body.sub || !body.name) {
      throw new IdentityProviderError(body.error ?? "userinfo_failed", body.error_description ?? "Haze user info request failed", retryableResponseFailure(response));
    }
    return { subject: body.sub, name: body.name, phone: body.phone, email: body.email, avatarUrl: body.avatar_url, permissions: body.permissions ?? [] };
  },
};
