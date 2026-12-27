import { call } from "./coditz.ts";
import type { Config } from "./config.ts";

type InboxMessage = { kind: string; created_by?: string | null; body: string };

/** A read-only peek leaves the ask available until the planner opens it. */
export async function newSundarAskNotice(name: string, token: string, cfg: Pick<Config, "url">) {
  try {
    const { messages } = await call<{ messages: InboxMessage[] }>(cfg.url, token, "GET", "/me/inbox?peek=1", undefined, 1_500);
    const ask = messages.find((message) => message.kind === "ask" && message.created_by === "sundar");
    if (!ask) return;
    const id = ask.body.match(/\bAsk A([1-9]\d*)\b/i)?.[1] ?? ask.body.match(/\bdootz\s+[\w.-]+\s+ask\s+A([1-9]\d*)\b/i)?.[1];
    if (id) console.log(`NEW from sundar, A${id}: read it now: dootz ${name} ask A${id}`);
  } catch { /* Notices must not block the command when Coditz is unavailable. */ }
}
