import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json } from "../src/coditz.ts";
import { projectCommand } from "../src/project.ts";

test("project card is short and names the project evidence", async () => {
  const paths: string[] = [];
  const lines: string[] = [];
  const api = async <T = Json>(_method: string, path: string): Promise<T> => {
    paths.push(path);
    if (path.endsWith("/overview")) return { project: { code: "texlabs", name: "TexLabs", goal: "Track runs", planner: "tlabs" }, decisions: [{ id: "S82" }] } as T;
    if (path.endsWith("/meta")) return { repositoryPath: "apps/texlabs", version: "1.7.0" } as T;
    return [{ name: "machine_runs" }] as T;
  };
  await projectCommand("project", ["texlabs"], api, "co2", value => lines.push(value));
  assert.match(lines[0] ?? "", /TexLabs \(texlabs\)[\s\S]*Goal: Track runs[\s\S]*Planner: tlabs[\s\S]*Version: 1\.7\.0[\s\S]*Place: apps\/texlabs[\s\S]*Modules: machine_runs[\s\S]*Open decisions: 1 \(S82\)/);
  assert.deepEqual(paths, ["/projects/texlabs/overview", "/projects/texlabs/snapshot/meta", "/projects/texlabs/snapshot/modules"]);
});

test("table command renders compact field type, length, nullability and missing meaning", async () => {
  const lines: string[] = [];
  const api = async <T = Json>(): Promise<T> => [{ name: "machine_runs", fields: [{ name: "operator", type: "varchar", length: 190, nullable: true, meaning: "Meaning missing" }] }] as T;
  await projectCommand("table", ["texlabs", "machine_runs"], api, "co2", value => lines.push(value));
  assert.match(lines[0] ?? "", /operator · varchar · length 190 · may be empty · Meaning missing/);
});
