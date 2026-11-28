import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { writePrivateFileAtomicSync } from "../../../lib/atomic-file";
import type { RemoteDesktopStatus, RemoteDeviceInfo, RemotePairingInfo } from "../shared/types";

const PAIRING_DURATION = 120_000;
const DEVICE_DURATION = 90 * 24 * 60 * 60 * 1000;
const MAX_DEVICES = 16;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

type Device = RemoteDeviceInfo & { secretHash: string; tailnetUser: string };
type AccessFile = { origin: string | null; enabled: boolean; devices: Device[] };
type PairingRequest = { label: string; verification: string; claimHash: string; tailnetUser: string };
type Pairing = RemotePairingInfo & {
  codeHash: string;
  request?: PairingRequest;
  deviceId?: string;
};

const remoteError = Symbol.for("eureka.remote-access.error");

export class RemoteAccessError extends Error {
  readonly [remoteError] = true;
  constructor(readonly status: number, readonly code: string) { super(code); }

  static is(value: unknown): value is RemoteAccessError {
    return Boolean(value && typeof value === "object" && remoteError in value);
  }
}

export function remoteOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 260) return null;
  const value = raw.trim();
  if (!/^(?:https:\/\/)?[a-z0-9.-]+(?::443)?\/?$/i.test(value)) return null;
  const url = URL.parse(value.includes("://") ? value : `https://${value}`);
  if (!url) return null;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/.test(url.hostname)
    ? url.origin : null;
}

function secret() { return randomBytes(32).toString("base64url"); }
function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
function deviceSecret(claim: string) {
  return createHash("sha256").update("eureka-remote-device\0").update(claim).digest("base64url");
}

function validDevice(value: unknown): value is Device {
  if (!value || typeof value !== "object") return false;
  const device = value as Partial<Device>;
  return typeof device.id === "string" && UUID.test(device.id)
    && typeof device.label === "string" && device.label.length <= 60
    && typeof device.secretHash === "string" && HASH.test(device.secretHash)
    && typeof device.tailnetUser === "string" && device.tailnetUser.length > 0 && device.tailnetUser.length <= 512
    && Number.isSafeInteger(device.createdAt) && Number.isSafeInteger(device.expiresAt);
}

function load(path: string): AccessFile {
  const empty: AccessFile = { origin: null, enabled: false, devices: [] };
  try {
    const file = JSON.parse(readFileSync(path, "utf8"));
    const origin = remoteOrigin(file.origin);
    if (file.version !== 1 || typeof file.enabled !== "boolean" || origin !== file.origin
      || (file.enabled && !file.origin) || !Array.isArray(file.devices)
      || file.devices.length > MAX_DEVICES || !file.devices.every(validDevice)) return { ...empty, origin };
    return { origin, enabled: file.enabled, devices: file.devices };
  } catch {
    return empty;
  }
}

function deviceInfo({ id, label, createdAt, expiresAt }: Device): RemoteDeviceInfo {
  return { id, label, createdAt, expiresAt };
}

export class RemoteAccessStore {
  private file: AccessFile;
  private pairing: Pairing | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(private readonly path: string, private readonly now = Date.now) {
    this.file = load(path);
  }

  get origin() { return this.file.origin; }
  get enabled() { return this.file.enabled; }

  private currentPairing() {
    if (this.pairing && this.pairing.expiresAt <= this.now()) this.pairing = null;
    return this.pairing;
  }

  private save(file: AccessFile) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writePrivateFileAtomicSync(this.path, JSON.stringify({ version: 1, ...file }));
    this.file = file;
  }

  status(): RemoteDesktopStatus {
    const pairing = this.currentPairing();
    return {
      origin: this.origin, enabled: this.enabled,
      devices: this.file.devices.filter(device => device.expiresAt > this.now()).map(deviceInfo),
      pairing: pairing && !pairing.deviceId ? {
        id: pairing.id, expiresAt: pairing.expiresAt,
        approved: pairing.approved,
        ...(pairing.request ? { request: { label: pairing.request.label, verification: pairing.request.verification } } : {}),
      } : null,
    };
  }

  configure(raw: unknown) {
    const origin = remoteOrigin(raw);
    if (!origin) throw new RemoteAccessError(400, "invalid_origin");
    if (this.origin === origin && this.enabled) return;
    this.save({ origin, enabled: true, devices: [] });
    this.clearConnections();
  }

  disable() {
    if (!this.enabled) return;
    this.save({ origin: this.origin, enabled: false, devices: [] });
    this.clearConnections();
  }

  private clearConnections() {
    this.pairing = null;
    for (const id of this.listeners.keys()) this.disconnect(id);
  }

  begin() {
    if (!this.enabled || !this.origin) throw new RemoteAccessError(403, "disabled");
    if (this.status().devices.length >= MAX_DEVICES) throw new RemoteAccessError(409, "device_limit");
    const pairing = this.currentPairing();
    if (pairing?.request && !pairing.deviceId) throw new RemoteAccessError(409, "pairing_in_progress");
    const code = secret();
    this.pairing = { id: randomUUID(), expiresAt: this.now() + PAIRING_DURATION, codeHash: hash(code) };
    return { url: `${this.origin}/remote#pair=${code}`, expiresAt: this.pairing.expiresAt };
  }

  claim(code: unknown, tailnetUser: string, label: string) {
    const pairing = this.currentPairing();
    if (!pairing || pairing.request || typeof code !== "string" || !SECRET.test(code) || hash(code) !== pairing.codeHash) {
      throw new RemoteAccessError(410, "pairing_unavailable");
    }
    const claim = secret();
    const verification = String(randomInt(10_000)).padStart(4, "0");
    pairing.request = { claimHash: hash(claim), tailnetUser, label, verification };
    return { claim, verification, expiresAt: pairing.expiresAt };
  }

  decide(id: unknown, approve: boolean) {
    const pairing = this.currentPairing();
    if (!pairing || pairing.id !== id || pairing.deviceId || (approve && (pairing.approved || !pairing.request))) {
      throw new RemoteAccessError(410, "pairing_unavailable");
    }
    if (approve) pairing.approved = true;
    else this.pairing = null;
  }

  poll(claim: string, tailnetUser: string) {
    const pairing = this.currentPairing();
    const request = pairing?.request;
    if (!pairing || !request || !SECRET.test(claim) || request.claimHash !== hash(claim) || request.tailnetUser !== tailnetUser) {
      throw new RemoteAccessError(410, "pairing_unavailable");
    }
    if (!pairing.approved) return { verification: request.verification, expiresAt: pairing.expiresAt };
    const sessionSecret = deviceSecret(claim);
    if (!pairing.deviceId) {
      const devices = this.file.devices.filter(device => device.expiresAt > this.now());
      if (devices.length >= MAX_DEVICES) throw new RemoteAccessError(409, "device_limit");
      const device = {
        id: randomUUID(), secretHash: hash(sessionSecret), tailnetUser,
        label: request.label, createdAt: this.now(), expiresAt: this.now() + DEVICE_DURATION,
      };
      this.save({ ...this.file, devices: [...devices, device] });
      pairing.deviceId = device.id;
    }
    const value = `${pairing.deviceId}.${sessionSecret}`;
    const device = this.authenticate(value, tailnetUser);
    if (!device) throw new RemoteAccessError(410, "pairing_unavailable");
    return { value, expiresAt: device.expiresAt };
  }

  authenticate(value: string | undefined, tailnetUser: string): RemoteDeviceInfo | null {
    const [id, token, extra] = (value ?? "").split(".");
    if (!this.enabled || extra !== undefined || !UUID.test(id) || !SECRET.test(token ?? "")) return null;
    const device = this.file.devices.find(item => item.id === id);
    if (!device || device.expiresAt <= this.now() || device.tailnetUser !== tailnetUser || device.secretHash !== hash(token)) return null;
    return deviceInfo(device);
  }

  revoke(id: unknown) {
    if (!this.file.devices.some(item => item.id === id)) return;
    this.save({ ...this.file, devices: this.file.devices.filter(item => item.id !== id) });
    if (this.pairing?.deviceId === id) this.pairing = null;
    this.disconnect(id as string);
  }

  private disconnect(id: string) {
    const listeners = this.listeners.get(id);
    this.listeners.delete(id);
    for (const close of listeners ?? []) close();
  }

  subscribe(id: string, close: () => void) {
    const listeners = this.listeners.get(id) ?? new Set();
    if (listeners.size >= 4) throw new RemoteAccessError(429, "stream_limit");
    this.listeners.set(id, listeners);
    listeners.add(close);
    return () => {
      listeners.delete(close);
      if (!listeners.size && this.listeners.get(id) === listeners) this.listeners.delete(id);
    };
  }
}

declare global {
  var __eurekaRemoteAccessStores: Map<string, RemoteAccessStore> | undefined;
  var __eurekaRemoteAccessAdmin: string | null | undefined;
}

/** Keep the native management credential out of child tool environments. */
export function remoteAdminToken(): string | null {
  if (globalThis.__eurekaRemoteAccessAdmin === undefined) {
    const token = process.env.EUREKA_REMOTE_ACCESS_ADMIN;
    delete process.env.EUREKA_REMOTE_ACCESS_ADMIN;
    globalThis.__eurekaRemoteAccessAdmin = token && HASH.test(token) ? token : null;
  }
  return globalThis.__eurekaRemoteAccessAdmin;
}

export function remoteAccessStore(): RemoteAccessStore | null {
  const path = process.env.EUREKA_REMOTE_ACCESS_FILE;
  if (!path || !isAbsolute(path) || !remoteAdminToken()) return null;
  const stores = globalThis.__eurekaRemoteAccessStores ??= new Map();
  let store = stores.get(path);
  if (!store) {
    store = new RemoteAccessStore(path);
    stores.set(path, store);
  }
  return store;
}
