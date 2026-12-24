import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { plannerMessages } from "../src/next.ts";

const api = (role: string, messages: unknown[], calls: string[] = []) => async <T>(_method: string, path: string) => {
  calls.push(path);
  return (path === "/me" ? { role } : { messages }) as T;
};

test("next shows a planner every waiting message and keeps the full text in a file", async () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-next-"));
  try {
    const long = "x".repeat(9000) + " END";
    const text = await plannerMessages("tlabs", api("junior_planner", [
      { kind: "nudge", created_by: "zley", body: long }, { kind: "report", thread: "T201", created_by: "co5", body: "done" },
    ]), home);
    assert.match(text!, /2 message\(s\) for you/);
    assert.match(text!, /report T201 from co5/);
    assert.ok(readFileSync(join(home, "inbox", "tlabs-last.md"), "utf8").includes(long));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("next leaves a worker's inbox alone and is quiet for a planner without messages", async () => {
  const calls: string[] = [];
  assert.equal(await plannerMessages("co5", api("worker", [{ kind: "nudge", body: "x" }], calls), "unused"), null);
  assert.deepEqual(calls, ["/me"]);
  assert.equal(await plannerMessages("tcon", api("junior_planner", []), "unused"), null);
});
