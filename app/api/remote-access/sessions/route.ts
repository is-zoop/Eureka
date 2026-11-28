import type { NextRequest } from "next/server";
import { remoteBody, remoteFailure, remoteJson, requireDevice } from "@/features/remote-access/server/http";
import { createRemoteSession, listRemoteSessions } from "@/features/remote-access/server/sessions";
import { RemoteAccessError } from "@/features/remote-access/server/store";

export async function GET(request: NextRequest) {
  try {
    const { assertDevice } = requireDevice(request);
    const params = request.nextUrl.searchParams;
    const offset = Number(params.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RemoteAccessError(400, "invalid_request");
    const result = await listRemoteSessions(offset, params.get("project"), params.get("archived") === "1");
    assertDevice();
    return remoteJson(result);
  } catch (error) {
    return remoteFailure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const { assertDevice } = requireDevice(request);
    const body = await remoteBody(request, 52_000);
    assertDevice();
    return remoteJson(await createRemoteSession(body, assertDevice), 201);
  } catch (error) {
    return remoteFailure(error);
  }
}
