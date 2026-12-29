import type { Json } from "./coditz.ts";

export type KnowledgeSource = { path: string; commit: string } | { task: string };
export type KnowledgeEntry = Json & {
  id: number; number: string; title: string; summary: string; detail: string;
  project: string; section: string; state: string; sources: KnowledgeSource[];
  paths: string[]; tasks: string[]; symbols: string[]; commit_sha: string | null;
};
type Api = <T = Json>(method: string, path: string) => Promise<T>;

export function normalizeKnowledgeNumber(value: string) {
  const match = /^#?K0*(\d+)$/i.exec(value.trim());
  if (!match) throw new Error("Knowledge number must look like K01, K1, or #K01.");
  const id = Number(match[1]);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Knowledge number is out of range.");
  return `K${String(id).padStart(2, "0")}`;
}

export async function knowledgeCommand(reference: string | undefined, api: Api, print: (text: string) => void) {
  if (!reference) throw new Error("usage: dootz <name> knowledge K01");
  const number = normalizeKnowledgeNumber(reference);
  const entry = await api<KnowledgeEntry>("GET", `/knowledge/${number}`);
  const sources = (entry.sources ?? []).map(source => "task" in source ? `- Task ${source.task}` : `- ${source.path} · commit ${source.commit}`);
  const lines = [
    `${entry.number} - ${entry.title}`,
    `${entry.project} · ${entry.section} · ${entry.state}`,
    "",
    entry.summary,
    "",
    entry.detail,
    "",
    "Sources:",
    ...(sources.length ? sources : ["- No sources recorded"]),
    ...(entry.paths.length ? ["", "Paths:", ...entry.paths.map(path => `- ${path}`)] : []),
    ...(entry.tasks.length ? ["", "Tasks:", ...entry.tasks.map(task => `- ${task}`)] : []),
    ...(entry.symbols.length ? ["", "Symbols:", ...entry.symbols.map(symbol => `- ${symbol}`)] : []),
  ];
  print(lines.join("\n"));
}
