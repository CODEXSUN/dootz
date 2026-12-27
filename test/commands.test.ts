import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

type Seen = { method: string; path: string; body?: unknown };

function runCli(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("planner queue commands call coditz with the expected output", async () => {
  const seen: Seen[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    seen.push({ method: request.method ?? "GET", path: request.url ?? "/", ...(text ? { body: JSON.parse(text) } : {}) });
    response.setHeader("content-type", "application/json");
    const value = request.url === "/wakes?worker=co1" ? [{ id: 7, status: "open" }]
      : request.url === "/wakes/7/stop" ? { id: 7, status: "stopped" }
      : request.url === "/wakes/needed" ? [{ worker: "co1", why: "ready task", since: "now", last_wake: { status: "sent", created_at: "2026-12-23 19:00:00" } }]
      : request.url === "/me/summary" ? { text: "1 need you", items: [{ thread: "T8", kind: "report", text: "ready for review" }] }
      : request.url === "/queue?worker=co1" ? { mode: "1", queues: [{ worker: "co1", now: [{ number: "T7", title: "Current task", status: "working" }], tasks: [{ number: "T8", state: "ready", priority: 2, title: "Next task", reason: "" }, { number: "T9", state: "blocked", priority: 3, title: "Later task", reason: "after T8 (open)" }] }] }
      : request.url === "/prompts/next-code" ? { code: "P123" }
      : request.url === "/prompts" ? { uuid: "prompt-1" }
      : request.url === "/threads" ? { number: "T20", warnings: ["co1 cannot open #95: put the needed text into the task", "co1 cannot open #96: put the needed text into the task"] }
      : request.url === "/ideas/31/tasks" ? { number: "T21" }
      : request.url?.endsWith("/resend") ? { id: 8, status: "open" }
      : { id: 1, worker: "co1", status: "open", reason: "requested" };
    response.end(JSON.stringify(value));
  });
  const url = await listen(server);
  const temp = mkdtempSync(join(tmpdir(), "dootz-commands-"));
  const previousUrl = process.env.CODITZ_URL;
  const previousHome = process.env.DOOTZ_HOME;
  process.env.CODITZ_URL = url;
  process.env.DOOTZ_HOME = temp;
  const promptFile = join(temp, "prompt.md");
  writeFileSync(promptFile, "Implement T{T} using {CODE}.");
  const { lead } = await import("../src/lead.ts");
  const output: string[] = [];
  const originalLog = console.log;
  console.log = (...values) => output.push(values.join(" "));
  const run = (args: string[]) => lead(args, { token: "test-token", name: "zley" });

  try {
    await run(["wake", "co1", "please continue"]);
    await run(["resend", "T8"]);
    await run(["resend", "d9"]);
    await run(["stop", "co1"]);
    await run(["hold", "co1"]);
    await run(["unhold", "T8"]);
    await run(["needs"]);
    await run(["summary"]);
    await run(["queue", "--worker", "co1"]);
    await run(["queue", "--worker", "co1", "--json"]);
    await run(["place", "T8", "--end"]);
    await run(["place", "T8", "--end", "--worker", "co1", "--release"]);
    await run(["after", "T8", "T3"]);
    await run(["after", "T8", "--remove", "T2", "--park"]);
    await run(["post", "--project", "p", "--title", "Task", "--worker", "co1", "--file", promptFile, "--after", "T2,T3", "--priority", "2", "--hold"]);
    await run(["post", "--project", "p", "--title", "Question task", "--worker", "co1", "--file", promptFile, "--ask", "A33", "--no-wait"]);
    await assert.rejects(() => run(["post", "--project", "p", "--title", "Bad ask", "--worker", "co1", "--file", promptFile, "--ask", "33"]), /--ask must be a chat question/);
    await run(["post", "--project", "p", "--title", "Idea task", "--worker", "co1", "--file", promptFile, "--idea", "31"]);
  } finally {
    console.log = originalLog;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(temp, { recursive: true, force: true });
    if (previousUrl === undefined) delete process.env.CODITZ_URL;
    else process.env.CODITZ_URL = previousUrl;
    if (previousHome === undefined) delete process.env.DOOTZ_HOME;
    else process.env.DOOTZ_HOME = previousHome;
  }

  assert.deepEqual(seen.map(({ method, path }) => `${method} ${path}`), [
    "POST /workers/co1/wake", "POST /threads/8/resend", "POST /deliveries/9/resend", "GET /wakes?worker=co1",
    "POST /wakes/7/stop", "PATCH /workers/co1/wakes", "PATCH /threads/8/queue", "GET /wakes/needed",
    "GET /me/summary", "GET /queue?worker=co1", "GET /queue?worker=co1", "PATCH /threads/8/queue", "PATCH /threads/8/queue",
    "PATCH /threads/8/queue", "PATCH /threads/8/queue",
    "GET /prompts/next-code", "POST /prompts", "POST /threads", "PATCH /prompts/prompt-1",
    "GET /prompts/next-code", "POST /prompts", "POST /threads", "PATCH /prompts/prompt-1", "POST /ideas/31/tasks",
  ]);
  assert.deepEqual(seen[0]?.body, { note: "please continue" });
  assert.deepEqual(seen[5]?.body, { hold: true });
  assert.deepEqual(seen[6]?.body, { hold: false });
  assert.deepEqual(seen[11]?.body, { before: null });
  assert.deepEqual(seen[12]?.body, { before: null, worker: "co1", hold: false });
  assert.deepEqual(seen[17]?.body, {
    project: "p", title: "Task", prompt: "P123", worker: "co1", brief: "Implement T{T} using {CODE}.", after: ["T2", "T3"], priority: 2, hold: true,
  });
  assert.deepEqual(seen[21]?.body, {
    project: "p", title: "Question task", prompt: "P123", worker: "co1", brief: "Implement T{T} using {CODE}.", no_wait: true, ask: "A33",
  });
  assert.deepEqual(seen[23]?.body, { project: "p", title: "Idea task", worker: "co1", body: "Implement T{T} using {CODE}." });
  assert.ok(output.includes("1 co1 open: requested"));
  assert.ok(output.includes("8 open: resent T8"));
  assert.ok(output.includes("8 open: resent d9"));
  assert.ok(output.includes("co1: stopped"));
  assert.ok(output.includes("co1: held"));
  assert.ok(output.includes("T8: unheld"));
  assert.ok(output.includes("co1: ready task (now; last sent at 2026-12-23 19:00:00)"));
  assert.ok(output.includes("1 need you"));
  assert.ok(output.includes("- T8 report: ready for review"));
  assert.ok(output.includes("co1: T7 Current task (working)"));
  assert.ok(output.includes("  T8 ready p2 Next task"));
  assert.ok(output.includes("  T9 blocked p3 Later task — after T8 (open)"));
  assert.ok(output.some((line) => line.includes('"mode": "1"')));
  assert.ok(output.filter((line) => line === "T8: placed").length === 2);
  assert.ok(output.includes("T8: waits for T3"));
  assert.ok(output.includes("T8: no longer waits for T2 (parked; branch kept)"));
  assert.ok(output.includes("P123 T20 -> co1: Task"));
  assert.ok(output.includes("P123 T20 -> co1: Question task"));
  assert.ok(output.includes("T21 -> co1: Idea task (idea 31)"));
  assert.ok(output.includes("Warnings:\n- co1 cannot open #95: put the needed text into the task\n- co1 cannot open #96: put the needed text into the task"));
  assert.equal(seen.some((item) => item.method === "PATCH" && item.path === "/threads/20/queue"), false);
});

for (const [status, title] of [[404, "Missing route"], [409, "queue is off"]] as const) {
  test(`CLI reports ${status} as one line`, async () => {
    const server = createServer((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ title }));
    });
    const url = await listen(server);
    const temp = mkdtempSync(join(tmpdir(), "dootz-cli-error-"));
    mkdirSync(join(temp, "keys"));
    writeFileSync(join(temp, "config.json"), JSON.stringify({ url }));
    writeFileSync(join(temp, "keys", "zley.key"), "test-token\n");
    const result = await runCli(["zley", "queue"], { ...process.env, CODITZ_URL: url, DOOTZ_HOME: temp });
    try {
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), `dootz: coditz ${status}: ${title}`);
      assert.equal(result.stderr.includes(" at "), false);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(temp, { recursive: true, force: true });
    }
  });
}
