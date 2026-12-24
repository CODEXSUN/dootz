import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { call, requestTimeoutMs } from "../src/coditz.ts";

async function listen(server: Server, port = 0) {
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}
async function stop(server: Server) {
  await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
}
function relayProcess(port: number, mode: string, home: string, codex: string, timeout = 1_000) {
  const args = ["src/cli.ts", "relay", ...(mode === "1" ? [] : ["--dry"])];
  const child = spawn(process.execPath, args, { env: { ...process.env, DOOTZ_HOME: home, CODEX_HOME: codex, CODITZ_URL: `http://127.0.0.1:${port}`, DOOTZ_HTTP_TIMEOUT_MS: String(timeout) }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  return { child, read: () => output };
}
async function until(read: () => string, predicate: (text: string) => boolean, timeoutMs = 12_000) {
  const stopAt = Date.now() + timeoutMs;
  while (Date.now() < stopAt) {
    const value = read(); if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for relay output: ${read()}`);
}
function tempHomes() {
  const root = mkdtempSync(join(tmpdir(), "dootz-relay-reconnect-"));
  const home = join(root, "dootz"), codex = join(root, "codex");
  mkdirSync(join(home, "keys"), { recursive: true }); mkdirSync(codex);
  writeFileSync(join(home, "config.json"), JSON.stringify({}));
  writeFileSync(join(home, "keys", "_relay.key"), "test-relay\n");
  return { root, home, codex };
}
async function kill(child: ChildProcess) {
  child.kill(); await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

test("request deadlines include the server wait time and can be shortened for tests", async () => {
  assert.equal(requestTimeoutMs("/deliveries/pending?wait=25"), 35_000);
  assert.equal(requestTimeoutMs("/health"), 10_000);
  const server = createServer(() => {}); const port = await listen(server);
  const started = Date.now();
  await assert.rejects(call(`http://127.0.0.1:${port}`, null, "GET", "/health", undefined, 60), /timed out after 60 ms/);
  assert.ok(Date.now() - started < 1_500);
  await stop(server);
});

for (const mode of ["0", "watch", "1"]) {
  test(`relay reconnects once across a coditz restart in queue mode ${mode}`, async () => {
    const homes = tempHomes();
    let held = true, startedResolve!: () => void;
    const started = new Promise<void>((resolve) => { startedResolve = resolve; });
    let resumedCalls = 0;
    const makeServer = () => createServer((request, response) => {
      const path = request.url ?? "";
      response.setHeader("content-type", "application/json");
      if (path === "/health") { response.end(JSON.stringify({ queue: mode })); return; }
      if (mode === "1" && path.startsWith("/wakes/next")) {
        if (held) { startedResolve(); return; }
        resumedCalls++; response.end(JSON.stringify({ wakes: [] })); return;
      }
      if (mode !== "1" && path.startsWith("/deliveries/pending")) {
        if (held) { startedResolve(); return; }
        resumedCalls++;
        response.end(JSON.stringify(resumedCalls === 1 ? [{ id: 9, worker: "co1", tool: "codex", chat_id: "chat-1", cwd: "" }] : [])); return;
      }
      response.end(JSON.stringify({}));
    });
    let server = makeServer(); const port = await listen(server);
    const relay = relayProcess(port, mode, homes.home, homes.codex);
    try {
      await started;
      await stop(server); held = false; // longer than the one silent retry
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      server = makeServer(); await listen(server, port);
      const output = await until(relay.read, (text) => text.includes("reconnected after"));
      assert.equal((output.match(/coditz not reachable, trying again/g) ?? []).length, 1, output);
      assert.equal((output.match(/reconnected after/g) ?? []).length, 1, output);
      if (mode !== "1") {
        const delivered = await until(relay.read, (text) => text.includes("wake co1 (dry, message)"));
        await new Promise((resolve) => setTimeout(resolve, 200));
        assert.equal((delivered.match(/wake co1 \(dry, message\)/g) ?? []).length, 1, delivered);
      } else assert.ok(relay.read().includes("queue mode 1:"));
    } finally { await kill(relay.child); await stop(server); rmSync(homes.root, { recursive: true, force: true }); }
  });
}

test("a timed-out request is retried and the relay stays alive", async () => {
  const homes = tempHomes(); let hang = true;
  const server = createServer((request, response) => {
    if (request.url === "/health" && hang) return;
    response.setHeader("content-type", "application/json");
    response.end(request.url === "/health" ? JSON.stringify({ queue: "0" }) : JSON.stringify([]));
  });
  const port = await listen(server); const relay = relayProcess(port, "0", homes.home, homes.codex, 100);
  try {
    await until(relay.read, (text) => text.includes("coditz not reachable, trying again"));
    assert.equal(relay.child.exitCode, null);
    hang = false;
    const output = await until(relay.read, (text) => text.includes("reconnected after"));
    assert.equal((output.match(/coditz not reachable, trying again/g) ?? []).length, 1);
  } finally { await kill(relay.child); await stop(server); rmSync(homes.root, { recursive: true, force: true }); }
});

test("a 401 is logged clearly once and does not end the relay", async () => {
  const homes = tempHomes();
  const server = createServer((_request, response) => { response.writeHead(401, { "content-type": "application/json" }); response.end(JSON.stringify({ title: "Unauthorized" })); });
  const port = await listen(server); const relay = relayProcess(port, "0", homes.home, homes.codex, 100);
  try {
    const output = await until(relay.read, (text) => text.includes("coditz rejected the relay token (401)"));
    assert.equal((output.match(/coditz rejected the relay token \(401\)/g) ?? []).length, 1);
    assert.equal(output.includes("coditz not reachable"), false);
    assert.equal(relay.child.exitCode, null);
  } finally { await kill(relay.child); await stop(server); rmSync(homes.root, { recursive: true, force: true }); }
});

test("a refused token is not called reconnected while only /health answers", async () => {
  const homes = tempHomes(); let refuse = true;
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/health") { response.end(JSON.stringify({ queue: "0" })); return; }
    if (refuse) { response.writeHead(401); response.end(JSON.stringify({ title: "Unauthorized" })); return; }
    response.end("[]");
  });
  const port = await listen(server); const relay = relayProcess(port, "0", homes.home, homes.codex, 500);
  try {
    await until(relay.read, (text) => text.includes("rejected the relay token"));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(relay.read().includes("reconnected"), false);
    refuse = false;
  } finally { await kill(relay.child); await stop(server); rmSync(homes.root, { recursive: true, force: true }); }
});

test("no coditz: plain words; writing is never sent twice", async () => {
  let hits = 0; const server = createServer((request) => { hits++; request.socket.destroy(); }); const port = await listen(server); const url = `http://127.0.0.1:${port}`;
  await assert.rejects(call(url, null, "POST", "/threads", {}), /coditz is not reachable at/); assert.equal(hits, 1);
  await assert.rejects(call(url, null, "GET", "/board"), /coditz is not reachable at/); assert.equal(hits, 3);
  await stop(server);
});

test("an unexpected response error is logged and the main loop continues", async () => {
  const homes = tempHomes(); let pending = 0;
  const server = createServer((request, response) => {
    if (request.url === "/health") { response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ queue: "0" })); return; }
    if ((request.url ?? "").startsWith("/deliveries/pending")) {
      pending++;
      if (pending === 1) { response.setHeader("content-type", "application/json"); response.end("{}"); return; }
      response.setHeader("content-type", "application/json"); response.end("[]"); return;
    }
    response.end("{}");
  });
  const port = await listen(server); const relay = relayProcess(port, "0", homes.home, homes.codex, 500);
  try {
    const output = await until(relay.read, (text) => text.includes("relay error: pending is not iterable"));
    assert.ok(output.includes("relay on"));
    await until(relay.read, () => pending >= 2, 5_000);
    assert.equal(relay.child.exitCode, null);
  } finally { await kill(relay.child); await stop(server); rmSync(homes.root, { recursive: true, force: true }); }
});
