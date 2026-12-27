import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveReadyCommit, signalCommand } from "../src/signals.ts";
import { formatWatchBatch, plannerNeedsMessage } from "../src/watch.ts";

test("ready resolves only commits in the named repository", () => {
  const workspace = mkdtempSync(join(tmpdir(), "dootz-signals-git-"));
  const repo = join(workspace, "packages", "ui");
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git("init");
    git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "test");
    const sha = git("rev-parse", "HEAD");
    assert.equal(resolveReadyCommit("packages/ui", sha.slice(0, 9), workspace), sha);
    assert.throws(() => resolveReadyCommit("packages/ui", "0000000", workspace), /Cannot find commit/);
    assert.throws(() => resolveReadyCommit("../ui", sha, workspace), /Invalid repo/);
    assert.throws(() => resolveReadyCommit("packages", sha, workspace), /Cannot find commit/);
    assert.throws(() => resolveReadyCommit("packages/ui", "--help", workspace), /Invalid commit/);
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test("signal commands use the contract and validate before sending", async () => {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const output: string[] = [];
  const api = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push({ method, path, ...(body ? { body } : {}) });
    return (method === "GET" ? [{ id: 12, number: "S12", kind: "decision", state: "open", text: "Which?" }, { id: 2, kind: "ready", state: "open", text: "Review" }] : { id: 12, number: "S12" }) as T;
  };
  const run = (args: string[]) => signalCommand(args, api, line => output.push(line), (repo, sha) => {
    assert.equal(repo, "packages/ui");
    assert.equal(sha, "abc1234");
    return "a".repeat(40);
  });
  await run(["ready", "packages/ui", "abc1234", "Review", "--project", "p"]);
  await run(["decide", "Which?", "--project", "p"]);
  await run(["signals"]);
  await run(["signals", "--all"]);
  await run(["merged", "S12", "done"]);
  await run(["rejected", "S12", "Needs changes"]);
  await run(["withdraw", "S12"]);
  assert.deepEqual(calls, [
    { method: "POST", path: "/signals", body: { kind: "ready", repo: "packages/ui", commit: "a".repeat(40), text: "Review", project: "p" } },
    { method: "POST", path: "/signals", body: { kind: "decision", text: "Which?", project: "p" } },
    { method: "GET", path: "/signals?state=open" }, { method: "GET", path: "/signals?state=all" },
    { method: "POST", path: "/signals/12/close", body: { state: "merged", answer: "done" } },
    { method: "POST", path: "/signals/12/close", body: { state: "rejected", answer: "Needs changes" } },
    { method: "POST", path: "/signals/12/close", body: { state: "withdrawn" } },
  ]);
  assert.ok(output.includes("S12 waits for sundar. No answer means no."));
  assert.ok(output.indexOf("S2 [open] ready Review") < output.indexOf("S12 [open] decision Which?"));
  const count = calls.length;
  await assert.rejects(run(["rejected", "S12"]), /reason/);
  await assert.rejects(run(["withdraw", "T12"]), /signal number/);
  await assert.rejects(run(["decide", "--project"]), /project/);
  assert.equal(calls.length, count);
});

test("decision cards validate options before sending", async () => {
  const calls: unknown[] = [];
  const api = async <T,>(_method: string, _path: string, body?: unknown): Promise<T> => {
    calls.push(body); return { id: 3, number: "S3" } as T;
  };
  const run = (args: string[]) => signalCommand(args, api, () => {});
  await run(["decide", "Ship?", "--recap", "Checks passed", "--options", "Yes, merge|Later", "--lane", "api", "--project", "coditz"]);
  assert.deepEqual(calls, [{ kind: "decision", text: "Ship?", recap: "Checks passed", options: ["Yes, merge", "Later"], lane: "api", project: "coditz" }]);
  for (const value of ["", "Yes|", "Yes|yes", "a|b|c|d", "x".repeat(41)])
    await assert.rejects(run(["decide", "Ship?", "--options", value]), /options/);
  await assert.rejects(run(["decide", "Ship?", "--recap", "x".repeat(601)]), /recap/);
  assert.equal(calls.length, 1);
  await run(["decide", "Ship?", "--lane", "api"]);
  assert.deepEqual(calls[1], { kind: "decision", text: "Ship?", lane: "api" });
});

test("delegation commands send kinds and reasons and explain short questions", async () => {
  const calls: unknown[] = [], lines: string[] = [];
  const api = async <T,>(_method: string, _path: string, body?: unknown): Promise<T> => {
    calls.push([_method, _path, body]); return { id: 4 } as T;
  };
  const run = (args: string[]) => signalCommand(args, api, line => lines.push(line));
  await run(["decide", "x".repeat(141), "--category", "technical", "--lane", "general", "--project", "p"]);
  assert.match(lines[0]!, /Warning/);
  assert.deepEqual(calls[0], ["POST", "/signals", { kind: "decision", text: "x".repeat(141), project: "p", lane: "general", category: "technical" }]);
  await run(["decide", "--help"]);
  assert.match(lines.at(-1)!, /simple English/);
  await run(["answer-for", "S4", "Yes", "--reason", "This follows the approved design."]);
  assert.deepEqual(calls[1], ["POST", "/signals/4/close", { state: "answered", answer: "Yes", reason: "This follows the approved design." }]);
  await assert.rejects(run(["answer-for", "S4", "Yes", "--reason", "short"]), /usage/);
  await assert.rejects(run(["decide", "Why?", "--category", "unknown"]), /category/);
  assert.equal(calls.length, 2);
});

test("CLI handles old servers and cannot answer decisions; watch prints answers", async () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-signals-cli-"));
  let requests = 0;
  let old = true;
  const seen: Array<{ method?: string; path?: string; body: unknown }> = [];
  const server = createServer(async (req, res) => {
    requests++;
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, path: req.url, body: body ? JSON.parse(body) : null });
    res.writeHead(old ? 404 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(old ? { title: "Route not found" } : req.method === "GET"
      ? [{ id: 12, number: "S12", kind: "decision", state: "open", text: "Which?" }]
      : { id: 12, number: "S12", state: "open" }));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  mkdirSync(join(home, "keys"));
  writeFileSync(join(home, "keys", "zley.key"), "test-token");
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = (args: string[]) => new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "zley", ...args], { env: { ...process.env, DOOTZ_HOME: home, CODITZ_URL: url } });
    let out = "";
    child.stdout.on("data", c => { out += c; }); child.stderr.on("data", c => { out += c; });
    child.once("error", reject); child.once("close", code => resolve({ code, out }));
  });
  try {
    assert.match((await run(["signals"])).out, /coditz is too old for this/);
    assert.match((await run(["decide", "Question?"])).out, /coditz is too old for this/);
    const before = requests;
    const answer = await run(["answer", "S12", "yes"]);
    assert.equal(answer.code, 1);
    assert.match(answer.out, /Only sundar can answer.*page/);
    assert.equal(requests, before);
    old = false;
    assert.match((await run(["decide", "Which?", "--project", "p"])).out, /S12 waits for sundar/);
    assert.match((await run(["signals"])).out, /S12 \[open\] decision Which\?/);
    assert.match((await run(["withdraw", "S12"])).out, /S12 withdrawn/);
    assert.deepEqual(seen.filter(item => item.path !== "/me/inbox?peek=1").slice(-3), [
      { method: "POST", path: "/signals", body: { kind: "decision", text: "Which?", project: "p" } },
      { method: "GET", path: "/signals?state=open", body: null },
      { method: "POST", path: "/signals/12/close", body: { state: "withdrawn" } },
    ]);
    const count = requests;
    assert.equal((await run(["ready", "../outside", "abc1234", "Review"])).code, 1);
    assert.equal(requests, count + 1, "every named command checks the read-only inbox peek before running");
    assert.deepEqual(seen.at(-1), { method: "GET", path: "/me/inbox?peek=1", body: null });
    assert.equal(plannerNeedsMessage({ kind: "nudge", created_by: "sundar" }, "owner"), true);
    const line = formatWatchBatch("zley", [{ kind: "nudge", thread: null, worker: "sundar", title: "", body: "sundar answered S12: Use the smaller option.", fullText: true }]);
    assert.doesNotMatch(formatWatchBatch("zley", [{ kind: "nudge", thread: null, worker: "co1", title: "", body: "sundar answered S12: yes", fullText: true }]), /^nudge S12/, "others cannot speak for sundar");
    assert.match(line, /S12.*Use the smaller option\./);
  } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(home, { recursive: true, force: true }); }
});
