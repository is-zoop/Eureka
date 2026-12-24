# Eureka interface guidelines

Use the existing desktop surfaces, typography and controls as the reference
for new UI. Check both themes in the working tree. Palette values and font
fallbacks live in CSS so a design change only needs to be made in one place
per surface.

## Surfaces and controls

| Purpose | Source or convention |
| --- | --- |
| Page, panels and chat | Use `--bg`, `--bg-panel`, `--bg-subtle`, `--sidebar-bg`, `--chat-bg`, `--input-bg`, `--user-bg` and `--tool-bg` from `app/globals.css`. |
| Text and actions | Use `--text`, `--text-muted`, `--text-dim`, `--text-placeholder` and `--accent`. Reserve emphasis for meaningful actions and states. |
| Borders and elevation | Use `--border` and the `--shadow-soft`, `--shadow-overlay` and `--shadow-floating` levels. Preserve subtle dark-mode rim highlights. |
| Corners | `--radius-sm`, `--radius-control`, `--radius-popover` and `--radius-card` step through 6, 8, 10 and 12px. Settings has its own shared layout variables. |
| Desktop chrome | Keep the base light and dark `--background` and `--text` in `desktop/ui/titlebar.css` aligned with the web sidebar and text. Keep Windows `PerMonitorV2` in `desktop/src-tauri/app.manifest`. |

Use CSS state selectors and token values for interactions. Avoid hardcoded
palette copies and imperative hover style changes. Keep `--bg-hover` distinct
from `--bg-selected`. On tables with sticky columns, apply the row hover to
sticky cells too, e.g. `group` on the row and
`group-hover:bg-[var(--bg-hover)]` on the cell.

Reuse `components/ui/` buttons, inputs, textareas, dialogs, alert dialogs,
popovers, menus, selects and tooltips. Never use native HTML `title=`
attributes for hover tooltips (except `<iframe title=...>` for accessibility);
wrap elements with `LabelTooltip` (or `Tooltip` / `TooltipTrigger` /
`TooltipContent`) from `components/ui/tooltip.tsx` instead (enforced by ESLint).
Keep the composer free of heavy focus rings while preserving visible keyboard
focus on controls. Frame structured pickers with the panel surface and a
hairline border. Use quiet neutral contrast for selected appearance and font
cards.

Follow [SettingsLayout](settings-layout.md) for headers, spacing, cards and the
single scroll container, including the desktop overlay. Follow [i18n](i18n.md)
for labels, accessible names and placeholders.

## Type and layout

- Use `--font-ui` and `--font-mono`. The stacks include system fonts and the
  Inter, Noto Sans SC and JetBrains Mono families. See `lib/app-fonts.ts` and
  `desktop/ui/cjk-fonts.css`. Preserve CJK fallback order. Avoid runtime CDN
  fonts, `font-synthesis: none` and `text-rendering: optimizeLegibility`.
- Chat sizes are small (13px, default), medium (14px) and large (16px).
  Follow `--message-font-size` and `--message-line-height` for bubbles and
  `--message-code-font-size` for inline code. Markdown tables use transparent
  semibold headers, 7px by 12px cell padding and 1.45 body line height.
- Prefer `lucide-react` at even pixel sizes (`14`, `16`, `20`) with a lighter
  stroke (`1.65` default in `app/globals.css`, `1.5` on 20px navigation rail
  icons without `vector-effect: non-scaling-stroke`) for crisp rendering on
  1x/1.25x displays. Use `tabular-nums` for counters, token rates, durations,
  timestamps, code gutters and numeric columns. Keep font weight constant
  between horizontal tab and segmented-control states to prevent layout shifts.

## Motion and feedback

Use opacity and transforms for motion. Respect `prefers-reduced-motion` or
`motion-reduce:`, with a stable readable state when animation is disabled.

- Base UI overlays use `data-[starting-style]` and `data-[ending-style]`.
  Follow the shared 150ms fade and 0.97 to 1 scale, with 2px backdrop blur on
  modals. Avoid unsupported `animate-in` and `data-closed:hidden` classes.
- Slide the sidebar segmented indicator using `translateX` over 200ms. Keep
  `JumpToLatestButton` mounted once ready and toggle `data-visible` for its
  150ms fade and float. Hidden controls must be out of keyboard navigation.
- Keep notifications and settings reveals brief (140–180ms). Avoid leaving a
  transformed full-viewport overlay after entry. Shared non-link buttons,
  icon buttons and navigation rail items scale to 0.97, 0.94 and 0.93 on press.
- Reuse `agent-text-shimmer` on running activity labels, phase headings and
  tool previews. The clipped gradient uses `--shimmer-base` and
  `--shimmer-highlight` with a non-repeating 300% by 100% background moving
  from 100% to 0% over 2.8s. Keep the color fallback for ellipses. Stop on
  completion or when waiting for input.

## Preferences and completion audio

Use the relevant preference helper. For synchronized browser settings,
`features/settings/client/browser-preference-storage.ts` wraps local storage
and queues supported writes when sync is available. A direct local storage
write can bypass synchronization.

`features/settings/shared/completion-sound-preference.ts` owns
`pi-sound-enabled`. `features/workspace/client/useAudio.ts` reuses an
AudioContext. Unlock from a user gesture in `ChatInput`. `ChatWindow` wraps
`onAgentEnd` to play the completion tone. Check that recovery and duplicate
terminal events do not produce duplicate notifications.

For a visible change, exercise the affected interaction in both themes at
wide and narrow widths. Check keyboard focus, scrolling, reduced motion and
long English and Chinese labels. For desktop chrome, check the titlebar and
web surface together.
