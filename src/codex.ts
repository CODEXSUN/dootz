// Codex adapter: find a chat by join code, see who owns it, wake it without taking it over.
import { execFile } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

export const sessionsRoot = () => join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions");

export type ChatOwner = "free" | "held" | "unknown";
/** Who writes to this chat now? Codex holds a lock on <chat>.lock while a window or app-server has the chat loaded.
 *  Read-only check: reading a locked file gives EBUSY. A lock file without a lock means nothing. */
export function chatOwner(chatId: string): ChatOwner {
  const file = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "thread-writer-locks", `${chatId.toLowerCase()}.lock`);
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    readSync(fd, Buffer.alloc(1), 0, 1, 0);
    return "free";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? "free" : code === "EBUSY" ? "held" : "unknown";
  } finally { if (fd !== undefined) closeSync(fd); }
}

const sessionPaths = new Map<string, string>();
/** Session file of one chat, found by its id. The file date is not used: Windows does not update it while Codex has the file open. */
function sessionFile(chatId: string): string | null {
  const id = chatId.toLowerCase();
  const known = sessionPaths.get(id);
  if (known && existsSync(known)) return known;
  if (!existsSync(sessionsRoot())) return null;
  const hit = readdirSync(sessionsRoot(), { recursive: true }).map(String).find((f) => f.toLowerCase().endsWith(`${id}.jsonl`));
  if (!hit) return null;
  sessionPaths.set(id, join(sessionsRoot(), hit));
  return join(sessionsRoot(), hit);
}

/** Session files changed in the last `hours`, newest first. */
function recentSessionFiles(hours = 48): string[] {
  const root = sessionsRoot();
  if (!existsSync(root)) return [];
  const since = Date.now() - hours * 3_600_000;
  const out: { path: string; mtime: number }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (UUID.test(e.name)) {
        const m = statSync(p).mtimeMs;
        if (m >= since) out.push({ path: p, mtime: m });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => b.mtime - a.mtime).map((x) => x.path);
}

/** True when a user message in the session contains `text`. */
function userMessageHas(lines: string[], text: string): boolean {
  for (const line of lines) {
    if (!line.includes(text)) continue;
    try {
      const r = JSON.parse(line);
      const p = r?.payload;
      if (r?.type === "response_item" && p?.role === "user") return true;
      if (r?.type === "event_msg" && p?.type === "user_message") return true;
    } catch { /* partial line */ }
  }
  return false;
}

/** Find the newest Codex chat whose user messages contain the join code. */
export const findChatByCode = (code: string) => findChatByText(code);

/** Find the newest Codex chat whose user messages contain `text`. */
export function findChatByText(code: string): { chatId: string; cwd: string } | null {
  for (const file of recentSessionFiles()) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    if (!userMessageHas(lines, code)) continue;
    let chatId = file.match(UUID)![1].toLowerCase();
    let cwd = "";
    try {
      const meta = JSON.parse(lines[0]);
      if (meta?.type === "session_meta") {
        chatId = String(meta.payload?.id ?? chatId).toLowerCase();
        cwd = String(meta.payload?.cwd ?? "");
      }
    } catch { /* keep file-name id */ }
    return { chatId, cwd };
  }
  return null;
}

/** Locate the Codex CLI without a shell (handles the npm .cmd shim on Windows). */
export function codexCommand(): { exe: string; pre: string[] } {
  const custom = process.env.CODEX_EXE;
  if (custom) return custom.endsWith(".js") ? { exe: process.execPath, pre: [custom] } : { exe: custom, pre: [] };
  const pathDirs = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":");
  for (const dir of pathDirs) {
    const js = join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
    if (existsSync(js)) return { exe: process.execPath, pre: [js] };
    const exe = join(dir, process.platform === "win32" ? "codex.exe" : "codex");
    if (existsSync(exe) && statSync(exe).isFile()) return { exe, pre: [] };
  }
  throw new Error("Codex CLI not found. Set CODEX_EXE.");
}

const powershell = (command: string) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { windowsHide: true, timeout: 20_000 });

/** Is the Codex desktop app open? (Its program is called ChatGPT.exe, so the folder decides.) */
export async function codexAppOpen(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const home = process.env.CODEX_HOME; // the app works on the normal folder; chats of another folder (tests) are not in it
  if (home && resolve(home).toLowerCase() !== join(homedir(), ".codex").toLowerCase()) return false;
  try {
    const { stdout } = await powershell("@(Get-Process ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\\OpenAI.Codex_*' }).Count");
    return Number(stdout.trim()) > 0;
  } catch { return false; }
}

/** Ask the Codex app to load a chat: codex://threads/<id> is its documented link. */
async function openChatLink(chatId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new Error("not a Codex chat id");
  await powershell(`Start-Process 'codex://threads/${chatId}'`);
}

export type WindowDeps = { appOpen: () => Promise<boolean>; open: (chatId: string) => Promise<void>; ownerOf: (chatId: string) => ChatOwner; tries: number; pauseMs: number };
const windowDeps: WindowDeps = { appOpen: codexAppOpen, open: openChatLink, ownerOf: chatOwner, tries: 20, pauseMs: 500 };

/** The window comes first: with the Codex app open, let it load a chat nobody holds. If we took the chat ourselves,
 *  the person would see "open in another app". Returns "closed" when the app is not running; throws when it did not take the chat. */
export async function openInWindow(chatId: string, deps: Partial<WindowDeps> = {}): Promise<"held" | "closed"> {
  const d = { ...windowDeps, ...deps };
  if (!(await d.appOpen())) return "closed";
  await d.open(chatId);
  for (let i = 0; i < d.tries; i++) {
    if (d.ownerOf(chatId) === "held") return "held";
    await new Promise((r) => setTimeout(r, d.pauseMs));
  }
  throw new Error("Codex is open but did not load this chat. Open the chat once in Codex.");
}

/** The Codex app is closed: the wake waits. A chat that the open app cannot load is a failure instead: trying again would make the window jump each time. */
export class DesktopUnavailable extends Error {}

/** Only Desktop runs turns. The queue process exits after one submission and never owns the writer. */
export async function deliverCodex(chatId: string, message: string, cwd: string, deps: Partial<WindowDeps> = {}): Promise<string> {
  const d = { ...windowDeps, ...deps };
  if (!/^[0-9a-f-]{36}$/i.test(chatId)) throw new Error("not a Codex chat id");
  const owner = d.ownerOf(chatId);
  if (owner === "unknown") throw new Error("chat owner unknown: not touched");
  if (owner === "free") {
    if ((await openInWindow(chatId, d)) === "closed") throw new DesktopUnavailable("Waiting for Codex Desktop");
  } else if (!(await d.appOpen())) {
    throw new DesktopUnavailable("Waiting for Codex Desktop");
  }
  if (d.ownerOf(chatId) !== "held") throw new DesktopUnavailable("Waiting for Desktop to load the chat");
  const { exe, pre } = codexCommand();
  const args = [...pre, "queue", "--thread", chatId, "--message", message];
  const opts = { windowsHide: true, timeout: 60_000, maxBuffer: 512 * 1024, ...(cwd && existsSync(cwd) ? { cwd } : { cwd: dirname(exe) }) };
  try { await run(exe, args, opts); }
  catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    throw new Error((`${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim() || e.message || "codex queue failed").replaceAll(message, "[message]").slice(0, 400));
  }
  return owner === "held" ? "queued; the Codex window runs it" : "queued; opened in the Codex window";
}

export type ChatState = { state: "running" | "idle" | "unknown"; quietSec: number; lastAt: number };
/** Live chat state from the end of its session file: running or idle, and the time of the last complete line. */
export function chatState(chatId: string, now = Date.now()): ChatState {
  const file = sessionFile(chatId);
  if (!file) return { state: "unknown", quietSec: -1, lastAt: 0 };
  const fd = openSync(file, "r");
  let tail: string;
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, 512 * 1024));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    tail = buf.toString("utf8");
  } finally { closeSync(fd); }
  let lastAt = 0;
  let state: "running" | "idle" = "running"; // no start or end in this part: one long turn
  for (const line of tail.split("\n").reverse()) {
    let r: { timestamp?: string; type?: string; payload?: { type?: string } };
    try { r = JSON.parse(line); } catch { continue; } // half a line at either end
    if (!lastAt) lastAt = Date.parse(r.timestamp ?? "") || 0;
    const kind = r.type === "event_msg" ? r.payload?.type : undefined;
    // a turn stopped by hand ends with turn_aborted, not task_complete: that chat is idle too
    if (kind === "task_complete" || kind === "turn_aborted") { state = "idle"; break; }
    if (kind === "task_started" || kind === "user_message") break;
  }
  if (!lastAt) return { state: "unknown", quietSec: -1, lastAt: 0 };
  return { state, quietSec: Math.max(0, Math.round((now - lastAt) / 1000)), lastAt };
}
