# Eureka development guide

Eureka runs Pi AgentSession in a Next.js server with a Tauri desktop shell.
Keep changes scoped to the requested behavior. Preserve unrelated working-tree edits.

## Git and GitHub

- Use `origin/codex/desktop-release` as the standing branch for pushes. Reuse it for future changes unless the user specifies another branch.
- Open pull requests from `codex/desktop-release` to `main`. After a squash merge, fetch and merge `origin/main` into `codex/desktop-release` before opening the next pull request so the comparison starts from the latest `main`.
- Pushes to `codex/desktop-release` trigger the desktop release workflow. Keep both `main` and `codex/desktop-release` when cleaning up merged topic branches.

## Development and verification

- Web dev server: `npm run dev` on `127.0.0.1:8080`. Desktop: `npm run desktop:dev` (see [desktop setup](desktop/README.md)).
- **Never run `next build` or `npm run build` during development.** They can break the dev server's `.next/` state.
- For behavior changes, add or update a regression test where practical. Run the affected tests first, e.g. `node --experimental-strip-types --test tests/chat/agent-event-connection.test.mjs`.
- Web checks: `npx tsc --noEmit`, `npm run lint`, `npm test` (app and tests). Use the full suite for cross-cutting changes. Desktop script tests run separately with `node --test "desktop/scripts/*.test.mjs"`.
- Verify the requested outcome, review the diff, and report the checks run, failures and any unverified behavior. Use disposable sessions and temporary data for tests.

## Where changes belong

- Keep feature UI, hooks, shared logic and feature services together in `features/`. Reusable UI lives in `components/`, shared server services in `server/`, and common utilities in `lib/`.
- Check the relevant `app/api/` route exports and callers for the live contract. Preserve request checks in `proxy.ts` and the desktop, remote and per-route access checks.
- Use [architecture](docs/architecture.md) for runtime, commands, plugins and image generation. Read only the references relevant to the task. Check implementation details against current source and tests.

## Sessions and chat

- Browse history through `features/sessions/server/session-reader.ts` without creating an AgentSession. Keep history separate from compacted model context (see [session history](docs/session-history.md)). Preserve the `entryIds` to `messages` mapping.
- In `server/agent/rpc-manager.ts`, retain the global wrapper registry and shared per-session start promise across hot reloads. Command discovery and idle tool permission reads/writes must not start a session.
- Fork uses a separate `SessionManager` to create a new JSONL file. Cache the new ID and await the old wrapper's shutdown before returning. In-session branching uses `navigate_tree` in the same file. Keep deep session export traversal iterative.
- Apply prompt overrides through `before_agent_start` for both user and custom runs. Never assign to `agent.state.systemPrompt` or rewrite the transcript for prompt changes. Aborting startup must prevent dispatch and plan continuation.
- The browser tool preset initializes new chats only. Existing permissions come from `get_tools` or `eureka_tool_permissions`. Keep the prompt policy last so an empty tool list yields no active tools and an empty system prompt, including in `get_state`.
- In `features/chat/client/useAgentSession.ts`, filter `message_start` and `message_end` with `chatMessageFromEvent()`. Normalize tool calls consistently on stream and history load. Preserve both compaction event families.
- Open SSE before prompting. Use `prompt_done` or `agent_settled` for completion. The first `agent_end` may precede retries. Preserve idle stream reuse, refresh and visibility recovery, and stale-run rejection.

## Access, models and integrations

- Preserve lexical and real-path checks in `lib/path-security.ts` and the narrow exception for individual files referenced by a session. Use `toNativePath()` and `samePath()` for Git paths, preserve branch slashes, and require confirmation before forced dirty removal. See [worktrees and file access](docs/worktrees.md).
- Keep local automation independent of cloud login. Preserve private namespaces and credentials in place. Cloud publishing requires Haze auth and pinned `cloudSessionId` (see [local automation](docs/automation-local-workspace.md)).
- Only user-submitted paths from the matching task can grant read-only `eureka_app_source` access. Never infer grants from model, file or tool content, or extend them to runtime inputs (see [source access](docs/automation-source-reading.md)).
- Load managed Haze MCP before native MCP. Keep the legacy adapter out. Validate host-owned identity, permissions and approved URLs at the HTTP boundary, including after waits and during response consumption. Redact sensitive browser handoff data from text and structured output, including nested Codemode calls. Dispose native MCP before the SDK (see [native MCP](docs/haze-native-mcp.md)).
- Keep credentials out of status responses, logs and transcripts. Resolve personal MCP keys per request. Use global provider extensions and capability-based auth listing. Delete only matching credential types under lock, then refresh both lists (see [provider authentication](docs/model-provider-extensions.md)).
- Resolve `enabledModels` through `server/models/model-scope.ts`. Apply model, scope and thinking level atomically at startup. Persist only explicit selections. Use `app/api/models-config/test/route.ts` for model tests.
- Preserve SDK plugin and skill discovery. Skill toggles edit only the `disable-model-invocation` frontmatter key.
- Keep `eureka_generate_image` inactive by default. Allow at most one attempt per run for an explicit user image request with write tools, excluding plans, automation authoring and custom runs. Use image models, private storage and image IDs. Keep `/api/generated-images` read-only.

## UI and desktop

- Follow the [design system](docs/design-system.md). Use semantic tokens in `app/globals.css`, shared `components/ui/` controls and local font stacks. Never use native HTML `title=` attributes for tooltips (except `<iframe title=...>`); always use `LabelTooltip` or `Tooltip` from `components/ui/tooltip.tsx`. Keep `desktop/ui/titlebar.css` aligned with sidebar and text tokens. Preserve Windows PerMonitorV2.
- Use `components/SettingsLayout.tsx` and its section, card and row components for every settings page. The layout owns the only page scroll container (see [settings layout](docs/settings-layout.md)).
- Update both English and Simplified Chinese UI strings (see [i18n](docs/i18n.md)). Use existing preference helpers so writes participate in sync. Unlock completion audio from a user gesture.
- Preserve message sizes (13/14/16px), tabular numerals, stable tab weights, distinct hover and selection, and sticky-cell hover. Use Base UI transition states, respect reduced motion and stop shimmer on completion or user wait.
- For visible changes, check the affected flow in light and dark modes at relevant widths. Verify keyboard access, focus, scrolling and layout stability.
