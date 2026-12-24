import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Json } from "./coditz.ts";

export type PendingDelivery = {
  id: number;
  worker: string;
  thread_id?: number | null;
  thread?: string | null;
  kind: string;
  body: string;
  created_by?: string;
};
type ThreadInfo = { number?: string; title?: string; worker?: string | null; created_by?: string; status?: string };
type BoardWorker = { name: string; role?: string; thread?: ThreadInfo | null };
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
    return sender === "sundar" || ["owner", "planner"].includes(String(senderRole ?? "").toLowerCase()) || !sender || !senderRole;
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
  const limit = 4_000;
  const body = item.body.slice(0, limit);
  const more = item.body.length > limit ? `\n[Report or question continues. Run: dootz ${planner} thread ${item.thread ?? ""}]` : "";
  return `\n${body}${more}`;
}
export function formatWatchBatch(planner: string, items: WatchItem[]) {
  const lines = items.map((item) => {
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
    return true;
  };

  const inspectStuck = async () => {
    const board = await options.api<{ workers: BoardWorker[] }>("GET", "/board");
    const health = await options.api<HealthWorker[]>("GET", "/worker-health");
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

  while (now() < expiresAt) {
    if (batch.size && collectUntil !== null && now() >= collectUntil) break;
    const until = Math.min(expiresAt, collectUntil ?? Number.POSITIVE_INFINITY);
    const waitSec = Math.max(0, Math.min(25, (until - now()) / 1_000));
    let pending: PendingDelivery[] = [];
    try { pending = await options.api<PendingDelivery[]>("GET", `/deliveries/pending?wait=${waitSec}`); }
    catch {
      if (now() < expiresAt && (!batch.size || now() < (collectUntil ?? expiresAt))) await sleep(Math.min(3_000, Math.max(1, expiresAt - now())));
      if (batch.size && collectUntil !== null && now() >= collectUntil) break;
      continue;
    }

    const own = pending.filter((message) => message.worker === options.planner);
    let senderById = new Map<number, string>();
    let roleByName = new Map<string, string>();
    try {
      if (own.some((message) => message.kind.toLowerCase() === "nudge")) {
        const [deliveries, board] = await Promise.all([
          options.api<Array<{ id: number; created_by?: string }>>("GET", "/deliveries?status=pending"),
          options.api<{ workers: BoardWorker[] }>("GET", "/board"),
        ]);
        senderById = new Map(deliveries.map((item) => [Number(item.id), String(item.created_by ?? "")]));
        roleByName = new Map(board.workers.map((worker) => [worker.name.toLowerCase(), String(worker.role ?? "").toLowerCase()]));
      }
    } catch { /* Unknown sender details fail open so a senior message cannot be hidden. */ }
    const eligible = own.map((message) => {
      const createdBy = message.created_by ?? senderById.get(message.id) ?? "";
      return { ...message, created_by: createdBy };
    }).filter((message) => plannerNeedsMessage(message, roleByName.get(String(message.created_by ?? "").toLowerCase())))
      .filter((message) => !batch.has(`delivery:${message.id}`));

    let added = false;
    if (eligible.length) {
      const details = new Map<number, ThreadInfo>();
      const threadIds = [...new Set(eligible.map((message) => Number(message.thread_id ?? String(message.thread ?? "").replace(/^T/i, ""))).filter((id) => Number.isInteger(id) && id > 0))];
      await Promise.all(threadIds.map(async (id) => {
        try { details.set(id, await options.api<ThreadInfo>("GET", `/threads/${id}`)); } catch { /* Keep the delivery summary if thread details are unavailable. */ }
      }));
      for (const message of eligible) {
        const id = Number(message.thread_id ?? String(message.thread ?? "").replace(/^T/i, ""));
        const thread = details.get(id);
        const isReportOrQuestion = ["report", "question"].includes(message.kind.toLowerCase());
        added = addItem(`delivery:${message.id}`, {
          kind: message.kind,
          thread: message.thread ?? (id > 0 ? `T${id}` : null),
          worker: thread?.worker ?? message.created_by ?? message.worker,
          title: thread?.title ?? (id > 0 ? `T${id}` : safeText(message.body).slice(0, 100)),
          body: message.body,
          fullText: isReportOrQuestion,
          deliveryId: message.id,
        }) || added;
      }
    }

    try { added = await inspectStuck() || added; } catch { /* Health may be unavailable while Coditz is restarting. */ }
    if (batch.size && collectUntil !== null && now() >= collectUntil) break;
    if (pending.length && !added) await sleep(Math.min(batch.size ? 1_000 : 25_000, Math.max(1, expiresAt - now())));
    else if (!pending.length && collectUntil !== null) await sleep(Math.min(100, Math.max(1, collectUntil - now())));
  }

  if (!batch.size) return false;
  const items = [...batch.values()];
  await options.print(formatWatchBatch(options.planner, items));
  for (const item of items) if (item.stuckKey) seenStuck.add(item.stuckKey);
  if (items.some((item) => item.stuckKey)) saveSeen(options.statePath, options.planner, seenStuck);
  const ids = items.flatMap((item) => item.deliveryId === undefined ? [] : [item.deliveryId]);
  await Promise.all(ids.map((id) => options.api("POST", `/deliveries/${id}/status`, { status: "confirmed", detail: "planner watch printed" }).catch(() => undefined)));
  return true;
}
