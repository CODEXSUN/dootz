type Api = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type Lane = { id: number | null; name: string; version: number; state_card: string };
const headings = ["Goal", "Done today", "Now", "Next", "Blockers"];

export async function stateCardCommand(args: string[], api: Api, print: (line: string) => void) {
  const [project, ...rest] = args;
  if (!project || project.startsWith("--")) throw new Error('usage: card <project> [--lane <name>] ["<text>"]');
  let laneName = "General", specified = false;
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (word === "--lane") {
      const value = rest[++i]?.trim();
      if (specified || !value || value.startsWith("--")) throw new Error("--lane needs one name.");
      laneName = value; specified = true;
    } else if (word.startsWith("--")) throw new Error(`Unknown option ${word}.`);
    else words.push(word);
  }
  const text = words.join(" ");
  if (words.length && !text.trim()) throw new Error("Card text is empty.");
  if (Array.from(text).length > 8000) throw new Error("State card exceeds 8000 characters.");
  const lanes = await api<Lane[]>("GET", `/chat/lanes?project=${encodeURIComponent(project)}`);
  const lane = lanes.find(l => l.name.toLowerCase() === laneName.toLowerCase());
  if (!lane) throw new Error(`Lane '${laneName}' was not found in ${project}.`);
  if (!words.length) { print(lane.state_card || "No state card yet."); return; }
  const path = lane.id === null ? `/chat/general/${encodeURIComponent(project)}/card` : `/chat/lanes/${lane.id}`;
  await api("PATCH", path, { version: lane.version, state_card: text });
  const missing = headings.filter(h => !text.split(/\r?\n/).some(line =>
    line.trim().replace(/^[-*]\s*/, "").toLowerCase().startsWith(`${h.toLowerCase()}:`)));
  if (missing.length) print(`Warning: missing ${missing.join(", ")}.`);
  print(`State card saved for ${project} / ${lane.name}.`);
}
