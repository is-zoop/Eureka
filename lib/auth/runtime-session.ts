import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getAuthConfig } from "@/lib/auth/config";
import { getIdentityProvider } from "@/lib/auth/provider";
import { clearHazeRuntimeSession, hazeRuntimeSessionPath, readHazeRuntimeState, refreshHazeRuntimeSession, startHazeRuntimeSession } from "./haze-runtime-store.mjs";
import { isIdentityProviderUnavailable, type AuthSession } from "@/lib/auth/types";

export function getRuntimeHazeConfig() {
  const config = getAuthConfig();
  return config ? { ...config, path: hazeRuntimeSessionPath(getAgentDir()) } : null;
}

/** Initialize a new login; never call this with an old browser cookie. */
export async function writeRuntimeHazeSession(session: AuthSession): Promise<AuthSession> {
  const config = getRuntimeHazeConfig();
  return config ? startHazeRuntimeSession(config, session) : session;
}

export function readRuntimeHazeSession(): AuthSession | null {
  const config = getRuntimeHazeConfig();
  return config ? readHazeRuntimeState(config)?.session ?? null : null;
}

export async function refreshRuntimeHazeSession(binding?: AuthSession, reportUnavailable = false, rejectedToken?: string): Promise<AuthSession | null> {
  const config = getRuntimeHazeConfig(), provider = getIdentityProvider();
  if (!config || !provider || (binding && !binding.runtimeId)) return null;
  try {
    return await refreshHazeRuntimeSession(config, binding ? {
      runtimeId: binding.runtimeId, subject: binding.principal.subject, providerId: binding.providerId,
    } : {}, (token: string) => provider.refresh(token), rejectedToken);
  } catch (error) {
    if (reportUnavailable && isIdentityProviderUnavailable(error)) throw error;
    return null;
  }
}

export async function clearRuntimeHazeSession(binding?: AuthSession | null) {
  const config = getRuntimeHazeConfig();
  if (!config || binding === null || (binding && !binding.runtimeId)) return false;
  return clearHazeRuntimeSession(config, binding ? { runtimeId: binding.runtimeId, subject: binding.principal.subject } : {}, binding ? getIdentityProvider()?.revoke : undefined);
}
