import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
function config(home: string, url: string, keys: Record<string, string>) {
  mkdirSync(join(home, "keys"), { recursive: true }); writeFileSync(join(home, "config.json"), JSON.stringify({ url }));
  for (const [name, value] of Object.entries(keys)) writeFileSync(join(home, "keys", `${name}.key`), `${value}\n`);
}

test("idea commands list, show, create, edit with version guard, review, and comment", async () => {
  const seen: Array<{ method: string; path: string; body?: any }> = [];
  let current: any = { id: 42, slug: "improve-onboarding", title: "Improve onboarding", summary: "Overview", body: "Old body", status: "plan", version: 3, text_version: 2, tags: ["ux"], created_by: "zley", updated_by: "zley", updated_at: "2026-12-24T12:00:00Z" };
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    seen.push({ method: request.method ?? "GET", path: request.url ?? "/", ...(body ? { body } : {}) });
    let value: any; let status = 200;
    if (request.url === "/me/inbox?peek=1" && request.method === "GET") value = { messages: [] };
    else if (request.url?.startsWith("/ideas?") && request.method === "GET") value = [current];
    else if (["/ideas/42", "/ideas/improve-onboarding"].includes(request.url ?? "") && request.method === "GET") value = current;
    else if (request.url === "/ideas" && request.method === "POST") { status = 201; value = { ...body, id: 43, slug: "new-idea", status: "plan", version: 1 }; }
    else if (["/ideas/42", "/ideas/improve-onboarding"].includes(request.url ?? "") && request.method === "PATCH") { current = { ...current, ...body, version: current.version + 1 }; value = current; }
    else if (request.url === "/ideas/42/status" && request.method === "POST") { current = { ...current, status: body.status, version: current.version + 1 }; value = current; }
    else if (request.url === "/ideas/42/links" && request.method === "POST") { status = 201; value = { number: body.task }; }
    else if (request.url === "/ideas/42/links/T7" && request.method === "DELETE") value = { number: "T7", unlinked: true };
    else if (request.url === "/ideas/42/comments" && request.method === "GET") value = [{ id: 7, author: "zley", created_at: "now", body: "Existing comment", parent_id: null }];
    else if (request.url === "/ideas/42/comments" && request.method === "POST") { status = 201; value = { id: 8, idea_id: 42, ...body }; }
    else { status = 404; value = { title: "not found" }; }
    response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value));
  });
  const url = await listen(server); const home = mkdtempSync(join(tmpdir(), "dootz-idea-"));
  const source = join(home, "idea.md"); const out = join(home, "out.md");
  config(home, url, { zley: "test-token" });
  writeFileSync(source, "\uFEFFNew body\r\nsecond line\r\n");
  const env = { ...process.env, CODITZ_URL: url, DOOTZ_HOME: home };
  const invoke = (args: string[]) => run(["zley", "idea", ...args], env);
  try {
    let result = await invoke(["list", "--mine", "--status", "plan", "--tag", "ux", "--search", "onboarding"]);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /42 \[plan\] Improve onboarding/);
    result = await invoke(["show", "improve-onboarding", "--comments", "--out", out]);
    assert.equal(result.status, 0, result.stderr); assert.equal(readFileSync(out, "utf8"), "Old body\n"); assert.match(result.stdout, /Existing comment/);
    result = await invoke(["show", "42", "--out", out]); assert.equal(result.status, 1); assert.match(result.stderr, /Refusing to overwrite/);
    result = await invoke(["new", "A new idea", "--file", source, "--summary", "A summary", "--category", "product", "--tags", "one,two"]);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /43 http:\/\/127\.0\.0\.1:\d+\/ideas\/43/);
    result = await invoke(["edit", "improve-onboarding", "--file", source, "--title", "Renamed", "--tags", "one,two"]);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /version 4/);
    assert.deepEqual(seen.find((item) => item.method === "PATCH")?.body, { version: 3, body: "New body\nsecond line\n", title: "Renamed", tags: ["one", "two"] });
    result = await invoke(["review", "42"]); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /sent to review/);
    result = await invoke(["comment", "42", "A comment", "with detail"]); assert.equal(result.status, 0, result.stderr);
    result = await invoke(["comment", "42", "A reply", "--reply", "7"]); assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(seen.filter((item) => item.method === "POST" && item.path === "/ideas/42/comments").map((item) => item.body), [{ body: "A comment with detail" }, { body: "A reply", parent_id: 7 }]);
    result = await invoke(["link", "42", "T7"]); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /Linked T7 to idea 42/);
    result = await invoke(["unlink", "42", "7"]); assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /Unlinked T7 from idea 42/);
    assert.deepEqual(seen.filter((item) => item.path !== "/me/inbox?peek=1").slice(-2).map((item) => `${item.method} ${item.path}`), ["POST /ideas/42/links", "DELETE /ideas/42/links/T7"]);
    assert.equal(JSON.parse(readFileSync(join(home, "idea-versions.json"), "utf8"))["zley:42"], 4);
    assert.equal(existsSync(join(home, "idea.md")), true);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});

test("idea edit stops on a saved version conflict and never sends a write", async () => {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`); response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ id: 9, title: "Changed by cdz", body: "current", status: "plan", version: 8, updated_by: "cdz", updated_at: "2026-12-24T12:34:00Z" }));
  });
  const url = await listen(server); const home = mkdtempSync(join(tmpdir(), "dootz-idea-conflict-"));
  config(home, url, { zley: "test-token" });
  writeFileSync(join(home, "idea-versions.json"), JSON.stringify({ "zley:9": 7 }));
  writeFileSync(join(home, "idea.md"), "changed\n");
  try {
    const result = await run(["zley", "idea", "edit", "9", "--file", join(home, "idea.md")], { ...process.env, CODITZ_URL: url, DOOTZ_HOME: home });
    assert.equal(result.status, 1); assert.match(result.stderr, /cdz at 2026-12-24T12:34:00Z/);
    assert.deepEqual(seen, ["GET /me/inbox?peek=1", "GET /ideas/9"]);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});

test("what one worker has read never counts for another; wrong options and wrong encodings stop before any call", async () => {
  const seen: string[] = []; const idea = { id: 5, title: "T", body: "old", status: "plan", version: 1, updated_by: "co1", updated_at: "now" };
  const server = createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    seen.push(`${request.method} ${request.url}`); response.setHeader("content-type", "application/json");
    if (request.method === "PATCH") Object.assign(idea, { body: JSON.parse(text).body, version: idea.version + 1 });
    response.end(JSON.stringify(idea));
  });
  const url = await listen(server); const home = mkdtempSync(join(tmpdir(), "dootz-idea-two-")); const file = join(home, "a.md"); const out = join(home, "b.md");
  config(home, url, { co1: "one", co2: "two" }); writeFileSync(file, "new\n");
  const invoke = (...args: string[]) => run(args, { ...process.env, CODITZ_URL: url, DOOTZ_HOME: home });
  try {
    assert.equal((await invoke("co1", "idea", "show", "5", "--out", out)).status, 0);
    assert.equal((await invoke("co2", "idea", "show", "5", "--out", out, "--force")).status, 0);
    assert.equal((await invoke("co1", "idea", "edit", "5", "--file", file)).status, 0);
    const late = await invoke("co2", "idea", "edit", "5", "--file", file);
    assert.equal(late.status, 1); assert.match(late.stderr, /changed since your saved version/);
    seen.length = 0;
    const option = await invoke("co1", "idea", "new", "X", "--file", file, "--tag", "a");
    assert.equal(option.status, 1); assert.match(option.stderr, /Unknown option --tag\. Allowed here: .*--tags/);
    writeFileSync(file, Buffer.from("\uFEFFhello", "utf16le"));
    const encoding = await invoke("co1", "idea", "new", "X", "--file", file);
    assert.equal(encoding.status, 1); assert.match(encoding.stderr, /not UTF-8/);
    assert.deepEqual(seen, ["GET /me/inbox?peek=1", "GET /me/inbox?peek=1"]);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); }
});
