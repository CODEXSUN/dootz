import { noteWake } from "./desktop-history.ts";
// Relay: the queue lives in coditz, never in Codex. Workers in listen mode pull their own messages
// (dootz <w> wait) and coditz hides them from this feed. For a worker NOT listening, the relay puts ONE
// short wake-up line into its idle chat and leaves the messages in coditz until the worker reads them.
// Every wake goes through wake() below and the one rule in wake.ts.
// When coditz says queue "1", a planner decides every wake: then only slim.ts works and nothing here wakes by itself.
import { call, NotReachable, type Json } from "./coditz.ts";
import { chatOwner, chatState, deliverCodex, DesktopUnavailable } from "./codex.ts";
import { getLeadKey, getRelayKey, isPaused, loadConfig } from "./config.ts";
import { createSlim } from "./slim.ts";
import { plannerNeedsMessage, type PendingDelivery } from "./watch.ts";
import { claimReminder, loadReminders, loadWakes, pruneReminders, saveReminders, saveWakes, whyNotWake } from "./wake.ts";

type Pending = PendingDelivery & { tool: string; chat_id: string; cwd: string };
type BoardWorker = { name: string; role?: string; chat_id?: string | null; thread?: Json | null };
type PlannerBatch = { items: Map<number, Pending>; since: number; questionAt: number | null };
export function plannerBatchDueAt(batch: Pick<PlannerBatch, "since" | "questionAt">, collectSec: number) {
  return Math.min(batch.since + Math.max(0, collectSec) * 1_000, batch.questionAt === null ? Number.POSITIVE_INFINITY : batch.questionAt + 60_000);
}

const log = (msg: string) => {
  noteWake(msg);
  console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export async function relay(opts: { once: boolean; dry: boolean; intervalSec: number }, plannerCollectSec = 300) {
  const cfg = loadConfig();
  const storedRelayKey = getRelayKey();
  if (typeof storedRelayKey !== "string" || !storedRelayKey) throw new Error("No relay token. Run: dootz relay-token <token>");
  const token: string = storedRelayKey;
  const wakes = loadWakes();
  const reminders = loadReminders();
  const plannerBatches = new Map<string, PlannerBatch>();
  // The relay uses its own key for deliveries; board reads need the owner's key when configured.
  const boardToken = getLeadKey() ?? token;
  const board = () => call<{ workers: BoardWorker[] }>(cfg.url, boardToken, "GET", "/board");
  const slim = createSlim({ api: (method, path, body) => call(cfg.url, token, method, path, body), board, chatState, chatOwner, deliver: deliverCodex, log });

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
    // Reserve before sending. Undo only a confirmed pre-queue failure.
    wakes.set(worker, { at: now, newest: Math.max(newest, last?.newest ?? 0) });
    saveWakes(wakes);
    try { log(`wake -> ${worker} (${kind}): ${await deliverCodex(chatId, line, cwd)}`); }
    catch (err) {
      if (err instanceof DesktopUnavailable) {
        if (wakes.get(worker)?.at === now) {
          if (last) wakes.set(worker, last);
          else wakes.delete(worker);
          saveWakes(wakes);
        }
        logOnce(err.message);
        return false;
      }
      log(`wake ${worker} FAILED (${kind}): ${(err as Error).message}`);
    }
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
      const priorWake = wakes.get(w.name), priorReminder = reminders.get(task);
      if (!claimReminder(task, String(t.status), state, chatOwner(w.chat_id), reminders, now, wakes.get(w.name))) continue;
      // Record before delivery so even a relay restart or uncertain delivery cannot send a second reminder.
      saveReminders(reminders);
      // Also counts as a wake: a message arriving now must not put a second line behind it.
      wakes.set(w.name, { at: now, newest: wakes.get(w.name)?.newest ?? 0 });
      saveWakes(wakes);
      try { log(`reminder -> ${w.name} (${String(t.number)}): ${await deliverCodex(w.chat_id, `[dootz] ${String(t.number)} is still open. Finish it and report, or ask your question in coditz.`, process.cwd())}`); }
      catch (error) {
        if (error instanceof DesktopUnavailable) {
          if (priorReminder) reminders.set(task, priorReminder);
          else reminders.delete(task);
          saveReminders(reminders);
          if (wakes.get(w.name)?.at === now) {
            if (priorWake) wakes.set(w.name, priorWake);
            else wakes.delete(w.name);
            saveWakes(wakes);
          }
          logOnce(error.message);
          continue;
        }
        log(`reminder ${w.name} (${String(t.number)}) failed (${errorMessage(error)})`);
      }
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
        let roles = new Map<string, string>();
        if (pending.length) {
          try { roles = new Map((await board()).workers.map((worker) => [worker.name, String(worker.role ?? "")])); }
          catch { /* Preserve the existing worker wake behavior if planner roles cannot be read. */ }
        }
        const plannerNames = new Set([...roles].filter(([, role]) => ["owner", "planner", "junior_planner"].includes(role)).map(([name]) => name));
        const creators = new Map<number, string>();
        if (plannerNames.size && getLeadKey()) {
          try {
            const deliveries = await call<Array<{ id: number; created_by?: string }>>(cfg.url, getLeadKey()!, "GET", "/deliveries?status=pending");
            for (const delivery of deliveries) creators.set(Number(delivery.id), String(delivery.created_by ?? ""));
          } catch { /* Unknown authors fail open and still get a wake. */ }
        }
        const byWorker = new Map<string, Pending[]>();
        const plannerCurrent = new Map<string, Pending[]>();
        for (const d of pending) {
          if (plannerNames.has(d.worker)) {
            // An ask remains in the inbox until the chat reads it. Its wake survives relay restarts.
            if (d.kind.toLowerCase() === "ask" && (wakes.get(d.worker)?.newest ?? 0) >= d.id) continue;
            const inlineSender = d.body.match(/(?:^|\n)\[coditz\] from ([^:\r\n]+):/i)?.[1]?.trim() ?? "";
            const created_by = creators.get(d.id) || inlineSender || d.created_by || "";
            const senderRole = roles.get(created_by) ?? roles.get(created_by.toLowerCase());
            if (!plannerNeedsMessage({ kind: d.kind, created_by }, senderRole)) continue;
            plannerCurrent.set(d.worker, [...(plannerCurrent.get(d.worker) ?? []), d]);
            continue;
          }
          byWorker.set(d.worker, [...(byWorker.get(d.worker) ?? []), d]);
        }
        for (const [worker, batch] of plannerBatches) {
          const currentIds = new Set((plannerCurrent.get(worker) ?? []).map((item) => item.id));
          for (const id of batch.items.keys()) if (!currentIds.has(id)) batch.items.delete(id);
          if (!batch.items.size) plannerBatches.delete(worker);
        }
        const now = Date.now();
        for (const [worker, list] of plannerCurrent) {
          let batch = plannerBatches.get(worker);
          if (!batch) { batch = { items: new Map(), since: now, questionAt: null }; plannerBatches.set(worker, batch); }
          for (const item of list) if (!batch.items.has(item.id)) {
            batch.items.set(item.id, item);
            if (item.kind.toLowerCase() === "question") batch.questionAt = Math.min(batch.questionAt ?? Number.POSITIVE_INFINITY, now);
          }
        }
        const dueBatches = [...plannerBatches].filter(([, batch]) =>
          [...batch.items.values()].some(item => item.kind.toLowerCase() === "ask") || now >= plannerBatchDueAt(batch, plannerCollectSec));
        const plannerSent = await Promise.all(dueBatches.map(async ([worker, batch]) => {
          const list = [...batch.items.values()];
          const latest = Math.max(...list.map((item) => item.id));
          const line = `[dootz] ${list.length} item(s) need your attention in coditz. Run: dootz ${worker} watch --collect 0, then act on the summary.`;
          const didSend = await wake("message", worker, list[0]!.chat_id, list[0]!.cwd, latest, line).catch((err: Error) => { log(`wake ${worker} FAILED: ${err.message}`); return false; });
          if (didSend) plannerBatches.delete(worker);
          return didSend;
        }));
        const sent = await Promise.all([...byWorker].map(async ([worker, list]) => {
          const d = list[0]!;
          if (d.tool !== "codex") return false;
          return wake("message", worker, d.chat_id, d.cwd, Math.max(...list.map((x) => x.id)), `[dootz] ${list.length} message(s) for you in coditz. Run: dootz ${worker} wait --max 5 , act on them (do the work, commit, report in the Changes/Commit/Checks/Assumptions/Open format), then END your turn to release the chat.`)
            .catch((err: Error) => { log(`wake ${worker} FAILED: ${err.message}`); return false; });
        }));
        const nextPlannerDeadline = Math.min(...[...plannerBatches.values()].map((batch) => plannerBatchDueAt(batch, plannerCollectSec)));
        if (opts.once) {
          if (dueBatches.length) return;
          if (!plannerBatches.size) return;
          await sleep(Math.max(0, Math.min(25_000, nextPlannerDeadline - Date.now())));
          continue;
        }
        if (!sent.some(Boolean) && !plannerSent.some(Boolean)) {
          if (plannerBatches.size && byWorker.size === 0) {
            const remaining = nextPlannerDeadline - Date.now();
            await sleep(remaining <= 0 ? 3_000 : Math.min(25_000, remaining));
          }
          else await sleep(pending.length ? 3_000 : 0);
        }
      } catch (error) {
        const message = errorMessage(error);
        if (!noteCoditzFailure(error)) logOnce(`relay error: ${message}`);
        if (opts.once) return;
        await sleep(failureKind === "unauthorized" ? 30_000 : 3_000);
      }
    }
  } finally { clearInterval(watchdog); }
}
