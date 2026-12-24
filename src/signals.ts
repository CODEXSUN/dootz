import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import type { Json } from "./coditz.ts";

type Api = <T = Json>(method: string, path: string, body?: unknown) => Promise<T>;
type Signal = { id: number; number?: string; kind: string; state: string; text: string; repo?: string | null; commit_sha?: string | null; answer?: string | null };
export const SIGNAL_COMMANDS = ["ready", "decide", "signals", "merged", "rejected", "withdraw", "answer-for"];
const categories = ["technical", "order", "fix", "test", "idea-scope", "money", "privacy", "product", "live", "delete", "security", "queue", "rules"];
export const decideHelp = `decide "<question>" [--recap "..."] [--options "Yes|Later"] [--lane name] [--project p] [--category c]
Write one short question in simple English. Try "Put this into the main code?" instead of "Merge?".
Questions over 140 characters get a warning and are still sent.
Use --lane general --project p for General talk. Categories include technical, order, fix, test and idea-scope.`;
export const decisionAnswerNotice = "Only sundar can answer a decision, on the Coditz page. No answer means no.";

export function resolveReadyCommit(repo: string, commit: string, workspace = "C:/workspace") {
  if (!(repo === "." || /^[a-zA-Z0-9_./-]+$/.test(repo)) || (repo !== "." && repo.split("/").some(part => !part || part === "." || part === "..")))
    throw new Error("Invalid repo path. Use a repository path below C:\\workspace or .");
  if (!/^[a-f0-9]{7,40}$/i.test(commit)) throw new Error("Invalid commit. Use 7 to 40 hexadecimal characters.");
  try {
    const base = realpathSync(workspace);
    const path = realpathSync(resolve(base, repo));
    const rel = relative(base, path);
    if (rel === ".." || rel.startsWith(".." + sep) || /^(?:[a-z]:|[/\\])/i.test(rel)) throw new Error("outside");
    const git = (args: string[]) => execFileSync("git", ["-C", path, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 }).trim();
    if (relative(path, realpathSync(git(["rev-parse", "--show-toplevel"]))) !== "") throw new Error("not a repository root");
    const sha = git(["rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`]);
    if (!/^[a-f0-9]{40}$/i.test(sha)) throw new Error("invalid hash");
    return sha;
  } catch {
    throw new Error(`Cannot find commit ${commit} in repository ${repo} below the workspace. Nothing was sent.`);
  }
}

async function signalApi<T>(api: Api, method: string, path: string, body?: unknown): Promise<T> {
  try { return await api<T>(method, path, body); }
  catch (error) {
    if (/coditz 404\b/i.test(String(error))) {
      if (method === "GET") throw new Error("coditz is too old for this");
      try { await api("GET", "/signals?state=open"); }
      catch (probe) { if (/coditz 404\b/i.test(String(probe))) throw new Error("coditz is too old for this"); }
    }
    throw error;
  }
}

export async function signalCommand(args: string[], api: Api, print: (line: string) => void, resolveCommit = resolveReadyCommit) {
  const [command, ...input] = args;
  if (command === "decide" && input.includes("--help")) { print(decideHelp); return; }
  const words: string[] = [];
  let project: string | undefined;
  let recap: string | undefined, options: string[] | undefined, lane: string | undefined, category: string | undefined, reason: string | undefined;
  let all = false;
  for (let i = 0; i < input.length; i++) {
    const word = input[i]!;
    if (word === "--project") {
      const value = input[++i];
      if (project || !value || value.startsWith("--")) throw new Error("--project needs one project code.");
      project = value;
    } else if (word === "--reason" && command === "answer-for") {
      const value = input[++i]?.trim();
      if (reason !== undefined || !value || value.startsWith("--")) throw new Error("--reason needs one value.");
      reason = value;
    } else if (["--recap", "--options", "--lane", "--category"].includes(word) && command === "decide") {
      const value = input[++i]?.trim();
      if (!value || value.startsWith("--")) throw new Error(`${word} needs a value.`);
      if (word === "--recap") {
        if (recap !== undefined || value.length > 600) throw new Error("--recap must appear once and be at most 600 characters.");
        recap = value;
      } else if (word === "--category") {
        if (category !== undefined || !categories.includes(value)) throw new Error(`--category must be one of ${categories.join(", ")}.`);
        category = value;
      } else if (word === "--lane") {
        if (lane !== undefined) throw new Error("--lane must appear once.");
        lane = value;
      } else {
        if (options !== undefined) throw new Error("--options must appear once.");
        options = value.split("|").map(s => s.trim());
        if (options.length > 3 || options.some(s => !s || s.length > 40) || new Set(options.map(s => s.toLowerCase())).size !== options.length)
          throw new Error("--options needs 1 to 3 different choices of 1 to 40 characters, separated by |.");
      }
    } else if (word === "--all" && command === "signals" && !all) all = true;
    else if (word.startsWith("--")) throw new Error(`Unknown option ${word}.`);
    else words.push(word);
  }
  const idOf = (value?: string) => {
    if (!value || !/^S[1-9]\d*$/i.test(value)) throw new Error("Use a signal number such as S12.");
    return Number(value.slice(1));
  };
  if (command === "ready") {
    const [repo, commit, ...note] = words;
    if (!repo || !commit || !note.join(" ").trim()) throw new Error('usage: ready <repo> <commit> "<note>" [--project p]');
    const sha = resolveCommit(repo, commit);
    const result = await signalApi<{ id: number; number?: string }>(api, "POST", "/signals", { kind: "ready", repo, commit: sha, text: note.join(" "), ...(project ? { project } : {}) });
    print(`${result.number ?? `S${result.id}`} ready for merge.`);
  } else if (command === "decide") {
    const text = words.join(" ").trim();
    if (!text || text.length > 1000) throw new Error('usage: decide "<question>" [--recap "..."] [--options "Yes|Later"] [--lane name] [--project p]');
    if (lane?.toLowerCase() === "general" && !project) throw new Error("General talk needs --project.");
    if (text.length > 140) print("Warning: this question is over 140 characters. Consider one short question.");
    const result = await signalApi<{ id: number; number?: string }>(api, "POST", "/signals", { kind: "decision", text, ...(project ? { project } : {}),
      ...(recap ? { recap } : {}), ...(options ? { options } : {}), ...(lane ? { lane } : {}), ...(category ? { category } : {}) });
    print(`${result.number ?? `S${result.id}`} waits for sundar. No answer means no.`);
  } else if (command === "answer-for") {
    const id = idOf(words[0]), answer = words.slice(1).join(" ").trim();
    if (project || !answer || answer.length > 1000 || !reason || reason.length < 10 || reason.length > 300)
      throw new Error('usage: answer-for S12 "<answer>" --reason "10 to 300 characters"');
    await signalApi(api, "POST", `/signals/${id}/close`, { state: "answered", answer, reason });
    print(`S${id} answered for sundar.`);
  } else if (command === "signals") {
    if (words.length || project) throw new Error("usage: signals [--all]");
    const rows = await signalApi<Signal[]>(api, "GET", `/signals?state=${all ? "all" : "open"}`);
    if (!rows.length) print("No signals.");
    for (const row of [...rows].sort((a, b) => a.id - b.id)) print(`${row.number ?? `S${row.id}`} [${row.state}] ${row.kind}${row.repo ? ` ${row.repo} ${row.commit_sha ?? ""}` : ""} ${row.text}${row.answer ? ` -> ${row.answer}` : ""}`);
  } else if (["merged", "rejected", "withdraw"].includes(command ?? "")) {
    if (project || all) throw new Error("This command does not accept options.");
    const id = idOf(words[0]);
    const note = words.slice(1).join(" ").trim();
    if (command === "rejected" && !note) throw new Error('usage: rejected S12 "<reason>"');
    if (command === "withdraw" && note) throw new Error("usage: withdraw S12");
    const state = command === "withdraw" ? "withdrawn" : command;
    await signalApi(api, "POST", `/signals/${id}/close`, { state, ...(note ? { answer: note } : {}) });
    print(`S${id} ${state}.`);
  } else throw new Error("Unknown signal command.");
}
