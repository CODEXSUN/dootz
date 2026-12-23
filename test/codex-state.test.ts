import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chatState } from "../src/codex.ts";

test("a manually stopped Codex turn is idle", () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-state-"));
  process.env.CODEX_HOME = home;
  const dir = join(home, "sessions", "2026", "12", "22");
  mkdirSync(dir, { recursive: true });
  const id = "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee";
  const file = join(dir, `rollout-${id}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "task_started" } })}\n${JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "turn_aborted" } })}\n`);
  utimesSync(file, new Date(), new Date());
  assert.equal(chatState(id).state, "idle");
});

test("chat quiet time follows the last complete line, not old file mtime", () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-last-line-"));
  process.env.CODEX_HOME = home;
  const dir = join(home, "sessions", "2024", "01", "01");
  mkdirSync(dir, { recursive: true });
  const id = "01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeef";
  const file = join(dir, `rollout-${id}.jsonl`);
  const timestamp = new Date(Date.now() - 5_000).toISOString();
  writeFileSync(file, `${JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "task_started" } })}\n${JSON.stringify({ timestamp, type: "event_msg", payload: { type: "progress" } })}\n`);
  utimesSync(file, new Date("2024-01-01"), new Date("2024-01-01"));
  const state = chatState(id);
  assert.equal(state.state, "running");
  assert.ok(state.quietSec < 60, `quietSec=${state.quietSec}`);
});
