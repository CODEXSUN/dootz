// Relay: the queue lives in coditz, never in Codex. Workers in listen mode pull their own messages
// (dootz <w> wait) and coditz hides them from this feed. For a worker NOT listening, the relay puts ONE
// short wake-up line into its idle chat and leaves the messages in coditz until the worker reads them.
// Every wake goes through wake() below and the one rule in wake.ts.
import { call, type Json } from "./coditz.ts";
import { chatOwner, chatState, deliverCodex } from "./codex.ts";
import { isPaused, loadConfig } from "./config.ts";
import { loadWakes, saveWakes, whyNotWake } from "./wake.ts";

type Pending = { id: number; worker: string; tool: string; chat_id: string; cwd: string };
type BoardWorker = { name: string; chat_id?: string | null; thread?: Json | null };

const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function relay(opts: { once: boolean; dry: boolean; intervalSec: number }) {
  const cfg = loadConfig();
  if (!cfg.relay_token) throw new Error("No relay token. Run: dootz relay-token <token>");
  const token = cfg.relay_token;
  const wakes = loadWakes();
  let queueMode: "0" | "watch" | "1" = "0";
  let lastHealth = 0;
  let lastChatReport = 0;
  let appServer: "up" | "down" | "off" = "off";

  async function health() {
    const h = await call<{ queue?: string }>(cfg.url, token, "GET", "/health");
    queueMode = h.queue === "1" ? "1" : h.queue === "watch" ? "watch" : "0";
    lastHealth = Date.now();
  }

  async function reportChats() {
    const b = await call<{ workers: BoardWorker[] }>(cfg.url, cfg.lead_token ?? token, "GET", "/board");
    const chats = b.workers.filter((w) => w.chat_id).map((w) => {
      const state = chatState(w.chat_id!);
      const owner = chatOwner(w.chat_id!);
      return { worker: w.name, state: state.state, quiet_sec: state.quietSec, open_in: owner === "held" ? "window" : owner === "free" ? "none" : "unknown" };
    });
    await call(cfg.url, token, "POST", "/relay/chats", { app_server: isPaused() ? "off" : appServer, chats });
    lastChatReport = Date.now();
  }

  async function queueLoop(): Promise<boolean> {
    if (Date.now() - lastHealth >= 30_000) await health();
    if (Date.now() - lastChatReport >= 30_000) await reportChats().catch((e) => log(`chat state report failed: ${(e as Error).message}`));
    if (queueMode !== "1") return false;
    let wakes: { id: number; worker: string; tool: string; chat_id: string; cwd: string; line: string }[];
    try {
      const r = await call<{ wakes: typeof wakes }>(cfg.url, token, "GET", `/wakes/next?wait=${opts.once ? 0 : 25}`);
      wakes = r.wakes;
    } catch (e) { log(`queue wake poll failed: ${(e as Error).message}`); if (!opts.once) await sleep(5_000); return true; }
    for (const w of wakes) {
      try {
        const state = chatState(w.chat_id);
        const owner = chatOwner(w.chat_id);
        if (state.state === "running") await call(cfg.url, token, "POST", `/wakes/${w.id}`, { status: "busy", detail: "chat is busy" });
        else if (state.state === "unknown" || owner === "unknown") await call(cfg.url, token, "POST", `/wakes/${w.id}`, { status: "failed", detail: state.state === "unknown" ? "chat state unknown" : "chat owner unknown" });
        else { await deliverCodex(w.chat_id, w.line, w.cwd); await call(cfg.url, token, "POST", `/wakes/${w.id}`, { status: "sent", detail: owner === "held" ? "window" : "sent" }); }
      } catch (e) {
        const detail = (e as Error).message;
        await call(cfg.url, token, "POST", `/wakes/${w.id}`, { status: /app-server.*not reachable/i.test(detail) ? "server_down" : "failed", detail }).catch(() => {});
      }
    }
    if (!wakes.length && !opts.once) await sleep(5_000);
    return true;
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

  // A worker with an active thread whose chat turn has ended gets a "continue" line. Checked every 30 s.
  const watchdog = setInterval(async () => {
    if (isPaused() || opts.dry) return;
    try {
      const b = await call<{ workers: BoardWorker[] }>(cfg.url, cfg.lead_token ?? token, "GET", "/board");
      for (const w of b.workers) {
        const t = w.thread;
        if (!w.chat_id || !t || !["claimed", "working"].includes(String(t.status))) continue;
        await wake("continue", w.name, w.chat_id, process.cwd(), 0, `[dootz] ${t.number} is still open but your chat stopped. Continue the work now and do not end your turn until the code is committed and reported:\ndootz ${w.name} report ${t.number} --file report.md\nReport format: Changes / Commit / Checks / Assumptions / Open. Then END your turn (release the chat).`);
      }
    } catch (err) { log(`watchdog error: ${(err as Error).message}`); }
  }, 30_000);

  try {
    for (;;) {
      if (Date.now() - lastHealth >= 30_000) {
        try { await health(); } catch (e) { log(`health check failed: ${(e as Error).message}`); }
      }
      if (await queueLoop()) { if (opts.once) return; continue; }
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
        if (opts.once) return;
        await sleep(3_000);
        continue;
      }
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
    }
  } finally { clearInterval(watchdog); }
}
