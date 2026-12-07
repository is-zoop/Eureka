# Pi Web - Development Notes

## Quick Start

```bash
npm run dev   # port 8080
```

Typecheck: `node_modules/.bin/tsc --noEmit`  
Lint: `npm run lint`

Web tests: `npm test` runs `app/**/*.test.mjs` and `tests/**/*.test.mjs`.

**Never run `next build` during dev** — pollutes `.next/` and breaks `npm run dev`.

---

## Architecture

```
Browser                Next.js Server              AgentSession (in-process)
  │                        │                               │
  ├─ GET /api/sessions ────▶ reads ~/.pi/agent/sessions/   │
  ├─ GET /api/sessions/[id] reads .jsonl file directly     │
  ├─ GET /api/agent/running ───────▶ running id snapshot   │
  │                        │                               │
  ├─ send message ─────────▶ POST /api/agent/[id]          │
  │                        │   startRpcSession() ─────────▶│ createAgentSession()
  │                        │   session.send(cmd) ─────────▶│ session.prompt()
  │                        │                               │
  ├─ SSE connect ──────────▶ GET /api/agent/[id]/events    │
  │                        │   session.onEvent() ◀─────────│ session.subscribe()
  │◀── data: {...} ─────────│                               │
```

**Session browsing** reads `.jsonl` files through SDK `SessionManager` helpers and `features/sessions/server/session-reader.ts` without creating an AgentSession.

**Sending a message**: `startRpcSession()` in `server/agent/rpc-manager.ts` creates an AgentSession in-process.

---

## File Map

```
app/api/
  sessions/route.ts               GET  list all sessions
  sessions/[id]/route.ts          GET/PATCH/DELETE session
  sessions/[id]/context/route.ts  GET ?leafId= — context for a specific leaf
  sessions/[id]/export/route.ts   GET exported HTML for a session
  agent/new/route.ts              POST { cwd, message, toolNames?, provider?, modelId? }
  agent/[id]/route.ts             GET state | POST any command
  agent/[id]/events/route.ts      GET SSE stream
  agent/running/route.ts          GET currently-running session ids
  agent/running/events/route.ts   GET SSE stream of currently-running session ids
  auth/all-providers/route.ts     GET API-key provider list
  auth/api-key/[provider]/route.ts GET/POST/DELETE provider API key status/storage
  auth/login/[provider]/route.ts  GET OAuth/device-code SSE | POST manual code
  auth/logout/[provider]/route.ts POST OAuth logout
  auth/providers/route.ts         GET OAuth provider list
  cwd/validate/route.ts           POST validate/select a cwd
  default-cwd/route.ts            POST create ~/pi-cwd-YYYYMMDD
  files/[...path]/route.ts        GET file contents for viewer
  home/route.ts                   GET user home directory
  models/route.ts                 GET { models, modelList, defaultModel }
  models-config/route.ts          GET/PUT — read/write ~/.pi/agent/models.json
  models-config/catalog/route.ts  GET models.dev pricing presets
  models-config/discover/route.ts POST fetch a configured provider's upstream model list
  models-config/test/route.ts     POST test a configured model/provider
  plugins/route.ts                GET/POST package plugin management
  skills/route.ts                 GET/PATCH loaded skills and disable-model-invocation
  skills/install/route.ts         POST install skills through npx skills add
  skills/search/route.ts          GET/POST skills.sh search
  worktrees/route.ts              GET/POST/DELETE git worktrees

features/
  workspace/           AppShell, navigation, panel state, and desktop WebView bridges
  chat/                ChatWindow, ChatInput, useAgentSession, messages and streaming
  sessions/            Sidebar, branching, history, archive, and worktree access
  files/               Explorer, file tabs, viewer, Git and file-access services
  extensions/          ExtensionsCenter, Skills, Plugins and MCP configuration UI
  automation/          Automation UI, authoring, runtime, publication, and SDK contracts
  settings/            SettingsPage, model configuration, preferences and usage UI

server/
  agent/               AgentSession registry, command catalog, SSE and run policies
  browser/             Managed browser runtime and request access
  desktop/             Desktop update endpoints and authorization
  extensions/          Extension catalog, installation and resource discovery
  mcp/                 Native MCP registration, transport, authorization and status
  models/              Provider model runtime, discovery, credentials and usage

components/
  ui/                  Shared UI controls
  content/             Markdown, Mermaid and other reusable content rendering
  SettingsLayout.tsx   Shared settings page, section, card and row template

lib/                   Shared types, auth, i18n, path and request utilities
hooks/useI18n.tsx       I18nProvider and shared language hook
tests/                 Node tests and fixtures grouped by feature or runtime
desktop/               Tauri, packaging scripts and desktop-specific tests
```

Place feature-specific UI, client hooks and services in the owning feature. Put reusable UI in `components/` and shared server services in `server/`.

---

## Key Design Decisions & Traps

### AgentSession lifecycle (`server/agent/rpc-manager.ts`)
- One `AgentSessionWrapper` per session id, keyed in `globalThis.__piSessions`
- `globalThis` survives Next.js hot-reload; plain module-level Map does not
- Idle timeout: 10 minutes. Concurrent `startRpcSession()` calls share a single start Promise (`globalThis.__piStartLocks`)

### Fork must destroy the wrapper immediately
`AgentSession.fork()` **mutates the wrapper's inner state in-place** — after fork, `inner.sessionId` is the *new* session's id. If the wrapper stays alive in the registry under the old id, the next request gets the already-forked state and subsequent forks produce a corrupt `parentSession` chain.

**Fix**: `send("fork")` captures `newSessionId`, then calls `this.destroy()` before returning. The next request for the original session reloads a clean AgentSession from the original file.

### Two kinds of branching — don't confuse them
- **Fork** (Fork button on user message): creates a new independent `.jsonl` file. Shown as a child in the sidebar tree via `parentSession` header field.
- **In-session branch** (Continue button / BranchNavigator): calls `navigate_tree` within the same file. Multiple entries share the same `parentId`. Switching between them calls `/api/sessions/[id]/context?leafId=`.

### Session files can be fully rewritten
`parentSession` in the header is **display metadata only** — has zero effect on chat content. Safe to `writeFileSync` the entire file (pi does this itself during migrations). Used when cascade-reparenting children on delete.

### ToolCall field normalization
Pi stores toolCall blocks as `{type:"toolCall", id, name, arguments}` but `ToolCallContent` uses `{toolCallId, toolName, input}`. `normalizeToolCalls()` in `features/chat/shared/normalize.ts` handles this — called in both `session-reader.ts` (file load) and `ChatWindow.handleAgentEvent()` (streaming).

### New session tool preset
Tool names are passed at session creation (`POST /api/agent/new` → `toolNames[]`). For existing sessions, the active preset is inferred on mount via `get_tools` → `getPresetFromTools()`. When tools are fully disabled (`toolNames = []`), `rpc-manager.ts` passes an empty tool allow-list and registers the host prompt policy in `server/agent/session-prompt-policy.ts`. Its final `before_agent_start` hook enforces empty active tools and returns `systemPrompt: ""` for each run; `get_state` also reports an empty prompt. Keep this policy extension after the other host extensions.

The new-session default is stored in browser `localStorage` and initializes fresh-session composers only. Existing sessions never trust that preference; they use live `get_tools` state, or their `eureka_tool_permissions` custom entry when no wrapper exists (falling back to pi's default). Idle `get_tools` / `set_tools` commands read or append that metadata without constructing an AgentSession; startup restores the saved tool names. Permission-menu reads are cached after success and never block an explicit choice.

### SDK 1.5 run startup hooks
- `agent.state.systemPrompt` is read-only. Use a `before_agent_start` result for run-scoped prompt overrides; do not assign to agent state or rewrite transcript messages to change instructions.
- `before_agent_start` runs for both ordinary prompts (`messageType: "user"`, with `prompt`/`images`) and idle extension-triggered custom runs (`messageType: "custom"`, with `message`). Read user-only fields only after narrowing the type. Planning, automation and tool-permission policies must apply to both paths.
- A run is busy during asynchronous startup handlers. Messages sent from a startup handler join that run; do not manually start a second run. Aborting during startup must prevent the first provider request and automatic plan continuations.
- Planning/review prompt overrides are returned by `EUREKA_NATIVE_PLAN_EXTENSION`; automation authoring overrides remain in its intake hook. The SDK scopes those overrides to the current run, so restoring tools after completion must not restore a prompt by assigning to agent state.

### Model defaults for new sessions
`GET /api/models` returns `defaultModel` read from `~/.pi/agent/settings.json`. `ChatWindow` pre-selects this on mount for new sessions. Explicit browser model/thinking selections are applied atomically during AgentSession construction, then `server/agent/startup-preferences.ts` persists their effective values without replaying `set_model`/`set_thinking_level`; implicit `enabledModels` fallbacks and thinking pins are not persisted.

### `enabledModels` scoping
The `enabledModels` setting uses pi's `--models` syntax: minimatch globs against `provider/modelId` or a bare `modelId`, fuzzy matching for non-glob patterns, and an optional `:thinkingLevel` suffix. Never compare those patterns as literal strings — `server/models/model-scope.ts` delegates to the SDK's `resolveModelScopeWithDiagnostics()` so pi-web and the TUI agree on the visible model list, and falls back to all available models when patterns resolve to nothing. `startRpcSession()` resolves that scope before creating an AgentSession and passes the selected initial model, thinking pin, and SDK-native `scopedModels` atomically; `GET /api/models` reuses the helper only for selector data, `thinkingLevelPins`, and `modelScopeWarnings` display.

### SSE reconnect on page refresh mid-stream
- SDK 1.5 streams `system` transcript checkpoints before the user echo. Both `message_start` and `message_end` must pass through `chatMessageFromEvent()` before updating chat/stream state. Appending an invisible system checkpoint between the optimistic user bubble and its echo breaks adjacency-based reconciliation and duplicates the visible user message.
On `ChatWindow` mount, `GET /api/agent/[id]` is called. If `state.isStreaming === true`, SSE is reconnected automatically. `thinkingLevel` and `isCompacting` are also synced from this response.

### Command palette loading
`GET /api/commands?cwd=&sessionId=` reads an existing runtime's command snapshot without waiting for extension binding, or uses a metadata-only `DefaultResourceLoader` (`noExtensions`, `noThemes`, `noContextFiles`) when the session is dormant. It never starts an AgentSession. The palette's `/api/skills?metadataOnly=1` request shares the same short-lived resource cache. Each composer warms and caches command lists, deduplicates requests, and invalidates after runtime transitions, configuration changes, and explicit `/reload`. Dynamically registered extension commands come from live runtimes; dormant discovery reads skills and prompt templates only.

### Compaction SSE events
Newer pi emits `compaction_start` / `compaction_end`; older versions emitted `auto_compaction_start` / `auto_compaction_end`. `handleAgentEvent` accepts both sets to keep `isCompacting` in sync. Manual compact is a blocking POST — the button stays disabled until the response returns.

### Running state polling + reconciliation
- The sidebar polls `/api/agent/running` every 2.5 seconds while the tab is visible and pauses polling in background tabs. The session-list response remains the initial fallback.
- `useAgentSession` treats per-session SSE as primary for chat events and opens it before each prompt. `prompt_done` completes the current UI stage and notification immediately, but the idle SSE stays open for a 30-second grace window and is reused by the next prompt. `agent_start` cancels that close timer; `agent_settled` finishes extension-injected runs that have no wrapper-level `prompt_done` and starts a fresh grace window. Do not close on the first `agent_end`: retries, compaction, and extension-queued messages can continue the same logical prompt.
- While a run is active, `useAgentSession` periodically calls `GET /api/agent/[id]` and also reconciles on `visibilitychange`/`online`. This fixes missed terminal events from background tabs or half-open connections.
- Prompt runs use a monotonic run id; late SSE or slow reconciliation responses from an old run must be ignored so they cannot resurrect stale streaming bubbles.

### Worktrees and project grouping
- `features/sessions/server/worktree.ts` resolves linked worktree top-levels back to the main repo `projectRoot`; `listAllSessions()` attaches that to each `SessionInfo` so all worktrees for one repo are grouped together in the sidebar.
- Worktree operations are served by `/api/worktrees` and guarded by the same allowed-root rules as `/api/files`.
- New worktrees are created under `<repoRoot>-worktrees/<sanitized-branch>`. Existing branches are reused; otherwise `git worktree add -b` creates the branch.
- Removing a dirty worktree returns `409` with `{ dirty: true }` so the UI can ask before retrying with `force`.
- Sessions whose cwd points at a removed worktree are inferred back into the main project instead of becoming a phantom project row.
- git prints POSIX-style absolute paths even on Windows, so every path read out of git goes through `toNativePath()` (`lib/paths.ts`) before it is compared or returned. Compare paths with `samePath()`, never `===` — raw equality made `isTopLevel` permanently false on Windows and hid the worktree switcher entirely. Branch names are not paths and must keep their forward slashes. Browser code cannot apply Node path rules, so `/api/worktrees` resolves `currentWorktreePath` server-side; the sidebar must use that identity for highlighting and removal fallback.

### File access allow-list
- `/api/files` is intentionally not a general filesystem browser. Allowed roots come from session cwds, their resolved project roots, `~/pi-cwd-*`, and roots explicitly added with `allowFileRoot()`.
- `/api/cwd/validate`, `/api/default-cwd`, and `/api/worktrees` call `allowFileRoot()` when they make a new location browsable.
- Allowed roots are stored slash-normalized, but that is a Set-key convention, not a correctness requirement: `isPathWithinRoots()` (`lib/path-security.ts`, the single implementation behind `isFilePathAllowed()`) re-resolves and case-folds both sides, so either path form authorizes correctly. Keep that one implementation — it is the security boundary.

### Plugins and skills

- Local automation editing/execution uses `features/automation/runtime/automation-local-context.ts`, not Haze login generations. `LocalAutomationAppStore` discovers legacy namespaces in place; do not move or merge private data or browser credentials. Persisted task refs normalize to the stable local workspace on read. Local-only chat/queue/clarification ownership uses `features/automation/authoring/automation-task-owner.ts`. Cloud publishing and organization management retain Haze auth; publication mutations additionally pin `cloudSessionId`. See `docs/automation-local-workspace.md`.

- Automation authoring reads user-provided original projects through `eureka_app_source`, without requiring a candidate or picker. `changeAutomationTask()` records paths from raw user submissions in private task metadata; legacy recovery considers only the matching task's user entries. Never authorize a model-supplied path alone, derive roots from file/tool/model content, or turn source access into runtime file grants. `features/automation/authoring/automation-authoring-source.ts` owns read-only scope, pagination and link/private-file checks. Business inputs continue through `eureka_app_file` and application configuration.
- `/api/plugins` uses pi's `SettingsManager` + `DefaultPackageManager` for global/project package install, remove, update, enable, and disable. Disabling writes empty `extensions/skills/prompts/themes` arrays for that package entry.
- `/api/skills` uses `DefaultResourceLoader` so settings paths, package skills, and project `.agents/skills` are listed the same way the runtime sees them.
- Skill toggling edits only the `disable-model-invocation` frontmatter key on the target `SKILL.md`; keep that surgical so user formatting survives.
- `/api/skills/install` shells through `npx skills add ... --agent pi`; project installs run with the selected cwd.

### Native MCP and Haze
- Production sessions load `installHazeManagedMcpRuntime` followed by `installNativeMcpRuntime`; the latter uses the public SDK MCP, tool-search and Codemode extensions. Do not also load the legacy adapter into these sessions.
- Haze servers use `pi.registerMcpServer()`. `server/mcp/haze-native-mcp-bindings.ts` records host-owned server identity and URL bindings. `server/mcp/native-mcp-runtime.ts` checks them at the HTTP boundary for direct, resource and Codemode calls; do not replace this with tool-name prefix authorization.
- `server/mcp/haze-native-mcp-auth.ts` resolves a fresh personal key per request and shares the existing encrypted OAuth store/file lock. Check identity, task, selection, permissions and approved URL again after waiting and while consuming responses. Never persist the personal MCP key in config or transcripts.
- New manual configs use `<agentDir>/mcp.json` and `<cwd>/.pi/mcp.json`, native `enabled/exposure/timeout` fields and environment-variable credential references. Old adapter configs and historical tool formats are intentionally not migrated. See `docs/haze-native-mcp.md`.
- Native tool results carry structured MCP output outside `details`; browser handoff must redact both text and structured output, including calls nested in Codemode.
- SDK `AgentSession.dispose()` does not emit `session_shutdown`. Direct wrapper destruction must call `disposeNativeMcpRuntime()` before SDK disposal; it closes transports and returns the original session id so fork's in-place id mutation cannot leave the previous bindings/status behind.

### Auth and model config
- Provider-listing and credential routes use `server/models/provider-model-runtime.ts` so installed global extension providers (including WorkBuddy CN/Global) have the same auth definitions as chat. Status reads reuse a serialized, offline-refreshed runtime; OAuth creates its own. Models-cache generation invalidates this cache after auth/plugin/reload changes. Never hardcode extension providers as SDK built-ins or load untrusted project extensions merely to show an auth picker.
- `ModelsConfig` combines models from `~/.pi/agent/models.json` with provider auth status from pi's `AuthStorage`/`ModelRegistry`.
- Provider listing is capability-driven, never id-driven: `server/models/provider-listing.ts` decides membership from `auth.apiKey.login` / `auth.oauth` plus the stored credential type, so dual-auth providers (anthropic and github-copilot today — which providers declare both changes between SDK releases, so never assume it from an id) appear exactly once and never fall through both lists (#309). `server/models/provider-listing-runtime.ts` adapts `ModelRuntime` to those pure helpers.
- auth.json holds **one** credential per provider and `ModelRuntime.logout()` deletes whichever it is. The delete routes therefore use `removeStoredCredentialIfType()` to compare and delete under the same file lock used by pi's auth storage. `ModelsConfig` also refreshes *both* provider lists after any auth change — refreshing one leaves a dual-auth provider rendered twice.
- OAuth/device-code/manual-code flows are streamed by `GET /api/auth/login/[provider]`; manual code responses POST back with a short-lived token stored in `globalThis.__piLoginCallbacks`.
- API-key routes store and remove keys through `AuthStorage`. Status endpoints must never return the raw key.
- The model test route is `app/api/models-config/test/route.ts`; `app/api/models/test/` is not a real route.

### Image generation (N07)
- `server/agent/image-generation-extension.ts` registers `eureka_generate_image` inactive by default. Keep it excluded from `withExtensionTools()` auto-activation. Its run hook enables it only for an explicit user-started image request with write-capable tools; plans, automation authoring, suppressed tools and custom-triggered runs cannot use it. Preserve the one-attempt-per-run execution guard.
- Use `ModelRuntime.getAvailableOfType("image")` and `generateImages()`, not the current chat model or extracted keys. The installed SDK's built-in image adapter is OpenRouter; other image providers require installed global extensions. Do not imply ChatGPT/Codex OAuth includes image API access.
- `features/chat/server/generated-images.ts` owns bounded raster validation, private local-workspace storage, safe usage, duplicate-submission protection and per-workspace concurrency. No arbitrary provider text, credentials or image base64 enters the transcript; tool results contain an image ID. `TaskTurnView` renders its preview outside folded processing; downloads use the existing Save As flow.
- `/api/generated-images` is read-only. Generation is dispatched through the guarded chat tool; file routes enforce request security, local identity, strict UUIDs and private paths. Do not expose an unrestricted generation POST or broaden `/api/files` roots for these artifacts.

### Completion sound
- `features/workspace/client/useAudio.ts` stores the toggle in `localStorage` as `pi-sound-enabled` and reuses one `AudioContext`.
- Browser autoplay policy means sound must be unlocked from a user gesture; `ChatInput` calls the unlock hook from interactive controls, and `ChatWindow` plays the tone from `onAgentEnd`.

### Exported session HTML
- `/api/sessions/[id]/export` delegates to pi's export helper, then patches recursive tree helpers in the generated HTML to iterative versions so very deep linear sessions do not overflow the browser call stack.

## Pi Session File Format

Location: `~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`

```jsonl
{"type":"session","version":3,"id":"<uuid>","timestamp":"...","cwd":"/path","parentSession":"/abs/path/to/parent.jsonl"}
{"type":"model_change","id":"<8hex>","parentId":null,"provider":"zenmux","modelId":"claude-sonnet-4-6","timestamp":"..."}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"user","content":"..."}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"assistant","content":[...],...}}
{"type":"message","id":"<8hex>","parentId":"<8hex>","message":{"role":"toolResult","toolCallId":"...","content":[...]}}
{"type":"compaction","id":"<8hex>","parentId":"<8hex>","summary":"...","firstKeptEntryId":"<8hex>","tokensBefore":N}
{"type":"session_info","id":"...","parentId":"...","name":"user-defined name"}
```

`entryIds[]` in `SessionContext` is a parallel array to `messages[]` — maps each displayed message back to its `.jsonl` entry id, used for fork and navigate_tree calls.

---

## Frontend UI & Motion Guidelines

Eureka targets a clean, minimalist monochrome desktop-agent aesthetic. All new and modified UI must follow these conventions:

### Color System & Surfaces (`app/globals.css`, `desktop/ui/titlebar.css`)
- Preserve the crisp neutral monochrome palette: bright off-white sidebar (`#fafafa`) + pure white canvas (`#ffffff`) + sharp ink (`#111113`) in light mode, and deep obsidian surfaces (`#111112` canvas, `#161618` sidebar, `#1b1b1e` panels, `#f4f4f6` text) in dark mode. Do not introduce colored theme washes, muddy warm-gray surfaces (`#f6f6f6` / `#e9e9e5` / `#f3f3f0`), or blue-tinted dark tool backgrounds (`#1f2937`).
- Always consume semantic CSS tokens instead of hardcoded hex values or JS `onMouseEnter`/`onMouseLeave` style mutations:
  ```
  --bg --bg-panel --bg-subtle --bg-hover --bg-selected --border
  --text --text-muted --text-dim --text-placeholder
  --sidebar-bg --chat-bg --input-bg --user-bg --tool-bg
  --accent --shimmer-base --shimmer-highlight
  --radius-sm --radius-control --radius-popover --radius-card
  --shadow-soft --shadow-overlay --shadow-floating
  --font-ui --font-mono
  ```
- Keep hover (`--bg-hover`) and selected (`--bg-selected`) states distinct, and keep `desktop/ui/titlebar.css` synced with `--sidebar-bg` and `--text`.
- For tables with sticky columns (e.g. `ExtensionsCenter` `CapabilityTable`), mirror row hover on sticky cells (`group` on `<tr>`, `group-hover:bg-[var(--bg-hover)]` on sticky `<td>`) so hover highlights never break across columns.
- Selected option cards in Settings (Appearance, Font Size) use quiet neutral contrast (`border-[var(--border)] bg-[var(--bg)] dark:bg-[var(--bg-hover)]`) rather than heavy dark borders or fills.

### Borders, Radii, Elevation & Layout Stability
- Use translucent hairline borders (`--border`: `rgba(0,0,0,0.08)` light / `rgba(255,255,255,0.08)` dark), the 3-tier concentric radius scale (`6px` / `8px` / `10px` / `12px`), and the 3-tier shadows (`--shadow-soft`, `--shadow-overlay`, `--shadow-floating`) with subtle dark-mode top rim highlights.
- Do not add heavy focus borders/rings to the chat composer container, and keep structured picker triggers (such as the sidebar project selector) framed with `var(--bg-panel)` and `1px solid var(--border)`.
- **Zero layout shift**: never toggle `font-weight` (e.g. `font-normal` ↔ `font-medium`/`font-semibold`) between active and inactive states on horizontal tabs (`TabBar`) or segmented controls.

### Typography, Icons & Desktop Clarity
- UI fonts use `Inter` + `Noto Sans SC` (`lib/app-fonts.ts`, `app/globals.css`, `desktop/ui/titlebar.css`), and code uses `JetBrains Mono` (`--font-mono`). Do not prioritize `Microsoft YaHei`, do not set `font-synthesis: none` or `text-rendering: optimizeLegibility`, and never load external CDN fonts (blocked by Tauri CSP).
- Keep the three message font-size tiers at `13px / 14px / 16px` (`small` default). Sync user bubbles to `--message-font-size` / `--message-line-height` and inline code to `--message-code-font-size`. Markdown tables use transparent bold headers, `7px 12px` cell padding, and `line-height: 1.45`.
- Prefer `lucide-react` icons at `strokeWidth={1.75}` for UI chrome (e.g. `MessageCircleMoreIcon` for session titles).
- Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) to live counters, token/TPS metrics, durations, timestamps, code gutters, and numeric table columns.
- Keep Windows `PerMonitorV2` high-DPI awareness declared in `desktop/src-tauri/app.manifest`.

### Overlays, Controls & Micro-Interactions
- Reuse shared UI primitives (`components/ui/{button,input,textarea,dialog,alert-dialog,popover,dropdown-menu,select,tooltip}`) for dialogs and panels instead of hand-rolling legacy modals.
- Animate Base UI popovers, menus, tooltips, and dialogs with native `data-[starting-style]` / `data-[ending-style]` transitions (150ms opacity + `scale(0.97→1)`, `backdrop-blur-[2px]` on modal backdrops) — never dead `animate-in` or `data-closed:hidden` classes.
- Keep motion restrained, GPU-only (`transform`, `opacity`, clipped-text `background-position`), and paired with `@media (prefers-reduced-motion: reduce)` / `motion-reduce:` fallbacks:
  - Segmented sidebar switchers animate a sliding indicator pill (`transform: translateX(...)`, 200ms).
  - Scroll-driven floating controls (`JumpToLatestButton`) stay mounted once ready and toggle visibility via `data-visible` (150ms fade + float) rather than hard mount/unmount.
  - Global toasts (`.notification-card`) and Settings overlay/section reveals animate cleanly on entry (140–180ms) without leaving `forwards` `transform` containing blocks on full-viewport overlays.
  - Buttons (`components/ui/button.tsx`, excluding `variant="link"`) and left navigation rail items (`AppNavigation.module.css`) provide subtle 100–150ms tactile press feedback (`active:scale-[0.97]` / `0.94` icon / `0.93` rail).
  - Active agent working labels (`AgentActivityStatus`, running `task-phase` headings, running `.tool-activity` labels/previews/filenames) use the seamless `2.8s` shimmer (`background-size: 300% 100%`, `background-repeat: no-repeat`, `100% → 0%`, `--shimmer-base` / `--shimmer-highlight`, `-webkit-text-fill-color: transparent` with `color` fallback so ellipsis stays visible); disable shimmer immediately once completed or waiting for user input.

### Settings page layout

All settings pages must use `components/SettingsLayout.tsx` (`SettingsLayout`,
`SettingsSection`, `SettingsCard`, `SettingsRow`). Keep page width, header placement,
heading styles, spacing and radii in that template; do not create page-specific
copies. See `docs/settings-layout.md`. Settings content has one scroll container,
owned by `SettingsLayout`; preserve this in the desktop overlay as well.
