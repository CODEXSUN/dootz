import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type InboxMessage = { kind: string; thread?: string | null; created_by?: string | null; body: string };
type Call = <T>(method: string, path: string) => Promise<T>;

export const formatMessages = (messages: InboxMessage[]) =>
  messages.map((m) => `--- ${m.kind}${m.thread ? " " + m.thread : ""} from ${m.created_by ?? "coditz"} ---\n${m.body}\n`).join("\n");

/**
 * Waiting messages of a planner, shown by `next`: a wake-up only says "run next", and /me/next knows tasks, not messages.
 * Reading takes them out of the inbox, so the full text is also kept in a file (a chat may cut long output).
 */
export async function plannerMessages(name: string, api: Call, home: string): Promise<string | null> {
  const me = await api<{ role: string }>("GET", "/me");
  if (!["planner", "junior_planner"].includes(me.role)) return null;
  const { messages } = await api<{ messages: InboxMessage[] }>("GET", "/me/inbox");
  if (!messages.length) return null;
  const text = formatMessages(messages);
  const dir = join(home, "inbox");
  const file = join(dir, `${name}-last.md`);
  let saved = "";
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, text);
    saved = ` Full text: ${file}`;
  } catch { /* the messages are still printed */ }
  return `${messages.length} message(s) for you. Act on them, oldest first.${saved}\n\n${text}`;
}

type WaitingMessage = InboxMessage & { id: number; created_at: string };
type CallWithBody = <T>(method: string, path: string, body?: unknown) => Promise<T>;
/** Words written to the worker himself. The other kinds (assign, answer, rework, close) stand on the task, and `next` shows the task. */
const DIRECT = ["nudge", "note"];
const FRESH_HOURS = 12;

export type HandoverTask = { number: string; title: string; may_read: boolean; commit?: string | null; report?: string | null; report_truncated?: boolean };
export function formatHandover(tasks: HandoverTask[]) {
  if (!tasks.length) return "";
  const lines = ["Finished tasks before this one:"];
  for (const task of tasks) {
    lines.push(`- ${task.number}: ${task.title}`);
    if (!task.may_read) continue;
    lines.push(`  Commit: ${task.commit || "none recorded"}`);
    lines.push(`  Report: ${task.report || "No report text found."}${task.report_truncated ? "…" : ""}`);
  }
  return lines.join("\n");
}

export const formatWarnings = (warnings: string[]) => warnings.length ? `Warnings:\n${warnings.map((warning) => `- ${warning}`).join("\n")}` : "";

/**
 * Waiting messages of a worker, shown by `next` beside his task. Without them a woken worker says "nothing is ready"
 * while somebody waits for his answer. Older ones are not shown as work: they are only counted.
 */
export async function workerMessages(name: string, api: CallWithBody, home: string, now = Date.now()): Promise<string | null> {
  const me = await api<{ role: string }>("GET", "/me");
  if (me.role !== "worker") return null;
  const { messages } = await api<{ messages: WaitingMessage[] }>("GET", "/me/inbox?peek=1");
  const direct = messages.filter((m) => DIRECT.includes(m.kind));
  if (!direct.length) return null;
  const fresh = direct.filter((m) => now - new Date(m.created_at).getTime() <= FRESH_HOURS * 3_600_000);
  const old = direct.length - fresh.length;
  const at = (m: WaitingMessage) => new Date(m.created_at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const body = fresh.map((m) => `--- ${m.kind}${m.thread ? " " + m.thread : ""} from ${m.created_by ?? "coditz"}, ${at(m)} ---\n${m.body}\n`).join("\n");
  let saved = "";
  try {
    mkdirSync(join(home, "inbox"), { recursive: true });
    const file = join(home, "inbox", `${name}-last.md`);
    writeFileSync(file, formatMessages(direct));
    saved = ` Full text: ${file}`;
  } catch { /* the messages are still printed */ }
  await api("POST", "/me/inbox/confirm", { ids: direct.map((m) => m.id) });
  const lines = [];
  if (fresh.length) lines.push(`${fresh.length} message(s) for you, oldest first. Look at the time: a later message or your task may have replaced an earlier one.`);
  if (old) lines.push(`${old} message(s) older than ${FRESH_HOURS} hours are only in the file. Do not start work from them.`);
  return `${lines.join("\n")}${saved}${body ? "\n\n" + body : ""}`;
}
