import type { Json } from "./coditz.ts";

type Api = <T = Json>(method: string, path: string, body?: unknown) => Promise<T>;
type SnapshotMeta = { repositoryPath?: string; version?: string };
type ProjectOverview = {
  project?: { code?: string; name?: string | null; goal?: string | null; planner?: string | null };
  decisions?: Array<{ id?: string; text?: string }>;
};
type Module = { name: string; screens?: unknown; table?: string | null };
type Field = { name: string; type?: unknown; length?: unknown; nullable?: unknown; meaning?: unknown };
type Table = { name: string; fields: Field[]; meaning?: unknown };
type Route = { method: string; path: string; right?: unknown; module?: unknown; table?: unknown };

const pathPart = (value: string) => encodeURIComponent(value);
const shown = (value: unknown) => value === null || value === undefined || value === "" ? "Not recorded" : String(value);
const unavailable = (value: unknown) => value === "Unknown" || value === "Not available" || value === undefined || value === null || value === "";

export function projectUsage(name: string) {
  return "usage: dootz " + name + " project <code> | tables <code> | table <code> <name> | modules <code> | apis <code> <module>";
}

export async function projectCommand(action: string, args: string[], api: Api, name: string, print: (text: string) => void = console.log) {
  const code = args[0]?.toLowerCase();
  if (!code || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(code)) throw new Error(projectUsage(name));
  const get = <T,>(part: string) => api<T>("GET", "/projects/" + pathPart(code) + "/snapshot/" + part);

  if (action === "project") {
    const [overview, meta, moduleValue] = await Promise.all([
      api<ProjectOverview>("GET", "/projects/" + pathPart(code) + "/overview"),
      get<SnapshotMeta>("meta"),
      get<Module[]>("modules"),
    ]);
    const modules = Array.isArray(moduleValue) ? moduleValue : [];
    const project = overview.project ?? {};
    const decisions = overview.decisions ?? [];
    const decisionIds = decisions.slice(0, 3).map(row => row.id).filter(Boolean).join(", ");
    print((project.name ?? project.code ?? code) + " (" + code + ")\nGoal: " + shown(project.goal) + "\nPlanner: " + shown(project.planner) +
      "\nVersion: " + shown(meta.version) + "\nPlace: " + shown(meta.repositoryPath) + "\nModules: " + (modules.map(module => module.name).join(", ") || "Not recorded") +
      "\nOpen decisions: " + decisions.length + (decisionIds ? " (" + decisionIds + ")" : ""));
    return;
  }

  if (action === "modules") {
    const value = await get<Module[] | string>("modules");
    const modules = Array.isArray(value) ? value : [];
    print(modules.map(module => module.name + " · table " + shown(module.table) + " · screens " + (Array.isArray(module.screens) ? module.screens.length : shown(module.screens))).join("\n") || "No modules recorded.");
    return;
  }
  if (action === "tables") {
    const value = await get<Table[] | string>("tables");
    const tables = Array.isArray(value) ? value : [];
    print(tables.map(table => table.name + " · " + table.fields.length + " fields · " + table.fields.filter(field => unavailable(field.meaning)).length + " fields without meaning").join("\n") || "No tables recorded.");
    return;
  }
  if (action === "table") {
    const tableName = args.slice(1).join(" ").trim();
    if (!tableName) throw new Error(projectUsage(name));
    const value = await get<Table[] | string>("tables");
    const tables = Array.isArray(value) ? value : [];
    const table = tables.find(row => row.name.toLowerCase() === tableName.toLowerCase());
    if (!table) throw new Error("No visible table '" + tableName + "' in project '" + code + "'.");
    const missing = table.fields.filter(field => unavailable(field.meaning)).length;
    const fields = table.fields.map(field => field.name + " · " + shown(field.type) + " · length " + shown(field.length) +
      " · " + (field.nullable === true ? "may be empty" : field.nullable === false ? "required" : "empty rule unavailable") +
      " · " + (unavailable(field.meaning) ? "Meaning missing" : shown(field.meaning))).join("\n");
    print(table.name + ": " + shown(table.meaning) + "\n" + fields + "\n" + missing + " fields without meaning");
    return;
  }
  if (action === "apis") {
    const moduleName = args.slice(1).join(" ").trim();
    if (!moduleName) throw new Error(projectUsage(name));
    const value = await get<Route[] | string>("routes");
    const routes = Array.isArray(value) ? value : [];
    const selected = routes.filter(route => String(route.module ?? "").toLowerCase() === moduleName.toLowerCase());
    print(selected.map(route => route.method + " " + route.path + " · " + shown(route.right) + " · table " + shown(route.table)).join("\n") || "No API routes recorded for module '" + moduleName + "'.");
    return;
  }
  throw new Error(projectUsage(name));
}
