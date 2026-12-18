# Worktrees in Eureka

Eureka can show all Git worktrees for one project in the sidebar. Use this when you want to keep separate checkouts for different branches, while keeping the project's sessions grouped together.

## When the Worktree Control Appears

The worktree switcher appears below the project picker when the selected directory is a Git repository root.

It is hidden when:

- The selected directory is not a Git repository.
- The selected directory is inside a repository, but not the repository root.
- Git cannot read the repository's worktree list.

If you are inside a repo subdirectory, open the repository root from the project picker to manage worktrees.

## Switching Worktrees

Use the worktree switcher to choose which checkout Eureka should use for new work in that project.

Switching worktrees affects:

- New sessions started from the sidebar.
- The file Explorer.
- File mentions inserted from the Explorer.

Existing sessions stay grouped under the same project. Opening an existing session moves the effective working directory back to that session's checkout.

## Creating a Worktree

Choose `New worktree...` from the worktree menu and enter a branch name.

Eureka creates the checkout at:

```text
<repo>-worktrees/<sanitized-branch>
```

For example, if the main checkout is:

```text
/Users/alex/Documents/Workspace/pi-web
```

and you create branch `codex/worktree-help`, the worktree is created under:

```text
/Users/alex/Documents/Workspace/pi-web-worktrees/codex-worktree-help
```

If the branch already exists, Eureka adds a worktree for that branch. If it does not exist, Eureka creates the branch from the current `HEAD`.

## Removing a Worktree

Use the remove button next to a non-main worktree to remove that checkout.

Removing a worktree does not delete:

- The Git branch.
- Eureka session history.
- The main checkout.

If the worktree has uncommitted or untracked files, Git refuses the removal. Eureka then offers a force remove action. Force removal discards the uncommitted files in that checkout, so use it only when you no longer need those changes.

## Sessions and Worktrees

Eureka groups sessions by project root, so sessions from the main checkout and linked worktrees appear together.

Each session still remembers the working directory it was created with. That means:

- A session started in a worktree continues to use that worktree path.
- A session started in the main checkout continues to use the main checkout.
- If a worktree has been removed, old sessions from it stay visible under the project so you can still find the history.

## Path identity and file access

`features/sessions/server/worktree.ts` resolves linked checkouts to the main
`projectRoot` for session grouping. It can infer the root of a removed checkout
from the worktree directory convention. Git can print forward slashes even on
Windows. Convert Git paths with `toNativePath()` and compare using `samePath()`
from `lib/paths.ts`. Preserve slashes in branch names. Only sanitize the
directory component when creating the checkout.

`GET /api/worktrees` returns a server-resolved `currentWorktreePath` for
sidebar highlighting and removal fallback. A dirty removal returns HTTP 409
with `dirty: true`. Only retry with `force` after confirmation.

`features/files/server/file-access.ts` collects session working directories,
project roots, the default `~/Eureka` workspace, legacy `~/pi-cwd-YYYYMMDD`
directories and explicit `allowFileRoot()` registrations. Directory validation,
default workspace creation and Git-verified worktree discovery register roots.
`POST /api/default-cwd` creates or reuses `~/Eureka`.

Keep the following checks together when changing file or worktree routes.

- `isPathWithinRoots()` in `lib/path-security.ts` resolves lexical paths with
  platform-specific case and separator rules. Slash normalization for Set keys
  alone cannot establish containment.
- `isExistingPathWithinRoots()` resolves real targets and roots to account for
  symlinks and junctions. The worktree route checks both forms of the cwd.
  For a missing watched file, the file route checks its existing parent.
- The file viewer also considers registered plugin roots and can check a
  specific session-referenced file for non-list operations. Do not turn this
  exception into directory browsing or a worktree grant.

## Troubleshooting

**I do not see the worktree switcher.**
Select a Git repository root. Non-Git directories and repo subdirectories show a small hint instead of the switcher.

**A branch cannot be added as a worktree.**
Git allows a branch to be checked out in only one worktree at a time. Switch to the existing worktree for that branch, or remove it first.

**A removed worktree still shows up in Git.**
Git can keep prunable worktree records after a checkout disappears. Eureka filters those out of the switcher.

**The Explorer shows a different branch than the open chat.**
The Explorer follows the selected worktree. The chat follows the opened session. Click the session again to move the sidebar back to that session's checkout.
