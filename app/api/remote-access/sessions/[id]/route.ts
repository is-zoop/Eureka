import type { NextRequest } from "next/server";
import { remoteBody, remoteFailure, remoteJson, requireDevice } from "@/features/remote-access/server/http";
import { commandRemoteSession, readRemoteSession } from "@/features/remote-access/server/sessions";
import { RemoteAccessError } from "@/features/remote-access/server/store";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { assertDevice } = requireDevice(request);
    const { id } = await params;
    const result = await readRemoteSession(id, request.nextUrl.searchParams.get("before"));
    assertDevice();
    return remoteJson(result);
  } catch (error) {
    return remoteFailure(error);
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { assertDevice } = requireDevice(request);
    const [{ id }, body] = await Promise.all([params, remoteBody(request, 52_000)]);
    assertDevice();
    try {
      const result = await commandRemoteSession(id, body, assertDevice);
      return remoteJson({ accepted: true, ...result });
    } catch (error) {
      if (RemoteAccessError.is(error)) throw error;
      throw new RemoteAccessError(409, "task_rejected");
    }
  } catch (error) {
    return remoteFailure(error);
  }
}
