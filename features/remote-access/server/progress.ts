import { peekRpcSession, subscribeRunningSessions } from "../../../server/agent/rpc-session-registry";
import { activeAutomationTask } from "../../automation/runtime/automation-mode-store";
import { remoteSessionText } from "./sessions";
import type { RemoteProgressUpdate } from "../shared/types";

const UPDATE_EVENTS = new Set([
  "message_start", "message_update", "message_end", "agent_start", "agent_end",
  "agent_settled", "prompt_done", "prompt_error", "ui_wait_state",
  "compaction_start", "compaction_end", "auto_compaction_start", "auto_compaction_end",
]);
const REFRESH_EVENTS = new Set(["message_end", "agent_settled", "prompt_done", "prompt_error", "compaction_end", "auto_compaction_end"]);

export function remoteProgressStream(
  id: string,
  signal: AbortSignal,
  authorize: () => void,
  subscribeDevice: (close: () => void) => () => void,
) {
  let close = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let stopEvents: (() => void) | undefined;
      let update: ReturnType<typeof setTimeout> | undefined;
      let session: ReturnType<typeof peekRpcSession>;
      let lastText: string | undefined;
      let lastRunning: boolean | undefined;
      let refreshPending = false;
      let failurePending = false;

      close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(update);
        clearInterval(interval);
        stopDevice();
        stopRunning();
        stopEvents?.();
        signal.removeEventListener("abort", close);
        try { controller.close(); } catch { /* Client closed the response. */ }
      };

      function write(value: string) {
        if (closed) return;
        try {
          authorize();
          if (session && (session.sessionId !== id || activeAutomationTask(session.inner.sessionManager))) return close();
          if ((controller.desiredSize ?? 0) < -16) return close();
          controller.enqueue(encoder.encode(value));
        } catch {
          close();
        }
      }

      function publish(refresh = false, failed = false) {
        const running = session?.isRunning() ?? false;
        const text = remoteSessionText(session?.streamingMessage, "assistant");
        if (!refresh && !failed && running === lastRunning && text === lastText) return;
        const progress: RemoteProgressUpdate = { running };
        if (text !== lastText) {
          if (lastText !== undefined && text.startsWith(lastText)) progress.append = text.slice(lastText.length);
          else progress.text = text;
        }
        if (refresh) progress.refresh = true;
        if (failed) progress.failed = true;
        lastText = text;
        lastRunning = running;
        write(`data: ${JSON.stringify(progress)}\n\n`);
      }

      function schedule(refresh: boolean, failed = false) {
        refreshPending ||= refresh;
        failurePending ||= failed;
        if (update !== undefined) return;
        update = setTimeout(() => {
          update = undefined;
          const refresh = refreshPending;
          const failed = failurePending;
          refreshPending = false;
          failurePending = false;
          publish(refresh, failed);
        }, 90);
      }

      function sync() {
        const next = peekRpcSession(id);
        if (next !== session) {
          stopEvents?.();
          session = next;
          stopEvents = session?.onEvent(event => {
            if (UPDATE_EVENTS.has(event.type)) schedule(REFRESH_EVENTS.has(event.type), event.type === "prompt_error");
          });
        }
        schedule(false);
      }

      if (signal.aborted) return controller.close();
      const stopDevice = subscribeDevice(close);
      const stopRunning = subscribeRunningSessions(sync);
      signal.addEventListener("abort", close, { once: true });
      const interval = setInterval(() => {
        sync();
        write("event: heartbeat\ndata: {}\n\n");
      }, 15_000);
      sync();
      publish();
    },
    cancel() { close(); },
  });
}
