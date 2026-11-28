"use client";

import { ChevronDownIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { LabelTooltip } from "./LabelTooltip";

const ZOOM_LEVELS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200] as const;

export function BrowserZoomControls({ zoom, disabled, onChange }: { zoom: number; disabled: boolean; onChange: (percent: number) => void }) {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const smaller = ZOOM_LEVELS.findLast((percent) => percent < zoom);
  const larger = ZOOM_LEVELS.find((percent) => percent > zoom);
  return <div className="browser-zoom" role="group" aria-label={t("browser.zoom")}>
    <LabelTooltip content={t("browser.zoomOut")}><Button type="button" variant="ghost" size="sm" aria-label={t("browser.zoomOut")}
      disabled={disabled || smaller === undefined} onClick={() => { if (smaller !== undefined) onChange(smaller); }}><MinusIcon size={14} /></Button></LabelTooltip>
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
      <LabelTooltip content={t("browser.chooseZoom")}><DropdownMenuTrigger disabled={disabled}
        aria-label={`${t("browser.zoom")} ${zoom}%`} render={<Button type="button" variant="ghost" size="sm" />}>
        {zoom}%<ChevronDownIcon size={12} />
      </DropdownMenuTrigger></LabelTooltip>
      <DropdownMenuContent align="end" style={{ minWidth: 110 }}>
        <DropdownMenuRadioGroup value={String(zoom)} onValueChange={(value) => {
          setMenuOpen(false);
          onChange(Number(value));
        }}>
          {ZOOM_LEVELS.map((percent) => <DropdownMenuRadioItem key={percent} value={String(percent)} closeOnClick>
            {percent === 100 ? t("browser.defaultZoom") : `${percent}%`}
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    <LabelTooltip content={t("browser.zoomIn")}><Button type="button" variant="ghost" size="sm" aria-label={t("browser.zoomIn")}
      disabled={disabled || larger === undefined} onClick={() => { if (larger !== undefined) onChange(larger); }}><PlusIcon size={14} /></Button></LabelTooltip>
  </div>;
}
