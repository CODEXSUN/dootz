import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "./config.ts";

type Entry = {time:string; name:string; result:string};
const path = join(HOME,"relay-wakes.json");
export function recent():Entry[] {
  try {
    const data = JSON.parse(readFileSync(path,"utf8"));
    return Array.isArray(data) ? data.slice(0,20).filter(row=>row && typeof row.name==="string" &&
      typeof row.time==="string" && Number.isFinite(Date.parse(row.time)) && typeof row.result==="string") : [];
  } catch {return [];}
}

// Coditz leaves a busy wake pending. Record only the result and worker, never the detail.
export function noteWake(line:string) {
  const planner = /^wake ([\w.-]+): (sent|busy|failed|server_down) \(/.exec(line);
  const sent = /^(?:wake|reminder) -> ([\w.-]+) \(/.exec(line);
  const failed = /^(?:wake|reminder) ([\w.-]+) failed\b/i.exec(line);
  const name = planner?.[1] ?? sent?.[1] ?? failed?.[1];
  if (!name) return;
  const result = planner?.[2] ?? (sent ? "sent" : "failed");
  try {
    const next = [{time:new Date().toISOString(),name,result},...recent()].slice(0,20);
    writeFileSync(path+".new",JSON.stringify(next));
    renameSync(path+".new",path);
  } catch { /* History must never interrupt delivery. */ }
}
