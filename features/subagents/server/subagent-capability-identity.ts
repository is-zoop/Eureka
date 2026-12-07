import { AsyncLocalStorage } from "node:async_hooks";
import { getAuthConfig } from "@/lib/auth/config";
import type { AuthSession } from "@/lib/auth/types";
import { assertHazeMcpIdentity, type HazeMcpIdentity } from "@/server/mcp/haze-native-mcp-auth";

declare global {
  var __eurekaSubagentIdentity: AsyncLocalStorage<HazeMcpIdentity | null> | undefined;
}
const scope = globalThis.__eurekaSubagentIdentity ??= new AsyncLocalStorage<HazeMcpIdentity | null>();

export function withSubagentIdentity<T>(session: AuthSession | null, action: () => T): T {
  const source = getAuthConfig()?.issuer;
  return scope.run(source && session?.runtimeId
    ? { source, runtimeId: session.runtimeId, subject: session.principal.subject, providerId: session.providerId }
    : null, action);
}

export function currentSubagentIdentity() {
  const identity = scope.getStore();
  if (!identity) return undefined;
  try {
    assertHazeMcpIdentity(identity);
    return identity;
  } catch {
    return undefined;
  }
}

export function subagentRequestIdentityKey() {
  const identity = scope.getStore();
  return identity ? JSON.stringify(identity) : "";
}

export function assertSubagentRequestIdentity() {
  const identity = scope.getStore();
  if (identity) assertHazeMcpIdentity(identity);
}
