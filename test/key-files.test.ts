import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { removeMovedLegacyKeys, windowsSystemTool } from "../src/config.ts";

const cliPath = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
function cli(home: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [cliPath, ...args], { env: { ...process.env, DOOTZ_HOME: home, ...extra }, encoding: "utf8" });
}
function cliAsync(home: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], { env: { ...process.env, DOOTZ_HOME: home, ...extra } });
    let stdout = ""; let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject); child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}
function saveKey(home: string, name: string, value: string) {
  const source = "import { saveKey } from './src/config.ts'; if (!process.env.KEY_NAME || !process.env.TEST_KEY) throw new Error('missing test input'); saveKey(process.env.KEY_NAME, process.env.TEST_KEY);";
  return spawnSync(process.execPath, ["--input-type=module", "-e", source], { env: { ...process.env, DOOTZ_HOME: home, KEY_NAME: name, TEST_KEY: value }, encoding: "utf8" });
}
function checkKey(home: string, kind: "worker" | "lead" | "relay", name: string, value: string) {
  const source = "import { getWorkerKey, getLeadKey, getRelayKey } from './src/config.ts'; if (!process.env.TEST_KEY) process.exit(8); const get = process.env.KEY_KIND === 'worker' ? () => getWorkerKey(process.env.KEY_NAME || '') : process.env.KEY_KIND === 'lead' ? getLeadKey : getRelayKey; if (get() !== process.env.TEST_KEY) process.exit(9);";
  return spawnSync(process.execPath, ["--input-type=module", "-e", source], { env: { ...process.env, DOOTZ_HOME: home, KEY_KIND: kind, KEY_NAME: name, TEST_KEY: value }, encoding: "utf8" });
}
function cleanup(home: string) {
  if (process.platform === "win32" && existsSync(home)) {
    try { execFileSync(windowsSystemTool("icacls.exe"), [home, "/reset", "/t", "/c"], { encoding: "utf8", windowsHide: true }); } catch { /* temporary folder cleanup still gets a chance */ }
  }
  rmSync(home, { recursive: true, force: true });
}
test("legacy keys keep working with one warning, then move idempotently without printing secrets", () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-keys-legacy-")); const secret = "invented-co1-secret-9172";
  writeFileSync(join(home, "config.json"), JSON.stringify({ url: "http://127.0.0.1:5500", custom_setting: "keep", tokens: { co1: secret, co2: "invented-co2-secret-3178", dev_2: "invented-under-secret-8217" }, relay_token: "invented-relay-secret-4120", lead_token: "invented-lead-secret-5811" }));
  try {
    assert.equal(checkKey(home, "worker", "co1", secret).status, 0);
    const old = cli(home, ["status"]);
    assert.equal(old.status, 0, old.stderr); assert.equal(old.stderr.trim().split("\n").length, 1); assert.match(old.stderr, /run 'dootz keys move'/);
    assert.match(old.stdout, /relay: token set/); assert.match(old.stdout, /workers: co1, co2, dev_2/);
    assert.doesNotMatch(`${old.stdout}\n${old.stderr}`, /invented-(?:co1|co2|relay|lead)-secret|invented-under-secret/);

    const moved = cli(home, ["keys", "move"]);
    assert.equal(moved.status, 0, moved.stderr); assert.match(moved.stdout, /_lead, _relay, co1, co2, dev_2/);
    assert.equal((moved.stderr.match(/keys are still in config\.json/g) ?? []).length, 1);
    assert.doesNotMatch(`${moved.stdout}\n${moved.stderr}`, /invented-(?:co1|co2|relay|lead)-secret|invented-under-secret/);
    const config = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
    assert.equal(config.custom_setting, "keep"); assert.equal(config.tokens, undefined); assert.equal(config.relay_token, undefined); assert.equal(config.lead_token, undefined);
    assert.equal(readFileSync(join(home, "keys", "co1.key"), "utf8"), `${secret}\n`);
    assert.equal(readFileSync(join(home, "keys", "dev_2.key"), "utf8"), "invented-under-secret-8217\n");
    const repeated = cli(home, ["keys", "move"]); assert.equal(repeated.status, 0); assert.match(repeated.stdout, /No legacy keys/); assert.equal(repeated.stderr, "");
  } finally { cleanup(home); }
});

test("a partial key migration can finish on a second run", () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-keys-resume-")); const config = join(home, "config.json");
  mkdirSync(join(home, "keys"));
  writeFileSync(config, JSON.stringify({ url: "http://127.0.0.1:5500", tokens: { co1: "invented-old-one", co2: "invented-old-two" } }));
  writeFileSync(join(home, "keys", "co2.key"), "broken\nmultiline\n");
  try {
    const interrupted = cli(home, ["keys", "move"]);
    assert.equal(interrupted.status, 1); assert.match(interrupted.stderr, /Cannot read key file for 'co2'/);
    assert.ok(readFileSync(config, "utf8").includes("invented-old-one"));
    assert.equal(readFileSync(join(home, "keys", "co1.key"), "utf8"), "invented-old-one\n");
    assert.doesNotMatch(`${interrupted.stdout}\n${interrupted.stderr}`, /invented-old/);

    const sid = execFileSync(windowsSystemTool("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }).match(/\bS-\d-\d+(?:-\d+)+\b/)?.[0];
    assert.ok(sid);
    execFileSync(windowsSystemTool("icacls.exe"), [join(home, "keys", "co2.key"), "/grant:r", `*${sid}:(F)`], { encoding: "utf8", windowsHide: true });
    rmSync(join(home, "keys", "co2.key"));
    const newer = saveKey(home, "co2", "invented-old-two"); assert.equal(newer.status, 0, newer.stderr);
    const resumed = cli(home, ["keys", "move"]);
    assert.equal(resumed.status, 0, resumed.stderr); assert.equal(JSON.parse(readFileSync(config, "utf8")).tokens, undefined);
    assert.equal(readFileSync(join(home, "keys", "co2.key"), "utf8"), "invented-old-two\n");
    assert.doesNotMatch(`${resumed.stdout}\n${resumed.stderr}`, /invented-old/);
  } finally { cleanup(home); }
});

test("migration preserves a changed or newly joined legacy key during final cleanup", () => {
  const snapshot = { tokens: { co1: "invented-initial-co1" }, relay_token: "invented-initial-relay" };
  const latest = { tokens: { co1: "invented-joined-co1", co2: "invented-new-co2" }, relay_token: "invented-initial-relay", lead_token: "invented-new-lead" };
  const result = removeMovedLegacyKeys(snapshot, latest, (name) => name === "co1" ? "invented-initial-co1" : name === "_relay" ? "invented-initial-relay" : undefined);
  assert.deepEqual(result.config.tokens, latest.tokens);
  assert.equal(result.config.relay_token, undefined);
  assert.equal(result.config.lead_token, latest.lead_token);
  assert.deepEqual(result.remainingNames, ["_lead", "co1", "co2"]);
});

test("a conflicting key file is kept and the worker name is printed without either key", () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-keys-conflict-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ tokens: { co8: "invented-config-co8" } }));
  try {
    const key = saveKey(home, "co8", "invented-file-co8"); assert.equal(key.status, 0, key.stderr);
    const moved = cli(home, ["keys", "move"]);
    assert.equal(moved.status, 0, moved.stderr); assert.match(moved.stdout, /Kept config\.json keys for: co8/);
    assert.equal(JSON.parse(readFileSync(join(home, "config.json"), "utf8")).tokens.co8, "invented-config-co8");
    assert.doesNotMatch(`${moved.stdout}\n${moved.stderr}`, /invented-(?:config|file)-co8/);
  } finally { cleanup(home); }
});

test("worker, lead, and relay accessors read only their named key files; output stays secret-free", () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-keys-isolation-"));
  try {
    for (const [name, value] of [["co1", "invented-worker-one"], ["co2", "invented-worker-two"]]) {
      const saved = saveKey(home, name, value); assert.equal(saved.status, 0, saved.stderr);
    }
    assert.equal(checkKey(home, "worker", "co1", "invented-worker-one").status, 0);
    const savedLead = cli(home, ["lead", "token", "invented-lead-key"]); assert.equal(savedLead.status, 0); assert.doesNotMatch(savedLead.stdout, /invented-lead-key/);
    assert.equal(checkKey(home, "lead", "", "invented-lead-key").status, 0);
    const savedRelay = cli(home, ["relay-token", "invented-relay-key"]); assert.equal(savedRelay.status, 0);
    assert.equal(checkKey(home, "relay", "", "invented-relay-key").status, 0);
    assert.doesNotMatch(`${savedRelay.stdout}\n${savedRelay.stderr}`, /invented-relay-key/);
    assert.doesNotMatch(`${cli(home, ["status"]).stdout}\n${cli(home, ["status"]).stderr}`, /invented-(?:worker-one|worker-two|lead-key|relay-key)/);
    const badName = saveKey(home, "../co2", "invented-path-key");
    assert.notEqual(badName.status, 0); assert.doesNotMatch(`${badName.stdout}\n${badName.stderr}`, /invented-path-key/);
    const badReserved = saveKey(home, "_other", "invented-reserved-key");
    assert.notEqual(badReserved.status, 0); assert.doesNotMatch(`${badReserved.stdout}\n${badReserved.stderr}`, /invented-reserved-key/);
  } finally { cleanup(home); }
});

test("worker, lead, and relay commands use their own key files", async () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-keys-join-")); const codexHome = join(home, "codex");
  const code = "J0IN77"; const secret = "invented-bound-worker-key"; const chat = "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeee05";
  const calls: Array<{ method: string; path: string; authorization?: string; body?: unknown }> = [];
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    calls.push({ method: request.method ?? "GET", path: request.url ?? "/", authorization: request.headers.authorization, ...(text ? { body: JSON.parse(text) } : {}) });
    const value = request.url === "/join" ? { token: secret, role: "worker" }
      : request.url === "/health" ? { queue: "1" }
        : request.url === "/board" ? { workers: [], open: [] }
          : request.url?.startsWith("/wakes/next") ? { wakes: [] } : {};
    response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const sessionDir = join(codexHome, "sessions", "2026", "12", "24"); mkdirSync(sessionDir, { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ url }));
  writeFileSync(join(sessionDir, `rollout-2026-12-24T10-00-00-${chat}.jsonl`), [
    JSON.stringify({ type: "session_meta", payload: { id: chat, cwd: "C:\\workspace" } }),
    JSON.stringify({ type: "response_item", payload: { role: "user", content: [{ type: "input_text", text: `You are dev_2. Run dootz join dev_2 ${code}` }] } }),
  ].join("\n"));
  try {
    const result = await cliAsync(home, ["join", "dev_2", code], { CODEX_HOME: codexHome, CODITZ_URL: url });
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /joined coditz as dev_2/);
    assert.deepEqual(calls.map((item) => item.path), ["/join"]);
    assert.equal(readFileSync(join(home, "keys", "dev_2.key"), "utf8"), `${secret}\n`);
    assert.equal(JSON.parse(readFileSync(join(home, "config.json"), "utf8")).tokens, undefined);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /invented-bound-worker-key/);

    const other = saveKey(home, "co6", "invented-other-worker-key"); assert.equal(other.status, 0, other.stderr);
    const worker = await cliAsync(home, ["dev_2", "me"], { CODEX_HOME: codexHome, CODITZ_URL: url });
    assert.equal(worker.status, 0, worker.stderr);
    assert.equal(calls.at(-1)?.authorization, `Bearer ${secret}`);
    assert.doesNotMatch(`${worker.stdout}\n${worker.stderr}`, /invented-other-worker-key/);

    const leadKey = "invented-lead-board-key"; const leadWrite = await cliAsync(home, ["lead", "token", leadKey], { CODITZ_URL: url });
    assert.equal(leadWrite.status, 0, leadWrite.stderr); assert.doesNotMatch(`${leadWrite.stdout}\n${leadWrite.stderr}`, /invented-lead-board-key/);
    const board = await cliAsync(home, ["lead", "board"], { CODITZ_URL: url });
    assert.equal(board.status, 0, board.stderr); assert.equal(calls.at(-1)?.path, "/board"); assert.equal(calls.at(-1)?.authorization, `Bearer ${leadKey}`);

    const relayKey = "invented-relay-delivery-key"; const relayWrite = await cliAsync(home, ["relay-token", relayKey], { CODITZ_URL: url });
    assert.equal(relayWrite.status, 0, relayWrite.stderr); assert.doesNotMatch(`${relayWrite.stdout}\n${relayWrite.stderr}`, /invented-relay-delivery-key/);
    const relayed = await cliAsync(home, ["relay", "--once"], { CODEX_HOME: codexHome, CODITZ_URL: url });
    assert.equal(relayed.status, 0, relayed.stderr);
    const boardRequest = calls.findLast((item) => item.path === "/board");
    const relayRequests = calls.filter((item) => item.path === "/relay/chats" || item.path.startsWith("/wakes/next"));
    assert.equal(boardRequest?.authorization, `Bearer ${leadKey}`);
    assert.ok(relayRequests.length >= 2 && relayRequests.every((item) => item.authorization === `Bearer ${relayKey}`));
    assert.doesNotMatch(`${relayed.stdout}\n${relayed.stderr}`, /invented-(?:bound-worker|other-worker|lead-board|relay-delivery)-key/);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); cleanup(home); }
});

test("concurrent key saves preserve distinct workers and new files have the required Windows ACL", { skip: process.platform !== "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-keys-parallel-"));
  try {
    const writes = [["co3", "invented-parallel-three"], ["co4", "invented-parallel-four"]].map(([name, value]) =>
      spawnSync(process.execPath, ["--input-type=module", "-e", "import { saveWorkerKey } from './src/config.ts'; if (!process.env.KEY_NAME || !process.env.TEST_KEY) throw new Error('missing test input'); saveWorkerKey(process.env.KEY_NAME, process.env.TEST_KEY);"], { env: { ...process.env, DOOTZ_HOME: home, KEY_NAME: name!, TEST_KEY: value! }, encoding: "utf8" }));
    assert.deepEqual(writes.map((item) => item.status), [0, 0]);
    assert.equal(readFileSync(join(home, "keys", "co3.key"), "utf8"), "invented-parallel-three\n");
    assert.equal(readFileSync(join(home, "keys", "co4.key"), "utf8"), "invented-parallel-four\n");

    const acl = execFileSync(windowsSystemTool("icacls.exe"), [join(home, "keys", "co3.key")], { encoding: "utf8" });
    const identity = execFileSync(windowsSystemTool("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }).match(/^"([^"]+)"/)?.[1];
    assert.ok(identity && acl.toLowerCase().includes(identity.toLowerCase())); assert.match(acl, /S-1-5-18|NT AUTHORITY\\SYSTEM/i); assert.match(acl, /S-1-5-32-544|BUILTIN\\Administrators/i);
    assert.doesNotMatch(acl, /Everyone|Authenticated Users|BUILTIN\\Users|LogonSessionId/i);
  } finally { cleanup(home); }
});

test("relay-token writes only the relay key and status prints names, never key values", () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-keys-status-"));
  try {
    const token = "invented-status-relay-key";
    const saved = cli(home, ["relay-token", token]); assert.equal(saved.status, 0); assert.doesNotMatch(saved.stdout, /invented-status-relay-key/);
    const worker = saveKey(home, "co7", "invented-status-worker-key"); assert.equal(worker.status, 0);
    const status = cli(home, ["status"]); assert.equal(status.status, 0); assert.match(status.stdout, /relay: token set/); assert.match(status.stdout, /workers: co7/);
    assert.doesNotMatch(`${status.stdout}\n${status.stderr}`, /invented-status-(?:relay|worker)-key/);
    assert.ok(existsSync(join(home, "keys", "_relay.key"))); assert.equal(existsSync(join(home, "config.json")), false);
  } finally { cleanup(home); }
});
