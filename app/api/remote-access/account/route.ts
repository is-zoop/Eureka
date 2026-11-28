import type { NextRequest } from "next/server";
import { remoteFailure, remoteJson, requireDevice } from "@/features/remote-access/server/http";
import type { RemoteAccountProfile } from "@/features/remote-access/shared/types";
import { safeAvatarUrl } from "@/lib/auth/avatar";
import { readRuntimeHazeSession } from "@/lib/auth/runtime-session";

export async function GET(request: NextRequest) {
  try {
    const { assertDevice } = requireDevice(request);
    if (request.nextUrl.searchParams.get("view") === "quota") {
      const { readSubscriptionQuotas } = await import("@/server/models/subscription-quota-runtime");
      assertDevice();
      const { accounts } = await readSubscriptionQuotas(request.signal, true, false);
      assertDevice();
      return remoteJson({ accounts: accounts.map(({ id, name, plan, status, windows }) => ({ id, name, plan, status, windows })) });
    }
    const principal = readRuntimeHazeSession()?.principal;
    const user: RemoteAccountProfile | null = principal ? {
      name: principal.name.slice(0, 140),
      email: typeof principal.email === "string" ? principal.email.trim().slice(0, 254) || null : null,
      avatarUrl: safeAvatarUrl(principal.avatarUrl),
    } : null;
    return remoteJson({ user });
  } catch (error) {
    return remoteFailure(error);
  }
}
