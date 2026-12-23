// Relay: the queue lives in coditz/dootz, never in Codex. Workers in listen mode pull their own
// messages (dootz <w> wait) and coditz hides them from this feed. For a worker NOT listening, the
// relay sends ONE short wake-up into its chat (at most every 10 min) and leaves the messages queued here.
// Fast path: long-poll coditz (?wait=25) so a new delivery is picked up at once,
// deliver to different workers in parallel (in order per worker), confirm in the background.
import { call, type Json } from "./coditz.ts";
import { chatState, confirmInChat, deliverCodex, ensureAppServer } from "./codex.ts";
import { isPaused, loadConfig } from "./config.ts";

type Pending = { id: number; worker: string; thread: string | null; kind: string; body: string; tool: string; chat_id: string; cwd: string };
type JamThread = { number: string; worker: string | null; status: string; updated_at?: string | Date };

const marker = (id: number) => `[dootz d${id}]`;
const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function relay(opts: { once: boolean; dry: boolean; intervalSec: number; legacy?: boolean }) {
  const cfg = loadConfig();
  if (!cfg.relay_token) throw new Error("No relay token. Run: dootz relay-token <token>");
  const token = cfg.relay_token;
  const awaiting = new Map<number, { chat: string; until: number; at: number }>();
  const inFlight = new Set<number>();
  const wokeAt = new Map<string, number>();
  const jamAttempts = new Map<number, number>();
  const jamWakeAt = new Map<string, number>();
  const WAKE_EVERY = 60_000;
  const status = (id: number, s: string, detail: string) =>
    call<Json>(cfg.url, token, "POST", `/deliveries/${id}/status`, { status: s, detail: detail.slice(0, 480) });

  log(`relay on ${cfg.url}${opts.dry ? " (dry run)" : ""}. Ctrl+C to stop; 'dootz pause' to hold.`);
  if (!opts.dry) log(await ensureAppServer());

  // Background confirmer: every 1.5 s look for markers in chat session files.
  const confirmTimer = setInterval(async () => {
    for (const [id, a] of awaiting) {
      if (confirmInChat(a.chat, marker(id))) {
        awaiting.delete(id);
        await status(id, "confirmed", `seen in chat after ${((Date.now() - a.at) / 1000).toFixed(1)}s`).catch(() => {});
        log(`d${id} confirmed (${((Date.now() - a.at) / 1000).toFixed(1)}s)`);
      } else if (Date.now() > a.until) awaiting.delete(id);
    }
  }, 1_500);

  // Watchdog: a worker with an active thread whose chat turn has ended (Codex said "continuing" and stopped)
  // gets one nudge to keep working, at most every 5 min. Checked every 30 s.
  const nudgedAt = new Map<string, number>();
  const ACTIVE = ["claimed", "working"];
  const watchdog = setInterval(async () => {
    if (isPaused() || opts.dry) return;
    try {
      const b = await call<{ workers: { name: string; chat_id?: string | null; thread?: Json | null }[] }>(cfg.url, cfg.lead_token ?? token, "GET", "/board");
      for (const w of b.workers) {
        const t = w.thread as Json | null;
        if (!w.chat_id || !t || !ACTIVE.includes(String(t.status))) continue;
        const s = chatState(w.chat_id);
        if (s.state !== "idle" || s.quietSec < 60) continue;
        if (Date.now() - (nudgedAt.get(w.name) ?? 0) < 5 * 60_000) continue;
        nudgedAt.set(w.name, Date.now());
        await deliverCodex(w.chat_id, `[dootz] ${t.number} is still open but your chat stopped. Continue the work now and do not end your turn until the code is committed and reported:\ndootz ${w.name} report ${t.number} --file report.md\nReport format: Changes / Commit / Checks / Assumptions / Open. Then END your turn (release the chat).`, process.cwd());
        log(`watchdog -> ${w.name} (${t.number} open, chat idle ${s.quietSec}s)`);
      }
    } catch (err) { log(`watchdog error: ${(err as Error).message}`); }
  }, 30_000);

  // Slow jam sweep is deliberately separate from delivery polling. It only
  // wakes an idle assigned worker or escalates stale questions to the lead.
  const jamCheck = setInterval(async () => {
    if (isPaused() || opts.dry) return;
    try {
      const leadToken = cfg.lead_token ?? token;
      const [board, open, waiting, pending] = await Promise.all([
        call<{ workers: { name: string; chat_id?: string | null; thread?: Json | null }[] }>(cfg.url, leadToken, "GET", "/board"),
        call<JamThread[]>(cfg.url, leadToken, "GET", "/threads?status=open"),
        call<JamThread[]>(cfg.url, leadToken, "GET", "/threads?status=waiting"),
        call<(Pending & { created_at?: string | Date })[]>(cfg.url, token, "GET", "/deliveries/pending?wait=0"),
      ]);
      const workers = new Map(board.workers.map((w) => [w.name, w]));
      for (const t of open) {
        if (!t.worker) continue;
        const w = workers.get(t.worker);
        if (!w?.chat_id || (w.thread as Json | null)?.status) continue;
        if (Date.now() - (jamWakeAt.get(t.worker) ?? 0) < 120_000) continue;
        jamWakeAt.set(t.worker, Date.now());
        await deliverCodex(w.chat_id, `[dootz] Assigned ${t.number} is open. Run: dootz ${t.worker} claim ${t.number}`, process.cwd());
        log(`jam: woke idle ${t.worker} for ${t.number}`);
      }
      for (const t of waiting) {
        const updated = t.updated_at ? new Date(t.updated_at).getTime() : Date.now();
        if (Date.now() - updated < 120_000) continue;
        log(`jam: ${t.number} waiting over 2m; alerting lead`);
        await call(cfg.url, leadToken, "POST", "/raw-log", { speaker: "sundar", body: `[dootz jam] ${t.number} has waited over 2 minutes; worker ${t.worker ?? "unknown"} needs a lead answer.` });
      }
      for (const d of pending) {
        const created = d.created_at ? new Date(d.created_at).getTime() : Date.now();
        if (Date.now() - created < 300_000) continue;
        const attempts = jamAttempts.get(d.id) ?? 0;
        if (attempts === 0) {
          jamAttempts.set(d.id, 1);
          if (d.tool === "codex") await deliverCodex(d.chat_id, `[dootz] Retrying pending delivery d${d.id}. Run: dootz ${d.worker} wait --max 5`, d.cwd);
          log(`jam: retried stale delivery d${d.id}`);
        } else {
          await status(d.id, "failed", "pending for over 5 minutes after one retry");
          jamAttempts.delete(d.id);
          log(`jam: failed stale delivery d${d.id} after retry`);
        }
      }
      for (const w of board.workers) {
        const t = w.thread as Json | null;
        if (!w.chat_id || !t || String(t.status) !== "working") continue;
        const s = chatState(w.chat_id);
        const key = `${w.name}:${String((t as Json).number)}`;
        if (s.state !== "running" || s.quietSec < 900 || Date.now() - (jamWakeAt.get(key) ?? 0) < 120_000) continue;
        jamWakeAt.set(key, Date.now());
        log(`jam: ${w.name} marked stuck; session unchanged ${s.quietSec}s`);
        await deliverCodex(w.chat_id, `[dootz] Your running session has not changed for 15 minutes. Resume work on ${String((t as Json).number)} and report when done.`, process.cwd());
      }
    } catch (err) { log(`jam check error: ${(err as Error).message}`); }
  }, 120_000);

  async function deliverOne(d: Pending) {
    const t0 = Date.now();
    if (d.tool !== "codex") { await status(d.id, "failed", `tool '${d.tool}' has no adapter yet`); return; }
    try {
      const out = opts.dry ? "dry run: not sent" : await deliverCodex(d.chat_id, `${d.body}\n\n${marker(d.id)}`, d.cwd);
      await status(d.id, "delivered", `${out} (${Date.now() - t0}ms)`);
      log(`d${d.id} -> ${d.worker} (${d.kind}) delivered in ${Date.now() - t0}ms`);
      if (!opts.dry) awaiting.set(d.id, { chat: d.chat_id, until: Date.now() + 10 * 60_000, at: t0 });
    } catch (err) {
      await status(d.id, "failed", (err as Error).message);
      log(`d${d.id} -> ${d.worker} FAILED: ${(err as Error).message}`);
    }
  }

  try {
    for (;;) {
      if (isPaused()) {
        if (opts.once) { log("paused"); return; }
        await sleep(2_000);
        continue;
      }
      const wait = opts.once ? 0 : 25;
      let pending: Pending[] = [];
      try {
        pending = await call<Pending[]>(cfg.url, token, "GET", `/deliveries/pending?wait=${wait}`);
      } catch (err) {
        log(`coditz error: ${(err as Error).message}; retry in 3s`);
        await sleep(3_000);
        continue;
      }
      // Group by worker: parallel across workers, in order within one worker.
      const byWorker = new Map<string, Pending[]>();
      for (const d of pending) {
        if (inFlight.has(d.id)) continue;
        inFlight.add(d.id);
        byWorker.set(d.worker, [...(byWorker.get(d.worker) ?? []), d]);
      }
      let acted = 0;
      await Promise.all([...byWorker.entries()].map(async ([worker, list]) => {
        try {
          if (opts.legacy) { for (const d of list) { await deliverOne(d); acted++; } return; }
          if (Date.now() - (wokeAt.get(worker) ?? 0) < WAKE_EVERY) return;
          const d = list[0];
          if (d.tool !== "codex") return;
          if (!opts.dry) {
            // busy chat: it will pick up its messages; never pile up wakes. A "running" chat that has not
            // written for 30 min is a dead turn (closed app, crash), so it is woken like an idle one.
            const c = chatState(d.chat_id);
            if (c.state === "running" && c.quietSec < 1_800) return;
          }
          wokeAt.set(worker, Date.now());
          acted++;
          if (opts.dry) { log(`wake ${worker} (dry, ${list.length} queued)`); return; }
          await deliverCodex(d.chat_id, `[dootz] ${list.length} message(s) for you in coditz. Run: dootz ${worker} wait --max 5 , act on them (do the work, commit, report in the Changes/Commit/Checks/Assumptions/Open format), then END your turn to release the chat.`, d.cwd);
          log(`wake -> ${worker} (${list.length} queued in coditz)`);
        } catch (err) {
          log(`wake ${worker} FAILED: ${(err as Error).message}`);
        } finally {
          for (const d of list) inFlight.delete(d.id);
        }
      }));
      if (opts.once) {
        const until = Date.now() + 90_000;
        while (awaiting.size && Date.now() < until) await sleep(1_000);
        return;
      }
      if (!acted) await sleep(pending.length ? 3_000 : wait === 0 ? opts.intervalSec * 1000 : 0);
    }
  } finally {
    clearInterval(confirmTimer);
    clearInterval(watchdog);
    clearInterval(jamCheck);
  }
}
