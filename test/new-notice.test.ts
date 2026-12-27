import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { newSundarAskNotice } from "../src/new-notice.ts";

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test("new Sundar ask notice peeks without confirming and prints one short command", async () => {
  const seen: string[] = [];
  let read = false;
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "application/json");
    if (request.url === "/chat/asks/A44") { read = true; response.end(JSON.stringify({ id: "A44", status: "working" })); return; }
    response.end(JSON.stringify({ messages: read ? [] : [
      { id: 1, kind: "nudge", created_by: "sundar", body: "ordinary nudge" },
      { id: 2, kind: "ask", created_by: "sutra", body: "Ask A43 from sutra" },
      { id: 3, kind: "ask", created_by: "sundar", body: "Ask A44 from sundar in coditz / General. Run: dootz cos ask A44" },
      { id: 4, kind: "ask", created_by: "sundar", body: "Ask A45 from sundar" },
    ] }));
  });
  const url = await listen(server); const lines: string[] = []; const original = console.log;
  console.log = (line?: unknown) => { lines.push(String(line)); };
  try {
    await newSundarAskNotice("cos", "test-token", { url });
    await newSundarAskNotice("cos", "test-token", { url });
    await fetch(`${url}/chat/asks/A44`);
    await newSundarAskNotice("cos", "test-token", { url });
    assert.deepEqual(lines, [
      "NEW from sundar, A44: read it now: dootz cos ask A44",
      "NEW from sundar, A44: read it now: dootz cos ask A44",
    ]);
    assert.deepEqual(seen, ["GET /me/inbox?peek=1", "GET /me/inbox?peek=1", "GET /chat/asks/A44", "GET /me/inbox?peek=1"]);
  } finally {
    console.log = original;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("no Sundar ask produces no notice", async () => {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ messages: [{ kind: "ask", created_by: "sutra", body: "Ask A44" }] }));
  });
  const url = await listen(server); const lines: string[] = []; const original = console.log;
  console.log = (line?: unknown) => { lines.push(String(line)); };
  try {
    await newSundarAskNotice("cos", "test-token", { url });
    assert.deepEqual(lines, []);
  } finally {
    console.log = original;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
