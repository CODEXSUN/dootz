# dootz

## Task dependencies and handovers

Use `dootz lead after T367 T366` to make T367 wait for T366, or `dootz lead after T367 --remove T366` to remove that link. Multiple `after` and `--remove` operations preserve other links. To change an active task before it has a report, add `--park`; the task returns to open and keeps its branch.

When posting a task brief that says to wait for a predecessor, link that task with `--after T366`. Use `--no-wait` when the wording is informational and should not block the task. If an assigned worker cannot read a referenced Idea, the command prints a warning to put the needed text into the task.

After linked predecessors close, `dootz <worker> next` includes each readable predecessor's title, commit, and up to 600 characters of its report once for that offer.

The messenger between **coditz** and AI workers. The name comes from Tamil *thoothu* (messenger) plus the z of coditz.
It binds each worker to its own Codex chat, relays coditz messages into that chat, and gives workers a small CLI. It supports Codex now; other tools get adapters later.

## Install (once, on the owner PC)

```powershell
cd D:\workspace\devkits\dootz
npm link                        # makes the `dootz` command global
dootz setup http://127.0.0.1:5500
dootz relay-token <token>       # zley/sundar: POST /workers/dootz/tokens
```

## Bind a worker (once per Codex chat)

1. A lead creates a join code: `POST /workers/co1/join-code`. coditz returns a line.
2. Paste that line into a **new Codex chat**: `You are co1. Run: dootz join co1 K7P2QX`
3. The agent runs it. dootz finds the chat containing the code in `~/.codex/sessions`, reads the chat id, and binds it in coditz. The token is saved in `~/.dootz/config.json`.

Codes are single-use and last 30 minutes. A new join ends the old session and revokes its token.

## Local key files

Worker keys live in `~/.dootz/keys/<worker>.key`; the lead and relay keys are `_lead.key` and `_relay.key`. Run `dootz keys move` once to move keys from an older `config.json`; until then, dootz keeps using that file and prints one reminder. `config.json` keeps the server address and settings. The relay uses `_relay.key` for delivery requests and `_lead.key` for the protected board request, falling back to its own key when no lead key exists. New key files are restricted to the current Windows user, SYSTEM, and Administrators. **All workers run under one Windows user, so this stops mix-ups, not a program that wants to read the other files.**

## Relay (keep it running on the owner PC)

```powershell
dootz relay              # every 5 s: pending deliveries -> bound Codex chat
dootz relay --once       # one pass
dootz pause / resume     # hold or restart all delivery
dootz status
```

How a delivery works:
1. The Codex window must be open. A closed chat is opened there first (`codex://threads/<chat>`); with Codex closed the wake waits. dootz never runs a chat itself, so no chat gets locked.
2. Run `codex queue --thread <chat> --message …`. The window runs it.
3. Mark the delivery `delivered`.
4. Mark it `confirmed` once the `[dootz d<id>]` marker shows up in the chat's session file.

coditz queues a delivery when:
- a thread is assigned to the worker
- the worker asks a question (it goes to the supervisors)
- someone answers (it goes back to the worker)
- a thread is closed, reworked, cancelled or unassigned
- a lead or a junior planner sends a nudge (`POST /deliveries`)

Codex frees a chat about 2 s after a turn ends; it cannot be freed during a turn (measured 24 Dec, T108).

## Worker commands (inside the worker's own chat)

```
dootz co1 next                      my thread, the prompt, recent messages
dootz co1 claim T5
dootz co1 ack T5 "starting"
dootz co1 progress T5 "half done"
dootz co1 ask T5 "which port?"
dootz co1 report T5 --file report.md
dootz co9 answer T5 "5500"          supervisor
```

## Planner queue commands

Planner commands call coditz directly. Coditz keeps wake policy, access checks, and queue rules.

```powershell
dootz zley wake co1 [note]
dootz zley resend T5                 # or resend d42 for a delivery
dootz zley stop co1
dootz zley hold co1                  # or hold T5
dootz zley unhold co1                # or unhold T5
dootz zley needs
dootz zley summary
dootz zley queue [--worker co1] [--json]
dootz zley place T5 --before T8      # --end, --worker co1, or --release
dootz zley post --project p --title t --worker co1 --file prompt.md --after T2,T3 --priority 2 --hold
```

## Live page signals

```powershell
dootz zley ready packages/ui abc1234 "Ready for review" --project coditz
dootz zley decide "Which option should we use?" --project coditz
dootz zley decide "Ship this?" --recap "Checks passed" --options "Yes, merge|Later" --lane api --project coditz
dootz zley decide "Put this into the main code?" --category technical --project coditz
dootz zley answer-for S12 "Yes" --reason "The approved design already uses this package."
dootz zley signals
dootz zley signals --all
dootz zley merged S12 "Merged"
dootz zley rejected S12 "Needs another check"
dootz zley withdraw S12
```

`ready` checks the commit in the named repository below `C:\workspace` and sends its full hash. Use `.` for the workspace repository. Decisions wait for sundar to answer on the Coditz page. No answer means no. An answer wakes the planner through a nudge, which watch prints with the signal number and answer. Only the author can withdraw a signal.

Decisions may include a recap of up to 600 characters and 1 to 3 distinct options of up to 40 characters each. Separate options with `|` inside quotes. Add a project if the lane name is ambiguous. The card appears in that lane and sundar may also answer with free text.

Write one short question in simple English. Use `--lane general --project p` for General talk. Questions over 140 characters produce a warning and are still sent. Only zley can answer another person's technical, order, fix or test decision for sundar. A reason of 10 to 300 characters is required. Ideas require the author's idea-scope category. Sundar can undo delegated answers for 24 hours.

## Project state cards

```powershell
dootz zley card coditz
dootz zley card coditz --lane api
dootz zley card coditz "Goal: Ship the API`nDone today: Tests pass`nNow: Review`nNext: Merge`nBlockers: None"
```

Without a lane, the command reads or saves the General card. A card has five lines named Goal, Done today, Now, Next and Blockers. Missing lines produce a warning. Cards can contain up to 8000 characters. If another person saves first, reload the card before trying again.

## Planner watch

On Codex, run `wait` or `watch` in the active turn only. Never run either in the background and end the turn. After a wake, run `dootz <planner> next` to read the work.

```powershell
dootz zley watch --collect 300 --max-hours 8
```

Watch waits up to eight hours by default. A report, question, queue block, relay alert, direct message from Sundar or a senior, or a stuck task created by this planner starts a batch. It collects for up to 300 seconds. A question limits collection to 60 seconds. Ack, progress, note, and mention do not start a batch. Unknown delivery kinds do.

Watch prints one summary line per item, then full report and question text up to 4,000 characters each. For a longer item, run `dootz zley thread T12` to read the rest. Delivery IDs are confirmed only after the batch is printed, so a stopped watch can be restarted without losing a batch. Stuck task notices are remembered in `~/.dootz/planner-watch.json`. Exit code 0 means the planner needs attention. Exit code 2 means the wait ended without work.

Watch peeks at the caller's inbox and leaves quiet messages unread. Access errors end the command with exit code 1. Connection failures and server errors are retried. To run the real Coditz regression test from this folder, set `DOOTZ_CODETZ_E2E=1` and run `node --test test/planner-coditz.test.ts`. The test requires the sibling Coditz checkout and a MySQL account that can create and remove its own temporary `_dev` database.

In queue mode 0 the relay applies the same planner message rules and sends one wake per collected batch. The wake runs `watch --collect 0` to print the pending work immediately. Queue mode 1 keeps its explicit wake rules; worker wakes are unchanged.

Chat asks end watch collection immediately and print the full ask. Read and answer them with these commands.

```powershell
dootz zley asks
dootz zley ask A12
dootz zley reply A12 --last 42 "Answer"
dootz zley reply A12 --last 42 --file answer.md
dootz zley cannot A12 "Need more information"
dootz zley say-chat project --lane "Lane name" "Reply"
```

Use the message ID printed by `ask` for `--last`. If a newer question arrived, the answer is saved and the ask returns to waiting. `ask T12` continues to ask a task question. Chat text is printed as framed data.

For an improve ask, read the idea and save its body to a new file, then edit the file and propose using the printed text version.

```powershell
dootz zley ask A12 --save idea.md
dootz zley propose A12 --version 2 --note "Clarified onboarding" --file idea.md --title "New title"
```

`--save` never overwrites an existing file. `--title` and `--summary` are optional. A proposal changes nothing until the owner accepts it. If the idea changed, read it again before proposing.

## Write an idea

Planner and owner tokens can read and write ideas from the CLI. The owner makes review decisions in the browser; the CLI can request review but has no go or reject command.

```powershell
dootz zley idea list --mine --status plan
dootz zley idea new "Improve onboarding" --file idea.md --summary "Short overview" --category product --tags onboarding,ux
dootz zley idea show 42 --comments --out idea.md
dootz zley idea edit 42 --file idea.md --title "Improve onboarding flow" --tags onboarding,ux
dootz zley idea review 42
dootz zley idea comment 42 "I can help prototype this."
dootz zley idea comment 42 "Here is a detail." --reply 7
```

`show --out` refuses to replace an existing file unless you pass `--force`. It records the idea version in `~/.dootz/idea-versions.json`; `edit` stops if that version changed after you opened it. Each worker has their own record there. Idea text is read as UTF-8, including a BOM, and line endings are normalized to LF.

## Env

- `CODITZ_URL`: overrides the coditz URL
- `DOOTZ_HOME`: overrides the config folder
- `CODEX_HOME`: points to the Codex sessions folder
- `CODEX_EXE`: path to the Codex CLI

## Test

```powershell
pnpm typecheck
# with a coditz API on a throwaway DB (DEV_ACTOR=1):
$env:DOOTZ_E2E_URL="http://127.0.0.1:5599"; node --test test/
```
