# Changelog: dootz

## Version State

Current version: 2.0.11

Release tag: v-2.0.11

Changelog label: v 2.0.11

Reference: #2.0.11

## v-2.0.11

### [v 2.0.11] 2026-12-30 10:05 pm - Use the Windows coditz task

#### Database Changes

- Database update: No.

#### App Codebase Changes

- Bumped all repository packages to 2.0.11.
- The desktop window uses the fixed Windows Coditz task when it and D:/cx-app/coditz/current.txt exist, waits for health, and leaves the task running when the window closes.
- Coditz restart commands end and restart that task after both ports are free. The existing child-process mode remains the fallback.
- Recheck task mode after restart so health monitoring follows a classic-to-task transition.
- Keep the source Coditz path in desktop settings and name the live D: Coditz path separately for task detection.
- Resolve the live-path setting from the installed Dootz module, independently of the Coditz source directory passed by the desktop window.

## v-2.0.10

### [v 2.0.10] 2026-12-30 10:46 am - Start coditz after a Windows restart

#### Database Changes

- Database update: No.

#### App Codebase Changes

- The window reads CODITZ_PUBLIC_ORIGIN from the coditz .env when Windows does not have it. Before, it started a second web server on port 5000 and stopped both.

## v-2.0.9

### [v 2.0.9] 2026-12-29 1:08 pm - Add numbered Knowledge commands

#### Database Changes

- Database update: No.

#### App Codebase Changes

- Bumped all repository packages to 2.0.9.
- Add the Knowledge reference command using permanent K numbers and existing caller permissions (T599).
- Preserve the accepted final-commit report checker from 2.0.8. No relay or window restart is required.

## v-2.0.8

### [v 2.0.8] 2026-12-29 11:41 am - Check final reported commits after conflict resolution

#### Database Changes

- Database update: No.

#### App Codebase Changes

- Bumped all repository packages to 2.0.8.
- Check the final reported commit in each history, so an older resolved conflict cannot block a clean report (T618).
- Keep real code conflicts blocked and metadata-only conflicts visible as warnings.
- Cover resolved tools/test.ts history and preserve the existing report, branch and test-registration checks.

## v-2.0.7

### [v 2.0.7] 2026-12-29 6:16 am - Show recent faults and numbered proof points on next

#### Database Changes

- Database update: No.

#### App Codebase Changes

- T583 shows up to three project warnings and the task proof checklist from Coditz.

## v-2.0.6

### [v 2.0.6] 2026-12-29 5:52 am - Read current Codex thread usage after rollout rotation

#### Database Changes

- Database update: No.

#### App Codebase Changes

- T570 reads the current thread counter from local Codex state_5.sqlite metadata in read-only mode. This is a version-specific local format. When no index exists, use the bounded usage event fallback.
- Missing, older than five minutes, unchanged, reset or different-source readings stay unknown. Start a fresh task after upgrade. No historical backfill.

## v-2.0.5

### [v 2.0.5] 2026-12-29 5:26 am - Report automatic task token counts to Coditz

#### Database Changes

- Database update: No.

#### App Codebase Changes

- Measure Codex usage from claim or acknowledgement to report. Send only a run digest and positive token delta. Missing counters stay unknown (#114).

## v-2.0.4

### [v 2.0.4] 2026-12-28 2:12 pm - Manage protected Coditz in Desktop

#### Database Changes

- Database update: No.

#### App Codebase Changes

- T527 lets Desktop supervise the protected Coditz web and CLI listeners through one child process and check both ports on startup and restart.

## v-2.0.3

### [v 2.0.3] 2026-12-28 8:36 am - IMerge-aware reports and shared task results

#### Database Changes

- Database update: No.

#### App Codebase Changes

- Bumped Dootz to 2.0.3 and Coditz to 2.0.6.
- Dootz checks report commits with read-only `git merge-tree`; code conflicts stop reports, while package metadata and lock-only conflicts warn.
- Coditz shares the current-round IMerge result on task, board and Live views, and blocks ready signals when the result does not join.
- Added real Git checks for clean, code-only, changelog-only, mixed and disallowed lock-named code conflicts.

## v-2.0.2

### [v 2.0.2] 2026-12-28 6:11 am - Read project cards and table fields

#### Database Changes

- Database update: No.

#### App Codebase Changes

- Bumped Dootz to 2.0.2.
- Aligned the desktop package, Tauri, Cargo package and own Cargo lock version to the same release.
- Added read-only project card, table list, table field, module and API commands with Coditz project access checks.
- New task starts tell workers to read the project card before asking project questions.

## v-2.0.1

### [v 2.0.1] 2026-12-27 10:38 pm - Project notes and queued planner messages

#### Database Changes

- Database update: No. Coditz wake mode persistence belongs to its separately reviewed task.

#### App Codebase Changes

- Numbering starts again; before: released CLI 1.4.0 and desktop package 0.1.0. Earlier draft 1.5.0 notes remain below.
- T451 adds permission-aware project Notes list, show, create and version-guarded edit commands with UTF-8 file input.
- T462 accepts now-mode wake queuing while a planner is active; stop mode is refused while active work is running because interruption safety is unverified. Queuing is for a later turn, not immediate steering.
- Commands show one short notice for an unread request from Sundar without marking it read. Joined tests account for the read-only inbox peek.
- CLI, desktop JSON/native manifests and the native package lock entry agree at 2.0.1. No relay/window restart or desktop installer delivery is included.

## 1.5.0 (27 Dec 2026)

- Add `note-page list|show|new|edit` for project Notes. Workers can list and show; planners can create and edit with UTF-8 Markdown files and note-version conflict protection.

## 1.4.0 (27 Dec 2026)

- `post` checks the brief for explicit wait instructions and supports `--no-wait`; inaccessible Idea references produce a task-text warning.
- `lead after T367 T366` adds a dependency; `lead after T367 --remove T366` removes one. Add `--park` to return an active unreported task to open. `next` shows readable predecessor reports and commits once per offer.

## 1.3.0 (26 Dec 2026)

- A report also sends the final commit of each repository as data, so IMerge can check every task in review. Older Coditz versions ignore it.

## 1.2.1 (26 Dec 2026)

- The desktop window names the shared UI package by its folder instead of the old fixed version 1.0.7. The look does not change.

## 1.2.0 (26 Dec 2026)

- Reports run a read-only preflight for the task branch, named commits, test registration and requested screenshots. Use `--no-code` for a review without code, `--worktree` when running from outside the task checkout, and `--because "reason"` to record an exception.
- Planner watch displays current server reminders and skips reminders already resolved.

## 1.1.2 (26 Dec 2026)
- `say` also wakes the receiver. Before, a message only lay in the inbox until somebody else woke him. `--quiet` sends without a wake. If the wake is refused, the answer says so.

## 1.1.1 (26 Dec 2026)
- `dootz <worker> next` also shows the messages written to the worker, with their time. Before, a woken worker saw only tasks and said "Nothing is ready" while a message waited. Messages older than 12 hours are only counted and kept in ~/.dootz/inbox/<name>-last.md.
- `say` reminds that a message is not a task: work for a worker needs `post`.

## 1.1.0 (26 Dec 2026)

Desktop window (Windows)
- A small dootz window shows if everything runs, the planners, the workers and the last wakes. It starts and stops the relay and coditz, and stays in the tray.
- It shows how many cards wait for sundar (numbers only) and opens Live.
- A bell wakes one person. "Wake all" wakes everybody who is offline and has no task; each person is checked again before the wake, once, without a retry.
- New Dootz word mark and violet D icon, for light and dark.
- It restarts only the coditz services that it started itself.
- `pnpm desktop:install` builds the EXE and updates the two Windows shortcuts.

Relay and wakes
- Only the Codex window runs chats. A closed chat is opened there before a wake; with Codex closed the wake waits. dootz starts no app-server any more. Before, a wake after a restart locked the chat ("open in another app").
- A turn that was cut off (running, but nobody holds the chat) counts as idle, so it can be woken again.
- After a coditz restart the relay connects again; a refused key is not called "reconnected", and writes are never sent twice.
- Planners are told to keep the wait inside an active Codex turn. A message from a junior planner wakes the planner.

Commands
- `dootz <planner> next` also shows the waiting messages, and keeps the full text in ~/.dootz/inbox/<name>-last.md. Before, a woken planner saw "Nothing is ready" and slept again.
- `dootz <me> idea list|show|new|edit|review|comment`: write ideas from Markdown files. Never overwrites a change of somebody else.
- `ready`, `signals`, `decide` with choices, `answer-for`, `state` (state card), `ask` and `reply` for the coditz chat, and queue commands for planners.
- One key file for each name in ~/.dootz/keys, so one AI never uses the key of another by mistake.

## 1.0.5 (25 Dec 2026)
- Planner `post` accepts `--ask A#` to create a task linked to a chat question.

## 1.0.4 (25 Dec 2026)
- Add `idea link` / `idea unlink` and `lead post --idea` commands for the Ideas board.
- Add `todos` and `todo` commands to list, create, assign, prioritize, and update Coditz todos.
- Resolve worker and lane names before sending writes; preserve version checks on updates.

## 1.0.3 (23 Dec 2026)
- Added planner commands for wakes, queue placement, summaries, and task posting options.
- Added fake-Coditz tests for command routes, request bodies, output, and API errors.

## 1.0.2 (23 Dec 2026)
- One rule for every wake (`src/wake.ts`): messages and "continue" nudges share it. No second line while the last one still waits in the chat; the same messages wake again after 15 minutes at the earliest. Remembered over a restart.
- A chat open in the Codex window gets one queued line and is never resumed. A chat nobody owns is started and released. Owner unknown: not touched.
- The app-server is started only when a chat needs it, and before anything is queued.
- A start that fails does not queue the same line again.
- Quiet time comes from the last line in the session file. The file date is wrong on Windows while the window has the chat open.
- Never wakes a running chat. Removed: jam check, `--push`.

## 1.0.1 (22 Dec 2026)
- #1 dootz messenger: join (auto-bind Codex chat by code), relay, worker commands
- #2 Queue lives in coditz; wake instead of filling the Codex queue; lead scripts
- #3 wait defaults to 300s
- #4 lead gate (rebase, checks, squash merge or rework) and post --warm
- #5 gate refuses branches without code changes
- #6 Watchdog for stopped chats; report format enforced; release model
- #7 Wake like old zuno: queue without --resume, short-socket resume releases the writer
- #8 core-app repo mapping; #9 no wake while a chat is running; #10 e2e updated
