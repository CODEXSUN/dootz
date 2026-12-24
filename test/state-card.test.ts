import assert from "node:assert/strict";
import { test } from "node:test";
import { stateCardCommand } from "../src/state-card.ts";

test("state cards read and save General and named lanes with versions", async () => {
  const calls: unknown[] = [], lines: string[] = [];
  const api = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push([method, path, body]);
    return (method === "GET" ? [{ id: null, name: "General", version: 3, state_card: "Existing" },
      { id: 12, name: "API", version: 7, state_card: "" }] : {}) as T;
  };
  const run = (args: string[]) => stateCardCommand(args, api, line => lines.push(line));
  await run(["p"]); assert.equal(lines[0], "Existing");
  await run(["p", "--lane", "API"]); assert.equal(lines[1], "No state card yet.");
  const text = "Goal: G\nDone today: D\nNow: N\nNext: X\nBlockers: B";
  await run(["p", text]);
  assert.deepEqual(calls[3], ["PATCH", "/chat/general/p/card", { version: 3, state_card: text }]);
  assert.ok(!lines.some(l => l.startsWith("Warning")));
  await run(["p", "--lane", "api", "Goal: G"]);
  assert.deepEqual(calls[5], ["PATCH", "/chat/lanes/12", { version: 7, state_card: "Goal: G" }]);
  assert.match(lines.at(-2)!, /Warning.*Done today.*Now.*Next.*Blockers/);
  const count = calls.length;
  await assert.rejects(run(["p", "x".repeat(8001)]), /8000/);
  await assert.rejects(run(["p", "--lane"]), /lane/);
  assert.equal(calls.length, count);
});

test("a conflicting save is surfaced without retry", async () => {
  let patches = 0;
  const api = async <T,>(method: string): Promise<T> => {
    if (method === "PATCH") { patches++; throw new Error("coditz 409: This card changed."); }
    return [{ id: null, name: "General", version: 1, state_card: "" }] as T;
  };
  await assert.rejects(stateCardCommand(["p", "Goal: G"], api, () => {}), /409/);
  assert.equal(patches, 1);
});
