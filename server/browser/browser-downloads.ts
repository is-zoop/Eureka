import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { Download } from "playwright";
import type { BrowserDownload } from "../../features/workspace/platform/browser-types";

const CHOICE_TIMEOUT_MS = 10 * 60_000;

function safeFilename(value: string) {
  const name = Array.from(value.toWellFormed().replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_").trim())
    .slice(0, 180).join("").replace(/[. ]+$/, "");
  if (!name || name === ".") return "download";
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) ? `_${name}` : name;
}

type Transfer = {
  info: BrowserDownload;
  download: Download;
  timeout: ReturnType<typeof setTimeout>;
  abort: AbortController;
  claimed: boolean;
};

export class BrowserDownloads {
  private transfer?: Transfer;

  constructor(private changed: () => void, private failed: () => void, private isCurrent: () => boolean) {}

  get pending() { return this.transfer?.claimed ? undefined : this.transfer?.info; }

  offer(download: Download) {
    if (this.transfer) {
      void download.cancel().catch(() => {}).then(() => download.delete().catch(() => {}));
      return;
    }
    const info = { id: randomUUID(), filename: safeFilename(download.suggestedFilename()) };
    const timeout = setTimeout(() => this.cancel(info.id), CHOICE_TIMEOUT_MS);
    timeout.unref();
    const transfer: Transfer = { info, download, timeout, abort: new AbortController(), claimed: false };
    this.transfer = transfer;
    this.changed();
    const failed = () => {
      if (this.transfer !== transfer || transfer.claimed) return;
      this.release(transfer, true);
      if (this.isCurrent()) this.failed();
    };
    void download.failure().then((error) => { if (error) failed(); }, failed);
  }

  cancel(id: string) {
    const transfer = this.transfer;
    if (!transfer || transfer.info.id !== id || transfer.claimed) return false;
    this.release(transfer, true);
    return true;
  }

  async take(id: string, signal: AbortSignal) {
    const transfer = this.transfer;
    if (!transfer || transfer.info.id !== id || transfer.claimed || signal.aborted) return null;
    transfer.claimed = true;
    clearTimeout(transfer.timeout);
    this.changed();
    const abort = () => this.release(transfer, true);
    signal.addEventListener("abort", abort, { once: true });
    try {
      const file = await transfer.download.createReadStream();
      if (!file) throw new Error("Download unavailable");
      if (transfer.abort.signal.aborted || !this.isCurrent()) { file.destroy(); abort(); return null; }
      const stop = () => file.destroy(new Error("Download cancelled"));
      transfer.abort.signal.addEventListener("abort", stop, { once: true });
      file.once("error", (error) => {
        if (error.name !== "AbortError" && !transfer.abort.signal.aborted && this.isCurrent()) this.failed();
      });
      file.once("close", () => {
        signal.removeEventListener("abort", abort);
        transfer.abort.signal.removeEventListener("abort", stop);
        this.release(transfer, false);
      });
      const stream = Readable.toWeb(file, { strategy: { highWaterMark: file.readableHighWaterMark, size: (chunk: Uint8Array) => chunk.byteLength } }) as ReadableStream<Uint8Array>;
      return { stream, filename: transfer.info.filename };
    } catch {
      signal.removeEventListener("abort", abort);
      if (!transfer.abort.signal.aborted && this.isCurrent()) this.failed();
      abort();
      return null;
    } finally {
      if (transfer.abort.signal.aborted) signal.removeEventListener("abort", abort);
    }
  }

  close() { if (this.transfer) this.release(this.transfer, true); }

  private release(transfer: Transfer, cancel: boolean) {
    if (this.transfer !== transfer) return;
    this.transfer = undefined;
    clearTimeout(transfer.timeout);
    if (cancel) transfer.abort.abort();
    const stopped = cancel ? transfer.download.cancel().catch(() => {}) : Promise.resolve();
    void stopped.then(() => transfer.download.delete().catch(() => {}));
    this.changed();
  }
}
