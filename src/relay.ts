// Relay: the queue lives in coditz, never in Codex. Workers in listen mode pull their own messages
// (dootz <w> wait) and coditz hides them from this feed. For a worker NOT listening, the relay puts ONE
// short wake-up line into its idle chat and leaves the messages in coditz until the worker reads them.
// Every wake goes through wake() below and the one rule in wake.ts.
// When coditz says queue "1", a planner decides every wake: then only slim.ts works and nothing here wakes by itself.
import { call, NotReachable, type Json } from "./coditz.ts";
import { chatOwner, chatState, deliverCodex, ready } from "./codex.ts";
import { getLeadKey, getRelayKey, isPaused, loadConfig } from "./config.ts";
import { createSlim } from "./slim.ts";
import { claimReminder, loadReminders, loadWakes, pruneReminders, saveReminders, saveWakes, whyNotWake } from "./wake.ts";

type Pending = { id: number; worker: string; tool: string; chat_id: string; cwd: string };
type BoardWorker = { name: string; chat_id?: string | null; thread?: Json | null };

const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function relay(opts: { once: boolean; dry: boolean; intervalSec: number }) {
  const cfg = loadConfig();
  const storedRelayKey = getRelayKey();
  if (typeof storedRelayKey !== "string" || !storedRelayKey) throw new Error("No relay token. Run: dootz relay-token <token>");
  const token: string = storedRelayKey;
  const wakes = loadWakes();
  const reminders = loadReminders();
  // The relay uses its own key for deliveries; board reads need the owner's key when configured.
  const boardToken = getLeadKey() ?? token;
  const board = () => call<{ workers: BoardWorker[] }>(cfg.url, boardToken, "GET", "/board");
  const slim = createSlim({ api: (method, path, body) => call(cfg.url, token, method, path, body), board, chatState, chatOwner, deliver: deliverCodex, serverReady: () => ready(), log });

  // The mode comes from coditz and may change while we run. Not reachable: keep the last one. Unknown at start: nobody is woken.
  let mode: string | null = null;
  let failureSince: number | null = null;
  let failureKind: "unreachable" | "unauthorized" | null = null;
  let lastError = "";
  /** true when coditz is away or refuses the token; any other error is not an outage. */
  function noteCoditzFailure(error: unknown) {
    const message = errorMessage(error);
    const unauthorized = /coditz 401\b/.test(message);
    if (!unauthorized && !(error instanceof NotReachable)) return false;
    if (failureSince === null) failureSince = Date.now();
    if (unauthorized) {
      if (failureKind !== "unauthorized") log("coditz rejected the relay token (401), retrying in 30s");
      failureKind = "unauthorized";
    } else {
      if (failureKind !== "unreachable") log("coditz not reachable, trying again");
      failureKind = "unreachable";
    }
    return true;
  }
  function recovered() {
    if (failureSince !== null) log(`reconnected after ${Math.max(0, Math.round((Date.now() - failureSince) / 1_000))} s`);
    failureSince = null; failureKind = null;
  }
  /** The same error again and again gives one line. */
  function logOnce(message: string) { if (message !== lastError) log(message); lastError = message; }
  async function readMode() {
    try {
      const next = (await call<{ queue?: string }>(cfg.url, token, "GET", "/health")).queue ?? "0";
      // /health needs no token: it proves that coditz is back, not that our token is good again
      if (failureKind === "unreachable") recovered();
      if (next !== mode) log(`queue mode ${next}: ${next === "1" ? "planners decide every wake" : "limited wakes by dootz"}`);
      mode = next;
      return true;
    } catch (error) {
      if (!noteCoditzFailure(error)) logOnce(`coditz error: ${errorMessage(error)}`);
      return false;
    }
  }
  await readMode();
  if (!opts.dry && mode !== null) {
    try { await slim.report(isPaused()); }
    catch (error) { logOnce(`chat state report failed: ${errorMessage(error)}`); }
  }

  /** The only door into a chat. Returns true when a wake was sent (or would be, in a dry run). */
  async function wake(kind: "message" | "continue", worker: string, chatId: string, cwd: string, newest: number, line: string): Promise<boolean> {
    if (opts.dry) { log(`wake ${worker} (dry, ${kind})`); return true; }
    const now = Date.now();
    const last = wakes.get(worker);
    if (whyNotWake({ kind, newest, chat: chatState(chatId, now), owner: chatOwner(chatId), last, now })) return false;
    // Remembered before sending: a failed wake also counts, so nothing is tried in a loop.
    wakes.set(worker, { at: now, newest: Math.max(newest, last?.newest ?? 0) });
    saveWakes(wakes);
    try { log(`wake -> ${worker} (${kind}): ${await deliverCodex(chatId, line, cwd)}`); }
    catch (err) { log(`wake ${worker} FAILED (${kind}): ${(err as Error).message}`); }
    return true;
  }

  log(`relay on ${cfg.url}${opts.dry ? " (dry run)" : ""}. Ctrl+C to stop; 'dootz pause' to hold.`);

  // A stopped worker gets one reminder per task. The task number is persisted so relay restarts cannot repeat it.
  const watchdog = setInterval(() => {
    void (async () => {
    if (!await readMode()) return;
    if (!opts.dry) await slim.report(isPaused());
    if (isPaused() || opts.dry) return;
    const b = await board();
    const activeTasks = new Set(b.workers.flatMap((w) => {
      const t = w.thread;
      return w.chat_id && t && ["claimed", "working"].includes(String(t.status)) ? [`${w.name}:${String(t.number)}`] : [];
    }));
    pruneReminders(reminders, activeTasks);
    saveReminders(reminders);
    for (const w of b.workers) {
      const t = w.thread;
      if (!w.chat_id || !t || !["claimed", "working"].includes(String(t.status))) continue;
      const now = Date.now(), task = `${w.name}:${String(t.number)}`;
      const state = chatState(w.chat_id, now);
      if (!claimReminder(task, String(t.status), state, chatOwner(w.chat_id), reminders, now, wakes.get(w.name))) continue;
      // Record before delivery so even a relay restart or uncertain delivery cannot send a second reminder.
      saveReminders(reminders);
      // Also counts as a wake: a message arriving now must not put a second line behind it.
      wakes.set(w.name, { at: now, newest: wakes.get(w.name)?.newest ?? 0 });
      saveWakes(wakes);
      try { log(`reminder -> ${w.name} (${String(t.number)}): ${await deliverCodex(w.chat_id, `[dootz] ${String(t.number)} is still open. Finish it and report, or ask your question in coditz.`, process.cwd())}`); }
      catch (error) { log(`reminder ${w.name} (${String(t.number)}) failed (${errorMessage(error)})`); }
    }
    })().catch((error) => { if (!noteCoditzFailure(error)) logOnce(`watchdog error: ${errorMessage(error)}`); });
  }, 30_000);

  try {
    for (;;) {
      try {
        if (isPaused()) {
          if (opts.once) { log("paused"); return; }
          await sleep(2_000); continue;
        }
        const wait = opts.once ? 0 : 25;
        if (mode === null || failureSince !== null) {
          if (!await readMode()) {
            if (opts.once) return;
            await sleep(failureKind === "unauthorized" ? 30_000 : 3_000); continue;
          }
        }
        if (mode === "1") {
          if (opts.dry) { log("queue mode 1: nothing to do in a dry run"); if (opts.once) return; await sleep(5_000); continue; }
          const didWork = await slim.round(wait);
          recovered(); lastError = "";
          if (opts.once) return;
          if (didWork) await sleep(5_000);
          continue;
        }
        const pending = await call<Pending[]>(cfg.url, token, "GET", `/deliveries/pending?wait=${wait}`);
        recovered();
        const byWorker = new Map<string, Pending[]>();
        for (const d of pending) byWorker.set(d.worker, [...(byWorker.get(d.worker) ?? []), d]);
        const sent = await Promise.all([...byWorker].map(async ([worker, list]) => {
          const d = list[0]!;
          if (d.tool !== "codex") return false;
          return wake("message", worker, d.chat_id, d.cwd, Math.max(...list.map((x) => x.id)), `[dootz] ${list.length} message(s) for you in coditz. Run: dootz ${worker} wait --max 5 , act on them (do the work, commit, report in the Changes/Commit/Checks/Assumptions/Open format), then END your turn to release the chat.`)
            .catch((err: Error) => { log(`wake ${worker} FAILED: ${err.message}`); return false; });
        }));
        if (opts.once) return;
        if (!sent.some(Boolean)) await sleep(pending.length ? 3_000 : 0);
      } catch (error) {
        const message = errorMessage(error);
        if (!noteCoditzFailure(error)) logOnce(`relay error: ${message}`);
        if (opts.once) return;
        await sleep(failureKind === "unauthorized" ? 30_000 : 3_000);
      }
    }
  } finally { clearInterval(watchdog); }
}
