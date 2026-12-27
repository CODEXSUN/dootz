import { readFileSync } from "node:fs";
import { call, type Json } from "./coditz.ts";
import type { Config } from "./config.ts";

type Note = Json & { uuid: string; project: string; kind: string; title: string; body: string; version: number; created_by?: string; updated_at?: string };
const short = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 120);
const clean = (value: string) => value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

function options(args: string[], allowed: string[]) {
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i]!;
    if (!key.startsWith("--") || !allowed.includes(key.slice(2))) throw new Error(`Unknown argument '${key}'.`);
    const name = key.slice(2);
    if (flags[name] !== undefined) throw new Error(`Use --${name} once.`);
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`--${name} needs a value.`);
    flags[name] = value;
  }
  return flags;
}

function readBody(path: string | undefined) {
  if (!path) throw new Error("--file path is required.");
  const body = clean(readFileSync(path, "utf8"));
  if (/[\u0000\uFFFD]/.test(body)) throw new Error(`${path} is not UTF-8 text. Save it as UTF-8 and try again.`);
  return body;
}

function printableId(value: string | undefined) {
  if (!value || !/^[a-f0-9-]{4,36}$/i.test(value)) throw new Error("note UUID or short UUID is required.");
  return value.toLowerCase();
}

function apiError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/coditz (?:403|404):/.test(message)) throw new Error("You cannot see or change this note.");
  if (/coditz 409:/.test(message)) throw new Error("This note changed while you were editing. Nothing was overwritten; run edit again to load the latest version.");
  throw error;
}

export async function notePage(args: string[], token: string, cfg: Pick<Config, "url">) {
  const [command, ...rest] = args;
  const api = <T = Json>(method: string, path: string, body?: unknown) => call<T>(cfg.url, token, method, path, body);
  const me = await api<{ role?: string }>("GET", "/me");
  const canWrite = ["owner", "planner", "junior_planner"].includes(String(me.role));

  if (command === "list") {
    const flags = options(rest, ["project"]);
    const rows = await api<Note[]>("GET", `/notes${flags.project ? `?project=${encodeURIComponent(flags.project)}` : ""}`);
    if (!rows.length) { console.log("No project notes found."); return; }
    for (const note of rows) console.log(`${note.uuid.slice(0, 8)} [${note.project}] ${note.title} — ${note.created_by ?? "unknown"}\n  ${short(note.body)}`);
    return;
  }

  if (command === "show") {
    if (rest.length !== 1) throw new Error("usage: dootz <name> note-page show <uuid|short>");
    const id = printableId(rest[0]);
    let note: Note;
    if (id.length === 36) note = await api<Note>("GET", `/notes/${encodeURIComponent(id)}`);
    else {
      const rows = await api<Note[]>("GET", "/notes");
      const matches = rows.filter((row) => row.uuid.toLowerCase().startsWith(id));
      if (matches.length !== 1) throw new Error(matches.length ? `Short UUID '${id}' is ambiguous; use more characters.` : `No visible note matches '${id}'.`);
      note = await api<Note>("GET", `/notes/${encodeURIComponent(matches[0]!.uuid)}`);
    }
    console.log(`# ${note.title}\n\n${note.uuid} · ${note.project} · ${note.kind} · version ${note.version} · ${note.created_by ?? "unknown"}\n\n${note.body}`);
    return;
  }

  if (command === "new") {
    if (!canWrite) throw new Error("Only planners can create project notes.");
    const flags = options(rest, ["project", "title", "file"]);
    if (!flags.project?.trim() || !flags.title?.trim() || !flags.file) throw new Error('usage: dootz <planner> note-page new --project p --title "..." --file text.md');
    const note = await api<Note>("POST", "/notes", { project: flags.project.trim(), kind: "note", title: flags.title.trim(), body: readBody(flags.file) });
    console.log(`Created note ${note.uuid} in ${note.project}: ${note.title}`);
    return;
  }

  if (command === "edit") {
    if (!canWrite) throw new Error("Only planners can edit project notes.");
    const id = printableId(rest[0]);
    const flags = options(rest.slice(1), ["file", "title"]);
    if (!flags.file || !rest[0]) throw new Error('usage: dootz <planner> note-page edit <uuid|short> --file text.md [--title "..."]');
    let uuid = id;
    if (id.length !== 36) {
      const rows = await api<Note[]>("GET", "/notes");
      const matches = rows.filter((row) => row.uuid.toLowerCase().startsWith(id));
      if (matches.length !== 1) throw new Error(matches.length ? `Short UUID '${id}' is ambiguous; use more characters.` : `No visible note matches '${id}'.`);
      uuid = matches[0]!.uuid;
    }
    const current = await api<Note>("GET", `/notes/${encodeURIComponent(uuid)}`);
    if (flags.title !== undefined && !flags.title.trim()) throw new Error("--title cannot be empty.");
    const updated = await api<Note>("PATCH", `/notes/${encodeURIComponent(uuid)}`, {
      version: current.version,
      body: readBody(flags.file),
      ...(flags.title === undefined ? {} : { title: flags.title.trim() }),
    }).catch(apiError);
    console.log(`Updated note ${updated.uuid} to version ${updated.version}.`);
    return;
  }

  throw new Error("usage: dootz <name> note-page list [--project p] | show <uuid|short> | <planner> new|edit ...");
}
