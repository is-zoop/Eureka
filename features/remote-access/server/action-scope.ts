import { AsyncLocalStorage } from "node:async_hooks";

declare global {
  var __eurekaRemoteActionScope: AsyncLocalStorage<() => void> | undefined;
  var __eurekaRemotePromptManagers: WeakSet<object> | undefined;
}

const scope = globalThis.__eurekaRemoteActionScope ??= new AsyncLocalStorage<() => void>();
const remotePrompts = globalThis.__eurekaRemotePromptManagers ??= new WeakSet<object>();

export function withRemoteAction<T>(authorize: () => void, fn: () => T): T {
  return scope.run(authorize, fn);
}

export function assertRemoteActionAuthorized() {
  scope.getStore()?.();
}

export function isRemoteAction() {
  return scope.getStore() !== undefined;
}

export function trackRemotePrompt(manager: object) {
  if (!isRemoteAction()) return () => {};
  remotePrompts.add(manager);
  return () => { remotePrompts.delete(manager); };
}

export function isRemotePrompt(manager: object) {
  return isRemoteAction() || remotePrompts.has(manager);
}

export function withoutRemoteAction<T>(fn: () => T): T {
  return isRemoteAction() ? scope.exit(fn) : fn();
}
