import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { NotReachable } from "../src/coditz.ts";
import { parseWatchOptions, plannerNeedsMessage, formatWatchBatch, watchPlanner, type PendingDelivery } from "../src/watch.ts";

const message = (id: number, kind: string, body = `${kind} body`, threadId: number | null = 7, worker = "zley"): PendingDelivery => ({ id, worker, kind, body, thread_id: threadId, thread: threadId ? `T${threadId}` : null, created_by: "co1" });
const board = { workers: [{ name: "co1", role: "worker", thread: { number: "T7", title: "Planner watch task", worker: "co1", created_by: "zley", status: "working" } }] };
const health = [{ name: "co1", state: "idle", thread: { number: "T7", title: "Planner watch task", status: "working" } }];

function watchFixture(initial: PendingDelivery[], settings: { stuck?: boolean; onSleep?: (now: number) => void; onPending?: (now: number, pending: PendingDelivery[]) => void } = {}) {
  let time = 0;
  const pending = [...initial];
  const output: string[] = [];
  const events: string[] = [];
  const calls: string[] = [];
  const api = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push(`${method} ${path}`);
    if (method === "GET" && path.startsWith("/me/inbox?peek=1")) { time += 1_000; settings.onPending?.(time, pending); return { messages: [...pending] } as T; }
    if (method === "GET" && path === "/board") return board as T;
    if (method === "GET" && path === "/worker-health") return (settings.stuck ? [{ ...health[0], state: "stuck" }] : health) as T;
    if (method === "POST" && path === "/me/inbox/confirm") {
      events.push("confirm");
      const ids = (body as { ids: number[] }).ids;
      for (const id of ids) { const index = pending.findIndex((item) => item.id === id); if (index >= 0) pending.splice(index, 1); }
      return {} as T;
    }
    throw new Error(`unexpected API call ${method} ${path}`);
  };
  const options = (statePath: string, collectSec = 0, maxHours = 1) => ({
    planner: "zley", collectSec, maxHours, statePath, api,
    print: async (text: string) => { output.push(text); events.push("print"); },
    now: () => time,
    sleep: async (ms: number) => { time += ms; settings.onSleep?.(time); },
  });
  return { options, output, events, calls, pending, time: () => time };
}

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("watch options enforce the collection and max-hours flags", () => {
  assert.deepEqual(parseWatchOptions([]), { collectSec: 300, maxHours: 8 });
  assert.deepEqual(parseWatchOptions(["--max-hours", "2", "--collect", "30"]), { collectSec: 30, maxHours: 2 });
  assert.equal(parseWatchOptions(["--collect", "0"]).collectSec, 0);
  assert.throws(() => parseWatchOptions(["--collect", "301"]), /out of range/);
  assert.throws(() => parseWatchOptions(["--max-hours", "0"]), /out of range/);
  assert.throws(() => parseWatchOptions(["--other", "1"]), /out of range/);
});

test("planner wake rules cover every specified kind and fail open for unknown kinds", () => {
  for (const kind of ["ack", "progress", "note", "mention"]) assert.equal(plannerNeedsMessage({ kind }), false, kind);
  for (const kind of ["report", "question", "queue", "relay-alert", "new-kind"]) assert.equal(plannerNeedsMessage({ kind }), true, kind);
  assert.equal(plannerNeedsMessage({ kind: "nudge", created_by: "sundar" }, "owner"), true);
  assert.equal(plannerNeedsMessage({ kind: "nudge", created_by: "zley" }, "planner"), true);
  assert.equal(plannerNeedsMessage({ kind: "nudge", created_by: "cdz" }, "junior_planner"), true, "a junior planner hands work over by nudge");
  assert.equal(plannerNeedsMessage({ kind: "nudge", created_by: "co1" }, "worker"), false);
  assert.equal(plannerNeedsMessage({ kind: "nudge" }), true, "unknown sender details are not hidden");
});

test("long report and question text is capped and points to the thread", () => {
  const output = formatWatchBatch("zley", [{ kind: "report", thread: "T19", worker: "co1", title: "Long report", body: "x".repeat(4_200), fullText: true }]);
  assert.ok(output.includes("x".repeat(4_000)));
  assert.equal(output.includes("x".repeat(4_001)), false);
  assert.ok(output.includes("dootz zley thread T19"));
});

test("watch collects a batch, prints report and question text, then confirms messages", async () => {
  let addedQuestion = false;
  const fixture = watchFixture([message(1, "report", "full report text")], { onPending: (now, pending) => {
    if (now >= 2_000 && !addedQuestion) { pending.push(message(2, "question", "full question text")); addedQuestion = true; }
  } });
  const path = join(mkdtempSync(join(tmpdir(), "dootz-watch-batch-")), "planner-watch.json");
  try {
    assert.equal(await watchPlanner(fixture.options(path, 2),), true);
    assert.match(fixture.output[0] ?? "", /report T7 worker=co1 title=Planner watch task\nfull report text/);
    assert.match(fixture.output[0] ?? "", /question T7 worker=co1 title=Planner watch task\nfull question text/);
    assert.deepEqual(fixture.events[0], "print");
    assert.deepEqual(fixture.events.slice(1), ["confirm"]);
  } finally { rmSync(dirname(path), { recursive: true, force: true }); }
});

test("a question caps collecting at 60 seconds", async () => {
  const fixture = watchFixture([message(3, "question", "which route?")]);
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-question-"));
  try {
    assert.equal(await watchPlanner(fixture.options(join(temp, "planner-watch.json"), 300, 0.02)), true);
    assert.equal(fixture.time() - 1_000, 60_000);
    assert.equal(fixture.output.length, 1);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("a chat ask ends collection immediately and prints its full text", async () => {
  const body = "Ask A12 " + "x".repeat(5_000) + " END";
  const fixture = watchFixture([message(40, "report"), message(41, "ask", body)]);
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-ask-"));
  try {
    assert.equal(await watchPlanner(fixture.options(join(temp, "state.json"), 300)), true);
    assert.equal(fixture.time(), 1_000);
    assert.ok(fixture.output[0]?.includes(body));
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("stuck tasks created by this planner print once across a watch restart", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-stuck-"));
  const path = join(temp, "planner-watch.json");
  try {
    const first = watchFixture([], { stuck: true });
    assert.equal(await watchPlanner(first.options(path, 0, 1)), true);
    assert.match(first.output[0] ?? "", /stuck T7 worker=co1 title=Planner watch task/);
    const stored = JSON.parse(readFileSync(path, "utf8")) as Record<string, string[]>;
    assert.deepEqual(stored.zley, ["T7"]);
    const restarted = watchFixture([], { stuck: true });
    assert.equal(await watchPlanner(restarted.options(path, 0, 0.0002)), false);
    assert.equal(restarted.output.length, 0);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("a stop during collecting leaves deliveries pending for the next watch", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-restart-"));
  const path = join(temp, "planner-watch.json");
  try {
    const interrupted = watchFixture([message(4, "report", "keep this report")]);
    await assert.rejects(watchPlanner({ ...interrupted.options(path, 300), sleep: async () => { throw new Error("watch stopped"); } }), /watch stopped/);
    assert.equal(interrupted.events.includes("confirm"), false);
    assert.equal(interrupted.pending.length, 1);
    const restarted = watchFixture(interrupted.pending);
    assert.equal(await watchPlanner(restarted.options(path, 0)), true);
    assert.match(restarted.output[0] ?? "", /keep this report/);
    assert.deepEqual(restarted.events, ["print", "confirm"]);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("two watches of one planner leave a printed message visible to both", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-two-"));
  const one = watchFixture([message(14, "question", "shared question")]);
  const two = watchFixture(one.pending);
  try {
    const results = await Promise.all([
      watchPlanner(one.options(join(temp, "one.json"), 0)),
      watchPlanner(two.options(join(temp, "two.json"), 0)),
    ]);
    assert.deepEqual(results, [true, true]);
    assert.match(one.output[0] ?? "", /shared question/);
    assert.match(two.output[0] ?? "", /shared question/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("watch prints current server reminders and drops superseded ones", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-reminder-"));
  try {
    const path = join(temp, "state.json");
    const current = watchFixture([message(17, "reminder", "Unanswered worker question T7")]);
    assert.equal(await watchPlanner(current.options(path, 300)), true);
    assert.match(current.output[0] ?? "", /Unanswered worker question T7/);
    assert.ok(current.time() < 5_000);
    assert.deepEqual(current.events, ["print", "confirm"]);
    const obsolete = watchFixture([message(18, "reminder")], {
      onPending: (now, pending) => { if (now >= 2_000) pending.length = 0; },
    });
    assert.equal(await watchPlanner(obsolete.options(path, 300)), false);
    assert.deepEqual(obsolete.events, []);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("watch retries after Coditz is away and continues with the pending message", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-away-"));
  const fixture = watchFixture([message(5, "report", "server recovered")]);
  const originalApi = fixture.options(join(temp, "planner-watch.json"), 0).api;
  let failed = false;
  const api = async <T,>(method: string, path: string, body?: unknown) => {
    if (method === "GET" && path.startsWith("/me/inbox") && !failed) { failed = true; throw new NotReachable("Coditz is restarting"); }
    return originalApi<T>(method, path, body);
  };
  try {
    assert.equal(await watchPlanner({ ...fixture.options(join(temp, "planner-watch.json"), 0), api }), true);
    assert.match(fixture.output[0] ?? "", /server recovered/);
    assert.equal(fixture.time(), 4_000);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("quiet inbox messages remain unread without spinning, and access errors fail immediately", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dootz-watch-quiet-"));
  try {
    const fixture = watchFixture([message(30, "mention"), message(31, "progress")]);
    assert.equal(await watchPlanner(fixture.options(join(temp, "state.json"), 0, 0.003)), false);
    assert.equal(fixture.pending.length, 2);
    assert.ok(fixture.calls.length < 20);
    for (const status of [401, 403, 404]) {
      await assert.rejects(watchPlanner({ ...fixture.options(join(temp, "state.json")), api: async () => { throw new Error(`coditz ${status}: denied`); } }), new RegExp(`Planner watch failed.*${status}`));
    }
    let failed = false;
    const original = fixture.options(join(temp, "state.json")).api;
    const api = async <T,>(method: string, path: string, body?: unknown) => {
      if (!failed) { failed = true; throw new Error("coditz 503: unavailable"); }
      return original<T>(method, path, body);
    };
    assert.equal(await watchPlanner({ ...fixture.options(join(temp, "state.json"), 0, 0.003), api }), false);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("relay collects planner batches and applies the 60 second question cap", async () => {
  const { plannerBatchDueAt } = await import("../src/relay.ts");
  assert.equal(plannerBatchDueAt({ since: 10_000, questionAt: null }, 300), 310_000);
  assert.equal(plannerBatchDueAt({ since: 10_000, questionAt: 80_000 }, 300), 140_000);
});

test("relay waits for a planner batch and sends only one wake while workers keep their current rule", async () => {
  const temp = mkdtempSync(join(tmpdir(), "dootz-planner-relay-"));
  const home = join(temp, "dootz");
  mkdirSync(join(home, "keys"), { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({}));
  writeFileSync(join(home, "keys", "_relay.key"), "test-relay\n");
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    const path = request.url ?? "";
    const value = path === "/health" ? { queue: "0" }
      : path === "/board" ? { workers: [{ name: "zley", role: "junior_planner" }, { name: "co1", role: "worker" }] }
      : path.startsWith("/deliveries/pending") ? [
        { ...message(20, "progress", "quiet planner item"), tool: "codex", chat_id: "planner-chat", cwd: "" },
        { ...message(21, "question", "planner needs an answer"), tool: "codex", chat_id: "planner-chat", cwd: "" },
        { ...message(22, "report", "planner has a report"), tool: "codex", chat_id: "planner-chat", cwd: "" },
        { ...message(24, "ask", "Ask A12 needs attention"), tool: "codex", chat_id: "planner-chat", cwd: "" },
        { ...message(23, "progress", "worker still wakes", 9, "co1"), tool: "codex", chat_id: "worker-chat", cwd: "" },
      ] : [];
    response.end(JSON.stringify(value));
  });
  const url = await listen(server);
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e",
      'import { relay } from "./src/relay.ts"; await relay({ once: true, dry: true, intervalSec: 5 }, 300);',
    ], { env: { ...process.env, DOOTZ_HOME: home, CODITZ_URL: url } });
    const logs = stdout.split("\n");
    assert.equal(logs.filter(line => line.includes("wake zley (dry, message)")).length, 1, stdout);
    assert.equal(logs.filter(line => line.includes("wake co1 (dry, message)")).length, 1, stdout);
  } finally {
    server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(temp, { recursive: true, force: true });
  }
});

test("a long direct message is printed whole, because printing marks it as read", async () => {
  const body = "x".repeat(6_000) + " END";
  const printed: string[] = [];
  let given = false;
  const done = await watchPlanner({
    planner: "cdz", collectSec: 0, maxHours: 0.01, statePath: join(tmpdir(), `watch-long-${process.pid}.json`),
    api: (async (_method: string, path: string) => {
      if (path.startsWith("/me/inbox?peek")) { const messages = given ? [] : [{ id: 1, worker: "cdz", thread: null, kind: "nudge", body, created_by: "zley", sender_role: "planner" }]; given = true; return { messages }; }
      if (path === "/board") return { workers: [], open: [] };
      if (path === "/worker-health") return [];
      return { confirmed: 1 };
    }) as never,
    print: async (text: string) => { printed.push(text); },
  });
  assert.equal(done, true);
  assert.match(printed.join(""), / END$/);
});
