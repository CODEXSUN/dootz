import { DesktopUnavailable } from "../src/codex.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSlim, type SlimDeps, type Wake } from "../src/slim.ts";

const w = (id: number, worker = "co1"): Wake => ({ id, worker, tool: "codex", chat_id: `chat-${worker}`, cwd: "", line: `[coditz] T${id}` });
function setup(o: Partial<SlimDeps> & { wakes?: Wake[] } = {}) {
  const posts: [string, unknown][] = [], sent: string[] = [];
  const slim = createSlim({
    api: (async (method: string, path: string, body?: unknown) => { if (method === "GET") return { wakes: o.wakes ?? [w(1)] }; posts.push([path, body]); return {}; }) as SlimDeps["api"],
    board: async () => ({ workers: [{ name: "co1", chat_id: "chat-co1" }, { name: "co2", chat_id: null }] }),
    chatState: () => ({ state: "idle", quietSec: 100, lastAt: 1 }), chatOwner: () => "held",
    deliver: async (_c, line) => { sent.push(line); return "queued"; }, log: () => {}, ...o });
  return { slim, posts, sent };
}

test("idle chat: one line, answer sent", async () => {
  const t = setup();
  assert.equal(await t.slim.round(0), true);
  assert.deepEqual(t.sent, ["[coditz] T1"]);
  assert.deepEqual(t.posts, [["/wakes/1", { status: "sent", detail: "queued" }]]);
});

test("busy, unknown chat, unknown owner, other tool: chat not touched, true answer", async () => {
  const cases: [Parameters<typeof setup>[0], string][] = [
    [{ chatState: () => ({ state: "running", quietSec: 9_000, lastAt: 1 }) }, "busy"],
    [{ chatState: () => ({ state: "unknown", quietSec: -1, lastAt: 0 }) }, "failed"],
    [{ chatOwner: () => "unknown" }, "failed"], [{ wakes: [{ ...w(1), tool: "other" }] }, "failed"]];
  for (const [o, status] of cases) {
    const t = setup(o);
    assert.equal(await t.slim.round(0), true, "caller pauses before asking again");
    assert.equal(t.sent.length, 0);
    assert.equal((t.posts[0]![1] as { status: string }).status, status);
  }
});

test("now mode queues once into a held running chat; normal stays busy", async () => {
  const running = () => ({ state: "running" as const, quietSec: 30, lastAt: 1 });
  const now = setup({ wakes: [{ ...w(11), mode: "now" }], chatState: running });
  await now.slim.round(0);
  assert.deepEqual(now.sent, ["[coditz] T11"]);
  assert.deepEqual(now.posts, [["/wakes/11", { status: "sent", detail: "queued" }]]);

  const normal = setup({ wakes: [{ ...w(12), mode: "normal" }], chatState: running });
  await normal.slim.round(0);
  assert.deepEqual(normal.sent, []);
  assert.deepEqual(normal.posts, [["/wakes/12", { status: "busy", detail: "chat is busy" }]]);
});

test("stop mode is refused while active work may be lost", async () => {
  const t = setup({ wakes: [{ ...w(13), mode: "stop" }], chatState: () => ({ state: "running", quietSec: 30, lastAt: 1 }) });
  await t.slim.round(0);
  assert.deepEqual(t.sent, []);
  assert.deepEqual(t.posts, [["/wakes/13", { status: "failed", detail: "stop mode is unsupported: interrupt safety is not verified; active work was left alone" }]]);
});

test("a failure is answered once and never tried again; one bad chat does not stop the others", async () => {
  let n = 0;
  const t = setup({ wakes: [w(1), w(2, "co2")], deliver: async (c) => { n++; if (c === "chat-co1") throw new Error("codex broke"); return "queued"; } });
  await t.slim.round(0);
  assert.equal(n, 2);
  assert.deepEqual(t.posts.map((p) => (p[1] as { status: string }).status).sort(), ["failed", "sent"]);
});

test("closed Desktop keeps the wake pending", async () => {
  const t = setup({ deliver: async () => { throw new DesktopUnavailable("closed"); } });
  await t.slim.round(0);
  assert.equal((t.posts.at(-1)![1] as { status: string }).status, "busy");
});

test("chat report: only bound chats, no negative time", async () => {
  const t = setup({ chatState: () => ({ state: "unknown", quietSec: -1, lastAt: 0 }) });
  await t.slim.report(false);
  assert.deepEqual((t.posts[0]![1] as { chats: unknown }).chats, [{ worker: "co1", state: "unknown", quiet_sec: 0, open_in: "window" }]);
});

test("a result that cannot be saved does not become another result", async () => {
  let posts = 0;
  const t = setup({ api: (async (m: string) => { if (m === "GET") return { wakes: [w(1)] }; posts++; throw new Error("coditz away"); }) as SlimDeps["api"] });
  await t.slim.round(0);
  assert.equal(posts, 1);
  assert.equal(t.sent.length, 1);
});

test("the real relay follows the mode and survives a coditz restart", async () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-slim-"));
  let mode = "0", hits: string[] = [];
  const make = () => createServer((q, r) => {
    hits.push(q.url!.split("?")[0]!);
    r.setHeader("content-type", "application/json");
    const body = q.url === "/health" ? { queue: mode } : q.url === "/board" ? { workers: [] } : q.url!.startsWith("/wakes/next") ? { wakes: [] } : [];
    setTimeout(() => r.end(JSON.stringify(body)), q.url === "/health" ? 0 : 100);
  });
  let s = make();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  mkdirSync(join(home, "dootz", "keys"), { recursive: true });
  writeFileSync(join(home, "dootz", "config.json"), JSON.stringify({}));
  writeFileSync(join(home, "dootz", "keys", "_relay.key"), "test\n");
  const run = async (ms: number, restart = false) => {
    hits = [];
    const p = spawn(process.execPath, ["src/cli.ts", "relay"], { env: { ...process.env, DOOTZ_HOME: join(home, "dootz"), CODEX_HOME: join(home, "codex"), CODITZ_URL: `http://127.0.0.1:${port}` }, stdio: "ignore" });
    let exited = false; p.once("exit", () => { exited = true; });
    await new Promise((r) => setTimeout(r, ms));
    if (restart) {
      await new Promise((r) => { s.close(r); s.closeAllConnections(); });
      await new Promise((r) => setTimeout(r, 1_500));
      assert.equal(exited, false, "relay lives while coditz is away");
      hits = []; s = make();
      await new Promise<void>((r) => s.listen(port, "127.0.0.1", r));
      await new Promise((r) => setTimeout(r, 4_500));
    }
    p.kill();
    await new Promise((r) => (exited ? r(0) : p.once("exit", r)));
    return new Set(hits);
  };
  try {
    const old = await run(1_500);
    assert.ok(old.has("/deliveries/pending") && !old.has("/wakes/next") && old.has("/relay/chats"), [...old].join());
    mode = "watch";
    const watch = await run(1_500);
    assert.ok(watch.has("/deliveries/pending") && !watch.has("/wakes/next") && watch.has("/relay/chats"));
    mode = "1";
    const planned = await run(1_500);
    assert.ok(planned.has("/wakes/next") && !planned.has("/deliveries/pending") && planned.has("/relay/chats"));
    const slim = await run(1_500, true);
    assert.ok(slim.has("/wakes/next") && !slim.has("/deliveries/pending"), [...slim].join());
  } finally { s.closeAllConnections(); s.close(); }
});

test("a cut-off turn can be woken again; a running one stays busy", async () => {
  const running = (quietSec: number) => () => ({ state: "running" as const, quietSec, lastAt: 1 });
  const cut = setup({ chatState: running(60), chatOwner: () => "free" });
  await cut.slim.round(0);
  assert.equal(cut.sent.length, 1);
  await cut.slim.report(false);
  assert.equal((cut.posts.at(-1)![1] as { chats: { state: string }[] }).chats[0]!.state, "idle");
  for (const o of [{ chatState: running(60), chatOwner: () => "held" as const }, { chatState: running(3), chatOwner: () => "free" as const }]) {
    const t = setup(o);
    await t.slim.round(0);
    assert.equal(t.sent.length, 0);
  }
});

test("a chat opened in the window needs no app-server", async () => {
  const t = setup({ chatOwner: () => "free", deliver: async () => "queued; opened in the Codex window" });
  await t.slim.round(0);
  await t.slim.report(false);
  assert.equal((t.posts.at(-1)![1] as { app_server: string }).app_server, "off");
});
