import type { NextRequest } from "next/server";
import { remoteFailure, requireDevice } from "@/features/remote-access/server/http";
import { remoteProgressStream } from "@/features/remote-access/server/progress";
import { openRemoteSession } from "@/features/remote-access/server/sessions";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { store, device, assertDevice } = requireDevice(request);
    const { id } = await params;
    await openRemoteSession(id);
    assertDevice();
    const stream = remoteProgressStream(id, request.signal, assertDevice, close => store.subscribe(device.id, close));
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return remoteFailure(error);
  }
}
