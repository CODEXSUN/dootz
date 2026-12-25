import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { call, type Json } from "./coditz.ts";
import { HOME, type Config } from "./config.ts";

type Idea = Json & { id: number; title: string; summary?: string; body: string; status: string; version: number; text_version?: number; tags?: string[]; created_by?: string; updated_by?: string; updated_at?: string; slug?: string };
/** What each worker has read last. Per worker: they share this folder, and one may not know what the other has changed. */
type VersionMap = Record<string, number>;
const versionFile = () => join(HOME, "idea-versions.json");
const readVersions = (): VersionMap => {
  const path = versionFile();
  if (!existsSync(path)) return {};
  try { return JSON.parse(readFileSync(path, "utf8")) as VersionMap; }
  catch { throw new Error(`Cannot read ${path}; move or repair the idea version file before editing.`); }
};
const saveVersions = (versions: VersionMap) => { mkdirSync(HOME, { recursive: true }); writeFileSync(versionFile(), `${JSON.stringify(versions, null, 2)}\n`, { encoding: "utf8", mode: 0o600 }); };
const clean = (value: string) => value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
function parseArgs(args: string[], allowed: string[]) {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i]?.startsWith("--")) { positional.push(args[i]!); continue; }
    const key = args[i]!.slice(2);
    if (!allowed.includes(key)) throw new Error(`Unknown option --${key}. Allowed here: ${allowed.map((name) => `--${name}`).join(" ")}`);
    if (key === "force" || key === "comments" || key === "mine") { flags[key] = "true"; continue; }
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`--${key} needs a value`);
    flags[key] = value; i++;
  }
  return { flags, positional };
}
function idOf(value: string | undefined) {
  if (!value || !/^(?:\d+|[a-z0-9][a-z0-9-]{2,279})$/i.test(value)) throw new Error("idea id or slug is required");
  return encodeURIComponent(value);
}
function readableError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/coditz (?:403|404):/.test(message)) throw new Error("You cannot see or change this idea");
  if (/coditz 409:/.test(message)) throw new Error(`Idea conflict: ${message.replace(/^coditz 409:\s*/, "")}. Reload with show --out before editing; this write was not retried.`);
  throw error;
}
const bodyFromFile = (path: string | undefined) => {
  if (!path) throw new Error("--file path is required");
  const text = clean(readFileSync(path, "utf8"));
  // Saved in another encoding (UTF-16, ANSI): better stop than store broken letters.
  if (/[\u0000\uFFFD]/.test(text)) throw new Error(`${path} is not UTF-8 text. Save it as UTF-8 and try again.`);
  return text;
};
const tags = (raw: string | undefined) => raw === undefined ? undefined : raw.split(",").map((tag) => tag.trim()).filter(Boolean);
/** The page next to this API: CODITZ_WEB_URL, or our port rule (API 5500, page 5000). */
export function webAddress(apiUrl: string) {
  if (process.env.CODITZ_WEB_URL) return process.env.CODITZ_WEB_URL.replace(/\/$/, "");
  const url = new URL(apiUrl);
  if (Number(url.port) > 500) url.port = String(Number(url.port) - 500);
  return url.origin;
}
const short = (value: string, length = 120) => value.replace(/\s+/g, " ").trim().slice(0, length);

export async function idea(args: string[], token: string, cfg: Pick<Config, "url">, me: string) {
  const [command, ...rest] = args;
  const api = <T = Json>(method: string, path: string, data?: unknown) => call<T>(cfg.url, token, method, path, data);
  const guarded = async <T>(run: () => Promise<T>) => { try { return await run(); } catch (error) { return readableError(error); } };
  if (command === "list") {
    const { flags } = parseArgs(rest, ["mine", "status", "tag", "search"]);
    const query = new URLSearchParams();
    if (flags.search) query.set("search", flags.search);
    if (flags.status) query.set("status", flags.status);
    if (flags.tag) query.set("tag", flags.tag);
    const rows = await guarded(() => api<Idea[]>(`GET`, `/ideas${query.size ? `?${query}` : ""}`));
    const filtered = flags.mine ? rows.filter((row) => row.created_by === me) : rows;
    if (!filtered.length) { console.log("No ideas found."); return; }
    for (const item of filtered) console.log(`${item.id} [${item.status}] ${item.title} — ${item.created_by ?? "unknown"}\n  ${short(item.summary || item.body)}${item.tags?.length ? `\n  tags: ${item.tags.join(", ")}` : ""}`);
    return;
  }
  if (command === "show") {
    const { flags, positional } = parseArgs(rest, ["comments", "out", "force"]); const id = idOf(positional[0]);
    const item = await guarded(() => api<Idea>("GET", `/ideas/${id}`));
    const document = `${clean(item.body)}${item.body.endsWith("\n") ? "" : "\n"}`;
    if (flags.out) {
      if (existsSync(flags.out) && flags.force !== "true") throw new Error(`Refusing to overwrite ${flags.out}; pass --force to replace it.`);
      writeFileSync(flags.out, document, "utf8");
      const versions = readVersions(); versions[`${me}:${item.id}`] = item.version; saveVersions(versions);
      console.log(`Saved idea ${item.id} version ${item.version} to ${flags.out}`);
    } else console.log(`# ${item.title}\n\n${document.trimEnd()}`);
    if (flags.comments === "true") {
      const comments = await guarded(() => api<Json[]>("GET", `/ideas/${item.id}/comments`));
      for (const comment of comments) console.log(`\n${comment.id} ${comment.author} (${comment.created_at}): ${comment.body ?? "(deleted)"}${comment.parent_id ? ` [reply to ${comment.parent_id}]` : ""}`);
    }
    return;
  }
  if (command === "new") {
    const { flags, positional } = parseArgs(rest, ["file", "summary", "category", "tags"]); const title = positional.join(" ").trim();
    if (!title) throw new Error('usage: dootz <me> idea new "<title>" --file text.md');
    const item = await guarded(() => api<Idea>("POST", "/ideas", { title, body: bodyFromFile(flags.file), ...(flags.summary === undefined ? {} : { summary: flags.summary }), ...(flags.category === undefined ? {} : { category: flags.category }), ...(flags.tags === undefined ? {} : { tags: tags(flags.tags) }) }));
    console.log(`${item.id} ${webAddress(cfg.url)}/ideas/${item.id}`);
    return;
  }
  if (command === "edit") {
    const { flags, positional } = parseArgs(rest, ["file", "title", "summary", "category", "tags"]); const id = idOf(positional[0]);
    if (!flags.file) throw new Error("usage: dootz <me> idea edit <id> --file text.md");
    const current = await guarded(() => api<Idea>("GET", `/ideas/${id}`));
    const versions = readVersions(); const saved = versions[`${me}:${current.id}`];
    if (saved === undefined) throw new Error("Run show <id> --out file.md first to record the version you reviewed.");
    if (current.version !== saved) throw new Error(`Idea changed since your saved version: ${current.updated_by ?? "someone"} at ${current.updated_at ?? "unknown time"}. Run show <id> --out file.md to review the latest version.`);
    const data = { version: saved, body: bodyFromFile(flags.file), ...(flags.title === undefined ? {} : { title: flags.title }), ...(flags.summary === undefined ? {} : { summary: flags.summary }), ...(flags.category === undefined ? {} : { category: flags.category }), ...(flags.tags === undefined ? {} : { tags: tags(flags.tags) }) };
    try {
      const updated = await api<Idea>("PATCH", `/ideas/${id}`, data);
      saveVersions({ ...readVersions(), [`${me}:${updated.id}`]: updated.version });
      console.log(`Updated idea ${updated.id} to version ${updated.version}`);
    } catch (error) {
      if (/coditz 409:/.test(error instanceof Error ? error.message : String(error))) {
        const latest = await guarded(() => api<Idea>("GET", `/ideas/${id}`));
        throw new Error(`Idea changed during edit: ${latest.updated_by ?? "someone"} at ${latest.updated_at ?? "unknown time"}. No retry was sent; run show <id> --out file.md.`);
      }
      readableError(error);
    }
    return;
  }
  if (command === "review") {
    const key = idOf(rest[0]); const current = await guarded(() => api<Idea>("GET", `/ideas/${key}`));
    const updated = await guarded(() => api<Idea>("POST", `/ideas/${key}/status`, { version: current.version, status: "review" }));
    console.log(`Idea ${updated.id} sent to review.`); return;
  }
  if (command === "link" || command === "unlink") {
    const key = idOf(rest[0]); const rawTask = rest[1];
    if (!rawTask || !/^T?\d+$/i.test(rawTask)) throw new Error(`usage: dootz <planner> idea ${command} <idea-id> T217`);
    const number = rawTask.toUpperCase().startsWith("T") ? rawTask.toUpperCase() : `T${rawTask}`;
    if (command === "link") await api("POST", `/ideas/${key}/links`, { task: number });
    else await api("DELETE", `/ideas/${key}/links/${number}`);
    console.log(`${command === "link" ? "Linked" : "Unlinked"} ${number} ${command === "link" ? "to" : "from"} idea ${decodeURIComponent(key)}.`); return;
  }
  if (command === "comment") {
    const { flags, positional } = parseArgs(rest, ["reply"]); const key = idOf(positional[0]); const text = positional.slice(1).join(" ").trim();
    if (!text) throw new Error('usage: dootz <me> idea comment <id> "<text>" [--reply n]');
    const comment = await guarded(() => api<Json>("POST", `/ideas/${key}/comments`, { body: text, ...(flags.reply ? { parent_id: Number(flags.reply) } : {}) }));
    console.log(`Comment ${comment.id} added to idea ${comment.idea_id}.`); return;
  }
  throw new Error("usage: dootz <me> idea list|show|new|edit|review|comment|link|unlink ...");
}
