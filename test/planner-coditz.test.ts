import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const coditz = fileURLToPath(new URL("../../coditz/", import.meta.url));
const tsx = join(coditz, "node_modules", "tsx", "dist", "cli.mjs");
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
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
