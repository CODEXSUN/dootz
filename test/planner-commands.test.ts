import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

type Seen = { method: string; url: string; body?: unknown };

test("planner queue commands call the matching coditz routes", async () => {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen.push({ method: req.method ?? "GET", url: req.url ?? "/", ...(raw ? { body: JSON.parse(raw) } : {}) });
    res.setHeader("content-type", "application/json");
    const value = req.url?.startsWith("/wakes?") ? [{ id: 7, status: "open" }]
      : req.url === "/wakes/needed" ? [{ worker: "co1", why: "task", since: "now" }]
      : req.url === "/prompts/next-code" ? { code: "#123" }
      : req.url === "/prompts" ? { uuid: "prompt-1" }
      : req.url === "/threads" ? { number: "T20" }
      : { id: 7, worker: "co1", status: "open", text: "1 need you", number: "T8" };
    res.end(JSON.stringify(value));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.CODITZ_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const temp = mkdtempSync(join(tmpdir(), "dootz-planner-"));
  process.env.DOOTZ_HOME = join(temp, "dootz");
  const promptFile = join(temp, "prompt.md");
  writeFileSync(promptFile, "Implement task {T}, prompt {CODE}.");
  const { lead } = await import("../src/lead.ts");
  const run = (args: string[]) => lead(args, { token: "test-token", name: "zley" });
  const log = console.log;
  console.log = () => {};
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
    await run(["place", "T8", "--end"]);
    await run(["place", "T8", "--worker", "co1", "--release"]);
    await run(["post", "--project", "p", "--title", "Task", "--worker", "co1", "--file", promptFile, "--after", "T2,T3", "--priority", "2", "--hold"]);
  } finally {
    console.log = log;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(temp, { recursive: true, force: true });
    delete process.env.CODITZ_URL;
  }
  assert.deepEqual(seen.map(({ method, url }) => `${method} ${url}`), [
    "POST /workers/co1/wake", "POST /threads/8/resend", "POST /deliveries/9/resend", "GET /wakes?worker=co1",
    "POST /wakes/7/stop", "PATCH /workers/co1/wakes", "PATCH /threads/8/queue", "GET /wakes/needed",
    "GET /me/summary", "GET /queue?worker=co1", "PATCH /threads/8/queue", "PATCH /threads/8/queue",
    "GET /prompts/next-code", "POST /prompts", "POST /threads", "PATCH /threads/20/queue", "PATCH /prompts/prompt-1",
  ]);
  assert.deepEqual(seen[0]?.body, { note: "please continue" });
  assert.deepEqual(seen[5]?.body, { hold: true });
  assert.deepEqual(seen[6]?.body, { hold: false });
  assert.deepEqual(seen[10]?.body, { before: null });
  assert.deepEqual(seen[11]?.body, { worker: null });
  assert.deepEqual(seen[15]?.body, { after: ["T2", "T3"], priority: 2, hold: true });
});
