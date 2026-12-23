// One rule for every wake. Messages and "continue" nudges share it, so they can never pile up in a chat.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatOwner, ChatState } from "./codex.ts";
import { HOME } from "./config.ts";

export const WAKE_EVERY_MS = 15 * 60_000;
/** Last wake per worker: when, and the newest message it was for. */
export type LastWake = { at: number; newest: number };
export type WakeAsk = { kind: "message" | "continue"; newest: number; chat: ChatState; owner: ChatOwner; last?: LastWake; now: number };

/** null = wake now, otherwise the reason not to. */
export function whyNotWake(a: WakeAsk): string | null {
  if (a.chat.state !== "idle") return a.chat.state === "running" ? "chat is busy" : "chat state unknown";
  if (a.owner === "unknown") return "chat owner unknown";
  if (a.chat.quietSec < (a.kind === "message" ? 10 : 60)) return "chat just stopped";
  if (!a.last || a.now - a.last.at >= WAKE_EVERY_MS) return null;
  if (a.kind === "continue") return "woken less than 15 minutes ago";
  if (a.newest <= a.last.newest) return "already woken for these messages";
  // A newer message may wake again only when the chat has worked since the last wake; else that wake line still waits there.
  return a.chat.lastAt > a.last.at ? null : "last wake is still waiting in the chat";
}

const file = () => join(HOME, "wakes.json");
/** Remembered on disk: a relay restart must not wake everybody again. */
export function loadWakes(): Map<string, LastWake> {
  try { return new Map(Object.entries(existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as Record<string, LastWake>) : {})); }
  catch { return new Map(); }
}
export function saveWakes(m: Map<string, LastWake>) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(file(), JSON.stringify(Object.fromEntries(m)));
}
