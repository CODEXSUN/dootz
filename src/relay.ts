// Relay: the queue lives in coditz/dootz, never in Codex. Workers in listen mode pull their own
// messages (dootz <w> wait) and coditz hides them from this feed. For a worker NOT listening, the
// relay sends ONE short wake-up into its chat (at most every 10 min) and leaves the messages queued here.
// Fast path: long-poll coditz (?wait=25) so a new delivery is picked up at once,
// deliver to different workers in parallel (in order per worker), confirm in the background.
import { call, type Json } from "./coditz.ts";
import { confirmInChat, deliverCodex, ensureAppServer } from "./codex.ts";
import { isPaused, loadConfig } from "./config.ts";

type Pending = { id: number; worker: string; thread: string | null; kind: string; body: string; tool: string; chat_id: string; cwd: string };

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
  const WAKE_EVERY = 10 * 60_000;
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
          wokeAt.set(worker, Date.now());
          acted++;
          if (opts.dry) { log(`wake ${worker} (dry, ${list.length} queued)`); return; }
          await deliverCodex(d.chat_id, `[dootz] ${list.length} message(s) waiting in coditz. Run: dootz ${worker} wait   (then stay in listen mode)`, d.cwd);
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
  }
}
