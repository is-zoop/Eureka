"use client";

import { type ComponentPropsWithoutRef, type ReactNode, useLayoutEffect, useRef } from "react";
import { CircleHelpIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";

// All settings pages share these dimensions. Keep page-specific layout inside
// the content area; change settings typography and geometry here, not per page.
export function SettingsLayout({ title, description, actions, navigation, footer, scrollKey, scrollInChildren = false, children }: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  navigation?: ReactNode;
  footer?: ReactNode;
  scrollKey?: string;
  scrollInChildren?: boolean;
  children: ReactNode;
}) {
  const hasFooter = Boolean(footer);
  const lockViewport = hasFooter || scrollInChildren;
  const content = <div className={cn("flex flex-col gap-[28px]", scrollInChildren && "min-h-0 flex-1")}>{children}</div>;
  return <div data-slot="settings-layout" className={cn("@container/settings h-full min-h-0 w-full overflow-x-hidden bg-[var(--chat-bg)] text-[var(--text)]", lockViewport ? "overflow-y-hidden" : "overflow-y-auto [scrollbar-gutter:stable]")}>
    <div data-slot="settings-content" className={cn("mx-auto w-full max-w-[896px] px-[32px] @max-[640px]/settings:px-[20px]", title ? "py-[48px] @max-[640px]/settings:py-[32px]" : "py-[20px]", lockViewport && "flex h-full min-h-0 flex-col")}>
      {title && <header className="mb-[36px] flex shrink-0 items-center justify-between gap-[20px] @max-[460px]/settings:flex-wrap">
        <div className="min-w-0">
          <h1 className="m-0 text-[24px] font-semibold leading-[30px] tracking-[-0.02em]">{title}</h1>
          {description && <p className="mb-0 mt-[8px] text-[13px] leading-[20px] text-[var(--text-muted)]">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2 @max-[460px]/settings:ml-auto">{actions}</div>}
      </header>}
      {navigation && <div data-slot="settings-navigation" className="shrink-0 pb-4">{navigation}</div>}
      {hasFooter ? <>
        <SettingsCard className="flex min-h-0 flex-1 flex-col">
          <SettingsScroll enabled={!scrollInChildren} scrollKey={scrollKey} className="p-4 sm:p-5">{content}</SettingsScroll>
        </SettingsCard>
        <footer data-slot="settings-footer" className="shrink-0 pt-3">{footer}</footer>
      </> : content}
    </div>
  </div>;
}

export function SettingsScroll({ scrollKey, enabled = true, className, children }: {
  scrollKey?: string;
  enabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
  }, [enabled, scrollKey]);
  return <div ref={ref} data-slot={enabled ? "settings-scroll" : undefined}
    className={cn("min-h-0 flex-1", enabled ? "overflow-x-hidden overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable]" : "flex flex-col", className)}>
    {children}
  </div>;
}

export function SettingsSection({ title, description, meta, actions, titleId, descriptionId, className, children }: {
  title: string;
  description?: string;
  meta?: ReactNode;
  actions?: ReactNode;
  titleId?: string;
  descriptionId?: string;
  className?: string;
  children: ReactNode;
}) {
  return <section aria-labelledby={titleId} className={className}>
    <header className="mb-[12px] shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-baseline gap-[8px]">
        <h2 id={titleId} className="m-0 text-[14px] font-semibold leading-[20px]">{title}</h2>
        {meta != null && <span className="text-[11px] leading-[20px] text-[var(--text-dim)]">{meta}</span>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {description && <p id={descriptionId} className="mb-0 mt-[8px] text-[12px] leading-[18px] text-[var(--text-muted)]">{description}</p>}
    </header>
    {children}
  </section>;
}

export function SettingsCard({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div data-slot="settings-card" className={cn("overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--bg-panel)]", className)} {...props} />;
}

export function SettingsRow({ label, description, help, htmlFor, descriptionId, children }: {
  label: ReactNode;
  description?: string;
  help?: string;
  htmlFor?: string;
  descriptionId?: string;
  children: ReactNode;
}) {
  const labelClassName = "block min-w-0 text-[13px] font-medium leading-[20px]";
  return <div className="flex flex-wrap items-center justify-between gap-x-[20px] gap-y-[10px] py-[14px]">
    <div className="min-w-0 flex-[1_1_220px]">
      <div className="flex min-w-0 items-center gap-1.5">
        {htmlFor ? <label className={labelClassName} htmlFor={htmlFor}>{label}</label> : <span className={labelClassName}>{label}</span>}
        {help && (
          <LabelTooltip content={help} contentClassName="break-normal leading-5">
            <button
              type="button"
              aria-label={help}
              className="inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full text-[var(--text-dim)] hover:text-[var(--text)] focus-visible:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <CircleHelpIcon size={13} strokeWidth={1.6} aria-hidden="true" />
            </button>
          </LabelTooltip>
        )}
      </div>
      {description && <p id={descriptionId} className="mb-0 mt-[4px] break-words text-[11px] leading-[18px] text-[var(--text-muted)]">{description}</p>}
    </div>
    <div className="flex max-w-full shrink-0 items-center">{children}</div>
  </div>;
}
