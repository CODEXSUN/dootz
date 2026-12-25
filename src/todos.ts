import { call, type Json } from "./coditz.ts";
import type { Config } from "./config.ts";

type Todo = Json & { id: string; title: string; project_display: string; lane: string; assignee: string | null; priority: number; status: string; version: number; note?: string | null };
type Person = Json & { id: number; name: string; role: string; status: string };
const short = (value: string, length = 160) => value.replace(/\s+/g, " ").trim().slice(0, length);

function flags(args: string[], allowed: string[]) {
  const values: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--mine") { values.mine = "true"; continue; }
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    const key = arg.slice(2);
    if (!allowed.includes(key)) throw new Error(`Unknown option --${key}`);
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`--${key} needs a value`);
    values[key] = value;
  }
  return { values, positional };
}

async function personId(api: <T = Json>(method: string, path: string, body?: unknown) => Promise<T>, name: string) {
  const people = await api<Person[]>("GET", "/workers");
  const person = people.find((row) => row.status === "active" && row.name.toLowerCase() === name.toLowerCase() && ["worker", "planner", "junior_planner"].includes(row.role));
  if (!person) throw new Error(`Active worker or planner '${name}' not found`);
  return person.id;
}

export async function todoCommand(args: string[], token: string, cfg: Pick<Config, "url">, me: string) {
  const [command, ...rest] = args;
  const api = <T = Json>(method: string, path: string, body?: unknown) => call<T>(cfg.url, token, method, path, body);
  if (command === "todos") {
    const { values } = flags(rest, ["project", "assignee", "priority", "status", "q"]);
    const query = new URLSearchParams();
    if (values.project) query.set("project", values.project);
    if (values.priority) query.set("priority", values.priority);
    if (values.status) query.set("status", values.status);
    if (values.q) query.set("q", values.q);
    if (values.mine === "true") values.assignee = String(await personId(api, me));
    if (values.assignee) query.set("assignee_id", values.assignee);
    const rows = await api<Todo[]>("GET", `/todos${query.size ? `?${query}` : ""}`);
    if (!rows.length) { console.log("No todos found."); return; }
    for (const row of rows) console.log(`${row.id} [${row.status}] ${row.project_display} · ${row.title}\n  ${row.lane} · ${row.assignee ?? "Unassigned"} · priority ${row.priority}${row.note ? `\n  ${short(row.note)}` : ""}`);
    return;
  }
  if (command === "add") {
    const { values, positional } = flags(rest, ["priority", "to", "lane"]);
    const project = positional.shift(); const title = positional.join(" ").trim();
    if (!project || !title) throw new Error('usage: dootz <planner> todo add <project> "<text>" [--priority n] [--to worker] [--lane name]');
    let laneId: number | null = null;
    if (values.lane) {
      const lanes = await api<Array<Json & { id: number; name: string }>>("GET", `/chat/lanes?project=${encodeURIComponent(project)}`);
      const lane = lanes.find((row) => row.name.toLowerCase() === values.lane!.toLowerCase());
      if (!lane) throw new Error(`Lane '${values.lane}' not found in project ${project}`);
      laneId = lane.id;
    }
    const created = await api<Todo>("POST", "/todos", { project, title, ...(values.priority ? { priority: Number(values.priority) } : {}), ...(values.to ? { assignee_id: await personId(api, values.to) } : {}), ...(laneId === null ? {} : { lane_id: laneId }) });
    console.log(`${created.id} saved`);
    return;
  }
  if (/^R?\d+$/i.test(command ?? "")) {
    const id = command!.toUpperCase().startsWith("R") ? command!.toUpperCase() : `R${command}`;
    const { values, positional } = flags(rest, ["to", "priority"]);
    const current = await api<Todo>("GET", `/todos/${id}`);
    const patch: Json = { version: current.version };
    if (values.to) patch.assignee_id = await personId(api, values.to);
    if (values.priority) patch.priority = Number(values.priority);
    if (positional.length) {
      const status = positional.shift()!;
      if (!["open", "doing", "check", "done", "dropped"].includes(status)) throw new Error("status must be open, doing, check, done, or dropped");
      patch.status = status;
      if (positional.length) patch.note = positional.join(" ");
    }
    if (Object.keys(patch).length === 1) throw new Error(`usage: dootz <worker> todo ${id} <status> [note] | --to <worker> --priority n`);
    const updated = await api<Todo>("PATCH", `/todos/${id}`, patch);
    console.log(`${updated.id} updated`);
    return;
  }
  throw new Error(`usage: dootz <name> todos [--project p] [--mine] | dootz <planner> todo add ... | dootz <name> todo R# ...`);
}
