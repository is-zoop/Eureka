import type { NextRequest } from "next/server";
import { remoteFailure, remoteJson, requireDevice } from "@/features/remote-access/server/http";
import { readRemoteOptions } from "@/features/remote-access/server/sessions";

export async function GET(request: NextRequest) {
  try {
    const { assertDevice } = requireDevice(request);
    const params = request.nextUrl.searchParams;
    const result = await readRemoteOptions(params.get("session"), params.get("project"));
    assertDevice();
    return remoteJson(result);
  } catch (error) {
    return remoteFailure(error);
  }
}
