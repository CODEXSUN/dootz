import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatHandover, formatWarnings, plannerMessages, workerMessages } from "../src/next.ts";

test("handover text is first-class and omits details for unreadable predecessors", () => {
  const text = formatHandover([
    { number: "T366", title: "Public work", may_read: true, commit: "coditz abc123", report: "Done and checked." },
    { number: "T365", title: "Private work", may_read: false },
  ]);
  assert.match(text, /^Finished tasks before this one:/);
  assert.match(text, /T366: Public work[\s\S]*Commit: coditz abc123[\s\S]*Report: Done and checked\./);
  assert.match(text, /T365: Private work/);
  assert.ok(!text.includes("Commit: none recorded\n  Report") || !text.includes("Private work\n  Commit"));
});

test("multiple warnings are printed as one plain word list", () => {
  assert.equal(formatWarnings(["co3 cannot open #95: put the needed text into the task", "co3 cannot open #96: put the needed text into the task"]),
    "Warnings:\n- co3 cannot open #95: put the needed text into the task\n- co3 cannot open #96: put the needed text into the task");
});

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

test("the planner part leaves a worker's inbox alone and is quiet for a planner without messages", async () => {
  const calls: string[] = [];
  assert.equal(await plannerMessages("co5", api("worker", [{ kind: "nudge", body: "x" }], calls), "unused"), null);
  assert.deepEqual(calls, ["/me"]);
  assert.equal(await plannerMessages("tcon", api("junior_planner", []), "unused"), null);
});

test("next shows a worker the fresh messages with their time, counts old ones and leaves task lines alone", async () => {
  const home = mkdtempSync(join(tmpdir(), "dootz-next-"));
  const now = Date.parse("2026-12-26T02:15:00Z"), sent: unknown[] = [];
  const call = async <T>(method: string, path: string, body?: unknown) => {
    if (method === "POST") { sent.push([path, body]); return {} as T; }
    return (path === "/me" ? { role: "worker" } : { messages: [
      { id: 1, kind: "nudge", created_by: "zley", body: "old order", created_at: "2026-12-24T10:00:00Z" },
      { id: 2, kind: "close", thread: "T9", created_by: "zley", body: "closed", created_at: "2026-12-26T02:00:00Z" },
      { id: 3, kind: "nudge", created_by: "sutra", body: "review the ui", created_at: "2026-12-26T02:12:00Z" },
      { id: 4, kind: "note", thread: "T276", created_by: "sundar", body: "phone too", created_at: "2026-12-26T02:14:00Z" },
    ] }) as T;
  };
  try {
    const text = await workerMessages("co1", call, home, now);
    assert.match(text!, /2 message\(s\) for you/);
    assert.match(text!, /nudge from sutra, .*review the ui/s);
    assert.match(text!, /note T276 from sundar, .*phone too/s);
    assert.match(text!, /1 message\(s\) older than 12 hours/);
    assert.ok(!text!.includes("old order") && !text!.includes("closed"));
    assert.ok(readFileSync(join(home, "inbox", "co1-last.md"), "utf8").includes("old order"), "old words are kept in the file");
    assert.deepEqual(sent, [["/me/inbox/confirm", { ids: [1, 3, 4] }]]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("next is quiet for a worker with only task lines, and does not touch a planner's inbox", async () => {
  const calls: string[] = [];
  assert.equal(await workerMessages("co5", api("worker", [{ kind: "assign", body: "x" }], calls), "unused"), null);
  assert.deepEqual(calls, ["/me", "/me/inbox?peek=1"]);
  assert.equal(await workerMessages("tcon", api("junior_planner", [{ kind: "nudge", body: "x" }]), "unused"), null);
});
