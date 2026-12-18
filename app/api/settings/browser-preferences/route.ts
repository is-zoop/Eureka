import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { BROWSER_PREFERENCE_MAX_REQUEST, BROWSER_PREFERENCE_COOKIE } from "@/features/settings/shared/browser-preference-keys";
import { browserPreferenceId, canReadBrowserPreferences, localPreferenceOrigin, updateBrowserPreferences } from "@/features/settings/server/browser-preferences";

export async function POST(request: NextRequest) {
  const origin = localPreferenceOrigin(request.headers);
  if (!origin || request.headers.get("origin") !== origin || !isApiRequestAllowed(request)
    || !hasJsonContentType(request) || !canReadBrowserPreferences(request.cookies)) {
    return new NextResponse(null, { status: 403 });
  }
  const body = await request.text();
  if (Buffer.byteLength(body) > BROWSER_PREFERENCE_MAX_REQUEST) return new NextResponse(null, { status: 413 });
  let payload;
  try { payload = JSON.parse(body); } catch { return new NextResponse(null, { status: 400 }); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return new NextResponse(null, { status: 400 });
  const existing = browserPreferenceId(request.cookies.get(BROWSER_PREFERENCE_COOKIE)?.value);
  const id = existing ?? randomBytes(32).toString("hex");
  try { await updateBrowserPreferences(id, payload.seed, payload.changes); }
  catch { return new NextResponse(null, { status: 503 }); }
  const response = new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  if (!existing) response.cookies.set(BROWSER_PREFERENCE_COOKIE, id, { httpOnly: true, sameSite: "strict", path: "/", maxAge: 60 * 60 * 24 * 365 });
  return response;
}
