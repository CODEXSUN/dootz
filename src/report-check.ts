import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Input = {
  text: string;
  cwd: string;
  file?: string;
  worktree?: string[];
  noCode?: boolean;
  task?: { project: string; instructions: string };
};
export type ReviewCommits = { repo: string; commits: string[] };
type Outcome = { failures: string[]; warnings?: string[]; unchecked: string | null; commits: ReviewCommits[] };
const sections = ["Changes", "Commit", "Checks", "Open"];
const noCommit = /^(?:none|n\/a|-)(?:\s|$)/i;
const sha = /\b[\da-f]{7,64}\b/gi;
const counts = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const ignoredPaths = ["**/.temp", "**/.temp/**", "**/.env", "**/assist/props.json", "**/pnpm-lock.yaml"];

function reportSections(text: string) {
  const headings = [...text.matchAll(/^[ \t]*(?:(#{1,6})[ \t]+|[-*][ \t]+)?\*{0,2}(Changes|Commit|Checks|Assumptions|Open)\*{0,2}(?::\*{0,2}[ \t]*(.*)|[ \t]*)\r?$/gmi)]
    .filter(match => match[1] || match[3] !== undefined);
  const parts = new Map<string, string>();
  for (const [index, match] of headings.entries()) {
    const rest = text.slice(match.index! + match[0].length, headings[index + 1]?.index ?? text.length);
    parts.set(match[2]!.toLowerCase(), ((match[3] ?? "") + rest).trim());
  }
  return parts;
}

export function requestedPictures(instructions: string) {
  let count = 0;
  const terms = "(?:pictures?|screenshots?)";
  for (const line of instructions.split(/\r?\n/)) {
    if (new RegExp(`\\b(?:no|without|optional)\\s+${terms}\\b`, "i").test(line)) continue;
    const qty = new RegExp(`\\b(\\d{1,2}|${counts.join("|")})\\s+${terms}\\b`, "i").exec(line);
    if (qty) count = Math.max(count, /^\d/.test(qty[1]!) ? Number(qty[1]) : counts.indexOf(qty[1]!.toLowerCase()));
    else if (new RegExp(`\\b(?:capture|include|attach|take|submit|provide|report|show)\\b.*\\b${terms}\\b|^\\s*[-*]?\\s*${terms}\\s*:`, "i").test(line))
      count = Math.max(count, 1);
  }
  return count;
}

function localImages(text: string, dirs: string[]) {
  const links = text.matchAll(/\]\(\s*(?:<([^>]+)>|([^\r\n)]+))\s*\)/g);
  const files = new Set<string>();
  for (const link of links) {
    let path: string;
    try {
      const raw = (link[1] ?? link[2] ?? "").trim().replace(/\s+"[^"]*"$/, "");
      path = raw.startsWith("file:") ? fileURLToPath(raw) : decodeURIComponent(raw);
    } catch { continue; }
    if (!/\.(png|jpe?g|webp|gif|avif|svg)$/i.test(path) || /^(?:[a-z][a-z\d+.-]*:\/\/|[\\/]{2})/i.test(path)) continue;
    for (const dir of dirs) {
      try {
        const file = realpathSync(isAbsolute(path) ? path : resolve(dir, path));
        if (statSync(file).isFile()) { files.add(file); break; }
      } catch { /* Try the report directory and the worker's current directory. */ }
    }
  }
  return files.size;
}

function git(dir: string, ...args: string[]) {
  return spawnSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", dir, ...args], {
    encoding: "utf8", windowsHide: true, timeout: 3_000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
  });
}

function topLevel(dir: string) {
  const result = git(dir, "rev-parse", "--show-toplevel");
  return result.status === 0 ? resolve(result.stdout.trim()) : null;
}

function hasCommit(root: string, commit: string) {
  return git(root, "rev-parse", "--verify", `${commit}^{commit}`).status === 0;
}

function repoFor(input: Input, commits: string[]) {
  const root = topLevel(input.cwd);
  if (!root) return null;
  const project = input.task?.project.toLowerCase();
  if (!project) return root;
  if (/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
    for (const folder of ["apps", "devkits", "packages"]) {
      const candidate = join(root, folder, project);
      try {
        if (statSync(candidate).isDirectory() && topLevel(candidate) === resolve(candidate)) return resolve(candidate);
      } catch { /* This workspace does not include this project here. */ }
    }
  }
  // A workspace worktree may carry the project's own name, so the project folder inside it goes first.
  return basename(root).toLowerCase() === project || commits.some(commit => hasCommit(root, commit)) ? root : null;
}

function unregisteredTests(root: string, main: string) {
  const diff = git(root, "diff", "--name-only", "-z", "--diff-filter=AR", `${main}...HEAD`);
  if (diff.status !== 0) return null;
  const added = diff.stdout.split("\0").filter(path => /(?:^|\/)smoke[-.][^/]+\.[cm]?[jt]sx?$|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path));
  if (!added.length) return [];
  let registry = "", test = "";
  try { registry = readFileSync(join(root, "tools", "test.ts"), "utf8"); } catch { /* Some apps use a test glob instead. */ }
  try { test = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts?.test ?? ""; } catch { /* No package test runner. */ }
  const args = [...test.matchAll(/"([^"]+)"|'([^']+)'|([^\s;&|]+)/g)].map(match => match[1] ?? match[2] ?? match[3]!);
  const paths = args.map(arg => arg.replace(/^\.\//, "").replaceAll("\\", "/").replace(/\/$/, ""));
  return added.filter(path => {
    const file = basename(path);
    const names = [path, file, file.replace(/\.[cm]?[jt]s$/, "")];
    return !names.some(name => [`"${name}"`, `'${name}'`, `\`${name}\``].some(quoted => registry.includes(quoted)))
      && !paths.some(arg => matchesGlob(path, arg) || (path.startsWith(`${arg}/`) && statSync(join(root, arg), { throwIfNoEntry: false })?.isDirectory()));
  });
}

/** The repository's place in the main workspace, such as devkits/coditz, also when called from a worktree. */
function repoName(root: string) {
  const common = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (common.status !== 0) return null;
  const main = dirname(resolve(common.stdout.trim()));
  const isWorkspace = (dir: string) => statSync(join(dir, "pnpm-workspace.yaml"), { throwIfNoEntry: false })?.isFile();
  for (let dir = dirname(main); dir !== dirname(dir); dir = dirname(dir))
    if (isWorkspace(dir)) return relative(dir, main).replaceAll("\\", "/");
  return isWorkspace(main) ? "." : null;
}

/** Only the final commits: a named commit that another named commit already contains is left out. */
function finalHashes(root: string, commits: string[]): string[] {
  const full = [...new Set(commits.map(hash => git(root, "rev-parse", "--verify", "--quiet", `${hash}^{commit}`))
    .filter(found => found.status === 0).map(found => found.stdout.trim()))];
  return full.filter(hash => !full.some(other => other !== hash && git(root, "merge-base", "--is-ancestor", hash, other).status === 0));
}

function finalCommits(roots: string[], commits: string[]): ReviewCommits[] {
  const parts: ReviewCommits[] = [];
  for (const root of roots) {
    const last = finalHashes(root, commits);
    const repo = last.length ? repoName(root) : null;
    if (repo && !parts.some(part => part.repo === repo)) parts.push({ repo, commits: last });
  }
  return parts;
}

export function checkReport(input: Input): Outcome {
  const parts = reportSections(input.text);
  const failures = sections.filter(part => !parts.get(part.toLowerCase())).map(part =>
    `Add a nonempty ${part} section to the report, then rerun the report command.`);
  const commitText = parts.get("commit") ?? "";
  const commits = [...new Set([...(commitText.match(sha) ?? [])].map(commit => commit.toLowerCase()))];
  if (input.noCode ? !noCommit.test(commitText) : commits.length === 0)
    failures.push(input.noCode ? "For --no-code, use Commit: none (reason)." : "Run git log -1 --oneline and name the commit in Commit, or use --no-code for a review without code.");

  const discovered = input.noCode ? [] : input.worktree?.length
    ? input.worktree.map(path => topLevel(resolve(input.cwd, path))) : [repoFor(input, commits)];
  const roots = [...new Set(discovered.filter(path => path !== null))];
  const needed = input.task ? requestedPictures(input.task.instructions) : 0;
  const found = needed ? localImages(input.text, [
    ...(input.file ? [dirname(resolve(input.cwd, input.file))] : []), input.cwd, ...roots,
  ]) : 0;
  if (found < needed) failures.push(`Link ${needed} existing local screenshot${needed === 1 ? "" : "s"} in the report (found ${found}), then rerun the report command.`);
  const warnings: string[] = [];
  if (input.noCode) return { failures, commits: [], unchecked: input.task ? null : "Task instructions were unavailable." };
  if (!roots.length) return { failures, commits: [], unchecked: "The task worktree could not be located. Run from it or pass --worktree." };
  let unchecked = discovered.includes(null) ? "One of the task worktrees could not be located."
    : !input.task ? "Task instructions were unavailable." : null;
  const namedBranch = /\b(?:on\s+(?:branch\s+)?|branch\s+)`?(worktree\/[\w./-]+)/i.exec(commitText)?.[1];
  const contained = new Set<string>();
  let checkedRoots = 0;
  for (const root of roots) {
    const location = roots.length === 1 ? "" : ` in ${root}`;
    const status = git(root, "status", "--porcelain=v1", "--untracked-files=all", "--", ".", ...ignoredPaths.map(path => `:(exclude,glob)${path}`));
    const branch = git(root, "symbolic-ref", "--quiet", "--short", "HEAD");
    if (status.status !== 0 || branch.error || (branch.status !== 0 && branch.status !== 1)) {
      unchecked ??= "Git could not inspect a task worktree.";
      continue;
    }
    checkedRoots++;
    if (status.stdout.trim()) failures.push(`Unsaved changes${location}: run git status --short, git add -- <your-files>, then git commit -m "Describe the changes".`);
    const activeBranch = branch.status === 0 ? branch.stdout.trim() : null;
    if (!activeBranch || activeBranch === "main") failures.push(`No task branch checked out${location}: run git switch <task-branch>.`);
    else if (namedBranch && activeBranch !== namedBranch)
      failures.push(`Wrong task branch${location}: run git switch ${namedBranch}, or correct the branch named in Commit.`);

    const refs = ["refs/remotes/origin/main", "refs/heads/main"].filter(ref => git(root, "show-ref", "--verify", "--quiet", ref).status === 0);
    const joined = refs.map(ref => git(root, "merge-base", "--is-ancestor", ref, "HEAD").status);
    const missing = refs.filter((_, i) => joined[i] === 1).map(ref => ref.replace(/^refs\/(?:remotes|heads)\//, ""));
    if (missing.length) failures.push(`Join the latest main${location}: ${missing.map(ref => `run git merge ${ref}`).join(", then ")}.`);
    for (const hash of commits) {
      if (hasCommit(root, hash) && git(root, "merge-base", "--is-ancestor", hash, "HEAD").status === 0) contained.add(hash);
    }
    const tests = refs.length ? unregisteredTests(root, refs[0]!) : null;
    if (tests?.length) failures.push(`Register the new test in the common runner${location}: ${tests.join(", ")}; run pnpm test.`);
    if (!refs.length || joined.some(code => code !== 0 && code !== 1) || tests === null)
      unchecked ??= "Git could not establish a main baseline for a task worktree.";
  }
  const versionOrLockFile = (path: string) => /(?:^|\/)(?:package\.json|CHANGELOG\.md|npm-shrinkwrap\.json|packages\.lock\.json|go\.sum|[^/]+\.lock(?:b|\.hcl)?|[^/]+-lock\.(?:json|ya?ml|toml))$/i.test(path);
  for (const root of roots) for (const hash of finalHashes(root, commits)) {
    const merge = spawnSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, "merge-tree", "--write-tree", "--name-only", "-z", "main", hash], {
      encoding: "utf8", windowsHide: true, timeout: 30_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    });
    if (merge.status === 0) continue;
    if (merge.status !== 1) { unchecked ??= "Git could not check whether the reported commit joins main."; continue; }
    const fields = merge.stdout.split("\0");
    const endOfFiles = fields.indexOf("", 1);
    const paths = (endOfFiles < 0 ? fields.slice(1) : fields.slice(1, endOfFiles)).filter(Boolean);
    const conflicts = [...new Set(paths.length ? paths : ["conflict details unavailable"])];
    const sentence = conflicts.every(versionOrLockFile)
      ? `IMerge warning: ${hash} conflicts only in ${conflicts.join(", ")}; report is allowed.`
      : `IMerge conflict in ${conflicts.join(", ")}. Resolve these conflicts, commit the result, and report the new commit.`;
    if (conflicts.every(versionOrLockFile)) warnings.push(sentence); else failures.push(sentence);
  }
  if (!discovered.includes(null) && checkedRoots === roots.length) for (const hash of commits) {
    if (!contained.has(hash)) failures.push(`Commit ${hash} is not on a checked task branch: run git log -1 --oneline in the task worktree and correct Commit.`);
  }
  return { failures, ...(warnings.length ? { warnings } : {}), unchecked, commits: finalCommits(roots, commits) };
}
