import assert from "node:assert/strict";
import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const coditz = fileURLToPath(new URL("../../coditz/", import.meta.url));
const tsx = join(coditz, "node_modules", "tsx", "dist", "cli.mjs");
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const runFile = promisify(execFile);
async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}
async function stop(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill(); });
}
async function waitFor(check: () => Promise<boolean>, label: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) { if (await check().catch(() => false)) return; await delay(100); }
  throw new Error(`Timed out waiting for ${label}`);
}

test("planner watch against real Coditz in queue modes 0 and 1", { skip: process.env.DOOTZ_CODETZ_E2E !== "1", timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "dootz-coditz-watch-"));
  const port = await freePort();
  assert.ok(![5000, 5500, 15010, 15510].includes(port));
  const url = `http://127.0.0.1:${port}`;
  const db = `coditz_co3_${Date.now()}_dev`;
  assert.match(db, /^coditz_co3_\d+_dev$/);
  const env = { ...process.env, DB_NAME: db, API_PORT: String(port), DEV_ACTOR: "1", CODITZ_URL: url, DOOTZ_HOME: join(root, "dootz"), CODEX_HOME: join(root, "codex") };
  const migration = spawnSync(process.execPath, [tsx, "api/src/database/migrate.ts"], { cwd: coditz, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(migration.status, 0, migration.stderr || migration.stdout || String(migration.error));
  let api: ChildProcess | undefined;
  const watchers: ChildProcess[] = [];
  let serverOutput = "";
  async function start(queue: string) {
    api = spawn(process.execPath, [tsx, "api/src/server.ts"], { cwd: coditz, env: { ...env, QUEUE: queue }, stdio: ["ignore", "pipe", "pipe"] });
    api.stdout?.on("data", (chunk) => { serverOutput += String(chunk); });
    api.stderr?.on("data", (chunk) => { serverOutput += String(chunk); });
    await waitFor(async () => (await fetch(`${url}/health`)).ok, `Coditz startup ${serverOutput}`);
  }
  async function request(actor: string, method: string, path: string, body?: unknown) {
    const response = await fetch(url + path, { method, headers: { "X-Actor": actor, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    assert.ok(response.ok, `${method} ${path} ${response.status} ${JSON.stringify(data)}`);
    return data as Record<string, any>;
  }
  function watch(name: string, collect: number) {
    const child = spawn(process.execPath, ["src/cli.ts", name, "watch", "--collect", String(collect), "--max-hours", "0.02"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout?.on("data", (chunk) => { output += String(chunk); });
    child.stderr?.on("data", (chunk) => { output += String(chunk); });
    watchers.push(child);
    return { child, output: () => output };
  }
  async function finish(w: ReturnType<typeof watch>) {
    await waitFor(async () => w.child.exitCode !== null, "watch completion");
    assert.equal(w.child.exitCode, 0, w.output());
    assert.match(w.output(), /nudge/);
  }
  try {
    await start("0");
    await request("sundar", "POST", "/workers", { name: "cos", role: "junior_planner", tool: "codex" });
    mkdirSync(join(env.DOOTZ_HOME, "keys"), { recursive: true });
    for (const name of ["zley", "cos"]) {
      const token = await request("sundar", "POST", `/workers/${name}/tokens`, { label: "watch test" });
      writeFileSync(join(env.DOOTZ_HOME, "keys", `${name}.key`), token.token);
    }
    const code = await request("sundar", "POST", "/workers/cos/join-code");
    const joined = await request("sundar", "POST", "/join", { worker: "cos", code: code.code, tool: "codex", chat_id: "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeee95" });
    writeFileSync(join(env.DOOTZ_HOME, "keys", "cos.key"), joined.token);
    await request("sundar", "POST", "/projects", { code: "chatask", name: "Chat ask test", team: "qa" });
    for (const queue of ["0", "1"]) {
      if (queue === "1") { await stop(api); await start(queue); }
      for (const name of ["zley", "cos"]) {
        await request("sundar", "POST", "/deliveries", { worker: name, body: `attention ${queue} ${name}` });
        const peek = await request(name, "GET", "/me/inbox?peek=1");
        assert.equal(peek.messages.length, 1);
        assert.equal(peek.messages[0].sender_role, "owner");
        await request(name === "zley" ? "cos" : "zley", "POST", "/me/inbox/confirm", { ids: [peek.messages[0].id] });
        assert.equal((await request(name, "GET", "/me/inbox?peek=1")).messages.length, 1);
      }
      const interrupted = watch("zley", 5);
      await delay(700);
      await stop(interrupted.child);
      assert.equal((await request("zley", "GET", "/me/inbox?peek=1")).messages.length, 1);
      await stop(api);
      const first = watch("zley", 2);
      await delay(700);
      await start(queue);
      const second = watch("zley", 5);
      const junior = watch("cos", 0);
      await Promise.all([finish(first), finish(second), finish(junior)]);
      assert.equal((await request("zley", "GET", "/me/inbox?peek=1")).messages.length, 0);
      assert.equal((await request("cos", "GET", "/me/inbox?peek=1")).messages.length, 0);
      const lane = await request("sundar", "POST", "/chat/lanes", { project: "chatask", name: `Lane ${queue}`, goal: "Test" });
      const posted = await request("sundar", "POST", "/chat", { project: "chatask", lane_id: lane.id, body: "@cos What is the plan?" });
      const ask = `A${posted.asks[0].id}`;
      const cli = async (...args: string[]) => (await runFile(process.execPath, ["src/cli.ts", "cos", ...args], { env, timeout: 10_000 })).stdout;
      const startTime = Date.now();
      const notice = await cli("watch", "--collect", "300", "--max-hours", "0.02");
      assert.ok(Date.now() - startTime < 3_000, "chat ask should end watch immediately");
      assert.match(notice, /Ask A\d+.*What is the plan/);
      const context = await request("cos", "GET", `/chat/asks/${ask}`);
      const pack = await cli("ask", ask);
      assert.match(pack, new RegExp(`--last ${context.last_message_id}`));
      assert.match(pack, /"time":"\d{4}-\d{2}-\d{2}/);
      assert.match(await cli("asks"), new RegExp(ask));
      await request("sundar", "POST", "/chat", { project: "chatask", lane_id: lane.id, body: "@cos One more detail" });
      assert.match(await cli("reply", ask, "--last", String(context.last_message_id), "First answer"), /newer message/);
      const newer = await request("cos", "GET", `/chat/asks/${ask}`);
      assert.match(await cli("reply", ask, "--last", String(newer.last_message_id), "Final answer"), /answer saved/);
      const chat = await request("sundar", "GET", `/chat?project=chatask&lane=${lane.id}`);
      assert.ok((chat as unknown as Array<{ body: string }>).some(m => m.body === "Final answer"));
      const draft = await request("sundar", "POST", "/ideas", { title: `Idea ${queue}`, summary: "Summary", body: "Original\r\nbody\n" });
      const idea = await request("zley", "POST", `/ideas/${draft.id}/status`, { version: draft.version, status: "review" });
      await request("sundar", "POST", `/ideas/${idea.id}/chat`, { project: "chatask" });
      const improve = await request("sundar", "POST", `/ideas/${idea.id}/improve`, { planner: "cos" });
      const improveId = String(improve.id);
      const watchStart = Date.now();
      assert.match(await cli("watch", "--collect", "300", "--max-hours", "0.02"), /Ask A\d+/);
      assert.ok(Date.now() - watchStart < 3_000, "improve ask should end watch immediately");
      const file = join(root, `idea-${queue}.md`);
      const improvePack = await cli("ask", improveId, "--save", file);
      const version = (await request("cos", "GET", `/chat/asks/${improveId}`)).idea.text_version;
      assert.match(improvePack, new RegExp(`propose ${improveId} --version ${version}`));
      assert.equal(readFileSync(file, "utf8"), "Original\r\nbody\n");
      await assert.rejects(cli("ask", improveId, "--save", file));
      const revised = "Revised\r\nbody without final newline";
      writeFileSync(file, revised);
      await request("sundar", "PATCH", `/ideas/${idea.id}`, { version: idea.version, summary: "Changed" });
      await assert.rejects(cli("propose", improveId, "--version", String(version), "--note", "Revised", "--file", file), /The idea changed/);
      const fresh = (await request("cos", "GET", `/chat/asks/${improveId}`)).idea.text_version;
      await request("zley", "POST", `/chat/asks/${improveId}/proposal`, { body: revised, note: "Wrong planner", text_version: fresh }).then(() => assert.fail("wrong planner accepted"), () => {});
      const proposalOutput = await cli("propose", improveId, "--version", String(fresh), "--note", "Revised", "--file", file, "--title", "Revised title");
      const proposalId = Number(proposalOutput.match(/Proposal P(\d+)/)?.[1]);
      assert.ok(proposalId);
      assert.equal((await request("sundar", "GET", `/ideas/${idea.id}`)).body, "Original\r\nbody\n");
      await request("sundar", "POST", `/ideas/${idea.id}/proposals/${proposalId}/accept`, {});
      const accepted = await request("sundar", "GET", `/ideas/${idea.id}`);
      assert.equal(accepted.body, revised);
      assert.equal(accepted.title, "Revised title");
      const remaining = await request("cos", "GET", "/me/inbox?peek=1");
      await request("cos", "POST", "/me/inbox/confirm", { ids: remaining.messages.map((m: { id: number }) => m.id) });
    }
    const controller = new AbortController();
    const peek = fetch(`${url}/me/inbox?peek=1&wait=5`, { headers: { "X-Actor": "cos" }, signal: controller.signal }).catch(() => undefined);
    await waitFor(async () => (await request("sundar", "GET", "/board")).workers.some((w: { name: string; state: string }) => w.name === "cos" && w.state === "listening"), "junior planner listening");
    await request("sundar", "POST", "/workers/cos/wake", { note: "explicit wake" });
    assert.equal((await request("dootz", "GET", "/wakes/next")).wakes.length, 0);
    controller.abort();
    await peek;
  } finally {
    await Promise.all(watchers.map(stop));
    await stop(api);
    rmSync(root, { recursive: true, force: true });
    const cleanup = spawnSync(process.execPath, [tsx, "-e", `import { createConnection } from "mysql2/promise"; import { dbConfig, DB_NAME } from "./api/src/database/db.ts"; (async () => { if (!/^coditz_co3_\\d+_dev$/.test(DB_NAME)) throw Error("Unsafe database name"); const connection = await createConnection(dbConfig); await connection.query("DROP DATABASE IF EXISTS " + DB_NAME); await connection.end(); })();`], { cwd: coditz, env, encoding: "utf8", timeout: 15_000 });
    assert.equal(cleanup.status, 0, cleanup.stderr || String(cleanup.error));
  }
});
