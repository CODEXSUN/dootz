// Lead scripts (sundar / zley): the repeated coditz chores as one command each.
import { existsSync, readFileSync } from "node:fs";
import { call, type Json } from "./coditz.ts";
import { deliverCodex, ensureAppServer, findChatByText } from "./codex.ts";
import { loadConfig, saveConfig } from "./config.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function flags(args: string[]) {
  const out: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) { out[args[i].slice(2)] = args[i + 1] ?? ""; i++; }
    else rest.push(args[i]);
  }
  return { f: out, rest };
}

const textOf = (f: Record<string, string>, rest: string[]) => {
  if (f.file) return readFileSync(f.file, "utf8");
  const t = rest.join(" ").trim();
  if (!t) throw new Error("text is empty");
  return t;
};

type Worker = { name: string; role: string; state: string; bound: boolean; last_seen_at: string | null; chat_id?: string | null; thread?: Json | null };

export const LEAD_HELP = `Lead (sundar / zley) - one command per chore:
  dootz lead token <token>                       save your lead token
  dootz lead board                               workers, state, bound chat, open threads
  dootz lead bind <worker...>                    find chat "You are <w>", send join code, wait until bound
  dootz lead ping [all|<worker...>]              round-trip check with timing
  dootz lead say <worker> <text|--file f>        nudge a worker (delivered to its chat)
  dootz lead post --project p --title t --worker w --file prompt.md
                                                 new prompt (next #code) + thread -> delivered
  dootz lead thread <T#>                         thread with all messages
  dootz lead close|rework|cancel <T#> [note]     lead actions (worker is told)
  dootz lead raw <sundar|zley|coditz> <text|--file f>   append to the raw log`;

export async function lead(args: string[]) {
  const cfg = loadConfig();
  const [cmd, ...rest] = args;
  if (cmd === "token") { cfg.lead_token = rest[0]; saveConfig(cfg); console.log("lead token saved"); return; }
  if (!cfg.lead_token) throw new Error("No lead token. Run: dootz lead token <token>");
  const api = <T = Json>(method: string, path: string, body?: unknown) => call<T>(cfg.url, cfg.lead_token!, method, path, body);
  const board = () => api<{ workers: Worker[]; open: Json[] }>("GET", "/board");

  if (cmd === "board" || !cmd) {
    const b = await board();
    for (const w of b.workers) {
      const t = w.thread as Json | null;
      console.log(`${w.name.padEnd(8)} ${w.role.padEnd(10)} ${w.state.padEnd(8)} ${w.bound ? "bound " : "      "} ${String(w.last_seen_at ?? "").padEnd(19)} ${t ? `${t.number} ${t.title}` : ""}`);
    }
    if (b.open.length) console.log(`open: ${b.open.map((t) => `${t.number}->${t.worker ?? "any"}`).join(", ")}`);
    return;
  }

  if (cmd === "bind") {
    await ensureAppServer();
    for (const name of rest) {
      const chat = findChatByText(`You are ${name}`);
      if (!chat) { console.log(`${name}: no Codex chat with "You are ${name}" - paste its starter prompt first`); continue; }
      const jc = await api<{ code: string }>("POST", `/workers/${name}/join-code`);
      await deliverCodex(chat.chatId, `Your join code is ${jc.code}. Run now: dootz join ${name} ${jc.code}  (if the sandbox blocks it, ask me to approve running it outside the sandbox). Then run: dootz ${name} next`, chat.cwd);
      const until = Date.now() + 150_000;
      let ok = false;
      while (!ok && Date.now() < until) {
        await sleep(3_000);
        ok = (await board()).workers.some((w) => w.name === name && w.bound && w.chat_id === chat.chatId);
      }
      console.log(`${name}: ${ok ? `bound to ${chat.chatId}` : "code sent, not bound yet (check the chat)"}`);
    }
    return;
  }

  if (cmd === "ping") {
    const all = (await board()).workers.filter((w) => w.bound && !["relay", "owner", "planner"].includes(w.role));
    const targets = !rest.length || rest[0] === "all" ? all.map((w) => w.name) : rest;
    const before = new Map(all.map((w) => [w.name, w.last_seen_at]));
    const t0 = Date.now();
    await Promise.all(targets.map((w) => api("POST", "/deliveries", { worker: w, body: `[coditz] ping from lead. Run now: dootz ${w} me   (nothing else; then wait)` })));
    const seen = new Map<string, number>();
    while (seen.size < targets.length && Date.now() - t0 < 120_000) {
      await sleep(1_000);
      for (const w of (await board()).workers) {
        if (targets.includes(w.name) && !seen.has(w.name) && w.last_seen_at !== before.get(w.name)) seen.set(w.name, Date.now() - t0);
      }
    }
    for (const w of targets) console.log(`${w.padEnd(8)} ${seen.has(w) ? `round trip ${(seen.get(w)! / 1000).toFixed(1)}s` : "NO REPLY in 120s"}`);
    return;
  }

  if (cmd === "say") {
    const { f, rest: r } = flags(rest);
    const [worker, ...words] = r;
    await api("POST", "/deliveries", { worker, body: `[coditz] from lead: ${textOf(f, words)}` });
    console.log(`queued for ${worker}`);
    return;
  }

  if (cmd === "post") {
    const { f } = flags(rest);
    for (const k of ["project", "title", "worker", "file"]) if (!f[k]) throw new Error(`--${k} is required`);
    if (!existsSync(f.file)) throw new Error(`no file ${f.file}`);
    const { code } = await api<{ code: string }>("GET", "/prompts/next-code");
    const prompt = await api<Json>("POST", "/prompts", { code, project: f.project, title: f.title, body: "(thread pending)", status: "draft" });
    const t = await api<Json>("POST", "/threads", { project: f.project, title: f.title, prompt: code, worker: f.worker });
    const body = readFileSync(f.file, "utf8").replaceAll("{T}", String(t.number).slice(1)).replaceAll("{CODE}", code);
    await api("PATCH", `/prompts/${prompt.uuid}`, { body, status: "sent" });
    console.log(`${code} ${t.number} -> ${f.worker}: ${f.title}`);
    return;
  }

  if (cmd === "thread") {
    const t = await api<Json>("GET", `/threads/${rest[0]}`);
    console.log(`${t.number} [${t.status}] ${t.title} (worker ${t.worker ?? "-"}, prompt ${t.prompt ?? "-"})`);
    for (const m of (t.messages as Json[]) ?? []) console.log(`- ${m.author} (${m.kind}) ${m.created_at}: ${m.body}`);
    return;
  }

  if (["close", "rework", "cancel", "reopen", "unassign"].includes(cmd)) {
    const [n, ...note] = rest;
    const t = await api<Json>("POST", `/threads/${n}/${cmd}`, { note: note.join(" ") || undefined });
    console.log(`${t.number} ${t.status}`);
    return;
  }

  if (cmd === "raw") {
    const { f, rest: r } = flags(rest);
    const [speaker, ...words] = r;
    const sp = speaker === "coditz" ? "sent to coditz" : speaker;
    await api("POST", "/raw-log", { speaker: sp, body: textOf(f, words) });
    console.log(`raw log: ${sp}`);
    return;
  }

  throw new Error(`unknown lead command '${cmd}'\n${LEAD_HELP}`);
}
