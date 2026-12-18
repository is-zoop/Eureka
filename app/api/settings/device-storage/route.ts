import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  cleanDeviceStorageMedia,
  DeviceStorageError,
  invalidateDeviceStorageCache,
  openDeviceStorageFolder,
  scanDeviceStorage,
} from "@/features/settings/server/device-storage";
import type { DeviceStorageMediaTarget } from "@/features/settings/shared/device-storage";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

export async function GET(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403, ...NO_STORE });
  }
  try {
    const force = new URL(request.url).searchParams.get("refresh") === "1";
    const snapshot = await scanDeviceStorage({ force, signal: request.signal });
    return NextResponse.json(snapshot, NO_STORE);
  } catch (error) {
    const status = error instanceof DeviceStorageError ? error.status : 500;
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status, ...NO_STORE });
  }
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request) || !hasJsonContentType(request)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403, ...NO_STORE });
  }
  try {
    const body = await request.json() as {
      action?: unknown;
      folderId?: unknown;
      targets?: unknown;
    };
    if (body?.action === "open-folder") {
      if (typeof body.folderId !== "string") {
        return NextResponse.json({ error: "folderId is required" }, { status: 400, ...NO_STORE });
      }
      const result = await openDeviceStorageFolder(body.folderId);
      return NextResponse.json({ ok: true, path: result.path }, NO_STORE);
    }
    if (body?.action === "clean-media") {
      if (!Array.isArray(body.targets) || !body.targets.every((item) => item === "generatedImages" || item === "recordings")) {
        return NextResponse.json({ error: "targets must be a valid array" }, { status: 400, ...NO_STORE });
      }
      const result = await cleanDeviceStorageMedia(body.targets as DeviceStorageMediaTarget[]);
      invalidateDeviceStorageCache();
      return NextResponse.json({ ok: true, ...result }, NO_STORE);
    }
    return NextResponse.json({ error: "Invalid action" }, { status: 400, ...NO_STORE });
  } catch (error) {
    const status = error instanceof DeviceStorageError ? error.status : 500;
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status, ...NO_STORE });
  }
}
