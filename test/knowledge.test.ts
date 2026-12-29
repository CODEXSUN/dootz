import assert from "node:assert/strict";
import test from "node:test";
import { knowledgeCommand, normalizeKnowledgeNumber, type KnowledgeEntry } from "../src/knowledge.ts";

test("knowledge lookup accepts the K number forms", () => {
  assert.equal(normalizeKnowledgeNumber("K01"), "K01");
  assert.equal(normalizeKnowledgeNumber("K1"), "K01");
  assert.equal(normalizeKnowledgeNumber("#k01"), "K01");
  assert.throws(() => normalizeKnowledgeNumber("#12"), /Knowledge number/);
});

test("knowledge command prints the entry and its sources", async () => {
  const entry: KnowledgeEntry = { id: 1, number: "K01", title: "Workflow filtering", project: "coditz", section: "code", state: "final", summary: "Filters tasks.", detail: "Only matching tasks are shown.", sources: [{ path: "api/src/routes.ts", commit: "abc123" }], paths: ["api/src/routes.ts"], tasks: ["T12"], symbols: ["filterTasks"], commit_sha: "abc123" };
  let called = "", output = "";
  await knowledgeCommand("#K1", async <T>(_method: string, path: string) => { called = path; return entry as T; }, value => { output = value; });
  assert.equal(called, "/knowledge/K01");
  assert.match(output, /^K01 - Workflow filtering/);
  assert.match(output, /Sources:\n- api\/src\/routes\.ts/);
});
