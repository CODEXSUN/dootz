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
