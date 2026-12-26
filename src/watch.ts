import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { NotReachable, type Json } from "./coditz.ts";

export type PendingDelivery = {
  id: number;
  worker: string;
  thread_id?: number | null;
  thread?: string | null;
  kind: string;
  body: string;
  created_by?: string;
  sender_role?: string | null;
};
type ThreadInfo = { number?: string; title?: string; worker?: string | null; created_by?: string; status?: string };
type BoardWorker = { name: string; role?: string; thread?: ThreadInfo | null };
type Board = { workers: BoardWorker[]; open?: ThreadInfo[] };
type HealthWorker = { name: string; state: string; thread?: { number?: string; title?: string; status?: string } | null };
type WatchApi = <T = Json>(method: string, path: string, body?: unknown) => Promise<T>;

export type WatchItem = {
  kind: string;
  thread: string | null;
  worker: string;
  title: string;
  body: string;
  fullText: boolean;
  deliveryId?: number;
  stuckKey?: string;
};

const QUIET_KINDS = new Set(["ack", "progress", "note", "mention"]);
export function parseWatchOptions(args: string[]) {
  let collectSec = 300;
  let maxHours = 8;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    const raw = args[++index];
    if (raw === undefined || raw.startsWith("--")) throw new Error("usage: dootz <planner> watch [--collect 300] [--max-hours 8]");
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(`${flag} must be a number`);
    if (flag === "--collect" && value >= 0 && value <= 300) collectSec = value;
    else if (flag === "--max-hours" && value > 0) maxHours = value;
    else throw new Error(`${flag} is out of range`);
  }
  return { collectSec, maxHours };
}

export function plannerNeedsMessage(message: Pick<PendingDelivery, "kind" | "created_by">, senderRole?: string): boolean {
  const kind = message.kind.toLowerCase();
  if (QUIET_KINDS.has(kind)) return false;
  if (["report", "question", "queue", "relay-alert"].includes(kind)) return true;
  if (kind === "nudge") {
    const sender = String(message.created_by ?? "").toLowerCase();
    return sender === "sundar" || ["owner", "planner", "junior_planner"].includes(String(senderRole ?? "").toLowerCase()) || !sender || !senderRole;
  }
  return true;
}

function safeText(value: unknown) { return String(value ?? "").replace(/\s+/g, " ").trim(); }
function readSeen(path: string, planner: string): Set<string> {
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as Record<string, string[]>;
    return new Set(Array.isArray(data[planner]) ? data[planner] : []);
  } catch { return new Set(); }
}
function saveSeen(path: string, planner: string, seen: Set<string>) {
  mkdirSync(dirname(path), { recursive: true });
  let data: Record<string, string[]> = {};
  try { if (existsSync(path)) data = JSON.parse(readFileSync(path, "utf8")) as Record<string, string[]>; } catch { /* A broken watch record must not hide current work. */ }
  data[planner] = [...seen].sort();
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(data), "utf8");
  renameSync(temporary, path);
}

function printBody(item: WatchItem, planner: string) {
  if (!item.fullText) return "";
  // A direct message has no thread to read it again, and it is marked as read: never cut it.
  const limit = item.thread && item.kind.toLowerCase() !== "ask" ? 4_000 : Number.POSITIVE_INFINITY;
  const body = item.body.slice(0, limit);
  const more = item.body.length > limit ? `\n[Report or question continues. Run: dootz ${planner} thread ${item.thread ?? ""}]` : "";
  return `\n${body}${more}`;
}
export function formatWatchBatch(planner: string, items: WatchItem[]) {
  const lines = items.map((item) => {
    // Only a message that sundar really sent may read as an answer of sundar; anybody can write these words.
    const decision = item.kind.toLowerCase() === "nudge" && !item.thread && item.worker === "sundar" && item.body.match(/^sundar answered (S\d+):\s*([\s\S]*)/i);
    if (decision) return `nudge ${decision[1]} — sundar answered: ${safeText(decision[2])}`;
    const line = `${item.kind} ${item.thread ?? "—"} worker=${safeText(item.worker) || "—"} title=${safeText(item.title) || "(no title)"}`;
    const detail = item.fullText ? printBody(item, planner) : item.body ? ` — ${safeText(item.body).slice(0, 180)}` : "";
    return `${line}${detail}`;
  });
  return lines.join("\n");
}

export async function watchPlanner(options: {
  planner: string;
  collectSec: number;
  maxHours: number;
  statePath: string;
  api: WatchApi;
  print: (text: string) => Promise<void>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<boolean> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const expiresAt = now() + options.maxHours * 3_600_000;
  let seenStuck = readSeen(options.statePath, options.planner);
  const batch = new Map<string, WatchItem>();
  let collectUntil: number | null = null;
  let questionUntil: number | null = null;

  const addItem = (key: string, item: WatchItem) => {
    if (batch.has(key)) return false;
    const first = batch.size === 0;
    batch.set(key, item);
    if (first) collectUntil = now() + options.collectSec * 1_000;
    if (item.kind === "question") {
      questionUntil = Math.min(questionUntil ?? Number.POSITIVE_INFINITY, now() + 60_000);
      collectUntil = Math.min(collectUntil ?? Number.POSITIVE_INFINITY, questionUntil);
    }
    if (["ask", "reminder"].includes(item.kind.toLowerCase())) collectUntil = now();
    return true;
  };

  const inspectStuck = (board: Board, health: HealthWorker[]) => {
    const workers = new Map(board.workers.map((worker) => [worker.name, worker]));
    const active = new Set<string>();
    const current = new Map<string, WatchItem>();
    for (const worker of health) {
      const thread = workers.get(worker.name)?.thread;
      if (!thread?.number || thread.created_by !== options.planner || !["claimed", "working"].includes(String(thread.status))) continue;
      const key = thread.number;
      if (worker.state !== "stuck") continue;
      active.add(key);
      current.set(key, { kind: "stuck", thread: key, worker: worker.name, title: thread.title ?? worker.thread?.title ?? "", body: "", fullText: false, stuckKey: key });
    }
    const pruned = new Set([...seenStuck].filter((key) => active.has(key)));
    if (pruned.size !== seenStuck.size) { seenStuck = pruned; saveSeen(options.statePath, options.planner, seenStuck); }
    let added = false;
    for (const [key, item] of current) if (!seenStuck.has(key)) added = addItem(`stuck:${key}`, item) || added;
    return added;
  };

  let away = false;
  const log = (message: string) => process.stderr.write(`${message}\n`);
  const retryable = (error: unknown) => error instanceof NotReachable || /^coditz 5\d\d\b/.test(String(error instanceof Error ? error.message : error));
  const fatal = (error: unknown): never => { throw new Error(`Planner watch failed. ${error instanceof Error ? error.message : String(error)}`); };

  while (now() < expiresAt) {
    if (batch.size && collectUntil !== null && now() >= collectUntil) break;
    const until = Math.min(expiresAt, collectUntil ?? Number.POSITIVE_INFINITY);
    const waitSec = Math.max(0, Math.min(25, (until - now()) / 1_000));
    let pending: PendingDelivery[], board: Board, health: HealthWorker[];
    try {
      const inbox = await options.api<{ messages: PendingDelivery[] }>("GET", `/me/inbox?peek=1&wait=${Math.floor(waitSec)}`);
      pending = inbox.messages;
      [board, health] = await Promise.all([options.api<Board>("GET", "/board"), options.api<HealthWorker[]>("GET", "/worker-health")]);
      if (away) { log("Coditz is back; planner watch resumed."); away = false; }
    } catch (error) {
      if (!retryable(error)) fatal(error);
      if (!away) { log("Coditz is unavailable; planner watch will retry."); away = true; }
      await sleep(Math.min(3_000, Math.max(1, expiresAt - now())));
      continue;
    }
    const eligible = pending.filter((message) => plannerNeedsMessage(message, message.sender_role ?? undefined))
      .filter((message) => !batch.has(`delivery:${message.id}`));

    let added = false;
    if (eligible.length) {
      const details = new Map([...board.workers.flatMap((worker) => worker.thread ? [worker.thread] : []), ...(board.open ?? [])].map((thread) => [thread.number, thread]));
      for (const message of eligible) {
        const id = Number(message.thread_id ?? String(message.thread ?? "").replace(/^T/i, ""));
        const thread = details.get(message.thread ?? `T${id}`);
        const printsFullText = ["report", "question", "nudge", "ask", "reminder"].includes(message.kind.toLowerCase());
        added = addItem(`delivery:${message.id}`, {
          kind: message.kind,
          thread: message.thread ?? (id > 0 ? `T${id}` : null),
          worker: thread?.worker ?? message.created_by ?? message.worker ?? "",
          title: thread?.title ?? (id > 0 ? `T${id}` : safeText(message.body).slice(0, 100)),
          body: message.body,
          fullText: printsFullText,
          deliveryId: message.id,
        }) || added;
      }
    }

    added = inspectStuck(board!, health!) || added;
    if (batch.size && collectUntil !== null && now() >= collectUntil) break;
    if (pending.length && !added) await sleep(Math.min(3_000, Math.max(1, Math.min(expiresAt, collectUntil ?? expiresAt) - now())));
    else if (!pending.length && collectUntil !== null) await sleep(Math.min(100, Math.max(1, collectUntil - now())));
  }

  if (!batch.size) return false;
  let items = [...batch.values()];
  if (items.some(item => item.kind === "reminder")) {
    // A reply or review can supersede a reminder after it enters the batch.
    try {
      const inbox = await options.api<{ messages: PendingDelivery[] }>("GET", "/me/inbox?peek=1&wait=0");
      const pending = new Set(inbox.messages.map(item => Number(item.id)));
      items = items.filter(item => item.kind !== "reminder" || pending.has(Number(item.deliveryId)));
    } catch (error) {
      if (!retryable(error)) fatal(error);
      items = items.filter(item => item.kind !== "reminder");
    }
  }
  if (!items.length) return false;
  await options.print(formatWatchBatch(options.planner, items));
  for (const item of items) if (item.stuckKey) seenStuck.add(item.stuckKey);
  if (items.some((item) => item.stuckKey)) saveSeen(options.statePath, options.planner, seenStuck);
  const ids = items.flatMap((item) => item.deliveryId === undefined ? [] : [item.deliveryId]);
  if (ids.length) {
    try { await options.api("POST", "/me/inbox/confirm", { ids }); }
    catch (error) {
      if (!retryable(error)) fatal(error);
      log("Coditz is unavailable. Printed messages may appear again when watch restarts.");
    }
  }
  return true;
}
