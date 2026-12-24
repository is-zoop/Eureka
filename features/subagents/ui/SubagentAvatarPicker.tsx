"use client";

import { useRef, useState } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LabelTooltip } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { notify } from "@/features/workspace/shared/notification-store";
import { useI18n } from "@/hooks/useI18n";
import {
  SUBAGENT_AVATAR_BYTES, SUBAGENT_AVATAR_MIME_TYPES, SUBAGENT_AVATAR_PRESETS, SUBAGENT_AVATAR_SIZE,
  SUBAGENT_AVATAR_SOURCE_BYTES, subagentAvatarUrl, subagentPresetAvatarUrl, type SubagentAvatarInput,
} from "../shared/subagent-avatar";
import type { SubagentDefinition } from "../shared/subagent";
import { SubagentAvatar } from "./SubagentAvatar";

const imagePrefix = "data:image/png;base64,";
const avatarOptionClass = "size-auto min-w-0 aspect-square overflow-hidden border border-transparent p-[3px] aria-pressed:border-[color-mix(in_srgb,var(--text-muted)_32%,transparent)] focus-visible:outline-[var(--text-muted)]";

function encodeSquareAvatar(image: CanvasImageSource, width: number, height: number): string {
  const side = Math.min(width, height);
  if (!side) throw new Error("Avatar has no image dimensions");
  const canvas = document.createElement("canvas");
  const size = SUBAGENT_AVATAR_SIZE;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  ctx.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
  const data = canvas.toDataURL("image/png");
  if (!data.startsWith(imagePrefix) || data.length - imagePrefix.length > Math.ceil(SUBAGENT_AVATAR_BYTES / 3) * 4) throw new Error("Invalid avatar image");
  return data.slice(imagePrefix.length);
}

async function squareAvatar(file: File, mimeType: string): Promise<string> {
  if (mimeType === "image/svg+xml") {
    // Decode as an image, which disables SVG scripts and external resources.
    // Only the rasterized pixels reach the editor or the profile API.
    const url = URL.createObjectURL(file.slice(0, file.size, mimeType));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return encodeSquareAvatar(image, image.naturalWidth, image.naturalHeight);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const image = await createImageBitmap(file);
  try {
    return encodeSquareAvatar(image, image.width, image.height);
  } finally {
    image.close();
  }
}

export function SubagentAvatarPicker({ initial, draft, disabled, onChange, onBusyChange }: {
  initial?: Pick<SubagentDefinition, "id" | "avatar">;
  draft?: SubagentAvatarInput;
  disabled: boolean;
  onChange: (avatar: SubagentAvatarInput) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const avatar = draft === undefined ? initial?.avatar : draft;
  const src = draft?.kind === "upload" ? imagePrefix + draft.data
    : draft?.kind === "preset" ? subagentPresetAvatarUrl(draft.id)
    : draft === undefined && initial ? subagentAvatarUrl(initial) : undefined;

  async function upload(file?: File) {
    if (!file) return;
    if (file.size > SUBAGENT_AVATAR_SOURCE_BYTES) {
      notify({ type: "error", message: t("subagents.avatarTooLarge") });
      return;
    }
    const mimeType = (!file.type || file.type === "application/octet-stream") && /\.svg$/i.test(file.name) ? "image/svg+xml" : file.type;
    if (!file.size || !SUBAGENT_AVATAR_MIME_TYPES.some(type => type === mimeType)) {
      notify({ type: "error", message: t("subagents.invalidAvatar") });
      return;
    }
    setBusy(true);
    onBusyChange(true);
    try {
      onChange({ kind: "upload", data: await squareAvatar(file, mimeType) });
      setOpen(false);
    } catch {
      notify({ type: "error", message: t("subagents.invalidAvatar") });
    } finally {
      onBusyChange(false);
      setBusy(false);
    }
  }

  return <div className="flex shrink-0">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button type="button" variant="ghost" size="icon" disabled={disabled || busy}
        aria-label={t(busy ? "subagents.avatarPreparing" : "subagents.avatarChoose")} aria-busy={busy}
        className="group relative size-8 overflow-hidden p-0" />}>
        <SubagentAvatar src={src} className="size-full bg-[var(--bg-subtle)]" iconSize={17} />
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center bg-[color-mix(in_srgb,var(--bg-panel)_82%,transparent)] text-[var(--text)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
          <PlusIcon size={18} strokeWidth={1.75} />
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[var(--available-height)] w-[316px] overflow-y-auto overscroll-contain">
        <PopoverHeader className="mb-3"><PopoverTitle>{t("subagents.avatarPresets")}</PopoverTitle></PopoverHeader>
        <div className="grid grid-cols-5 gap-1.5" role="group" aria-label={t("subagents.avatarPresets")}>
          <div className="group relative grid min-w-0">
            <LabelTooltip content={t("subagents.avatarDefault")}>
              <Button type="button" variant="ghost" size="icon" className={avatarOptionClass} disabled={disabled || busy}
                aria-label={t("subagents.avatarDefault")} aria-pressed={!avatar} onClick={() => { onChange(null); setOpen(false); }}>
                <SubagentAvatar className="size-full bg-[var(--bg-subtle)]" />
              </Button>
            </LabelTooltip>
            <LabelTooltip content={t("subagents.avatarUpload")}>
              <Button type="button" variant="outline" size="icon" disabled={disabled || busy}
                aria-label={t("subagents.avatarUpload")} onClick={() => inputRef.current?.click()}
                className="pointer-events-none absolute top-1/2 left-1/2 size-7 -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-sm)] bg-[var(--bg-panel)] opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-[var(--text-muted)] [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
                <PlusIcon size={15} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </LabelTooltip>
          </div>
          {SUBAGENT_AVATAR_PRESETS.map(id => {
            const preset = { kind: "preset", id } as const;
            const name = t("subagents.avatarPresetOption", { number: Number(id.slice(0, 2)) });
            return <LabelTooltip key={id} content={name}>
              <Button type="button" variant="ghost" size="icon" className={avatarOptionClass} disabled={disabled || busy}
                aria-label={name} aria-pressed={avatar?.kind === "preset" && avatar.id === id} onClick={() => { onChange(preset); setOpen(false); }}>
                <SubagentAvatar src={subagentPresetAvatarUrl(id)} className="size-full" />
              </Button>
            </LabelTooltip>;
          })}
        </div>
      </PopoverContent>
    </Popover>
    <input ref={inputRef} type="file" hidden disabled={disabled || busy} accept={[...SUBAGENT_AVATAR_MIME_TYPES, ".svg"].join(",")} aria-label={t("subagents.avatarUpload")} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      void upload(file);
    }} />
  </div>;
}
