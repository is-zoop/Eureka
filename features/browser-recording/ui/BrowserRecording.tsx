"use client";

import { useEffect, useRef, useState } from "react";
import { parseBrowserRead, type BrowserReadReply } from "../../workspace/shared/browser-read";
import { nativeBrowserObservation, WORKSPACE_NATIVE_BROWSER_PREFIX, defaultNativeBrowserSpec, nativeBrowserCommand, readLocalBrowserOwner, type NativeBrowserSpec } from "@/features/workspace/platform/native-browser";
import type { BrowserCookiesTaskResult, BrowserLoginTaskResult, RecordingBrowserTask, RecordingBrowserTaskResult } from "../shared/recording-archive";
import { replayFailure, type RecordingDesktopDispatch, type RecordingReplayDispatch, type RecordingReplayFailure, type RecordingReplayReply } from "../shared/recording-replay-bridge";

type ApiPrompt = { sessionId: string; cancel(): void; resume(): void; openLogin(): void };
type BrowserOptions = {
  readTarget?: NativeBrowserSpec;
  readSessionId?: string | null;
  openBrowser?: (spec: NativeBrowserSpec, sessionId: string) => void;
  closeBrowser?: (spec: NativeBrowserSpec) => void;
  visible?: boolean;
  ready?: boolean;
  opened?: boolean;
  error?: string;
  readyBrowserId?: string;
  sessionId?: string | null;
  onError: (message: string) => void;
};

function errorText(error: unknown) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "网页录制操作失败。";
}

async function recordingBrowser(request: RecordingDesktopDispatch): Promise<NativeBrowserSpec> {
  const page = "page" in request && typeof request.page === "string" ? request.page : "";
  const browser = await defaultNativeBrowserSpec(request.browserId, page);
  if (!("browserAction" in request) || request.browserAction === "start" || request.browserAction === "page" && request.capture) {
    browser.deferNavigation = true;
  }
  return browser;
}

async function desktopRecording<T>(browser: NativeBrowserSpec, action: string, options?: object) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>("desktop_browser_recording", { owner: browser.ownerKey, sessionId: browser.sessionId, action, ...options });
}

export function useBrowserRecording(options: BrowserOptions) {
  const [apiPrompt, setApiPrompt] = useState<ApiPrompt | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const live = useRef(false);
  const current = useRef<{ browser: NativeBrowserSpec; sessionId: string } | null>(null);
  const running = useRef(false);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      const browser = current.current?.browser;
      if (browser) latest.current.closeBrowser?.(browser);
    };
  }, []);

  async function readyBrowser(
    request: RecordingDesktopDispatch,
    sessionId: string,
    active: () => boolean,
    mode: "manual" | "opened" = "manual",
  ) {
    const previous = current.current;
    const reuseMounted = previous?.browser.sessionId === request.browserId
      && previous.sessionId === sessionId
      && (mode === "manual" || latest.current.readyBrowserId === request.browserId);
    const browser = reuseMounted ? previous.browser : await recordingBrowser(request);
    if (!active()) throw new Error("当前会话已切换。");
    if (previous && previous.browser !== browser) latest.current.closeBrowser?.(previous.browser);
    current.current = { browser, sessionId };
    const ready = () => Boolean(
      latest.current.visible
      && (mode === "opened" ? (latest.current.opened || latest.current.ready) : latest.current.ready)
      && latest.current.readyBrowserId === browser.sessionId,
    );
    if (!ready()) latest.current.openBrowser?.(browser, sessionId);
    for (let attempt = 0; active() && !ready() && attempt < 250; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (mode === "opened" && attempt > 0 && latest.current.readyBrowserId === browser.sessionId && latest.current.error) {
        throw new Error(latest.current.error);
      }
    }
    if (!active() || !ready()) throw new Error("内置浏览器未就绪。");
    return { browser, reused: reuseMounted };
  }

  async function browserTask(request: RecordingBrowserTask, sessionId: string, signal: AbortSignal, active: () => boolean): Promise<RecordingBrowserTaskResult | BrowserCookiesTaskResult | BrowserLoginTaskResult | BrowserReadReply> {
    if (request.browserAction === "read" || request.browserAction === "visual") {
      const target = latest.current.readTarget;
      if (!target || latest.current.readSessionId !== sessionId ||
          !(target.sessionId === request.browserId || target.sessionId.startsWith(WORKSPACE_NATIVE_BROWSER_PREFIX) ||
            target.sessionId.startsWith("automation:recording:"))) {
        return { error: "请先在当前会话右侧打开或选中要读取的网页。" };
      }
      const stillCurrent = () => active() && latest.current.readTarget === target && latest.current.readSessionId === sessionId;
      if (await readLocalBrowserOwner() !== target.ownerKey) return { error: "本地浏览环境已变化。" };
      if (request.browserAction === "visual") {
        const { invoke } = await import("@tauri-apps/api/core");
        if (!stillCurrent()) return { error: "网页已切换。" };
        const reply = await invoke<Record<string, unknown>>("desktop_browser_visual", {
          owner: target.ownerKey, sessionId: target.sessionId, args: request.args,
        });
        if (!stillCurrent()) return { error: "网页或会话已切换，操作结果未知。" };
        return { ...reply, ok: true };
      }
      let previous: { text: string; url: string } | undefined;
      for (let attempt = 0; attempt < 20 && stillCurrent(); attempt++) {
        try {
          const page = parseBrowserRead(await nativeBrowserObservation(target, { readDocument: true }));
          if (!stillCurrent()) break;
          if ("error" in page) return page;
          if (!page.limitations.includes("rendered-content-only")) return { error: "请更新桌面端并重启后再读取网页。" };
          if (previous && page.url !== previous.url) return { error: "页面已跳转，请重新读取。" };
          if (page.text && page.text === previous?.text) return page;
          if (attempt === 19) {
            page.limitations.push(page.text ? "content-changing" : "no-readable-text");
            return page;
          }
          previous = page;
        } catch (error) {
          if (!stillCurrent()) break;
          if (typeof error !== "string" || !error.includes("加载")) return { error: "当前网页不可读取，请确认页面可见并关闭遮挡的菜单或弹窗。" };
        }
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      return { error: stillCurrent() ? "网页仍在加载，请稍后重新读取。" : "页面或会话已切换，请重新读取。" };
    }
    if (request.browserAction === "login_saved") {
      let browser: NativeBrowserSpec;
      if (request.page) {
        const opened = await readyBrowser({ browserAction: "open", browserId: request.browserId, page: request.page }, sessionId, active, "opened");
        browser = opened.browser;
        if (opened.reused) await nativeBrowserCommand(browser, "navigate", { url: new URL(request.page).href });
        for (let attempt = 0; active() && !latest.current.ready && attempt < 60; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      } else {
        const previous = current.current;
        if (previous?.browser.sessionId === request.browserId && previous.sessionId === sessionId && latest.current.readyBrowserId === request.browserId) {
          browser = previous.browser;
          if (!latest.current.visible) latest.current.openBrowser?.(browser, sessionId);
        } else {
          return { error: "请先提供登录页地址或先在内置浏览器中打开登录页面。" };
        }
      }
      if (!active()) return { error: "当前会话已切换。" };
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        return await invoke<BrowserLoginTaskResult>("desktop_browser_login", {
          owner: browser.ownerKey,
          sessionId: browser.sessionId,
          username: request.username ?? null,
          submit: request.submit ?? true,
        });
      } catch (error) {
        const message = errorText(error);
        if (/desktop_browser_login.*not found|unknown command/i.test(message)) {
          return { error: "桌面端尚未加载自动登录命令，请重启 Eureka 桌面端后重试。" };
        }
        return { error: message };
      }
    }
    if (request.browserAction === "cookies") {
      const url = new URL(request.page);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return { error: "网页地址无效。" };
      const ownerKey = await readLocalBrowserOwner();
      if (!active()) return { error: "当前会话已切换。" };
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        return await invoke<BrowserCookiesTaskResult>("desktop_browser_cookies", { owner: ownerKey, url: url.href });
      } catch (error) {
        const message = errorText(error);
        if (/desktop_browser_cookies.*not found|unknown command/i.test(message)) {
          return { error: "桌面端尚未加载 Cookie 读取命令，请重启 Eureka 桌面端后重试。" };
        }
        return { error: message };
      }
    }
    if (request.browserAction === "open") {
      const { browser, reused } = await readyBrowser(request, sessionId, active, "opened");
      if (reused) await nativeBrowserCommand(browser, "navigate", { url: new URL(request.page).href });
      return { ok: true };
    }
    if (request.browserAction === "finish") {
      const recording = current.current;
      if (recording?.sessionId !== sessionId || recording.browser.sessionId !== request.browserId) return { error: "录制侧栏已关闭。" };
      return desktopRecording(recording.browser, "archive_finish");
    }
    const { browser } = await readyBrowser(request, sessionId, active);
    if (request.browserAction === "start") {
      return desktopRecording(browser, "archive_start", { apiPayload: request.payload, apiTicket: request.ticket });
    }
    if (request.browserAction === "login") {
      await nativeBrowserCommand(browser, "navigate", { url: request.page });
      return { ok: true };
    }
    const cancel = () => { void desktopRecording(browser, "cancel").catch(() => {}); };
    if (!active()) return { error: "本次网页回放已取消。" };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const outcome = await desktopRecording<{ stepCount: number }>(browser, "archive_page", {
        replayPlan: { startUrl: request.page, steps: request.steps }, replayInputs: request.inputs,
        ...(request.capture && { apiPayload: request.capture.payload, apiTicket: request.capture.ticket }),
      });
      return active() ? { ok: true, stepCount: outcome.stepCount } : { error: "本次网页回放已取消。" };
    } finally { signal.removeEventListener("abort", cancel); }
  }

  async function apiReplay(request: RecordingReplayDispatch, sessionId: string, signal: AbortSignal, active: () => boolean): Promise<RecordingReplayReply> {
    const browser = await recordingBrowser(request).catch(() => null);
    if (!active() || !browser) return { error: "本地查询环境未就绪，本次未发送查询。", failure: replayFailure("browser", false) };
    const result = await desktopRecording<RecordingReplayReply | { needsLogin: true; message: string; failure?: RecordingReplayFailure }>(
      browser, request.archive ? "archive_api" : "api_replay", { apiPayload: request.payload, apiTicket: request.ticket },
    );
    if (!active()) return { error: "本次查询已取消。", failure: "failure" in result ? result.failure : undefined };
    if (!("needsLogin" in result)) return result;
    if (!request.allowLoginRetry) return { error: result.message, failure: result.failure };
    return new Promise(resolve => {
      const settle = (reply: RecordingReplayReply) => {
        signal.removeEventListener("abort", cancel);
        if (live.current) setApiPrompt(null);
        resolve(reply);
      };
      const cancel = () => settle({ error: "本次查询未完成登录。", failure: result.failure });
      signal.addEventListener("abort", cancel, { once: true });
      setApiPrompt({ sessionId, cancel, resume: () => settle({ retryAfterLogin: true, failure: result.failure }), openLogin: () => {
        if (!active()) return;
        void readyBrowser(request, sessionId, active).then(({ browser: loginBrowser }) => {
          if (active()) return nativeBrowserCommand(loginBrowser, "navigate", { url: request.page });
        }).catch(error => {
          if (active()) latest.current.onError(errorText(error));
        });
      } });
    });
  }

  async function dispatch(request: RecordingDesktopDispatch, sessionId: string, signal: AbortSignal) {
    const active = () => live.current && !signal.aborted && (latest.current.sessionId == null || latest.current.sessionId === sessionId);
    if (!active() || running.current) return { error: "当前会话已切换或侧栏正在执行另一项操作。" };
    running.current = true;
    try {
      return "browserAction" in request ? await browserTask(request, sessionId, signal, active) : await apiReplay(request, sessionId, signal, active);
    } catch (error) { return { error: errorText(error) }; }
    finally { running.current = false; }
  }

  return { dispatch, apiPrompt: apiPrompt?.sessionId === options.sessionId ? apiPrompt : null };
}
