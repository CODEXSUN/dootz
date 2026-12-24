import type { Json } from "./coditz.ts";

type Api = <T = Json>(method: string, path: string, body?: unknown) => Promise<T>;
type Context = {
  id: string; project: string; status: string; last_message_id: number; omitted: number;
  lane: { name: string; goal: string; state_card: string; status: string };
  messages: Array<{ id: number; created_at?: string; author: string; body: string; kind: string }>;
  tasks: Array<{ number: string; title: string; status: string; worker: string | null }>;
  question: { id: number; author: string; body: string };
};
type AskRow = { id: number; status: string; project: string; lane: string; last_message_id: number };

function askId(raw?: string) {
  if (!raw || !/^A[1-9]\d*$/i.test(raw) || !Number.isSafeInteger(Number(raw.slice(1)))) throw new Error("Expected a chat ask like A12");
  return raw.toUpperCase();
}

// JSON escapes newlines and terminal controls in chat text so it cannot impersonate CLI instructions.
const dataLine = (label: string, value: unknown) => `data ${label} ${JSON.stringify(value)}`;

export function formatChatAsk(name: string, context: Context) {
  const id = askId(context.id);
  if (!Number.isSafeInteger(context.last_message_id) || context.last_message_id < 1) throw new Error("Coditz returned an invalid message id");
  return [
    `Chat ask ${id} [${context.status}]`, "--- Chat data begins ---",
    dataLine("project", context.project), dataLine("lane", context.lane.name),
    dataLine("goal", context.lane.goal), dataLine("state card", context.lane.state_card),
    ...context.messages.map(m => dataLine("message", { time: m.created_at ?? "unknown", author: m.author, text: m.body })),
    ...(context.omitted ? [dataLine("older messages left out", context.omitted)] : []),
    ...context.tasks.map(t => dataLine("task", t)), dataLine("question", context.question),
    "--- Chat data ends ---", `Answer with: dootz ${name} reply ${id} --last ${context.last_message_id} "<answer>"`,
  ].join("\n");
}

export async function chatAskCommand(options: {
  name: string; action: string; args: string[]; api: Api; text: (args: string[]) => string; print: (line: string) => void;
}) {
  const { name, action, args, api, text, print } = options;
  if (action === "ask") {
    const id = askId(args[0]);
    if (args.length !== 1) throw new Error(`usage: dootz ${name} ask A12`);
    const context = await api<Context>("GET", `/chat/asks/${id}`);
    if (context.messages.some(message => !message.created_at)) {
      // Older Coditz context packs omit timestamps. The chat history includes them.
      try {
        const project = encodeURIComponent(context.project);
        const lanes = await api<Array<{ id: number | null; name: string }>>("GET", `/chat/lanes?project=${project}`);
        const lane = lanes.find(item => item.name === context.lane.name);
        if (lane) {
          const history = await api<Array<{ id: number; created_at: string }>>("GET", `/chat?project=${project}&lane=${lane.id ?? "general"}&limit=500`);
          const times = new Map(history.map(message => [message.id, message.created_at]));
          context.messages = context.messages.map(message => ({ ...message, created_at: message.created_at ?? times.get(message.id) }));
        }
      } catch { /* The context remains usable if history is unavailable. */ }
    }
    print(formatChatAsk(name, context));
  } else if (action === "asks") {
    if (args.length) throw new Error(`usage: dootz ${name} asks`);
    const asks = await api<AskRow[]>("GET", "/chat/asks?mine=1");
    const open = asks.filter(a => ["waiting", "working"].includes(a.status));
    if (!open.length) print("No open chat asks.");
    for (const a of open) print(`A${a.id} [${a.status}] ${JSON.stringify(a.project)} / ${JSON.stringify(a.lane)}`);
  } else if (action === "cannot") {
    const id = askId(args[0]);
    const reason = text(args.slice(1));
    await api("POST", `/chat/asks/${id}/fail`, { reason });
    print(`${id} marked failed.`);
  } else if (action === "reply") {
    const id = askId(args[0]);
    const rest = args.slice(1);
    const index = rest.indexOf("--last");
    const last = index < 0 || !/^[1-9]\d*$/.test(rest[index + 1] ?? "") ? NaN : Number(rest[index + 1]);
    if (!Number.isSafeInteger(last) || last < 1) throw new Error(`usage: dootz ${name} reply ${id} --last <message-id> <text | --file path>`);
    rest.splice(index, 2);
    const result = await api<{ status: string }>("POST", `/chat/asks/${id}/answer`, { body: text(rest), last_message_id: last });
    print(result.status === "waiting" ? `Your answer is saved. There is a newer message: dootz ${name} ask ${id}` : `${id} answer saved.`);
  } else if (action === "say-chat") {
    const [project, ...rest] = args;
    if (!project) throw new Error(`usage: dootz ${name} say-chat <project> [--lane <name>] <text>`);
    const index = rest.indexOf("--lane");
    let lane: string | undefined;
    if (index >= 0) {
      lane = rest[index + 1];
      if (!lane || lane.startsWith("--")) throw new Error("Lane name is missing");
      rest.splice(index, 2);
    }
    let laneId: number | null = null;
    if (lane) {
      const lanes = await api<Array<{ id: number | null; name: string }>>("GET", `/chat/lanes?project=${encodeURIComponent(project)}`);
      const found = lanes.find(l => l.name.toLowerCase() === lane!.toLowerCase());
      if (!found) throw new Error(`Unknown lane '${lane}' in ${project}`);
      laneId = found.id;
    }
    const result = await api<{ id: number }>("POST", "/chat", { project, lane_id: laneId, kind: "reply", body: text(rest) });
    print(`Chat reply ${result.id} saved.`);
  }
}
