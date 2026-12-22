// Local dootz config: ~/.dootz/config.json (url, worker tokens, relay token) and the pause flag.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = process.env.DOOTZ_HOME ?? join(homedir(), ".dootz");
const FILE = join(HOME, "config.json");
const PAUSE = join(HOME, "paused");

export type Config = { url: string; tokens: Record<string, string>; relay_token?: string; lead_token?: string };

export function loadConfig(): Config {
  const base: Config = { url: process.env.CODITZ_URL ?? "http://127.0.0.1:5500", tokens: {} };
  if (!existsSync(FILE)) return base;
  const saved = JSON.parse(readFileSync(FILE, "utf8")) as Partial<Config>;
  return { ...base, ...saved, url: process.env.CODITZ_URL ?? saved.url ?? base.url, tokens: saved.tokens ?? {} };
}

export function saveConfig(c: Config) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(FILE, `${JSON.stringify(c, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export const isPaused = () => existsSync(PAUSE);
export function setPaused(on: boolean) {
  mkdirSync(HOME, { recursive: true });
  if (on) writeFileSync(PAUSE, new Date().toISOString());
  else rmSync(PAUSE, { force: true });
}
