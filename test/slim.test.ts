import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("queue off keeps the message loop and never requests wakes", async () => {
  const root = mkdtempSync(join(tmpdir(), "dootz-slim-"));
  process.env.DOOTZ_HOME = root;
  process.env.CODEX_HOME = join(root, "codex");
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? "");
    res.setHeader("content-type", "application/json");
    if (req.url === "/health") res.end(JSON.stringify({ queue: "0" }));
    else if (req.url?.startsWith("/deliveries/pending")) res.end("[]");
    else res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.CODITZ_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { saveConfig } = await import("../src/config.ts");
  saveConfig({ url: process.env.CODITZ_URL!, tokens: {}, relay_token: "test" });
  const { relay } = await import("../src/relay.ts");
  try {
    await relay({ once: true, dry: false, intervalSec: 1 });
    assert.ok(paths.some((p) => p.startsWith("/deliveries/pending")));
    assert.ok(!paths.some((p) => p.startsWith("/wakes/next")));
  } finally { server.close(); server.closeAllConnections(); }
});
