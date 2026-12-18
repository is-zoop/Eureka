# Eureka architecture

The browser and Tauri shell both talk to the Next.js server. The server runs
Pi AgentSession in process. Browsing a transcript, starting an agent and
following a run have different resource costs and lifetimes.

## Trace a chat request

| User action | HTTP entry point | What happens |
| --- | --- | --- |
| Browse or open a session | `GET /api/sessions` or `GET /api/sessions/[id]` | SDK SessionManager and `features/sessions/server/session-reader.ts` read stored entries without starting an agent. |
| Prepare a new chat | `POST /api/agent/new` | The composer sends `ensure_session` with cwd, tool preset and optional model/thinking choices. A unique temporary key prevents simultaneous new chats from sharing a start. The route also accepts a prompt directly. |
| Send a prompt | `POST /api/agent/[id]` | `startRpcSession()` reuses or creates the wrapper. The wrapper dispatches the command to the SDK. |
| Observe a run | `GET /api/agent/[id]/events` | The wrapper forwards SDK events to SSE. `GET /api/agent/[id]` supplies the state snapshot for recovery. |
| Show activity across chats | `GET /api/agent/running` and `GET /api/agent/running/events` | The sidebar polls the snapshot. Desktop notifications and pet activity can subscribe to the running set. |

See [session history and streaming](session-history.md) for branches, event
ordering and recovery. For any other endpoint, inspect its exported methods in
`app/api/` and the corresponding caller. A route directory alone does not imply
support for a particular HTTP method.

## Runtime ownership

`server/agent/rpc-manager.ts` keeps one live wrapper per session ID in
`globalThis.__piSessions`. Concurrent starts for the same key share a promise
in `globalThis.__piStartLocks`. Both survive Next.js hot reload. The ten-minute
idle timer reschedules while busy. Normal `shutdown()` waits for extension
binding, emits `session_shutdown` and cleans up the wrapper. Direct destruction
also has to release [native MCP](haze-native-mcp.md) before SDK disposal.

### Starting a run

- Use `before_agent_start` results for run-scoped system prompts. With Pi SDK
  1.5, `agent.state.systemPrompt` is read-only. Do not restore it by assignment
  or edit the transcript to inject instructions.
- Narrow `messageType` before accessing `prompt` or `images` on a user event.
  An extension can start an idle custom run with `message`. Apply planning,
  automation and permission policies on both paths. Planning and review use
  `EUREKA_NATIVE_PLAN_EXTENSION`. Automation authoring uses its intake hook.
- Startup already counts as busy. Messages injected by startup handlers join
  that run. Abort during startup must cancel provider dispatch and automatic
  plan continuation. See [model selection](model-provider-extensions.md) for
  initial model scope and explicit preference persistence.

### Tool permissions and command discovery

For ordinary chats, `features/chat/shared/tool-preset-preference.ts` reads the
new-chat default through `browserPreferenceStorage`. Once a session exists,
derive the menu from `get_tools` and `getPresetFromTools()`. Idle reads and
writes use `server/agent/session-tool-permissions.ts` and the
`eureka_tool_permissions` custom entry. Absence of a saved selection allows the
runtime default. An explicit `[]` disables tools. Cache successful menu reads
without delaying or overriding an explicit choice.

Keep `server/agent/session-prompt-policy.ts` last in the host extension list.
For suppressed sessions its hook clears active tools and returns an empty
system prompt on every run. `get_state` must agree. Respect the separate setup
paths for automation creation and subagent sessions.

`GET /api/commands?cwd=…&sessionId=…` uses the live command snapshot without
waiting for extension binding. For dormant ordinary sessions,
`server/agent/command-catalog.ts` discovers skills and prompt templates with
`noExtensions`, `noThemes` and `noContextFiles`. Dynamic extension commands
require a live runtime. `GET /api/skills?metadataOnly=1` shares the short-lived
resource cache. Keep composer request deduplication and invalidate stale lists
on runtime changes, configuration changes and explicit `/reload`.

## Packages and skills

- `GET /api/plugins` lists packages. `POST /api/plugins` uses SDK
  `SettingsManager` and `DefaultPackageManager` for global or project changes.
  Disabling keeps the package entry and empties its `extensions`, `skills`,
  `prompts` and `themes` arrays.
- `GET /api/skills` uses `server/extensions/skills-service.ts` with
  `DefaultResourceLoader` and managed plugin overrides. Preserve discovery from
  settings, packages and trusted project resources. `PATCH /api/skills` changes
  only `disable-model-invocation` in the target frontmatter.
- Search with `POST /api/skills/search`. `POST /api/skills/install` invokes
  `npx skills add` for the Pi agent. A project install needs an allowed,
  trusted working directory and runs there. Global installs use the global flag.

## Chat image generation

`server/agent/image-generation-extension.ts` registers `eureka_generate_image`
inactive. Exclude it from `withExtensionTools()`. Re-evaluate each run after
removing prior activation. Only a direct user generation request with an
active write-capable tool qualifies. Exclude plans, automation authoring,
suppressed tools and custom runs. A failed attempt still consumes the run's
single attempt.

Discover image models via `ModelRuntime.getAvailableOfType("image")` and call
`generateImages()`. The bundled adapter supports OpenRouter. Global provider
extensions may supply others. Chat or Codex OAuth alone establishes no image
API entitlement.

`features/chat/server/generated-images.ts` validates bounded raster data,
limits concurrent and duplicate requests, and stores files privately per
local workspace. Return an ID and safe metadata. Keep arbitrary provider text,
credentials and image bytes out of transcripts. `TaskTurnView` displays the
preview outside folded processing and uses Save As. Preserve request, local
identity, UUID and private-path checks on the read-only generated-image routes.
Never add a general generation endpoint or widen file browsing roots.

## Other entry points

| Area | Start here |
| --- | --- |
| Shell, navigation, panels and native bridges | `features/workspace/`, [desktop development](../desktop/README.md) |
| Browser, recording and remote access | `server/browser/`, `features/browser-recording/`, `features/remote-access/`, `proxy.ts` |
| Subagents and desktop pets | `features/subagents/`, `features/pets/`, `desktop/src-tauri/` |
| Explorer and project grouping | `features/files/`, `features/sessions/`, [worktrees and file access](worktrees.md) |
| Automation authoring and publication | [Local workspace](automation-local-workspace.md), [source reading](automation-source-reading.md), [cloud publishing](automation-haze-publishing.md) |
| Settings, shared UI and translations | [Design system](design-system.md), [settings layout](settings-layout.md), [i18n](i18n.md) |
