import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { checkReport, requestedPictures } from "../src/report-check.ts";

const report = (commit: string) => `Changes: updated the worker workflow\nCommit: ${commit}\nChecks: smoke passed\nOpen: none`;
const fakeHash = "f".repeat(40);

function repository(t: TestContext, nested = false) {
  const temp = mkdtempSync(join(tmpdir(), "dootz-report-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const checkout = join(temp, "checkout");
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(temp, "test-git-config") };
  writeFileSync(env.GIT_CONFIG_GLOBAL, "");
  const inRepo = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.email=report@example.test", "-c", "user.name=Report fixture", ...args], {
      cwd: dir, env, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  mkdirSync(checkout);
  if (nested) inRepo(checkout, "init", "-b", "main", "--template=");
  const cwd = nested ? join(checkout, "apps", "fixture") : join(temp, "fixture");
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => inRepo(cwd, ...args);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };
  const commit = () => { git("add", "--all"); git("commit", "-m", "Fixture change"); return git("rev-parse", "HEAD"); };
  git("init", "-b", "main", "--template=");
  write("tools/test.ts", "const names = ['smoke-existing'];\n");
  commit();
  git("switch", "-c", "worktree/report-test");
  write("work.txt", "saved change");
  const current = commit();
  const behindMain = () => {
    git("switch", "main");
    write("latest.txt", "main moved");
    const latest = commit();
    git("switch", "worktree/report-test");
    return latest;
  };
  return { temp, checkout, cwd, current, git, write, commit, behindMain };
}

function conflictingRepository(t: TestContext, paths: string[]) {
  const f = repository(t);
  for (const path of paths) f.write(path, "worker version\n");
  const conflictCommit = f.commit();
  f.git("switch", "main");
  for (const path of paths) f.write(path, "main version\n");
  f.commit();
  f.git("switch", "worktree/report-test");
  return { f, conflictCommit };
}

function resolveAgainstMain(f: ReturnType<typeof repository>, paths: string[]) {
  try { f.git("merge", "main", "--no-edit"); }
  catch {
    for (const path of paths) f.write(path, "resolved version\n");
    f.git("add", "--all");
    f.git("commit", "-m", "Resolve fixture conflict");
  }
  return f.git("rev-parse", "HEAD");
}

test("good report checks are read-only, including the index and ignored local files", t => {
  const fixture = repository(t);
  fixture.write(".temp/trace.txt", "local evidence");
  fixture.write(".env", "LOCAL_DEMO=yes");
  fixture.write("assist/props.json", "{}");
  fixture.write("pnpm-lock.yaml", "generated");
  const index = join(fixture.cwd, ".git", "index");
  const before = readFileSync(index);
  assert.deepEqual(checkReport({ cwd: fixture.cwd, text: report(fixture.current), task: { project: "fixture", instructions: "" } }), {
    failures: [], unchecked: null, commits: [],
  });
  assert.deepEqual(readFileSync(index), before);
  assert.equal(fixture.git("rev-parse", "HEAD"), fixture.current);
  assert.equal(readFileSync(join(fixture.cwd, "work.txt"), "utf8"), "saved change");
  const markdown = report(fixture.current).replaceAll(/^(\w+): /gm, "## $1\n");
  assert.deepEqual(checkReport({ cwd: fixture.cwd, text: markdown, task: { project: "fixture", instructions: "" } }), {
    failures: [], unchecked: null, commits: [],
  });
});

test("a stale main, unsaved file, wrong commit, unregistered smoke, missing section and missing picture are each reported", async t => {
  for (const [label, expected, change] of [
    ["main", /Join the latest/, (f: ReturnType<typeof repository>) => { f.behindMain(); return {}; }],
    ["dirty", /Unsaved changes/, (f: ReturnType<typeof repository>) => { f.write("unsaved.txt", "draft"); return {}; }],
    ["commit", /is not on a checked task branch/, () => ({ text: report(fakeHash) })],
    ["off branch", /is not on a checked task branch/, (f: ReturnType<typeof repository>) => ({ text: report(f.behindMain()) })],
    ["on main", /No task branch checked out/, (f: ReturnType<typeof repository>) => {
      f.git("switch", "main"); return { text: report(f.git("rev-parse", "HEAD")) };
    }],
    ["smoke", /Register the new test/, (f: ReturnType<typeof repository>) => {
      f.write("tools/smoke-added.ts", "export {};"); return { text: report(f.commit()) };
    }],
    ["format", /nonempty Open/, (f: ReturnType<typeof repository>) => ({ text: report(f.current).replace("Open: none", "") })],
    ["picture", /2 existing local screenshots/, () => ({ task: { project: "fixture", instructions: "Report with 2 screenshots." } })],
  ] as const) {
    await t.test(label, sub => {
      const f = repository(sub);
      const input = { cwd: f.cwd, text: report(f.current), task: { project: "fixture", instructions: "" }, ...change(f) };
      const result = checkReport(input);
      assert.ok(result.failures.some(line => expected.test(line)), JSON.stringify(result));
    });
  }
});

test("a generic test requires registration unless the common runner already covers its directory", t => {
  const f = repository(t);
  f.write("test/added.test.ts", "export {};");
  const task = { project: "fixture", instructions: "" };
  const unregistered = checkReport({ cwd: f.cwd, text: report(f.commit()), task });
  assert.match(unregistered.failures.join("\n"), /Register the new test.*test\/added\.test\.ts/);
  f.write("package.json", '{"scripts":{"test":"node --test test/"}}');
  assert.deepEqual(checkReport({ cwd: f.cwd, text: report(f.commit()), task }), { failures: [], unchecked: null, commits: [] });
});

test("all gaps are listed together and fixing the smoke registration and image satisfies the gate", t => {
  const f = repository(t);
  f.write("tools/smoke-added.ts", "export {};");
  f.commit();
  f.behindMain();
  f.write("draft.txt", "unsaved");
  const all = checkReport({
    cwd: f.cwd, text: report(fakeHash).replace("Open: none", ""),
    task: { project: "fixture", instructions: "Include a screenshot." },
  });
  assert.equal(all.failures.length, 6, all.failures.join("\n"));
  f.git("merge", "main", "--no-edit");
  f.write("tools/test.ts", "const names = ['smoke-existing', 'smoke-added'];");
  const commit = f.commit();
  writeFileSync(join(f.temp, "evidence.png"), "synthetic file");
  const checked = checkReport({
    cwd: f.cwd, file: join(f.temp, "report.md"), text: report(commit) + "\n![Evidence](evidence.png)",
    task: { project: "fixture", instructions: "Include a screenshot." },
  });
  assert.deepEqual(checked, { failures: [], unchecked: null, commits: [] });
  assert.equal(requestedPictures("No screenshots required.\nChecks: 3 pictures."), 3);
});

test("a nested app uses its own branch and a missing worktree passes with a visible reason", t => {
  const f = repository(t, true);
  const args = { cwd: f.checkout, text: report(f.current), task: { project: "fixture", instructions: "" } };
  assert.deepEqual(checkReport(args), { failures: [], unchecked: null, commits: [] });
  const missing = checkReport({ ...args, worktree: [join(f.temp, "no-such-folder")] });
  assert.deepEqual(missing.failures, []);
  assert.match(missing.unchecked ?? "", /could not be located/);
  const review = checkReport({ ...args, text: report("none (source review)"), noCode: true, worktree: [join(f.temp, "unused")] });
  assert.deepEqual(review, { failures: [], unchecked: null, commits: [] });
});

test("merge-tree clean output has no finding", t => {
  const f = repository(t);
  const result = checkReport({ cwd: f.cwd, text: report(f.current), task: { project: "fixture", instructions: "" } });
  assert.deepEqual(result.failures, []);
  assert.equal(result.warnings, undefined);
});

test("a real code-only merge-tree conflict is blocked with its file", t => {
  const { f, conflictCommit } = conflictingRepository(t, ["src/app.ts"]);
  const result = checkReport({ cwd: f.cwd, text: report(conflictCommit), task: { project: "fixture", instructions: "" } });
  assert.match(result.failures.join("\n"), /IMerge conflict in src\/app\.ts/);
});

test("a resolved changelog conflict does not reject its reported descendant", t => {
  const path = "CHANGELOG.md", { f, conflictCommit } = conflictingRepository(t, [path]);
  const resolved = resolveAgainstMain(f, [path]);
  const result = checkReport({ cwd: f.cwd, text: report(`${conflictCommit}, ${resolved}`), task: { project: "fixture", instructions: "" } });
  assert.deepEqual(result.failures, []);
  assert.equal(result.warnings, undefined);
});

test("resolved package.json and lockfile ancestors do not leave stale warnings", async t => {
  for (const path of ["package.json", "pnpm-lock.yaml", "Cargo.lock"]) await t.test(path, sub => {
    const { f, conflictCommit } = conflictingRepository(sub, [path]);
    const resolved = resolveAgainstMain(f, [path]);
    const result = checkReport({ cwd: f.cwd, text: report(`${conflictCommit}, ${resolved}`), task: { project: "fixture", instructions: "" } });
    assert.deepEqual(result.failures, []);
    assert.equal(result.warnings, undefined);
  });
});

test("unresolved mixed changelog and code conflicts are blocked with both paths", t => {
  const paths = ["CHANGELOG.md", "src/app.ts"], { f, conflictCommit } = conflictingRepository(t, paths);
  const result = checkReport({ cwd: f.cwd, text: report(conflictCommit), task: { project: "fixture", instructions: "" } });
  assert.match(result.failures.join("\n"), /IMerge conflict in .*CHANGELOG\.md.*src\/app\.ts|IMerge conflict in .*src\/app\.ts.*CHANGELOG\.md/);
});

test("reported final resolution of tools/test.ts supersedes the historical conflicting SHA", t => {
  const paths = ["tools/test.ts"], { f, conflictCommit } = conflictingRepository(t, paths);
  const resolved = resolveAgainstMain(f, paths);
  const args = { cwd: f.cwd, task: { project: "fixture", instructions: "" } };
  const result = checkReport({ ...args, text: report(`${conflictCommit}, ${resolved}`) });
  assert.deepEqual(result.failures, []);
  assert.equal(result.unchecked, null);
  assert.equal(result.warnings, undefined);
  const oldOnly = checkReport({ ...args, text: report(conflictCommit) });
  assert.match(oldOnly.failures.join("\n"), /IMerge conflict in tools\/test\.ts/);
});

test("an unresolved metadata-only commit still warns instead of blocking reporting", t => {
  const { f, conflictCommit } = conflictingRepository(t, ["CHANGELOG.md"]);
  const result = checkReport({ cwd: f.cwd, text: report(conflictCommit), task: { project: "fixture", instructions: "" } });
  assert.match(result.warnings?.join("\n") ?? "", /IMerge warning: .*CHANGELOG\.md/);
  assert.equal(result.failures.some(line => line.startsWith("IMerge conflict in ")), false);
});

test("a code file named lock.ts is not on the lockfile allowlist", t => {
  const { f, conflictCommit } = conflictingRepository(t, ["lock.ts"]);
  const result = checkReport({ cwd: f.cwd, text: report(conflictCommit), task: { project: "fixture", instructions: "" } });
  assert.match(result.failures.join("\n"), /IMerge conflict in lock\.ts/);
});

test("CLI blocks a failed report and submits a marked exception, unchecked report, or no-code review", async t => {
  const f = repository(t);
  const submissions: string[] = [], lists: unknown[] = [];
  writeFileSync(join(f.temp, "pnpm-workspace.yaml"), "packages: []\n");
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/threads/T7")
      return res.end(JSON.stringify({ project: "fixture", prompt_body: "Send a report.", messages: [] }));
    if (req.method === "POST" && req.url === "/threads/T7/messages") {
      let body = "";
      for await (const chunk of req) body += chunk;
      submissions.push(JSON.parse(body).body);
      lists.push(JSON.parse(body).commits);
      return res.end(JSON.stringify({ status: "review" }));
    }
    res.writeHead(404).end("{}");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;
  const home = join(f.temp, "keys-home");
  mkdirSync(join(home, "keys"), { recursive: true });
  writeFileSync(join(home, "keys", "fixture.key"), "fake-token");
  const run = (text: string, ...args: string[]) =>
    new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
      const child = spawn(process.execPath, [cli, "fixture", "report", "T7", text, ...args], {
        cwd: f.cwd, env: { ...process.env, DOOTZ_HOME: home, CODITZ_URL: `http://127.0.0.1:${port}` },
      });
      let output = "";
      child.stdout.on("data", chunk => { output += chunk; });
      child.stderr.on("data", chunk => { output += chunk; });
      child.once("error", reject);
      child.once("close", code => resolve({ code, output }));
    });
  const failed = await run(report(fakeHash).replace("Open: none", ""));
  assert.equal(failed.code, 1);
  assert.match(failed.output, /nonempty Open[\s\S]*is not on a checked task branch/);
  assert.equal(submissions.length, 0);
  assert.equal((await run(report(f.current))).code, 0);
  assert.match(submissions[0]!, /checked by script/);
  const unchecked = await run(report(f.current), "--worktree", join(f.temp, "missing"));
  assert.equal(unchecked.code, 0);
  assert.match(submissions[1]!, /not checked by script/);
  assert.equal((await run(report("none (research only)"), "--no-code")).code, 0);
  assert.match(submissions[2]!, /review-only/);
  assert.equal((await run(report(fakeHash), "--because", "The reviewer holds the source checkout")).code, 0);
  assert.match(submissions[3]!, /Exception: The reviewer holds the source checkout/);
  assert.match(submissions[3]!, /Commit .* is not on a checked task branch/);
  assert.deepEqual(lists[0], [{ repo: "fixture", commits: [f.current] }]);
  assert.deepEqual(lists[2], []);
  assert.deepEqual(lists[3], []);
});

test("a report carries only the final full commit of each repository, named by its place in the main workspace", t => {
  const f = repository(t, true);
  writeFileSync(join(f.checkout, "pnpm-workspace.yaml"), "packages: []\n");
  f.write("more.txt", "second change");
  const last = f.commit();
  const text = report(`${last.slice(0, 8)}, built on ${f.current.slice(0, 8)}`);
  const task = { project: "fixture", instructions: "Send a report." };
  assert.deepEqual(checkReport({ text, cwd: f.checkout, task }).commits, [{ repo: "apps/fixture", commits: [last] }]);

  f.git("switch", "main");
  const copy = join(f.temp, "copy", "apps", "fixture");
  f.git("worktree", "add", copy, "worktree/report-test");
  assert.deepEqual(checkReport({ text, cwd: copy, task }).commits, [{ repo: "apps/fixture", commits: [last] }]);
  assert.deepEqual(checkReport({ text: report(fakeHash), cwd: copy, task }).commits, []);

  const sameName = join(f.temp, "fixture"), inside = join(sameName, "apps", "fixture");
  mkdirSync(sameName);
  execFileSync("git", ["init", "-b", "main", "--template="], { cwd: sameName, windowsHide: true, stdio: "ignore" });
  f.git("worktree", "move", copy, join(f.temp, "moved"));
  mkdirSync(dirname(inside));
  f.git("worktree", "move", join(f.temp, "moved"), inside);
  assert.deepEqual(checkReport({ text, cwd: sameName, task }).commits, [{ repo: "apps/fixture", commits: [last] }]);
});
