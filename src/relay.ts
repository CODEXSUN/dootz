// Relay: coditz pending deliveries -> the worker's bound chat. Codex only for now.
import { call, type Json } from "./coditz.ts";
import { confirmInChat, deliverCodex, ensureAppServer } from "./codex.ts";
import { isPaused, loadConfig } from "./config.ts";

type Pending = { id: number; worker: string; thread: string | null; kind: string; body: string; tool: string; chat_id: string; cwd: string };

const marker = (id: number) => `[dootz d${id}]`;
const log = (msg: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${msg}`);

export async function relay(opts: { once: boolean; dry: boolean; intervalSec: number }) {
  const cfg = loadConfig();
  if (!cfg.relay_token) throw new Error("No relay token. Run: dootz relay-token <token>");
  const awaiting = new Map<number, { chat: string; until: number }>();
  const status = (id: number, s: string, detail: string) =>
    call<Json>(cfg.url, cfg.relay_token!, "POST", `/deliveries/${id}/status`, { status: s, detail: detail.slice(0, 480) });

  log(`relay on ${cfg.url}${opts.dry ? " (dry run)" : ""}. Ctrl+C to stop; 'dootz pause' to hold.`);
  if (!opts.dry) log(await ensureAppServer());
  for (;;) {
    if (isPaused()) {
      if (opts.once) { log("paused"); return; }
    } else {
      const pending = await call<Pending[]>(cfg.url, cfg.relay_token, "GET", "/deliveries/pending");
      for (const d of pending) {
        if (d.tool !== "codex") { await status(d.id, "failed", `tool '${d.tool}' has no adapter yet`); continue; }
        const text = `${d.body}\n\n${marker(d.id)}`;
        try {
          const out = opts.dry ? "dry run: not sent" : await deliverCodex(d.chat_id, text, d.cwd);
          await status(d.id, "delivered", out);
          log(`d${d.id} -> ${d.worker} (${d.kind}) delivered`);
          if (!opts.dry) awaiting.set(d.id, { chat: d.chat_id, until: Date.now() + 10 * 60_000 });
        } catch (err) {
          await status(d.id, "failed", (err as Error).message);
          log(`d${d.id} -> ${d.worker} FAILED: ${(err as Error).message}`);
        }
      }
      for (const [id, a] of awaiting) {
        if (confirmInChat(a.chat, marker(id))) { await status(id, "confirmed", "seen in chat session"); awaiting.delete(id); log(`d${id} confirmed`); }
        else if (Date.now() > a.until) awaiting.delete(id);
      }
    }
    if (opts.once && awaiting.size === 0) return;
    if (opts.once) {
      await new Promise((r) => setTimeout(r, 3_000));
      for (const [id, a] of awaiting) if (Date.now() > a.until - 8 * 60_000) awaiting.delete(id); // once: wait up to ~2 min
      continue;
    }
    await new Promise((r) => setTimeout(r, opts.intervalSec * 1000));
  }
}
