import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "dootz-wake-"));
process.env.CODEX_HOME = join(root, "codex");
process.env.DOOTZ_HOME = join(root, "dootz");
process.env.CODEX_EXE = join(root, "fake-codex.js");
const calls = join(root, "calls.txt");
writeFileSync(process.env.CODEX_EXE, `require("fs").appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");`);
const sent = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : []);
const { chatOwner, chatState, deliverCodex } = await import("../src/codex.ts");
const { claimReminder, loadReminders, loadWakes, pruneReminders, saveReminders, saveWakes, shouldRemind, whyNotWake, WAKE_EVERY_MS } = await import("../src/wake.ts");

let n = 0;
const chatId = () => `01a2aaaa-bbbb-7ccc-8ddd-${String(++n).padStart(12, "0")}`;
const line = (type: string, at: number) => JSON.stringify({ timestamp: new Date(at).toISOString(), type: "event_msg", payload: { type } });
function session(id: string, lines: string[], end = "\n") {
  const dir = join(process.env.CODEX_HOME!, "sessions", "2026", "12", "23");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `rollout-2026-12-23T10-00-00-${id}.jsonl`);
  writeFileSync(f, lines.join("\n") + end);
  return f;
}
const lockFile = (id: string) => {
  const dir = join(process.env.CODEX_HOME!, "thread-writer-locks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.lock`), "");
  return join(dir, `${id}.lock`);
};
/** Hold a real Windows lock from another process, as Codex does. */
async function hold(id: string) {
  const ps = `$f=[IO.File]::Open('${lockFile(id)}','Open','ReadWrite','ReadWrite'); $f.Lock(0,1); 'held'; [Console]::In.ReadLine() | Out-Null`;
  const p = spawn("powershell.exe", ["-NoProfile", "-Command", ps], { stdio: ["pipe", "pipe", "inherit"] });
  await new Promise((r) => p.stdout.once("data", r));
  return async () => { const gone = new Promise((r) => p.once("exit", r)); p.stdin.end("\n"); await gone; };
}
/** Fake app-server: /readyz plus a tiny WebSocket. */
async function appServer(answer: "ok" | "error" | "silent") {
  const seen: string[] = [];
  let closed = 0;
  const s: Server = createServer((_q, r) => r.end("ok"));
  s.on("upgrade", (q, sock) => {
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`);
    const send = (o: unknown) => { const b = Buffer.from(JSON.stringify(o)); sock.write(Buffer.concat([Buffer.from([0x81, b.length]), b])); };
    let buf = Buffer.alloc(0);
    sock.on("error", () => {});
    sock.on("close", () => { closed++; });
    sock.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 6) {
        let len = buf[1]! & 127, at = 2;
        if (len === 126) { len = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + len)).map((x, i) => x ^ mask[i % 4]!);
        const op = buf[0]! & 15;
        buf = buf.subarray(at + 4 + len);
        if (op === 8) { sock.end(Buffer.from([0x88, 0])); return; }
        const m = JSON.parse(Buffer.from(body).toString("utf8")) as { id?: number; method: string };
        seen.push(m.method);
        if (m.id === 1) send({ id: 1, result: {} });
        if (m.id === 2 && answer !== "silent") send(answer === "ok" ? { id: 2, result: { thread: { status: { type: "active" } } } } : { id: 2, error: { message: "no such thread" } });
      }
    });
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  process.env.CODEX_REMOTE = `ws://127.0.0.1:${(s.address() as { port: number }).port}`;
  return { seen, closed: () => closed, stop: () => new Promise((r) => { s.close(r); s.closeAllConnections(); }) };
}
const noServer = () => { process.env.CODEX_REMOTE = "ws://codex.invalid:1"; }; // not loopback: ensureAppServer refuses at once

test("quiet time comes from the last line, not from the file date", () => {
  const id = chatId(), now = Date.now();
  const f = session(id, [line("task_started", now - 60_000), line("agent_message", now - 5_000)]);
  utimesSync(f, new Date(now - 6 * 3_600_000), new Date(now - 6 * 3_600_000));
  assert.deepEqual(chatState(id, now), { state: "running", quietSec: 5, lastAt: now - 5_000 });
});

test("a half written last line and an unknown chat", () => {
  const id = chatId(), now = Date.now();
  session(id, [line("task_started", now - 90_000), line("task_complete", now - 80_000), `{"timestamp":"2026`], "");
  assert.equal(chatState(id, now).state, "idle");
  assert.equal(chatState(id, now).quietSec, 80);
  assert.equal(chatState(chatId(), now).state, "unknown");
});

test("held chat: queued only, never resumed, no app-server needed", { skip: process.platform !== "win32" }, async () => {
  const id = chatId();
  const release = await hold(id);
  try {
    assert.equal(chatOwner(id), "held");
    noServer();
    const before = sent().length;
    assert.match(await deliverCodex(id, "hello", root), /window runs it/);
    assert.equal(sent().length, before + 1);
    assert.equal(sent().at(-1), `queue --thread ${id} --message hello`);
  } finally { await release(); }
  assert.equal(chatOwner(id), "free", "a lock file without a lock means nothing");
});

test("free chat: queued, resumed, connection closed", async () => {
  const id = chatId(), srv = await appServer("ok"), before = sent().length;
  assert.match(await deliverCodex(id, "hello", root), /resumed \(active\)/);
  for (let i = 0; i < 40 && !srv.closed(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(srv.seen, ["initialize", "initialized", "thread/resume"]);
  assert.equal(srv.closed(), 1);
  assert.equal(sent().length, before + 1);
  await srv.stop();
});

test("failed start: the line is queued once, also after more tries", async () => {
  const id = chatId(), srv = await appServer("error"), before = sent().length;
  for (let i = 0; i < 3; i++) await assert.rejects(deliverCodex(id, "hello", root), /not started: no such thread/);
  for (let i = 0; i < 40 && srv.closed() < 3; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(sent().length, before + 1);
  assert.equal(srv.closed(), 3);
  await srv.stop();
});

test("app-server down: nothing is left behind in the chat", async () => {
  noServer();
  const before = sent().length;
  await assert.rejects(deliverCodex(chatId(), "hello", root), /not reachable/);
  assert.equal(sent().length, before);
});

test("one rule for all wakes", () => {
  const now = 10_000_000_000, min = 60_000;
  const ask = (o: object) => whyNotWake({ kind: "message", newest: 5, chat: { state: "idle", quietSec: 300, lastAt: now - 5 * min }, owner: "held", now, ...o });
  assert.equal(ask({}), null);
  assert.equal(ask({ owner: "free" }), null);
  assert.match(ask({ owner: "unknown" })!, /owner/);
  for (const quietSec of [5, 3_600, 90_000]) assert.match(ask({ chat: { state: "running", quietSec, lastAt: now - quietSec * 1000 } })!, /busy/);
  assert.match(ask({ chat: { state: "unknown", quietSec: -1, lastAt: 0 } })!, /unknown/);
  // same messages: only after 15 minutes
  assert.match(ask({ last: { at: now - 14 * min, newest: 5 } })!, /already/);
  assert.equal(ask({ last: { at: now - WAKE_EVERY_MS, newest: 5 } }), null);
  // newer message: at once when the chat worked since the wake, not when the wake line still waits
  assert.equal(ask({ newest: 6, last: { at: now - 10 * min, newest: 5 } }), null);
  assert.match(ask({ newest: 6, last: { at: now - 2 * min, newest: 5 } })!, /still waiting/);
  // "continue" shares the same 15 minutes with message wakes
  assert.match(ask({ kind: "continue", newest: 0, last: { at: now - 10 * min, newest: 5 } })!, /15 minutes/);
  assert.equal(ask({ kind: "continue", newest: 0, last: { at: now - 16 * min, newest: 5 } }), null);
});

test("last wakes survive a restart", () => {
  saveWakes(new Map([["co1", { at: 123, newest: 9 }]]));
  assert.deepEqual(loadWakes().get("co1"), { at: 123, newest: 9 });
  writeFileSync(join(process.env.DOOTZ_HOME!, "wakes.json"), "{half");
  assert.equal(loadWakes().size, 0);
});

test("reminder and message wake never stand in the chat together", () => {
  const now = Date.now(), stopped = { state: "idle" as const, quietSec: 90, lastAt: now - 90_000 };
  assert.equal(claimReminder("co1:T1", "working", stopped, "held", new Map(), now, { at: now - 20_000, newest: 5 }), false, "a wake line still waits");
  assert.equal(claimReminder("co1:T1", "working", stopped, "held", new Map(), now, { at: now - 600_000, newest: 5 }), true, "the chat worked after that wake");
  assert.ok(whyNotWake({ kind: "message", newest: 6, chat: { ...stopped, quietSec: 120 }, owner: "held", last: { at: now, newest: 5 }, now: now + 30_000 }), "a message waits behind the reminder");
});

test("reminder once per open period; question closes it, answer and a later stop can remind again", () => {
  const now = Date.now(), stopped = { state: "idle" as const, quietSec: 60, lastAt: now - 60_000 };
  assert.equal(shouldRemind(stopped, now), true);
  assert.equal(shouldRemind({ ...stopped, quietSec: 59 }, now), false);
  assert.equal(shouldRemind({ ...stopped, state: "running" }, now), false);
  const seen = new Map();
  assert.equal(claimReminder("co1:T11", "working", stopped, "held", seen, now), true);
  saveReminders(seen);
  const afterRestart = loadReminders();
  assert.equal(claimReminder("co1:T11", "working", stopped, "held", afterRestart, now + 120_000), false, "a second stop or restart does not remind again");
  assert.equal(claimReminder("co1:T11", "waiting", stopped, "held", afterRestart, now + 120_000), false, "a question is not reminded");
  pruneReminders(afterRestart, new Set()); // /board answered with waiting; the open reminder window is over
  assert.equal(claimReminder("co1:T11", "working", stopped, "held", afterRestart, now + 180_000), true, "after the question is answered, a later stop gets one reminder");
  assert.equal(claimReminder("co1:T11", "working", stopped, "held", afterRestart, now + 240_000), false, "that new stop is still only reminded once");
  pruneReminders(afterRestart, new Set()); // reported/review, closed, removed, or held
  for (const status of ["review", "reported", "held", "closed"]) assert.equal(claimReminder(`co1:${status}`, status, stopped, "held", afterRestart, now), false);
  assert.equal(claimReminder("co1:T12", "claimed", stopped, "held", afterRestart, now + 120_000), true, "a new task gets one reminder");
  assert.equal(claimReminder("co2:T11", "working", { ...stopped, state: "unknown" }, "held", afterRestart, now), false);
  assert.equal(claimReminder("co3:T11", "working", stopped, "unknown", afterRestart, now), false);
});
