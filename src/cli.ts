#!/usr/bin/env node
// dootz - messenger between coditz and AI workers.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {formatGuide,type Guide} from "./guide.ts";
import { meter } from "./usage.ts";
import { call, type Json } from "./coditz.ts";
import { findChatByCode } from "./codex.ts";
import { getRelayKey, getWorkerKey, listWorkerKeys, loadConfig, saveConfig, saveRelayKey, saveWorkerKey, setPaused, isPaused, validateKeyName, moveLegacyKeys, HOME } from "./config.ts";
import { LEAD_HELP, lead, PLANNER_COMMANDS } from "./lead.ts";
import { relay } from "./relay.ts";
import { idea as ideaCommand } from "./idea.ts";
import { notePage } from "./note-page.ts";
import { projectCommand } from "./project.ts";
import { parseWatchOptions, watchPlanner } from "./watch.ts";
import { chatAskCommand } from "./chat-asks.ts";
import { decideHelp, decisionAnswerNotice } from "./signals.ts";
import { formatHandover, plannerMessages, workerMessages, type HandoverTask } from "./next.ts";
import { stateCardCommand } from "./state-card.ts";
import { todoCommand } from "./todos.ts";
import { checkReport } from "./report-check.ts";
import { newSundarAskNotice } from "./new-notice.ts";
import { knowledgeCommand } from "./knowledge.ts";

const HELP = `dootz - coditz messenger (Codex workers)

Owner / relay:
  dootz setup [url]                 set coditz url (default http://127.0.0.1:5500)
  dootz relay-token <token>         save the relay token (worker 'dootz')
  dootz keys move                   move legacy keys to per-name key files
  dootz relay [--once] [--dry]      wake idle workers, one line per chat
  dootz snapshot --json
  dootz coditz restart [api|web|all]   restart only services started by the window
  dootz pause | resume | status

Worker (run inside your own Codex chat):
  dootz join <worker> <CODE>        bind this chat to <worker> (code from the join line)
  dootz <worker> me                 who am I, which chat is bound
  dootz <worker> wait [--max 300]   block until a message arrives, print it (then act, then wait again)
                                   On Codex, never run wait or watch in the background. Keep the turn open.
  dootz <worker> next               my thread + prompt + recent messages
  dootz <worker> claim <T#>
  dootz <worker> ack <T#> <text>
  dootz <worker> progress <T#> <text>
  dootz <worker> ask <T#> <text>
  dootz <worker> report <T#> <text | --file path> [--worktree path] [--no-code] [--because "reason"]
  dootz <worker> answer <T#> <text>   (supervisor)
  dootz <worker> note <T#> <text>
  dootz <worker> raw <speaker> <text>  (planners: record the owner's exact words)
  dootz <planner> idea list|show|new|edit|review|comment ...  write and manage ideas
  dootz <name> note-page list [--project p] | show <uuid|short>
  dootz <name> knowledge K01       read a numbered knowledge entry and its sources
  dootz <name> project <code> | tables <code> | table <code> <name> | modules <code> | apis <code> <module>
  dootz <planner> note-page new --project p --title "..." --file f | edit <uuid|short> --file f [--title "..."]
                                   workers can list and show notes; planners can also create and edit
  dootz <name> todos [--project p] [--mine]  list small todos
  dootz <planner> todo add <project> "<text>" [--priority n] [--to worker] [--lane name]
  dootz <name> todo R# <status> [note] | --to <worker> --priority n
  dootz <planner> watch [--collect 300] [--max-hours 8]  wait for planner work, then exit
  dootz <planner> ask A# [--save path] | asks | reply A# --last <id> <text|--file path>
  dootz <planner> propose A# --version <n> --note <text> --file <path> [--title <text>] [--summary <text>]
                           A proposal changes nothing until the owner accepts it.
  dootz <planner> cannot A# <reason> | say-chat <project> [--lane <name>] <text>
  dootz <planner> card <project> [--lane <name>] ["<text>"]
  dootz <planner> ready <repo> <commit> "<note>" [--project p]
  dootz <planner> decide "<question>" [--recap "..."] [--options "Yes|Later"] [--lane name] [--project p] [--category c]
  dootz <planner> answer-for S12 "<answer>" --reason "..."
  dootz <planner> signals [--all]
  dootz <planner> merged S# ["note"] | rejected S# "<reason>" | withdraw S#
                           Only sundar answers decisions on the page.
  dootz <planner> board | post --project p --title t --worker w --file f | say <w> <text> | thread <T#> | close|rework <T#> [note]
  dootz <planner> wake <worker> | resend <T#|d#> | stop <worker> | hold|unhold <worker|T#>
  dootz <planner> needs | summary | queue [--worker w] [--json] | place T# --before T# | --end | --worker w | --release
`;

const KINDS: Record<string, string> = { ack: "ack", progress: "progress", ask: "question", report: "report", answer: "answer", note: "note" };

export const REPORT_FORMAT = `# T<n> report
Changes: <what you built, files>
Commit: <commit id> on <branch>
Checks: <typecheck / build / smoke results>
Assumptions: <choices you made, or none>
Open: <what is left, or none>`;

async function printWatchBatch(text: string) {
  if (process.stdout.write(`${text}\n`)) return;
  await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
}

function textArg(rest: string[]): string {
  const i = rest.indexOf("--file");
  if (i >= 0) return readFileSync(rest[i + 1], "utf8");
  const t = rest.join(" ").trim();
  if (!t) throw new Error("Message text is empty");
  return t;
}

async function checkedReport(url: string, token: string, number: string, args: string[]) {
  const words: string[] = [];
  const worktrees: string[] = [];
  let noCode = false, reason: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--no-code") noCode = true;
    else if (arg === "--worktree") {
      const worktree = args[++i];
      if (!worktree || worktree.startsWith("--")) throw new Error("--worktree needs a directory.");
      worktrees.push(worktree);
    } else if (arg === "--because") {
      reason = args[++i]?.replace(/\s+/g, " ").trim();
      if (!reason || reason.startsWith("--")) throw new Error("--because needs a reason.");
    } else if (arg === "--file") {
      const file = args[++i];
      if (!file || file.startsWith("--")) throw new Error("--file needs a report path.");
      words.push(arg, file);
    } else words.push(arg);
  }
  const text = textArg(words);
  let task: { project: string; instructions: string } | undefined;
  try {
    const thread = await call<Json>(url, token, "GET", `/threads/${number}`, undefined, 4000);
    if (typeof thread.project === "string" && !(thread.prompt && thread.prompt_body === undefined)) {
      const messages = Array.isArray(thread.messages) ? thread.messages as Json[] : [];
      const notes = messages.filter(message => (message.author === thread.created_by && message.kind === "note")
        || (message.kind === "system" && /^rework by /i.test(String(message.body))));
      task = { project: thread.project, instructions: [thread.prompt_body ?? "", ...notes.map(note => note.body ?? "")].join("\n") };
    }
  } catch { /* The submission endpoint still decides whether this actor can report. */ }
  let outcome: ReturnType<typeof checkReport>;
  try {
    const file = words.includes("--file") ? words[words.indexOf("--file") + 1] : undefined;
    outcome = checkReport({ text, task, cwd: process.cwd(), file, worktree: worktrees, noCode });
  } catch {
    outcome = { failures: [], unchecked: "The report checker could not run.", commits: [] };
  }
  const imergeConflicts = outcome.failures.filter(line => line.startsWith("IMerge conflict in "));
  if (imergeConflicts.length || (outcome.failures.length && !reason)) {
    console.error(`Report not sent.\n${outcome.failures.map(line => `- ${line}`).join("\n")}`);
    if (outcome.failures.some(line => line.startsWith("Add a nonempty"))) console.error(`Use this format:\n${REPORT_FORMAT}`);
    process.exitCode = 1;
    return null;
  }
  const imergeWarnings = outcome.warnings?.length ? `\n${outcome.warnings.join("\n")}` : "";
  if (reason) {
    const findings = outcome.failures.map(line => `- ${line}`).join("\n");
    console.log("Report exception recorded.");
    return { body: `${text.trimEnd()}\n\nReport not checked by script to completion. Exception: ${reason}${findings ? `\n${findings}` : ""}${outcome.unchecked ? `\n${outcome.unchecked}` : ""}${noCode ? "\nReport declared review-only." : ""}${imergeWarnings}`, commits: outcome.commits };
  }
  if (outcome.unchecked) {
    const notice = `Report not checked by script. ${outcome.unchecked}`;
    console.log(notice);
    return { body: `${text.trimEnd()}\n\n${notice}${noCode ? "\nReport declared review-only." : ""}${imergeWarnings}`, commits: outcome.commits };
  }
  return { body: `${text.trimEnd()}\n\n${noCode ? "Report checked by script as review-only." : "Report checked by script."}${imergeWarnings}`, commits: outcome.commits };
}

function printThread(r: Json) {
  const t = r.thread as Json | null;
  if (!t) { console.log(r.hint ?? "Nothing assigned."); return; }
  const handover = Array.isArray(t.handover) ? t.handover as unknown as HandoverTask[] : [];
  const handoverText = formatHandover(handover);
  if (handoverText) console.log(`${handoverText}\n`);
  console.log(`${t.number} [${t.status}] ${t.title}  (project ${t.project}, worker ${t.worker ?? "anyone"})`);
  if (typeof (t.imerge as Json | undefined)?.line === "string") console.log((t.imerge as Json).line);
  console.log(`First: dootz ${t.worker ?? "<name>"} project ${t.project}`);
  if (t.prompt) console.log(`\n--- prompt ${t.prompt} ${t.prompt_title ?? ""} ---\n${t.prompt_body ?? ""}`);
  const guide=formatGuide(t.guide as Guide|undefined);
  if(guide)console.log(guide);
  const msgs = (t.messages as Json[]) ?? [];
  if (msgs.length) {
    console.log("\n--- recent messages ---");
    for (const m of msgs) console.log(`${m.author} (${m.kind}): ${m.body}`);
  }
  const next = t.status === "open" ? `dootz ${t.worker ?? "<you>"} claim ${t.number}` :
    t.status === "claimed" ? `dootz ${t.worker} ack ${t.number} "starting"` :
    t.status === "waiting" ? "wait for the answer (dootz delivers it)" : `work, then dootz ${t.worker} report ${t.number} --file report.md`;
  console.log(`\nnext: ${next}`);
}

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  const cfg = loadConfig();
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { console.log(`${HELP}\n${LEAD_HELP}`); return; }
  if (cmd === "lead") { await lead(rest); return; }

  if (cmd === "desktop-wake" || cmd === "desktop-wake-offline") {
    const { wakeWorker } = await import("./desktop-worker.ts");
    console.log(JSON.stringify(await wakeWorker(rest[0]!,rest[1]!,cmd === "desktop-wake-offline")));
    return;
  }
  if ((cmd === "coditz" && rest[0] === "restart") || cmd === "desktop-recover") {
    const { requestRestart } = await import("./desktop-services.ts");
    if (rest.length>2) throw new Error("Use dootz coditz restart [api|web|all]");
    const recover=cmd==="desktop-recover";
    console.log(await requestRestart(recover?"recover":rest[1]??"all",recover));
    return;
  }
  if (cmd === "desktop-services") {
    const { runServices } = await import("./desktop-services.ts");
    await runServices(rest[0]!,Number(rest[1]??5500),Number(rest[2]??5000));
    return;
  }
  if (cmd === "desktop-stop") {
    const { stopOutside } = await import("./relay-lock.ts");
    await stopOutside(Number(rest[0]),rest[1]!);
    return;
  }
  if (cmd === "snapshot" && rest[0] === "--json") {
    const { snapshot } = await import("./snapshot.ts");
    console.log(JSON.stringify(await snapshot()));
    return;
  }
  if (cmd === "setup") { cfg.url = rest[0] ?? cfg.url; saveConfig(cfg); console.log(`coditz url: ${cfg.url}`); return; }
  if (cmd === "relay-token") { if (!rest[0]) throw new Error("token missing"); saveRelayKey(rest[0]); console.log("relay token saved"); return; }
  if (cmd === "pause") { setPaused(true); console.log("relay paused"); return; }
  if (cmd === "resume") { setPaused(false); console.log("relay resumed"); return; }
  if (cmd === "status") {
    console.log(`url: ${cfg.url}\nrelay: ${getRelayKey() ? "token set" : "no token"}${isPaused() ? " (PAUSED)" : ""}\nworkers: ${listWorkerKeys().join(", ") || "none"}`);
    return;
  }
  if (cmd === "keys" && rest[0] === "move") { moveLegacyKeys(); return; }
  if (cmd === "relay") {
    const every = rest.indexOf("--every");
    if (rest.includes("--push")) throw new Error("--push is gone: it flooded the chats. Messages wait in coditz; the relay sends one wake.");
    const { lockRelay } = await import("./relay-lock.ts");
    const release = await lockRelay();
    try {
      if (process.env.DOOTZ_DESKTOP === "1" && getRelayKey()) setPaused(false);
      await relay({ once: rest.includes("--once"), dry: rest.includes("--dry"), intervalSec: every >= 0 ? Number(rest[every + 1]) : 5 });
    } finally { release(); }
    return;
  }
  if (cmd === "join") {
    const [worker, code] = rest;
    if (!worker || !code) throw new Error("usage: dootz join <worker> <CODE>");
    validateKeyName(worker);
    const chat = findChatByCode(code);
    if (!chat) throw new Error(`No Codex chat contains '${code}'. Paste the join line into this chat first, then run the command from the same chat.`);
    const r = await call<Json>(cfg.url, null, "POST", "/join", { worker, code, tool: "codex", chat_id: chat.chatId, cwd: chat.cwd });
    saveWorkerKey(worker, String(r.token));
    console.log(`joined coditz as ${worker} (${r.role}); chat ${chat.chatId} bound. Next: dootz ${worker} next`);
    return;
  }

  // worker commands: dootz <worker> <action> ...
  const worker = cmd;
  const [action, ...args] = rest;
  if (action === "decide" && args.includes("--help")) { console.log(decideHelp); return; }
  if (action === "answer" && /^S\d+$/i.test(args[0] ?? "")) throw new Error(decisionAnswerNotice);
  const token = getWorkerKey(worker);
  if (!token) throw new Error(`No token for '${worker}'. Join first: dootz join ${worker} <CODE>`);
  await newSundarAskNotice(worker, token, cfg);
  if (action === "me") { console.log(JSON.stringify(await call(cfg.url, token, "GET", "/me"), null, 2)); return; }
  if (action === "card") {
    await stateCardCommand(args, <T,>(method: string, path: string, body?: unknown) => call<T>(cfg.url, token, method, path, body), console.log);
    return;
  }
  if (action === "watch") {
    const { collectSec, maxHours } = parseWatchOptions(args);
    const needed = await watchPlanner({
      planner: worker,
      collectSec,
      maxHours,
      statePath: join(HOME, "planner-watch.json"),
      api: (method, path, body) => call(cfg.url, token, method, path, body),
      print: printWatchBatch,
    });
    process.exitCode = needed ? 0 : 2;
    return;
  }
  if (action === "wait") {
    const i = args.indexOf("--max");
    const max = Math.min(Number(i >= 0 ? args[i + 1] : 300) || 300, 300);
    const r = await call<{ messages: Json[] }>(cfg.url, token, "GET", `/me/inbox?wait=${max}`);
    if (!r.messages.length) { console.log(`(no message in ${max}s) run again: dootz ${worker} wait`); return; }
    for (const msg of r.messages) console.log(`--- ${msg.kind}${msg.thread ? " " + msg.thread : ""} from ${msg.created_by ?? "coditz"} ---\n${msg.body}\n`);
    return;
  }
  if (action === "next") {
    const messages = await plannerMessages(worker, (method, path) => call(cfg.url, token, method, path), HOME)
      ?? await workerMessages(worker, (method, path, body) => call(cfg.url, token, method, path, body), HOME);
    if (messages) console.log(messages);
    const next = await call<Json>(cfg.url, token, "GET", "/me/next");
    if (next.thread || !messages) printThread(next);
    return;
  }
  if (action === "idea") { await ideaCommand(args, token, cfg, worker!); return; }
  if (action === "note-page") { await notePage(args, token, cfg); return; }
  if (action === "knowledge") { await knowledgeCommand(args[0], (method, path) => call(cfg.url, token, method, path), console.log); return; }
  if (["project", "tables", "table", "modules", "apis"].includes(action ?? "")) {
    await projectCommand(action!, args, (method, path, body) => call(cfg.url, token, method, path, body), worker!, console.log);
    return;
  }
  if (action === "todos") { await todoCommand([action, ...args], token, cfg, worker!); return; }
  if (action === "todo") { await todoCommand(args, token, cfg, worker!); return; }
  if (["asks", "reply", "propose", "cannot", "say-chat"].includes(action ?? "") || (action === "ask" && /^A\d+$/i.test(args[0] ?? ""))) {
    await chatAskCommand({ name: worker, action: action!, args, api: (method, path, body) => call(cfg.url, token, method, path, body), text: textArg, print: console.log });
    return;
  }
  // Planners (cos, tlabs, tcon …) run the team under their own name: board, post, say, thread, close, rework …
  if (PLANNER_COMMANDS.includes(action ?? "")) { await lead([action as string, ...args], { token, name: worker }); return; }
  // Planner only (coditz checks the role): record the owner's exact words, e.g. dootz cos raw sundar "<text>".
  if (action === "raw") {
    const [speaker, ...words] = args;
    if (!speaker || !words.length) throw new Error(`usage: dootz ${worker} raw <speaker> <exact text | --file path>`);
    await call<Json>(cfg.url, token, "POST", "/raw-log", { speaker, body: textArg(words) });
    console.log(`raw prompt recorded for ${speaker} (by ${worker})`);
    return;
  }
  const thread = args[0];
  if (!thread || !/^T?\d+$/i.test(thread)) throw new Error(`usage: dootz ${worker} ${action ?? "<action>"} <T#> ...`);
  const n = thread.toUpperCase().startsWith("T") ? thread.toUpperCase() : `T${thread}`;
  const usage = meter(HOME,cfg.url,worker,n);
  if (action === "claim") {
    const r = await call<Json>(cfg.url, token, "POST", `/threads/${n}/claim`);
    usage?.start();
    console.log(`${n} ${r.status}. Next: dootz ${worker} ack ${n} "starting"`);
    return;
  }
  const kind = KINDS[action ?? ""];
  if (!kind) throw new Error(`Unknown action '${action}'. See: dootz help`);
  const sent = kind === "report" ? await checkedReport(cfg.url, token, n, args.slice(1)) : { body: textArg(args.slice(1)) };
  if (!sent) return;
  const r = await call<Json>(cfg.url, token, "POST", `/threads/${n}/messages`, { kind, ...sent, usage:kind==="report"?usage?.reading():undefined });
  if(kind==="ack") usage?.start(true);
  if(kind==="report") usage?.finish();
  console.log(`${n} ${kind} sent; thread is ${r.status}`);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`dootz: ${(err as Error).message.replace(/\s+/g, " ").trim()}`);
  process.exit(1);
});
