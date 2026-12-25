import assert from "node:assert/strict";
import { test } from "node:test";
import { openInWindow } from "../src/codex.ts";

const id = "00000000-0000-4000-8000-000000000001";
test("Codex app open: it is asked once and takes the chat", async () => {
  let asked = 0, looks = 0;
  assert.equal(await openInWindow(id, { appOpen: async () => true, open: async () => { asked++; }, ownerOf: () => ++looks > 2 ? "held" : "free", pauseMs: 1 }), "held");
  assert.equal(asked, 1);
});
test("Codex app closed: it is not started", async () => {
  let asked = 0;
  assert.equal(await openInWindow(id, { appOpen: async () => false, open: async () => { asked++; } }), "closed");
  assert.equal(asked, 0);
});
test("Codex app open but the chat does not load: a clear error, the chat is not taken", async () => {
  await assert.rejects(openInWindow(id, { appOpen: async () => true, open: async () => {}, ownerOf: () => "free", tries: 2, pauseMs: 1 }), /Open the chat once in Codex/);
});
test("only a chat id can become a link", async () => {
  await assert.rejects(openInWindow("x'; calc", { appOpen: async () => true, tries: 1, pauseMs: 1 }), /not a Codex chat id/);
});
