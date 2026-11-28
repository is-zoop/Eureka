"use client";

import { FileContextMenu } from "@/features/files/ui/FileContextMenu";
import { saveFileAs } from "@/features/files/shared/save-file";
import { isDesktopBrowserHost } from "@/features/workspace/platform/native-browser";
import { notify } from "@/features/workspace/shared/notification-store";
import { useI18n } from "@/hooks/useI18n";
import { recordingFileName, recordingFileUrl, type RecordingFileRef } from "../shared/recording-transcript";

async function loadRecordingFile(href: string, signal: AbortSignal) {
  const response = await fetch(href, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Recording HTTP ${response.status}`);
  return response;
}

function useRecordingFileDownload(recording: RecordingFileRef) {
  const { t } = useI18n();
  const filename = recordingFileName(recording.recordingId);
  const href = recordingFileUrl(recording);
  return () => {
    if (!isDesktopBrowserHost()) {
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      link.click();
      return;
    }
    void saveFileAs(filename, async () => {
      const response = await loadRecordingFile(href, AbortSignal.timeout(15000))
        .catch(() => { throw new Error(t("chat.fileUnavailable")); });
      return response.blob();
    }).catch(error => {
      notify({ type: "error", message: error instanceof Error ? error.message : t("chat.fileUnavailable") });
    });
  };
}

export function RecordingFileLink({ sessionId, recordingId, onPreview }: RecordingFileRef & { onPreview?: () => void }) {
  const { t } = useI18n();
  const recording = { sessionId, recordingId };
  const save = useRecordingFileDownload(recording);
  return <FileContextMenu target={recording} onPreview={onPreview} onSave={save}>
    <button type="button" className="inline cursor-pointer border-0 bg-transparent p-0 text-[var(--accent)] underline" onClick={onPreview ?? save}>{t("chat.recordingFile")}</button>
  </FileContextMenu>;
}
