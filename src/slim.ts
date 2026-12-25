// Queue mode 1: a planner decides every wake in coditz. dootz only carries it out: one wake, one try, one true answer.
// No timers that wake, no retry, no decisions here.
import type { Json } from "./coditz.ts";
import type { ChatOwner, ChatState } from "./codex.ts";

export type Wake = { id: number; worker: string; tool: string; chat_id: string; cwd: string; line: string };
export type WakeResult = "sent" | "failed" | "busy" | "server_down";
export type SlimDeps = {
  api: <T = Json>(method: string, path: string, body?: unknown) => Promise<T>;
  board: () => Promise<{ workers: { name: string; chat_id?: string | null }[] }>;
  chatState: (chatId: string) => ChatState;
  chatOwner: (chatId: string) => ChatOwner;
  deliver: (chatId: string, line: string, cwd: string) => Promise<string>;
  serverReady: () => Promise<boolean>;
  log: (msg: string) => void;
};

/** A turn always holds its chat. "Running" with nobody holding it was cut off (app closed, helper stopped): it will not go on by itself. */
export const cutOff = (chat: ChatState, owner: ChatOwner) => chat.state === "running" && owner === "free" && chat.quietSec >= 15;

export function createSlim(d: SlimDeps) {
  let serverUsed = false; // the app-server is only needed for a chat nobody owns; until then "off" is normal

  async function carryOut(w: Wake): Promise<{ status: WakeResult; detail: string }> {
    if (w.tool !== "codex") return { status: "failed", detail: `tool '${w.tool}' has no adapter yet` };
    const chat = d.chatState(w.chat_id);
    if (chat.state === "unknown") return { status: "failed", detail: "chat not found on this computer" };
    const owner = d.chatOwner(w.chat_id);
    if (chat.state === "running" && !cutOff(chat, owner)) return { status: "busy", detail: "chat is busy" };
    if (owner === "unknown") return { status: "failed", detail: "chat owner unknown: not touched" };
    try {
      const detail = await d.deliver(w.chat_id, w.line, w.cwd);
      if (/^queued; resumed/.test(detail)) serverUsed = true; // the Codex app was closed: our app-server runs this chat
      return { status: "sent", detail };
    }
    catch (e) {
      const detail = (e as Error).message;
      const down = /^app-server (at .* is not reachable|did not start)/.test(detail);
      if (down) serverUsed = true;
      return { status: down ? "server_down" : "failed", detail };
    }
  }

  return {
    /** Ask once and carry out what is listed. Returns true when the caller should pause before asking again. */
    async round(wait: number): Promise<boolean> {
      const { wakes } = await d.api<{ wakes: Wake[] }>("GET", `/wakes/next?wait=${wait}`);
      const results = await Promise.all(wakes.map(async (w) => {
        const r = await carryOut(w);
        d.log(`wake ${w.worker}: ${r.status} (${r.detail})`);
        // If this answer gets lost the wake stays open in coditz; say so instead of guessing another result.
        await d.api("POST", `/wakes/${w.id}`, { status: r.status, detail: r.detail.slice(0, 480) }).catch((e: Error) => d.log(`wake ${w.id}: result not saved: ${e.message}`));
        return r.status;
      }));
      return results.length > 0; // a busy wake comes back at once
    },
    /** Facts for coditz: every bound chat and the app-server. Also sent while paused, else coditz calls the relay silent. */
    async report(paused: boolean) {
      const chats = (await d.board()).workers.filter((w) => w.chat_id).map((w) => {
        const s = d.chatState(w.chat_id!), owner = d.chatOwner(w.chat_id!);
        return { worker: w.name, state: cutOff(s, owner) ? "idle" : s.state, quiet_sec: Math.max(0, s.quietSec), open_in: owner === "held" ? "window" : owner === "free" ? "none" : "unknown" };
      });
      const app_server = paused || !serverUsed ? "off" : (await d.serverReady()) ? "up" : "down";
      await d.api("POST", "/relay/chats", { app_server, chats });
    },
  };
}
