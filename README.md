# dootz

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

## Relay (keep it running on the owner PC)

```powershell
dootz relay              # every 5 s: pending deliveries -> bound Codex chat
dootz relay --once       # one pass
dootz pause / resume     # hold or restart all delivery
dootz status
```

How a delivery works:
1. Start the local `codex app-server` (ws://127.0.0.1:4599) if it isn't running.
2. Run `codex queue --thread <chat> --message … --resume --remote …`.
3. Mark the delivery `delivered`.
4. Mark it `confirmed` once the `[dootz d<id>]` marker shows up in the chat's session file.

coditz queues a delivery when:
- a thread is assigned to the worker
- the worker asks a question (it goes to the supervisors)
- someone answers (it goes back to the worker)
- a thread is closed, reworked, cancelled or unassigned
- a lead sends a nudge (`POST /deliveries`)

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

Planners can request a wake, resend one task or delivery, stop a pending wake, and hold work:

```powershell
dootz zley wake co1 [note]
dootz zley resend T5
dootz zley resend d42
dootz zley stop co1
dootz zley hold co1                 # or hold T5
dootz zley unhold co1               # or unhold T5
dootz zley needs
dootz zley summary
dootz zley queue [--worker co1]
dootz zley place T5 --before T8     # --end, --worker co1, or --release
dootz zley post --project p --title t --worker co1 --file prompt.md --after T2,T3 --priority 2 --hold
```

The planner commands call coditz directly. Wake policy, team access, and queue rules stay on the coditz API.

## Env

- `CODITZ_URL`: overrides the coditz URL
- `DOOTZ_HOME`: overrides the config folder
- `CODEX_HOME`: points to the Codex sessions folder
- `CODEX_EXE`: path to the Codex CLI
- `CODEX_REMOTE`: app-server URL (default `ws://127.0.0.1:4599`)

## Test

```powershell
pnpm typecheck
# with a coditz API on a throwaway DB (DEV_ACTOR=1):
$env:DOOTZ_E2E_URL="http://127.0.0.1:5599"; node --test test/
```
