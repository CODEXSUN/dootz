// Lead scripts (sundar / zley): the repeated coditz chores as one command each.
import { sendMessage } from "./say.ts";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { call, type Json } from "./coditz.ts";
import { deliverCodex, findChatByText } from "./codex.ts";
import { getLeadKey, loadConfig, saveLeadKey } from "./config.ts";
import { SIGNAL_COMMANDS, decisionAnswerNotice, signalCommand } from "./signals.ts";
import { formatWarnings } from "./next.ts";

// project code -> repo folder, worktree folder, checks. Extend as repos are added.
const REPOS: Record<string, { root: string; wt: string; checks: string[] }> = {
  core: { root: "D:/workspace", wt: "D:/workspace/worktree", checks: ["pnpm -s -w typecheck", "pnpm -s -w build"] },
  "core-app": { root: "D:/workspace/apps/core-app", wt: "D:/workspace/worktree", checks: ["pnpm -s typecheck", "pnpm -s build"] },
  coditz: { root: "D:/workspace/devkits/coditz", wt: "D:/workspace/worktree", checks: ["pnpm -s typecheck", "pnpm -s build"] },
};
const sh = (cmd: string, cwd: string) => execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 });
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function flags(args: string[]) {
  const out: Record<string, string> = {};
  const rest: string[] = [];
  const booleanFlags = new Set(["end", "hold", "json", "no-wait", "park", "quiet", "release", "warm"]);
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("--")) { rest.push(args[i]); continue; }
    const key = args[i].slice(2);
    if (booleanFlags.has(key)) { out[key] = "true"; continue; }
    const value = args[i + 1];
    if (value && !value.startsWith("--")) { out[key] = value; i++; }
    else out[key] = "";
  }
  return { f: out, rest };
}

const textOf = (f: Record<string, string>, rest: string[]) => {
  if (f.file) return readFileSync(f.file, "utf8");
  const t = rest.join(" ").trim();
  if (!t) throw new Error("text is empty");
  return t;
};

function printWarnings(value: Json) {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value.warnings : undefined;
  const warnings = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  const text = formatWarnings(warnings);
  if (text) console.log(text);
}

type Worker = { name: string; role: string; state: string; bound: boolean; last_seen_at: string | null; chat_id?: string | null; thread?: Json | null };

export const LEAD_HELP = `Lead (sundar / zley) - one command per chore:
  dootz lead token <token>                       save your lead token
  dootz lead board                               workers, state, bound chat, open threads
  dootz lead bind <worker...>                    find chat "You are <w>", send join code, wait until bound
  dootz lead ping [all|<worker...>]              round-trip check with timing
  dootz lead say <worker> <text|--file f>        message to a worker or planner, and wake him (--quiet: no wake)
  dootz lead post --project p --title t --worker w --file prompt.md [--idea 31 | --ask A33]
  dootz lead post ... [--after T12,T18] [--no-wait]
  dootz lead after T367 T366 [--park] | after T367 --remove T366 [--park]
                                                 new prompt and thread, or create a task from an idea
  dootz lead post ... --warm                     also create worktree + install before delivery
  dootz lead gate <T#>                           run checks on the thread branch: green -> squash merge + close, red -> rework
  dootz lead thread <T#>                         thread with all messages
  dootz lead close|rework|cancel <T#> [note]     lead actions (worker is told)
  dootz lead raw <sundar|zley|coditz> <text|--file f>   append to the raw log`;

/** Commands a planner / junior planner may run under its own name: dootz <me> <cmd>. */
export const PLANNER_COMMANDS = [
  "board", "post", "after", "say", "thread", "close", "rework", "reopen", "unassign", "cancel",
  "wake", "resend", "stop", "hold", "unhold", "needs", "summary", "queue", "place",
  ...SIGNAL_COMMANDS,
];

/**
 * Lead commands. With `as` they run with that planner's own token, so coditz records the planner as the author and
 * applies its role limits (a junior planner cannot cancel or manage workers, projects, tokens …).
 */
export async function lead(args: string[], as?: { token: string; name: string }) {
  const cfg = loadConfig();
  const [cmd, ...rest] = args;
  if (cmd === "answer" && /^S\d+$/i.test(rest[0] ?? "")) throw new Error(decisionAnswerNotice);
  if (!as && cmd === "token") { if (!rest[0]) throw new Error("token missing"); saveLeadKey(rest[0]); console.log("lead token saved"); return; }
  if (as && !PLANNER_COMMANDS.includes(cmd)) {
    throw new Error(`'${cmd}' is for sundar/zley only. Planners can: ${PLANNER_COMMANDS.join(", ")}`);
  }
  const token = as?.token ?? getLeadKey();
  if (!token) throw new Error("No lead token. Run: dootz lead token <token>");
  const sender = as?.name ?? "lead";
  const api = <T = Json>(method: string, path: string, body?: unknown) => call<T>(cfg.url, token, method, path, body);
  if (SIGNAL_COMMANDS.includes(cmd)) { await signalCommand(args, api, console.log); return; }
  const board = () => api<{ workers: Worker[]; open: Json[] }>("GET", "/board");

  if (cmd === "board" || !cmd) {
    const b = await board();
    for (const w of b.workers) {
      const t = w.thread as Json | null;
      console.log(`${w.name.padEnd(8)} ${w.role.padEnd(10)} ${w.state.padEnd(8)} ${w.bound ? "bound " : "      "} ${String(w.last_seen_at ?? "").padEnd(19)} ${t ? `${t.number} ${t.title}${(t.imerge as Json | undefined)?.line ? ` · ${(t.imerge as Json).line}` : ""}` : ""}`);
    }
    if (b.open.length) console.log(`open: ${b.open.map((t) => `${t.number}->${t.worker ?? "any"}${(t.imerge as Json | undefined)?.line ? ` · ${(t.imerge as Json).line}` : ""}`).join(", ")}`);
    return;
  }

  if (cmd === "wake") {
    const [worker, ...note] = rest;
    if (!worker) throw new Error("usage: dootz <planner> wake <worker> [note]");
    const wake = await api<Json>("POST", `/workers/${encodeURIComponent(worker)}/wake`, note.length ? { note: note.join(" ") } : {});
    console.log(`${wake.id ?? "wake"} ${wake.worker ?? worker} ${wake.status ?? "open"}: ${wake.reason ?? "requested"}`);
    return;
  }

  if (cmd === "resend") {
    const target = rest[0];
    if (!target || !/^(T|d)?\d+$/i.test(target)) throw new Error("usage: dootz <planner> resend <T#|d#>");
    const isDelivery = /^d/i.test(target);
    const id = target.replace(/^(T|d)/i, "");
    const wake = await api<Json>("POST", isDelivery ? `/deliveries/${id}/resend` : `/threads/${id}/resend`);
    const who = [wake.id ?? "wake", wake.worker, wake.status ?? "open"].filter(Boolean).join(" ");
    console.log(`${who}: ${wake.reason ?? `resent ${target}`}`);
    return;
  }

  if (cmd === "stop") {
    const worker = rest[0];
    if (!worker) throw new Error("usage: dootz <planner> stop <worker>");
    const wakes = await api<Json[]>("GET", `/wakes?worker=${encodeURIComponent(worker)}`);
    const open = wakes.find((wake) => wake.status === "open");
    if (!open) throw new Error(`no waiting wake for ${worker}`);
    const result = await api<Json>("POST", `/wakes/${open.id}/stop`);
    console.log(`${worker}: ${result.status ?? "stopped"}`);
    return;
  }

  if (cmd === "hold" || cmd === "unhold") {
    const target = rest[0];
    if (!target) throw new Error(`usage: dootz <planner> ${cmd} <worker|T#>`);
    const hold = cmd === "hold";
    const isThread = /^T?\d+$/i.test(target);
    const path = isThread ? `/threads/${target.replace(/^T/i, "")}/queue` : `/workers/${encodeURIComponent(target)}/wakes`;
    await api("PATCH", path, { hold });
    console.log(`${target}: ${hold ? "held" : "unheld"}`);
    return;
  }

  if (cmd === "needs") {
    const needed = await api<Json[]>("GET", "/wakes/needed");
    if (!needed.length) console.log("No wakes needed.");
    else for (const item of needed) {
      const lastWake = item.last_wake && typeof item.last_wake === "object" ? item.last_wake as Json : null;
      const last = lastWake ? `${lastWake.status ?? "unknown"} at ${lastWake.created_at ?? "unknown"}` : "never";
      console.log(`${item.worker}: ${item.why} (${item.since ?? "unknown"}; last ${last})`);
    }
    return;
  }

  if (cmd === "summary") {
    const summary = await api<Json>("GET", "/me/summary");
    console.log(summary.text ?? "Nothing needs you.");
    if (Array.isArray(summary.items)) {
      for (const item of summary.items as Json[]) {
        console.log(`- ${item.thread ?? "item"} ${item.kind ?? ""}: ${item.text ?? item.title ?? ""}`);
      }
    }
    return;
  }

  if (cmd === "queue") {
    const { f, rest: args } = flags(rest);
    const worker = f.worker || args[0];
    const result = await api<Json>("GET", `/queue${worker ? `?worker=${encodeURIComponent(worker)}` : ""}`);
    if (f.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const queues = Array.isArray(result.queues) ? result.queues as Json[] : [];
    for (const queue of queues) {
      const active = Array.isArray(queue.now) ? queue.now as Json[] : [];
      const tasks = Array.isArray(queue.tasks) ? queue.tasks as Json[] : [];
      const name = queue.worker ?? "unassigned";
      const doing = active.length
        ? active.map((item) => `${item.number ?? "task"} ${item.title ?? ""} (${item.status ?? "in progress"})`).join("; ")
        : "no task in hand";
      console.log(`${name}: ${doing}`);
      for (const task of tasks) {
        const reason = task.reason ? ` — ${task.reason}` : "";
        console.log(`  ${task.number ?? "task"} ${task.state ?? "unknown"} p${task.priority ?? "?"} ${task.title ?? ""}${reason}`);
      }
    }
    return;
  }

  if (cmd === "after") {
    const { f, rest: args } = flags(rest);
    const thread = args[0];
    const predecessor = f.remove || args[1];
    if (!thread || !/^T?\d+$/i.test(thread) || !predecessor || !/^T?\d+$/i.test(predecessor))
      throw new Error("usage: dootz <planner> after T367 T366 | after T367 --remove T366 [--park]");
    if (f.remove && args[1]) throw new Error("put the dependency only after --remove");
    const body: Record<string, unknown> = f.remove ? { remove_after: [predecessor] } : { add_after: [predecessor] };
    if (f.park) body.park = true;
    const result = await api<Json>("PATCH", `/threads/${thread.replace(/^T/i, "")}/queue`, body);
    console.log(`${thread}: ${f.remove ? `no longer waits for ${predecessor}` : `waits for ${predecessor}`}${f.park ? " (parked; branch kept)" : ""}`);
    printWarnings(result);
    return;
  }

  if (cmd === "place") {
    const [thread, ...options] = rest;
    if (!thread || !/^T?\d+$/i.test(thread)) throw new Error("usage: dootz <planner> place T# --before T# | --end | --worker w | --release");
    const { f } = flags(options);
    if (!f.before && !f.end && !f.worker && !f.release) throw new Error("place needs --before, --end, --worker, or --release");
    if (f.before && f.end) throw new Error("use either --before or --end");
    const body: Record<string, unknown> = {};
    if (f.before) body.before = f.before;
    if (f.end) body.before = null;
    if (f.worker) body.worker = f.worker;
    if (f.release) body.hold = false;
    const result = await api<Json>("PATCH", `/threads/${thread.replace(/^T/i, "")}/queue`, body);
    console.log(`${thread}: placed`);
    printWarnings(result);
    return;
  }

  if (cmd === "bind") {
    for (const name of rest) {
      const chat = findChatByText(`You are ${name}`);
      if (!chat) { console.log(`${name}: no Codex chat with "You are ${name}" - paste its starter prompt first`); continue; }
      const jc = await api<{ code: string }>("POST", `/workers/${name}/join-code`);
      await deliverCodex(chat.chatId, `Your join code is ${jc.code}. Run now: dootz join ${name} ${jc.code}  (if the sandbox blocks it, ask me to approve running it outside the sandbox). Then run: dootz ${name} next. On Codex, keep wait and watch in the active turn. Never run them in the background.`, chat.cwd);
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
    const quiet = "quiet" in f;
    console.log(`${await sendMessage(api, { to: worker, from: sender, text: textOf(f, words), quiet })}. A message is not a task: give a worker work with "post", then it has a number, a state and a report.`);
    return;
  }

  if (cmd === "post") {
    const { f } = flags(rest);
    for (const k of ["project", "title", "worker", "file"]) if (!f[k]) throw new Error(`--${k} is required`);
    if (!existsSync(f.file)) throw new Error(`no file ${f.file}`);
    const after = "after" in f ? f.after.split(",").map((value) => value.trim()).filter(Boolean) : undefined;
    if ("after" in f && !after?.length) throw new Error("--after needs one or more task numbers");
    let priority: number | undefined;
    if ("priority" in f) {
      priority = Number(f.priority);
      if (!Number.isInteger(priority) || priority < 1 || priority > 5) throw new Error("--priority must be a whole number from 1 to 5");
    }
    if ("ask" in f && !/^A[1-9]\d*$/i.test(f.ask)) throw new Error("--ask must be a chat question like A33");
    const brief = readFileSync(f.file, "utf8");
    if (f.idea) {
      if (f.ask) throw new Error("--ask cannot be combined with --idea");
      if (f.warm || f.hold) throw new Error("--warm and --hold cannot be combined with --idea");
      const task = await api<Json>("POST", `/ideas/${encodeURIComponent(f.idea)}/tasks`, {
        project: f.project,
        title: f.title,
        worker: f.worker,
        ...(after ? { after } : {}),
        ...(priority === undefined ? {} : { priority }),
        body: brief,
        ...(f["no-wait"] ? { no_wait: true } : {}),
      });
      console.log(`${task.number} -> ${f.worker}: ${f.title} (idea ${f.idea})`);
      printWarnings(task);
      return;
    }
    const { code } = await api<{ code: string }>("GET", "/prompts/next-code");
    const prompt = await api<Json>("POST", "/prompts", { code, project: f.project, title: f.title, body: "(thread pending)", status: "draft" });
    let warm = "";
    const repo = REPOS[f.project];
    if ("warm" in f && repo) {
      // thread number is known only after create, so reserve it by peeking the next id
      const peek = await api<Json[]>("GET", "/threads");
      const next = Math.max(0, ...peek.map((x) => Number(String(x.number).slice(1)))) + 1;
      const branch = `t${next}-${slug(f.title)}`;
      const dir = join(repo.wt, `${f.project}-t${next}`).replaceAll("\\", "/");
      sh(`git worktree add "${dir}" -b ${branch} main`, repo.root);
      sh("pnpm install --silent --config.strict-dep-builds=false", dir);
      warm = `\n\n**Warm start:** worktree ready at \`${dir}\` on branch \`${branch}\` (deps installed). Skip worktree creation; start coding.`;
    }
    const t = await api<Json>("POST", "/threads", {
      project: f.project,
      title: f.title,
      prompt: code,
      worker: f.worker,
      brief,
      ...(f["no-wait"] ? { no_wait: true } : {}),
      ...(after ? { after } : {}),
      ...(priority === undefined ? {} : { priority }),
      ...(f.hold ? { hold: true } : {}),
      ...(f.ask ? { ask: f.ask.toUpperCase() } : {}),
    });
    const body = brief.replaceAll("{T}", String(t.number).slice(1)).replaceAll("{CODE}", code) + warm;
    await api("PATCH", `/prompts/${prompt.uuid}`, { body, status: "sent" });
    console.log(`${code} ${t.number} -> ${f.worker}: ${f.title}`);
    printWarnings(t);
    return;
  }

  if (cmd === "gate") {
    const t = await api<Json>("GET", `/threads/${rest[0]}`);
    const num = String(t.number).slice(1);
    const proj = (await api<Json[]>("GET", "/projects")).find((p) => p.name === t.project || p.code === t.project || p.id === t.project_id);
    const repo = REPOS[String(proj?.code ?? t.project)];
    if (!repo) throw new Error(`no repo mapping for project ${t.project}`);
    const branch = sh(`git branch --list "t${num}-*" --format="%(refname:short)"`, repo.root).trim().split("\n")[0];
    if (!branch) throw new Error(`no branch t${num}-* in ${repo.root}`);
    const wtLine = sh("git worktree list --porcelain", repo.root).split("\n\n").find((b) => b.includes(`branch refs/heads/${branch}`));
    const dir = wtLine?.match(/^worktree (.+)$/m)?.[1];
    if (!dir) throw new Error(`no worktree for ${branch}`);
    console.log(`gate ${t.number}: ${branch} @ ${dir}`);
    try {
      sh("git rebase main", dir);
      if (!existsSync(join(dir, "node_modules"))) sh("pnpm install --silent --config.strict-dep-builds=false", dir);
      const changed = sh(`git diff --name-only main...${branch}`, repo.root).trim().split("\n").filter((f) => f && f !== "report.md");
      if (!changed.length) throw Object.assign(new Error("no code changes on the branch (only report.md or nothing)"), { stdout: "Branch has no code changes. Build the task, commit, then report." });
      for (const c of repo.checks) { sh(c, dir); console.log(`  ok  ${c}`); }
      const accept = join(dir, "tools", "accept", `T${num}.sh`);
      if (existsSync(accept)) { sh(`bash "${accept}"`, dir); console.log(`  ok  acceptance T${num}`); }
    } catch (err) {
      try { sh("git rebase --abort", dir); } catch {}
      const e = err as { stdout?: string; stderr?: string; message: string };
      const tail = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n") || e.message;
      await api("POST", `/threads/${t.number}/rework`, { note: `Gate failed (rebase on main + checks). Fix and report again:\n${tail}` });
      console.log(`  RED -> rework\n${tail}`);
      return;
    }
    sh(`git merge --squash ${branch}`, repo.root);
    sh(`git -c user.name=zley -c user.email=zley@codexsun.local commit -q -m "${t.title} (${t.number}, ${t.worker})" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`, repo.root);
    const sha = sh("git rev-parse --short HEAD", repo.root).trim();
    await api("POST", `/threads/${t.number}/close`, { note: `Gate green. Merged to main as ${sha}.` });
    console.log(`  GREEN -> merged ${sha}, ${t.number} closed`);
    return;
  }

  if (cmd === "thread") {
    const t = await api<Json>("GET", `/threads/${rest[0]}`);
    console.log(`${t.number} [${t.status}] ${t.title} (worker ${t.worker ?? "-"}, prompt ${t.prompt ?? "-"})`);
    if (typeof (t.imerge as Json | undefined)?.line === "string") console.log((t.imerge as Json).line);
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
