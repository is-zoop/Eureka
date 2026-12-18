export interface BrowserPasswordEntry {
  id: string;
  envId: string;
  siteName: string;
  origin: string;
  username: string;
  note: string;
  createdAt: number;
  updatedAt: number;
  source?: "vault" | "browser";
}

export interface BrowserPasswordInput {
  envId: string;
  siteName: string;
  origin: string;
  username: string;
  password?: string;
  note?: string;
}

const IDENTITY_TIMEOUT_MS = 20_000;

async function verifyOwner(owner: string): Promise<void> {
  const response = await fetch("/api/automation/identity", {
    cache: "no-store",
    signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
  });
  const identity = await response.json();
  if (!response.ok || (identity.ownerKey !== owner && !identity.ownerKeys?.includes(owner))) {
    throw new Error("identityUnavailable");
  }
}

function mapVaultError(error: unknown): Error {
  if (typeof error === "string") {
    if (/command\s+desktop_browser_passwords\s+not found|unknown command/i.test(error)) {
      return new Error("desktopUpdateRequired");
    }
    if (/desktop_browser_passwords.*not allowed/i.test(error)) {
      return new Error("vaultForbidden");
    }
    if (/^vault[A-Za-z]+$/.test(error)) {
      return new Error(error);
    }
  }
  return new Error("vaultStorageFailed");
}

export async function listBrowserPasswords(owner: string, skipVerify = false): Promise<BrowserPasswordEntry[]> {
  if (!skipVerify) await verifyOwner(owner);
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const result = await invoke<{ entries: BrowserPasswordEntry[] }>("desktop_browser_passwords", {
      owner,
      action: "list",
      id: null,
      entry: null,
    });
    return Array.isArray(result?.entries) ? result.entries : [];
  } catch (error) {
    throw mapVaultError(error);
  }
}

export async function revealBrowserPassword(owner: string, id: string): Promise<string> {
  await verifyOwner(owner);
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const result = await invoke<{ password: string }>("desktop_browser_passwords", {
      owner,
      action: "reveal",
      id,
      entry: null,
    });
    if (typeof result?.password !== "string") throw new Error("vaultStorageFailed");
    return result.password;
  } catch (error) {
    throw error instanceof Error && error.message === "vaultStorageFailed" ? error : mapVaultError(error);
  }
}

export async function saveBrowserPassword(
  owner: string,
  input: BrowserPasswordInput,
  id?: string,
): Promise<{ entry: BrowserPasswordEntry; entries: BrowserPasswordEntry[] }> {
  await verifyOwner(owner);
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<{ entry: BrowserPasswordEntry; entries: BrowserPasswordEntry[] }>(
      "desktop_browser_passwords",
      {
        owner,
        action: id ? "update" : "create",
        id: id ?? null,
        entry: {
          envId: input.envId,
          siteName: input.siteName,
          origin: input.origin,
          username: input.username,
          password: input.password ?? null,
          note: input.note ?? "",
        },
      },
    );
  } catch (error) {
    throw mapVaultError(error);
  }
}

export async function deleteBrowserPassword(owner: string, id: string): Promise<BrowserPasswordEntry[]> {
  await verifyOwner(owner);
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const result = await invoke<{ entries: BrowserPasswordEntry[] }>("desktop_browser_passwords", {
      owner,
      action: "delete",
      id,
      entry: null,
    });
    return Array.isArray(result?.entries) ? result.entries : [];
  } catch (error) {
    throw mapVaultError(error);
  }
}
