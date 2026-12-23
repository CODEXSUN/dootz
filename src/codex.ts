// Codex adapter: find a chat by join code, deliver with `codex queue --resume`, confirm in the session file.
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

export const sessionsRoot = () => join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions");
export type ChatOwnership = "free" | "held" | "unknown";

/** Read-only probe of Codex's per-thread writer lock. Never mutate the lock file. */
export function chatOwnership(chatId: string): ChatOwnership {
  const file = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "thread-writer-locks", `${chatId}.lock`);
  if (!existsSync(file)) return "free";
  try {
    const fd = openSync(file, "r");
    try { readSync(fd, Buffer.alloc(1), 0, 1, 0); }
    finally { closeSync(fd); }
    return "free";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EBUSY" ? "held" : "unknown";
  }
}

function allSessionFiles(): string[] {
  const root = sessionsRoot();
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (UUID.test(e.name)) out.push(p);
    }
  };
  walk(root);
  return out;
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

export const codexRemote = () => process.env.CODEX_REMOTE ?? "ws://127.0.0.1:4599";

async function ready(remote: string): Promise<boolean> {
  const u = new URL(remote);
  u.protocol = u.protocol === "wss:" ? "https:" : "http:";
  u.pathname = "/readyz";
  try { return (await fetch(u, { signal: AbortSignal.timeout(1_500) })).ok; } catch { return false; }
}

/** Make sure a local Codex app-server is listening (needed to resume chats). Loopback only. */
export async function ensureAppServer(): Promise<string> {
  const remote = codexRemote();
  if (await ready(remote)) return "app-server ready";
  const host = new URL(remote).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error(`app-server at ${remote} is not reachable`);
  const { exe, pre } = codexCommand();
  const child = spawn(exe, [...pre, "app-server", "--listen", remote], { windowsHide: true, stdio: "ignore", detached: true });
  child.unref();
  for (let i = 0; i < 40; i++) {
    if (await ready(remote)) return `app-server started on ${remote}`;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`app-server did not start on ${remote}`);
}

/** Queue a message into the bound chat and ask Codex to resume it through the local app-server. */
export async function deliverCodex(chatId: string, message: string, cwd: string): Promise<string> {
  const { exe, pre } = codexCommand();
  // Queue only (no --resume): the CLI resume keeps our app-server as the chat writer ("open in another app").
  const args = [...pre, "queue", "--thread", chatId, "--message", message];
  const opts = { windowsHide: true, timeout: 60_000, maxBuffer: 512 * 1024, ...(cwd && existsSync(cwd) ? { cwd } : { cwd: dirname(exe) }) };
  const owner = chatOwnership(chatId);
  if (owner === "unknown") throw new Error("unknown owner");
  if (owner === "held") {
    await run(exe, args, opts);
    return "queued; window runs it";
  }
  // The app-server starts the turn. If it is down the message only sits queued, so make sure it runs
  // and treat a failed resume as a failed wake (never report it as delivered).
  await ensureAppServer();
  try {
    const { stdout, stderr } = await run(exe, args, opts);
    try {
      const wake = await resumeAndRelease(chatId);
      return `${stdout}\n${stderr}\n${wake}`.replaceAll(message, "[message]").trim().slice(0, 400);
    } catch (e) {
      const why = (e as Error).message;
      // The Codex window (or another client) owns the chat: it runs queued messages itself. Delivered.
      if (/active writer/i.test(why)) return `${stdout}\nqueued; chat is open in the Codex window, which runs it`.trim().slice(0, 400);
      throw new Error(`queued, but the chat was not started: ${why}`);
    }
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const out = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.replaceAll(message, "[message]");
    if (/queued/i.test(out)) return out.trim().slice(0, 400);
    throw new Error((out.trim() || e.message || "codex queue failed").slice(0, 400));
  }
}

/** Confirm the message reached the chat: its marker appears in a user message of the session file. */
export function confirmInChat(chatId: string, marker: string): boolean {
  for (const file of recentSessionFiles(72)) {
    if (!file.toLowerCase().includes(chatId)) continue;
    return userMessageHas(readFileSync(file, "utf8").split(/\r?\n/), marker);
  }
  return false;
}

/** Live chat state from its session file: running (turn in progress) or idle (turn finished), with seconds since last write. */
export function chatState(chatId: string): { state: "running" | "idle" | "unknown"; quietSec: number } {
  for (const file of allSessionFiles()) {
    if (!file.toLowerCase().includes(chatId)) continue;
    const tail = readFileSync(file, "utf8").slice(-20_000);
    const complete = tail.trimEnd().split(/\r?\n/).at(-1);
    let quietSec = -1;
    try {
      const row = JSON.parse(complete ?? "");
      const raw = row.timestamp;
      const ts = typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : NaN;
      if (Number.isFinite(ts)) quietSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    } catch {}
    // a turn stopped by hand ends with turn_aborted, not task_complete: that chat is idle too
    const done = Math.max(tail.lastIndexOf("\"task_complete\""), tail.lastIndexOf("\"turn_aborted\""));
    const started = Math.max(tail.lastIndexOf("\"task_started\""), tail.lastIndexOf("\"user_message\""));
    return { state: done > started ? "idle" : "running", quietSec };
  }
  return { state: "unknown", quietSec: -1 };
}

/** Wake the chat the way old zuno did: resume over a short-lived socket with thread_unload_delay_secs=2,
 *  then close it, so Codex releases the writer as soon as the turn is idle. Returns the thread status. */
export function resumeAndRelease(threadId: string, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(codexRemote());
    let done = false;
    const finish = (err?: Error, status?: string) => {
      if (done) return; done = true; clearTimeout(t);
      try { ws.close(); } catch {}
      if (err) reject(err); else resolve(`resumed (${status})`);
    };
    const t = setTimeout(() => finish(new Error("resume timeout")), timeoutMs);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "dootz", title: "dootz", version: "1.0.1" }, capabilities: null } })));
    ws.addEventListener("message", (ev) => {
      let r: { id?: number; error?: { message?: string }; result?: { thread?: { status?: { type?: string } } } };
      try { r = JSON.parse(String(ev.data)); } catch { return; }
      if (r.id === 1) {
        if (r.error) return finish(new Error(r.error.message ?? "initialize failed"));
        ws.send(JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} }));
        ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "thread/resume", params: { threadId, excludeTurns: true, config: { thread_unload_delay_secs: 2 } } }));
      } else if (r.id === 2) {
        if (r.error) return finish(new Error(r.error.message ?? "resume failed"));
        finish(undefined, r.result?.thread?.status?.type ?? "unknown");
      }
    });
    ws.addEventListener("error", () => finish(new Error("app-server socket failed")));
  });
}
