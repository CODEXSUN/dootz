import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("live-page signals against isolated Coditz", { skip: process.env.DOOTZ_SIGNALS_E2E !== "1", timeout: 120000 }, async () => {
  const coditz = resolve(process.env.DOOTZ_SIGNAL_CODETZ ?? "");
  assert.match(coditz.replaceAll("\\", "/"), /\/coditz-co3\/devkits\/coditz$/);
  const port = 15520;
  const probe = createServer();
  await new Promise<void>((ok, fail) => { probe.once("error", fail); probe.listen(port, "127.0.0.1", ok); });
  await new Promise<void>(ok => probe.close(() => ok()));
  const home = mkdtempSync(join(tmpdir(), "dootz-signals-real-"));
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, DB_NAME: "coditz_co2_signals_dev", API_PORT: String(port), WEB_PORT: "15020",
    DEV_ACTOR: "1", DOOTZ_HOME: join(home, "dootz"), CODEX_HOME: join(home, "codex"), CODITZ_URL: url };
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, "zley", ...args], { env, encoding: "utf8", timeout: 20000 });
  const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(url + path, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return r;
  };
  let api: ReturnType<typeof spawn> | undefined;
  try {
    const migration = spawnSync(process.execPath, ["--import", "tsx", "api/src/database/migrate.ts"], { cwd: coditz, env, encoding: "utf8", timeout: 60000 });
    assert.equal(migration.status, 0, "Isolated database migration failed");
    api = spawn(process.execPath, ["--import", "tsx", "api/src/server.ts"], { cwd: coditz, env, stdio: "ignore" });
    let healthy = false;
    for (let i = 0; i < 150; i++) {
      try { healthy = (await request("GET", "/health")).ok; } catch { /* starting */ }
      if (healthy) break;
      await new Promise(r => setTimeout(r, 200));
    }
    assert.ok(healthy, "Isolated Coditz did not start");
    const owner = { "X-Actor": "sundar" };
    const tokenResponse = await request("POST", "/workers/zley/tokens", { label: "signal test" }, owner);
    assert.ok(tokenResponse.ok, "Could not create test planner token");
    const { token } = await tokenResponse.json() as { token: string };
    mkdirSync(join(env.DOOTZ_HOME, "keys"), { recursive: true });
    writeFileSync(join(env.DOOTZ_HOME, "keys", "zley.key"), token);
    const sha = execFileSync("git", ["-C", "C:/workspace", "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const ready = run("ready", ".", sha.slice(0, 10), "Review integration");
    const id = ready.match(/S\d+/)?.[0];
    assert.ok(id);
    assert.match(run("signals"), new RegExp(id));
    assert.match(run("merged", id), /merged/);
    const decision = run("decide", "Which option for integration?");
    const decisionId = decision.match(/S\d+/)?.[0];
    assert.ok(decisionId);
    assert.match(decision, /No answer means no/);
    const denied = await request("POST", `/signals/${decisionId}/close`, { state: "answered", answer: "No" }, { Authorization: `Bearer ${token}` });
    assert.equal(denied.status, 403);
    const password = "isolated-test-password-123";
    const setup = spawnSync(process.execPath, ["--import", "tsx", "tools/login-setup.ts", "sundar", "--reset"], { cwd: coditz, env, encoding: "utf8", timeout: 30000 });
    assert.equal(setup.status, 0, "Isolated owner setup failed");
    const code = setup.stdout.match(/One-time setup code[^\r\n]*: ([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(code, "Setup code missing");
    assert.equal((await request("POST", "/login/setup", { name: "sundar", code, password })).status, 204);
    const login = await request("POST", "/login", { name: "sundar", password });
    assert.ok(login.ok);
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const answered = await request("POST", `/signals/${decisionId}/close`, { state: "answered", answer: "Use option B" }, { Cookie: cookie, Origin: "http://127.0.0.1:15020" });
    assert.ok(answered.ok, "Browser-session decision failed");
    const watch = run("watch", "--collect", "0", "--max-hours", "0.001");
    assert.match(watch, new RegExp(`${decisionId}.*Use option B`));
    assert.match(run("signals", "--all"), /answered/);
  } finally {
    if (api && api.exitCode === null) { const exited = new Promise<void>(r => api!.once("exit", () => r())); api.kill(); await exited; }
    rmSync(home, { recursive: true, force: true });
  }
});
