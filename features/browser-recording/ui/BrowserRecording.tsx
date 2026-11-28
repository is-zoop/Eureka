"use client";

import { useEffect, useRef, useState } from "react";
import { fetchLocalRead } from "@/features/files/server/local-read";
import { nativeBrowserCommand, type NativeBrowserSpec } from "@/features/workspace/platform/native-browser";
import type { RecordingBrowserTask, RecordingBrowserTaskResult } from "../shared/recording-archive";
import { replayFailure, type RecordingDesktopDispatch, type RecordingReplayDispatch, type RecordingReplayFailure, type RecordingReplayReply } from "../shared/recording-replay-bridge";

type ApiPrompt = { sessionId: string; cancel(): void; resume(): void; openLogin(): void };
type BrowserOptions = {
  openBrowser?: (spec: NativeBrowserSpec, sessionId: string) => void;
  closeBrowser?: (spec: NativeBrowserSpec) => void;
  visible?: boolean;
  ready?: boolean;
  readyBrowserId?: string;
  sessionId?: string | null;
  onError: (message: string) => void;
};

function errorText(error: unknown) {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "网页录制操作失败。";
}

async function recordingBrowser(request: RecordingDesktopDispatch): Promise<NativeBrowserSpec> {
  const url = new URL(request.page);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("录制网址无效。");
  const response = await fetchLocalRead("/api/automation/identity", { timeoutMs: 10_000 });
  const { ownerKey } = await response.json() as { ownerKey?: unknown };
  if (!response.ok || typeof ownerKey !== "string" || !/^[a-f0-9]{64}$/i.test(ownerKey)) throw new Error("本地浏览环境无效。");
  const deferNavigation = !("browserAction" in request) || request.browserAction === "start" || request.browserAction === "page" && Boolean(request.capture);
  return { sessionId: request.browserId, ownerKey, websiteUrl: url.href,
    ...(deferNavigation ? { deferNavigation: true } : {}) };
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

  async function readyBrowser(request: RecordingDesktopDispatch, sessionId: string, active: () => boolean) {
    const previous = current.current;
    const browser = previous?.browser.sessionId === request.browserId && previous.sessionId === sessionId
      ? previous.browser : await recordingBrowser(request);
    if (!active()) throw new Error("当前会话已切换。");
    if (previous && previous.browser !== browser) latest.current.closeBrowser?.(previous.browser);
    current.current = { browser, sessionId };
    const ready = () => latest.current.visible && latest.current.ready && latest.current.readyBrowserId === browser.sessionId;
    if (!ready()) latest.current.openBrowser?.(browser, sessionId);
    for (let attempt = 0; active() && !ready() && attempt < 150; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!active() || !ready()) throw new Error("内置浏览器未就绪。");
    return browser;
  }

  async function browserTask(request: RecordingBrowserTask, sessionId: string, signal: AbortSignal, active: () => boolean): Promise<RecordingBrowserTaskResult> {
    if (request.browserAction === "finish") {
      const recording = current.current;
      if (recording?.sessionId !== sessionId || recording.browser.sessionId !== request.browserId) return { error: "录制侧栏已关闭。" };
      return desktopRecording(recording.browser, "archive_finish");
    }
    const browser = await readyBrowser(request, sessionId, active);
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
        void readyBrowser(request, sessionId, active).then(loginBrowser => {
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
