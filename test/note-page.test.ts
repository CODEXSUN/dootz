import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function run(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args], { env });
    let stdout = ""; let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject); child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
function setup(home: string, url: string) {
  mkdirSync(join(home, "keys"), { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ url }));
  writeFileSync(join(home, "keys", "zley.key"), "test-token\n");
}

test("planner note-page lists, shows, creates, and edits with the latest note version", async () => {
  const seen: Array<{ method: string; path: string; body?: any }> = [];
  const note: any = { uuid: "abcd1234-1111-4111-8111-111111111111", project: "coditz", kind: "note", title: "Work log", body: "first\n", version: 4, created_by: "zley" };
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    seen.push({ method: request.method ?? "GET", path: request.url ?? "/", ...(body ? { body } : {}) });
    let status = 200; let value: any = note;
    if (request.url === "/me") value = { role: "planner" };
    else if (request.url === "/notes?project=coditz" && request.method === "GET") value = [note];
    else if (request.url === "/notes" && request.method === "GET") value = [note];
    else if (request.url === `/notes/${note.uuid}` && request.method === "GET") value = note;
    else if (request.url === "/notes" && request.method === "POST") { status = 201; value = { ...body, uuid: "beef5678-2222-4222-8222-222222222222", version: 1, created_by: "zley" }; }
    else if (request.url === `/notes/${note.uuid}` && request.method === "PATCH") { Object.assign(note, body, { version: note.version + 1 }); value = note; }
    else { status = 404; value = { title: "not found" }; }
    response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value));
  });
  const url = await listen(server); const home = mkdtempSync(join(tmpdir(), "dootz-note-page-"));
  const file = join(home, "body.md"); setup(home, url); writeFileSync(file, "\uFEFFsecond\r\nline\r\n");
  const env = { ...process.env, CODITZ_URL: url, DOOTZ_HOME: home };
  const invoke = (...args: string[]) => run(["zley", "note-page", ...args], env);
  try {
    let result = await invoke("list", "--project", "coditz");
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /abcd1234 \[coditz\] Work log/);
    result = await invoke("show", "abcd");
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /first/);
    result = await invoke("new", "--project", "coditz", "--title", "New log", "--file", file);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /Created note beef5678/);
    assert.deepEqual(seen.find((item) => item.method === "POST")?.body, { project: "coditz", kind: "note", title: "New log", body: "second\nline\n" });
    result = await invoke("edit", "abcd", "--file", file, "--title", "Updated log");
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /version 5/);
    assert.deepEqual(seen.find((item) => item.method === "PATCH")?.body, { version: 4, body: "second\nline\n", title: "Updated log" });
    assert.equal(note.body, readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});

test("workers may list and show project notes but cannot write", async () => {
  const seen: string[] = [];
  const note = { uuid: "abcd1234-1111-4111-8111-111111111111", project: "coditz", kind: "note", title: "Work log", body: "first", version: 1, created_by: "zley" };
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`); response.setHeader("content-type", "application/json");
    const value = request.url === "/me" ? { role: "worker" } : request.url === "/notes" ? [note] : note;
    response.end(JSON.stringify(value));
  });
  const url = await listen(server); const home = mkdtempSync(join(tmpdir(), "dootz-note-worker-")); setup(home, url);
  const file = join(home, "body.md"); writeFileSync(file, "worker edit");
  const env = { ...process.env, CODITZ_URL: url, DOOTZ_HOME: home };
  try {
    let result = await run(["zley", "note-page", "list"], env); assert.equal(result.status, 0, result.stderr);
    result = await run(["zley", "note-page", "show", "abcd"], env); assert.equal(result.status, 0, result.stderr);
    result = await run(["zley", "note-page", "new", "--project", "coditz", "--title", "No", "--file", file], env);
    assert.equal(result.status, 1); assert.match(result.stderr, /Only planners can create/);
    result = await run(["zley", "note-page", "edit", "abcd", "--file", file], env);
    assert.equal(result.status, 1); assert.match(result.stderr, /Only planners can edit/);
    assert.equal(seen.some((item) => item.startsWith("POST ") || item.startsWith("PATCH ")), false);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});

test("note edit reports a concurrent version conflict without retrying the write", async () => {
  const seen: string[] = [];
  const note = { uuid: "abcd1234-1111-4111-8111-111111111111", project: "coditz", kind: "note", title: "Work log", body: "first", version: 4, created_by: "zley" };
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`); response.setHeader("content-type", "application/json");
    if (request.url === "/me") response.end(JSON.stringify({ role: "planner" }));
    else if (request.url === `/notes/${note.uuid}` && request.method === "GET") response.end(JSON.stringify(note));
    else if (request.url === `/notes/${note.uuid}` && request.method === "PATCH") { response.writeHead(409); response.end(JSON.stringify({ title: "This note changed. Reload before saving." })); }
    else { response.writeHead(404); response.end(JSON.stringify({ title: "not found" })); }
  });
  const url = await listen(server); const home = mkdtempSync(join(tmpdir(), "dootz-note-conflict-"));
  setup(home, url); const file = join(home, "body.md"); writeFileSync(file, "new body\n");
  try {
    const result = await run(["zley", "note-page", "edit", note.uuid, "--file", file], { ...process.env, CODITZ_URL: url, DOOTZ_HOME: home });
    assert.equal(result.status, 1); assert.match(result.stderr, /changed while you were editing.*Nothing was overwritten/);
    assert.deepEqual(seen, ["GET /me/inbox?peek=1", "GET /me", `GET /notes/${note.uuid}`, `PATCH /notes/${note.uuid}`]);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});
