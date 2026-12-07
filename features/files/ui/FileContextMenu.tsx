"use client";

import { ContextMenu } from "@base-ui/react/context-menu";
import { ArrowUpRightIcon, DownloadIcon, FileTextIcon, FolderIcon, SlidersHorizontalIcon } from "lucide-react";
import { useSyncExternalStore, type ReactElement } from "react";
import { useI18n } from "@/hooks/useI18n";
import { isDesktopBrowserHost } from "@/features/workspace/platform/native-browser";
import { notify } from "@/features/workspace/shared/notification-store";
import { LabelTooltip } from "../../workspace/ui/LabelTooltip";

type FileTarget = { path: string; sessionId?: string } | { sessionId: string; recordingId: string };
type NativeAction = "open" | "openWith" | "reveal";

const subscribe = () => () => {};
const serverIsDesktop = () => false;
const itemClass = "flex cursor-default select-none items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none data-highlighted:bg-[var(--bg-hover)]";

type MenuActions = { target: FileTarget; onPreview?: () => void; onSave?: () => void };

function FileMenuItems({ target, onPreview, onSave }: MenuActions) {
  const { t } = useI18n();
  const desktop = useSyncExternalStore(subscribe, isDesktopBrowserHost, serverIsDesktop);
  const act = async (action: NativeAction) => {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("desktop_file_action", { action, target: { kind: "path" in target ? "file" : "recording", ...target } });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      notify({ type: "error", message: /desktop_file_action.*(?:not found|not allowed)|unknown command/i.test(detail)
        || (action === "open" && /unknown variant.*open/i.test(detail))
        ? t("chat.fileActionNeedsUpdate") : detail || t("chat.fileUnavailable") });
    }
  };

  return <>
    {desktop && <>
      <ContextMenu.Item className={itemClass} onClick={() => void act("open")}><ArrowUpRightIcon size={15} aria-hidden />{t("chat.fileActionOpen")}</ContextMenu.Item>
      <ContextMenu.Item className={itemClass} onClick={() => void act("openWith")}><SlidersHorizontalIcon size={15} aria-hidden />{t("chat.fileActionOpenWith")}</ContextMenu.Item>
    </>}
    {onPreview && <ContextMenu.Item className={itemClass} onClick={onPreview}><FileTextIcon size={15} aria-hidden />{t("chat.fileActionPreview")}</ContextMenu.Item>}
    {desktop && <ContextMenu.Item className={itemClass} onClick={() => void act("reveal")}><FolderIcon size={15} aria-hidden />{t("chat.fileActionReveal")}</ContextMenu.Item>}
    {onSave && <ContextMenu.Item className={itemClass} onClick={onSave}><DownloadIcon size={15} aria-hidden />{t("chat.recordingDownload")}</ContextMenu.Item>}
  </>;
}

export function FileContextMenu({ children, tooltip, ...actions }: MenuActions & { children: ReactElement; tooltip?: string }) {
  const trigger = <ContextMenu.Trigger render={children} />;
  return <ContextMenu.Root>
    {tooltip ? <LabelTooltip content={tooltip}>{trigger}</LabelTooltip> : trigger}
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-[1200]">
        <ContextMenu.Popup className="min-w-44 origin-[var(--transform-origin)] rounded-[var(--radius-popover)] border border-[var(--border)] bg-[var(--bg-panel)] p-1 text-[var(--text)] shadow-[var(--shadow-overlay)] outline-none transition-[opacity,transform] duration-150 ease-out data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 motion-reduce:transition-none">
          <FileMenuItems {...actions} />
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}
