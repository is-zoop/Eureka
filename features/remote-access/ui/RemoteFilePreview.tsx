"use client";

import { useEffect, useState } from "react";
import { MarkdownBody } from "@/components/content/MarkdownBody";
import { CodeBlock } from "@/components/content/MermaidBlock";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getFileExt } from "@/features/files/shared/file-types";
import { useI18n } from "@/hooks/useI18n";
import { isRemoteUnauthorized, RemoteClientError, remoteRead } from "./remote-client";

type Result = { text: string } | { url: string; image: boolean };

// The frame has an opaque origin and can render inline styles and data images.
// Relative resources and requests to the desktop service are blocked.
export function remoteHtmlDocument(html: string) {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; base-uri \'none\'; form-action \'none\'">'
    + html;
}

export default function RemoteFilePreview({ project, path, unauthorized }: { project: string; path: string; unauthorized: () => void }) {
  const { t } = useI18n();
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [mode, setMode] = useState("preview");
  const filename = path.split("/").at(-1) ?? path;
  const extension = getFileExt(filename);
  const html = extension === "html" || extension === "htm";
  const markdown = extension === "md" || extension === "mdx";

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const url = `/projects/${project}/files?${new URLSearchParams({ path, view: "1" })}`;
    void remoteRead(url, async response => {
      if (response.headers.get("Content-Type")?.startsWith("application/json")) {
        const data: { text: string } = await response.json();
        if (!controller.signal.aborted) setResult(data);
      } else {
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setResult({ url: objectUrl, image: blob.type.startsWith("image/") });
      }
    }, undefined, controller.signal).catch(reason => {
      if (controller.signal.aborted) return;
      if (isRemoteUnauthorized(reason)) return unauthorized();
      const codes: Record<string, string> = {
        file_missing: "remote.fileMissing", file_too_large: "remote.fileTooLarge",
        file_unsupported: "remote.fileUnsupported", file_changed: "remote.fileChanged",
      };
      setError(reason instanceof RemoteClientError ? codes[reason.code] ?? "remote.unavailable" : "remote.unavailable");
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, project, retry, unauthorized]);

  return <section className="flex min-h-0 flex-1 flex-col" aria-label={path}>
    {(html || markdown) && <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-1.5">
      <Tabs value={mode} onValueChange={setMode}>
        <TabsList aria-label={t("remote.preview")}>
          <TabsTrigger className="text-[13px]" value="preview">{t("remote.preview")}</TabsTrigger>
          <TabsTrigger className="text-[13px]" value="source">{t("remote.source")}</TabsTrigger>
        </TabsList>
      </Tabs>
      <span className="min-w-0 truncate text-xs text-[var(--text-muted)]">{path}</span>
    </div>}
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {error && <div role="alert" className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
        {t(error)}
        <Button type="button" size="sm" variant="outline" onClick={() => { setError(""); setRetry(value => value + 1); }}>{t("remote.retry")}</Button>
      </div>}
      {!result && !error && <p role="status" className="text-sm text-[var(--text-muted)]">{t("remote.loading")}</p>}
      {result && "text" in result && (mode === "preview" && html
        ? <iframe title={filename} sandbox="" srcDoc={remoteHtmlDocument(result.text)} referrerPolicy="no-referrer" className="h-full min-h-80 w-full rounded-md border border-[var(--border)] bg-white" />
        : mode === "preview" && markdown ? <MarkdownBody remote>{result.text}</MarkdownBody>
          : <CodeBlock lang={extension} code={result.text} />)}
      {result && "url" in result && (result.image
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={result.url} alt={filename} className="mx-auto max-h-full max-w-full object-contain" />
        : <div className="flex h-full flex-col gap-2">
          <a href={result.url} target="_blank" rel="noopener noreferrer" className="self-end text-sm text-[var(--text-muted)] underline">{t("remote.openPdf")}</a>
          <iframe title={filename} src={result.url} className="min-h-80 w-full flex-1 border-0" />
        </div>)}
    </div>
  </section>;
}
