import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { safeAvatarUrl } from "@/lib/auth/avatar";
import { hasMarketplaceAccess, verifyMarketplaceSession } from "@/lib/auth/marketplace";
import { authCookieOptions, clearAuthSession, readAuthSession, readGuestSession, writeAuthSession } from "@/lib/auth/session";
import { isIdentityProviderUnavailable, type AuthSession } from "@/lib/auth/types";
import { GUEST_AVATAR_URL, GUEST_NAME, GUEST_SESSION_COOKIE, GUEST_SESSION_MAX_AGE } from "@/lib/auth/guest";
import { getAuthConfig } from "@/lib/auth/config";

const noStore = { headers: { "Cache-Control": "no-store" } };

function signedInProfile(session: AuthSession, cloudUnavailable = false) {
  return NextResponse.json({
    authenticated: true,
    guest: false,
    marketplace: !cloudUnavailable && hasMarketplaceAccess(session),
    cloudUnavailable,
    user: {
      name: session.principal.name,
      email: session.principal.email ?? null,
      workspaceKey: createHash("sha256").update(JSON.stringify([getAuthConfig()?.issuer, session.principal.subject])).digest("hex"),
      avatarUrl: safeAvatarUrl(session.principal.avatarUrl),
      permissions: cloudUnavailable ? [] : session.principal.permissions,
    },
  }, noStore);
}

export async function GET() {
  const guest = await readGuestSession();
  const current = guest ? null : await readAuthSession();
  if (current) {
    try {
      const result = await verifyMarketplaceSession(current, true);
      if (result) {
        const response = signedInProfile(result.session);
        if (result.refreshed) await writeAuthSession(response.cookies, result.session);
        return response;
      }
    } catch (error) {
      if (!isIdentityProviderUnavailable(error)) throw error;
      // The runtime matched this login before contacting Haze. Keep the cookie
      // and show its cached profile while live permissions are unavailable.
      return signedInProfile(current, true);
    }
  }
  const response = NextResponse.json({
    authenticated: false,
    guest: true,
    marketplace: false,
    user: { name: GUEST_NAME, email: null, avatarUrl: GUEST_AVATAR_URL, permissions: [] },
  }, noStore);
  if (!guest) {
    await clearAuthSession(response.cookies, current);
    response.cookies.set(GUEST_SESSION_COOKIE, "1", authCookieOptions(GUEST_SESSION_MAX_AGE));
  }
  return response;
}
