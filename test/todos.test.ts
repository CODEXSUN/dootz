import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    child.once("error", reject); child.once("close", status => resolve({ status, stdout, stderr }));
  });
}

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("todo CLI lists, creates, and updates records with resolved worker and lane", async () => {
  const seen: Array<{ method: string; path: string; body?: any }> = [];
  const server = createServer(async (req, res) => {
    let text = ""; for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    const method = req.method ?? "GET"; const path = req.url ?? "/";
    seen.push({ method, path, ...(body ? { body } : {}) });
    let value: any;
    if (path === "/me/inbox?peek=1") value = { messages: [] };
    else if (path === "/workers") value = [{ id: 9, name: "co9", role: "worker", status: "active" }];
    else if (path === "/todos?project=lab&assignee_id=9") value = [{ id: "R12", version: 2, title: "Polish label", project_display: "P8 - Lab", lane: "General", assignee: "co9", priority: 2, status: "doing" }];
    else if (path === "/chat/lanes?project=lab") value = [{ id: 4, name: "Intake" }];
    else if (path === "/todos" && method === "POST") value = { id: "R13" };
    else if (path === "/todos/R12" && method === "GET") value = { id: "R12", version: 2 };
    else if (path === "/todos/R12" && method === "PATCH") value = { id: "R12", version: 3 };
    else { res.writeHead(404); value = { title: "not found" }; }
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify(value));
  });
  const url = await listen(server); const home = mkdtempSync(join(tmpdir(), "dootz-todos-"));
  mkdirSync(join(home, "keys")); writeFileSync(join(home, "config.json"), JSON.stringify({ url }));
  writeFileSync(join(home, "keys", "co9.key"), "test-token\n");
  const env = { ...process.env, CODITZ_URL: url, DOOTZ_HOME: home };
  try {
    let result = await run(["co9", "todos", "--project", "lab", "--mine"], env);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /R12 \[doing\]/);
    result = await run(["co9", "todo", "add", "lab", "Polish", "the", "label", "--priority", "2", "--to", "co9", "--lane", "Intake"], env);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /R13 saved/);
    assert.deepEqual(seen.find(item => item.method === "POST")?.body, { project: "lab", title: "Polish the label", priority: 2, assignee_id: 9, lane_id: 4 });
    result = await run(["co9", "todo", "R12", "check", "Reviewed", "the", "label"], env);
    assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /R12 updated/);
    assert.deepEqual(seen.find(item => item.method === "PATCH")?.body, { version: 2, status: "check", note: "Reviewed the label" });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true });
  }
});
