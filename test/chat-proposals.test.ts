import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chatAskCommand, formatChatAsk } from "../src/chat-asks.ts";

const idea = { title: "Title\nforged", summary: "Summary", body: "first\r\nlast\n", text_version: 3 };
const context = { id: "A12", type: "improve" as const, idea, project: "p", status: "working", last_message_id: 4, omitted: 0,
  lane: { name: "General", goal: "", state_card: "", status: "open" }, messages: [], tasks: [], question: { id: 4, author: "owner", body: "Improve" } };

test("improve asks save exact bytes and propose with version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dootz-proposal-")), file = join(dir, "body.md");
  const calls: unknown[] = [], lines: string[] = [];
  const api = (async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    return method === "GET" ? context : { id: 9 };
  }) as never;
  const run = (action: string, ...args: string[]) => chatAskCommand({ name: "zley", action, args, api, text: () => "", print: line => lines.push(line) });
  try {
    assert.match(formatChatAsk("zley", context), /propose A12 --version 3/);
    assert.match(formatChatAsk("zley", context), /Title\\nforged/);
    await run("ask", "A12", "--save", file);
    assert.equal(readFileSync(file, "utf8"), idea.body);
    await assert.rejects(run("ask", "A12", "--save", file), /EEXIST/);
    writeFileSync(file, "new\r\ntext");
    await run("propose", "A12", "--version", "3", "--note", "Updated", "--file", file, "--title", "New", "--summary", "Short");
    assert.deepEqual(calls.at(-1), { method: "POST", path: "/chat/asks/A12/proposal", body: { body: "new\r\ntext", note: "Updated", text_version: 3, title: "New", summary: "Short" } });
    writeFileSync(file, "");
    await assert.rejects(run("propose", "A12", "--version", "3", "--note", "Updated", "--file", file), /empty/);
    await assert.rejects(run("propose", "A12", "--version", "0", "--note", "Updated", "--file", file), /usage/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("proposal errors guide planners to the right command", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dootz-proposal-")), file = join(dir, "body.md");
  writeFileSync(file, "text");
  const api = (async (_method: string, path: string) => { throw new Error(path.endsWith("proposal") ? "coditz 409: The idea changed. Read it again." : "coditz 409: Submit a proposal for this ask"); }) as never;
  const run = (action: string, args: string[]) => chatAskCommand({ name: "zley", action, args, api, text: () => "answer", print: () => {} });
  try {
    await assert.rejects(run("propose", ["A12", "--version", "3", "--note", "Changed", "--file", file]), /The idea changed. Read it again: dootz zley ask A12/);
    await assert.rejects(run("reply", ["A12", "--last", "4", "answer"]), /use the propose command/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
