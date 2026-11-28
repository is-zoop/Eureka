import { NextResponse } from "next/server";
import { browserAccess, browserError } from "@/server/browser/browser-access";
import { browserAction, browserReady, browserState, closeBrowser } from "@/server/browser/browser-runtime";
import type { BrowserAction } from "@/features/workspace/platform/browser-types";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const access = await browserAccess(params.get("sessionId"));
    return NextResponse.json({ state: browserState(access.owner, access.sessionId), ready: await browserReady() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return NextResponse.json({ error: browserError(error) }, { status: 403 }); }
}
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const access = await browserAccess(typeof body.sessionId === "string" ? body.sessionId : null);
    const opened = body.action === "close"
      ? await closeBrowser(access.owner, access.sessionId)
      : await browserAction(access.owner, access.sessionId, body as BrowserAction);
    return NextResponse.json({ state: browserState(access.owner, access.sessionId), ...(opened ? { tabId: opened.tabId } : {}) });
  } catch (error) { return NextResponse.json({ error: browserError(error) }, { status: 400 }); }
}
