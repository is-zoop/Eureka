# Session history and compaction

Chat history and model context are separate projections of the same JSONL
branch. The SDK's compaction-aware context remains the only context used by
the agent and context-usage inspector. Browsing old messages never restores
them to the agent or rewrites the session file.

## Session files and branches

Pi normally stores one JSONL file per persisted session under
`~/.pi/agent/sessions/<encoded-cwd>/`. Use SDK discovery and SessionManager
to locate files. A custom agent directory can change the base path.

The following abbreviated example omits optional fields and most entry types.

```jsonl
{"type":"session","version":3,"id":"a54d6f48-11a3-4cc6-a7be-5c7caafced97","timestamp":"2026-11-01T10:00:00Z","cwd":"/work/demo"}
{"type":"message","id":"00000001","parentId":null,"timestamp":"2026-11-01T10:00:01Z","message":{"role":"user","content":"Summarize the changes."}}
{"type":"message","id":"00000002","parentId":"00000001","timestamp":"2026-11-01T10:00:03Z","message":{"role":"assistant","content":[{"type":"text","text":"Updated the settings page."}]}}
```

`parentId` connects entries within a file. Model changes, tool results,
compactions, custom records and `session_info` can also occur along the path.
Compaction records include a summary and `firstKeptEntryId`. Use the SDK
projection when pairing displayed `messages[i]` with `entryIds[i]`. Filter
invisible entries from both arrays together to keep navigation targets aligned.

- **Fork** in `server/agent/rpc-manager.ts` requires an idle, persisted session.
  Before the first entry it creates an empty linked session. Otherwise it opens
  a separate SessionManager and calls `createBranchedSession(entry.parentId)`
  to copy the path preceding the selected entry. Cache the new ID and path,
  invalidate the list and await `this.shutdown()` before returning. Avoid
  in-place SDK forks that could leave an old registry key pointing at a new ID.
- **Continue** uses `navigate_tree` within the same file. Sibling branches can
  share a parent. Both navigation and fork reject a running task or shell.
- **Delete** can reparent child files. The header's `parentSession` links files
  for sidebar grouping. The delete route rewrites matching child headers while
  preserving the remaining entries. Browsing never requires rewriting files.
- **Export** via `GET /api/sessions/[id]/export` patches recursive helpers in
  the SDK HTML output. Keep traversal iterative for deep linear sessions.

## Reading history

- `GET /api/sessions/[id]?includeHistory=1` adds the newest history page to the
  existing response. Its context and history share the captured entries/leaf.
- `GET /api/sessions/[id]/context?leafId=…&includeHistory=1` selects a branch and
  returns its context and history together.
- `GET /api/sessions/[id]/history?leafId=…&before=…` reads an earlier page of ten
  complete user turns. A cursor outside the selected branch returns 409.

History items carry entry IDs, original UI messages, and a read-only flag for
records preceding the latest compaction on that branch. The small ancestry
index and covered entry ranges let the client retain loaded pages, reject
sibling-branch data, and fill gaps after a reconnect. Pagination bounds message
transmission/rendering; the SDK still parses the session file when opening a
dormant session. Existing live managers are reused without starting an agent.

## Presentation and reconciliation

`useSessionHistory` owns persisted display pages separately from the runtime
message list. Optimistic/SSE messages form a temporary tail until a shared
snapshot replaces them. Session/branch generations and request ordering reject
late snapshots; snapshots racing new messages retry rather than overwriting
the live tail. Keys use entry IDs or temporary object IDs, never message text.

Compaction entries remain at their recorded positions, split display segments
of the same logical user turn, and render as collapsed separators. Markdown
and file details mount on expansion inside a 320px scrolling panel. Archived
messages retain viewing/copying but do not expose edit/fork actions. Loading
older records restores the viewport before paint; context usage and model
selection continue to derive from the runtime context.

## Live events and recovery

`features/chat/client/useAgentSession.ts` owns live chat updates. Open SSE
before dispatching a prompt. On refresh, read `GET /api/agent/[id]` and
reconnect if streaming. Restore thinking and compaction state from the snapshot.

| Event or condition | Expected behavior |
| --- | --- |
| `message_start` and `message_end` | Pass both through `chatMessageFromEvent()`. An invisible system checkpoint between the optimistic user bubble and its echo can duplicate that bubble. |
| Assistant tool calls | Use `features/chat/shared/normalize.ts` in both the hook and session reader. Map SDK `id/name/arguments` to UI `toolCallId/toolName/input`. |
| `compaction_start` / `compaction_end` | Also accept the older `auto_compaction_*` names. Keep manual compaction disabled until the blocking POST completes. |
| `agent_end` | Retries, compaction or queued extension messages may follow. Keep listening. |
| `prompt_done` | Complete and notify for the prompt stage. Preserve any newer active stage. Keep idle SSE reusable for 30 seconds. |
| `agent_start` and `agent_settled` | A new run cancels the close timer. Settlement handles extension runs without `prompt_done` and schedules idle closure. |
| Lost events | Reconcile periodically during a run and on visibility or network recovery. Reject stale responses and callbacks using session, run and activity identity. |

The sidebar separately polls `GET /api/agent/running` every 2.5 seconds while
visible, with the session list as its initial fallback. Keep these activity
indicators separate from the chat event stream.

## Checks

Run the history reader/merge tests, session route tests, context-usage tests,
message/turn rendering tests and hook regressions. In the browser, inspect a
multi-compaction session, load earlier pages, check archived controls, toggle
the separator by pointer and keyboard, and confirm its panel stays bounded.
Do not send prompts or trigger compaction in an existing user session merely
to test historical rendering. For runtime changes, also verify two consecutive
forks from the original, a refresh during streaming, and a late response from
an earlier run. See [request flow](architecture.md).

If a standalone history test fails to resolve `@/` imports in `jiti`, mirror
the `tsconfig.json` alias for that test process. From the repository root in
PowerShell, run the following with the previous environment restored on exit.

```powershell
$previousAlias = $env:JITI_ALIAS
try {
  $env:JITI_ALIAS = @{ '@' = (Get-Location).Path.Replace('\', '/') } | ConvertTo-Json -Compress
  node --experimental-strip-types --test tests/sessions/session-history.test.mjs
} finally {
  $env:JITI_ALIAS = $previousAlias
}
```
