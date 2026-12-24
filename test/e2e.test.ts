// End-to-end: fake Codex session + throwaway coditz (DOOTZ_E2E_URL) -> join, deliveries, worker flow, relay (dry).
// Needs: coditz API on a throwaway DB with DEV_ACTOR=1. Run: DOOTZ_E2E_URL=http://127.0.0.1:5599 node --test test/
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const URL_ = process.env.DOOTZ_E2E_URL;
const root = mkdtempSync(join(tmpdir(), "dootz-e2e-"));
const env = { ...process.env, DOOTZ_HOME: join(root, "dootz"), CODEX_HOME: join(root, "codex"), CODITZ_URL: URL_ ?? "" };
const cli = (...args: string[]) => execFileSync(process.execPath, ["src/cli.ts", ...args], { env, encoding: "utf8" });
const cliFails = (...args: string[]) => { try { cli(...args); return ""; } catch (e) { return String((e as { stderr: string }).stderr); } };

const lead = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(URL_ + path, { method, headers: { "X-Actor": "zley", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  assert.ok(res.ok, `${path} ${res.status} ${JSON.stringify(data)}`);
  return data;
};

function fakeCodexChat(chatId: string, userText: string) {
  const dir = join(env.CODEX_HOME, "sessions", "2026", "12", "22");
  mkdirSync(dir, { recursive: true });
  const lines = [
    { type: "session_meta", payload: { id: chatId, cwd: "D:\\workspace" } },
    { type: "response_item", payload: { role: "user", content: [{ type: "input_text", text: userText }] } },
  ];
  writeFileSync(join(dir, `rollout-2026-12-22T10-00-00-${chatId}.jsonl`), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
}

test("dootz binds a Codex chat and relays the full thread flow", { skip: !URL_ }, async () => {
  await lead("POST", "/workers", { name: "co1", tool: "codex", team: "lead" });
  await lead("POST", "/workers", { name: "co9", role: "supervisor", tool: "codex" });
  await lead("POST", "/projects", { code: "e2e", name: "E2E", team: "lead" });

  // join: code must be inside a user message of a chat
  const jc = await lead("POST", "/workers/co1/join-code");
  assert.match(cliFails("join", "co1", jc.code), /No Codex chat contains/);
  const chat = "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeee01";
  fakeCodexChat(chat, jc.line);
  assert.match(cli("join", "co1", jc.code), /joined coditz as co1/);
  assert.equal(readFileSync(join(env.DOOTZ_HOME, "keys", "co1.key"), "utf8").trim().startsWith("cdz_"), true);
  assert.match(cliFails("join", "co1", jc.code), /unknown, used/); // one-time

  const sup = await lead("POST", "/workers/co9/join-code");
  const supChat = "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeee09";
  fakeCodexChat(supChat, sup.line);
  cli("join", "co9", sup.code);

  const me = JSON.parse(cli("co1", "me"));
  assert.equal(me.name, "co1");
  assert.equal(me.session.chat_id, chat);

  // thread for co1 -> assign delivery
  await lead("POST", "/prompts", { code: "#900", project: "e2e", title: "E2E task", body: "Do the e2e thing" });
  const t = await lead("POST", "/threads", { project: "e2e", title: "E2E thread", prompt: "#900", worker: "co1" });
  let pending = await lead("GET", "/deliveries/pending");
  assert.ok(pending.some((d: { worker: string; kind: string; chat_id: string }) => d.worker === "co1" && d.kind === "assign" && d.chat_id === chat));

  assert.match(cli("co1", "next"), /Do the e2e thing/);
  assert.match(cli("co1", "claim", t.number), /claimed/);
  assert.match(cli("co1", "ack", t.number, "starting"), /working/);
  assert.match(cli("co1", "ask", t.number, "which", "port?"), /waiting/);
  pending = await lead("GET", "/deliveries/pending");
  assert.ok(pending.some((d: { worker: string; kind: string }) => d.worker === "co9" && d.kind === "question"), "question goes to supervisor");
  assert.match(cliFails("co1", "answer", t.number, "x"), /403/);
  assert.match(cli("co9", "answer", t.number, "5500"), /working/);
  pending = await lead("GET", "/deliveries/pending");
  assert.ok(pending.some((d: { worker: string; kind: string }) => d.worker === "co1" && d.kind === "answer"), "answer goes back to worker");

  const reportFile = join(root, "report.md");
  writeFileSync(reportFile, "Report #900 done\nbuild: pass");
  assert.match(cliFails("co1", "report", t.number, "--file", reportFile), /missing/); // format enforced
  writeFileSync(reportFile, "Changes: study\nCommit: none\nChecks: pass\nAssumptions: none\nOpen: none");
  assert.match(cliFails("co1", "report", t.number, "--file", reportFile), /use 'Commit: none \(reason\)'/i);
  writeFileSync(reportFile, "Changes: study\nCommit: none (study-only task)\nChecks: pass\nAssumptions: none\nOpen: none");
  assert.match(cli("co1", "report", t.number, "--file", reportFile), /review/);

  // A reported thread is under lead review and must not lock the worker.
  const followUp = await lead("POST", "/threads", { project: "e2e", title: "Follow-up", worker: "co1" });
  assert.match(cli("co1", "claim", followUp.number), /claimed/);

  // relay (dry): everything pending becomes delivered
  const relayTok = await lead("POST", "/workers/dootz/tokens", { label: "relay" });
  cli("relay-token", relayTok.token);
  // default: queue stays in coditz, relay only wakes the worker once
  assert.match(cli("relay", "--once", "--dry"), /wake co1 \(dry/);
  pending = await lead("GET", "/deliveries/pending");
  assert.ok(pending.length > 0, "messages stay queued in coditz");
  // pull: the worker takes its own messages
  assert.match(cli("co1", "wait", "--max", "1"), /---/);
  // the old push mode is gone; the other worker reads its own messages too
  assert.match(cliFails("relay", "--once", "--dry", "--push"), /--push is gone/);
  assert.match(cli("co9", "wait", "--max", "1"), /---/);
  pending = await lead("GET", "/deliveries/pending");
  assert.equal(pending.length, 0);
  const all = await lead("GET", "/deliveries");
  const mine = all.filter((d: { worker: string }) => d.worker === "co1" || d.worker === "co9");
  assert.ok(mine.length >= 3 && mine.every((d: { status: string }) => ["delivered", "confirmed"].includes(d.status)), JSON.stringify(mine));

  // tokens: bad token rejected, X-Actor still works only in dev
  const bad = await fetch(`${URL_}/me`, { headers: { Authorization: "Bearer cdz_nope" } });
  assert.equal(bad.status, 401);

  // rebind: new code ends the old session and old token
  const jc2 = await lead("POST", "/workers/co1/join-code");
  const chat2 = "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeee02";
  const oldToken = readFileSync(join(env.DOOTZ_HOME, "keys", "co1.key"), "utf8").trim();
  fakeCodexChat(chat2, jc2.line);
  cli("join", "co1", jc2.code);
  assert.equal(JSON.parse(cli("co1", "me")).session.chat_id, chat2);
  const old = await fetch(`${URL_}/me`, { headers: { Authorization: `Bearer ${oldToken}` } });
  assert.equal(old.status, 401, "old join token revoked on rebind");
});
