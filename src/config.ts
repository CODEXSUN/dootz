// Non-secret local settings live in ~/.dootz/config.json. API keys live in keys/<name>.key.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const HOME = process.env.DOOTZ_HOME ?? join(homedir(), ".dootz");
const FILE = join(HOME, "config.json");
const KEYS = join(HOME, "keys");
const PAUSE = join(HOME, "paused");

export type Config = { url: string };
type LegacyConfig = { url?: string; tokens?: Record<string, string>; relay_token?: string; lead_token?: string; [setting: string]: unknown };
let warnedLegacy = false;
let userSid: string | null = null;
const MOVE_PASSES = 3;

const readJson = (): LegacyConfig => {
  if (!existsSync(FILE)) return {};
  try { return JSON.parse(readFileSync(FILE, "utf8")) as LegacyConfig; }
  catch { throw new Error("Cannot read dootz config.json; repair it before continuing."); }
};
const legacyNames = (saved: LegacyConfig) => Object.keys(saved.tokens ?? {}).filter((name) => Boolean(saved.tokens?.[name]));
const hasLegacy = (saved: LegacyConfig) => legacyNames(saved).length > 0 || Boolean(saved.relay_token) || Boolean(saved.lead_token);

export function validateKeyName(name: string, reserved = false) {
  if ((reserved && (name === "_relay" || name === "_lead")) || (/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name))) return name;
  throw new Error("Key name must start with a letter or digit and contain only letters, digits, underscores, or hyphens.");
}
const keyPath = (name: string) => join(KEYS, `${validateKeyName(name, true)}.key`);

export function windowsSystemTool(name: "whoami.exe" | "icacls.exe") {
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root) throw new Error("Cannot find the Windows system tools folder.");
  return join(root, "System32", name);
}

function currentUserSid() {
  if (userSid) return userSid;
  if (process.platform !== "win32") return null;
  try {
    const output = execFileSync(windowsSystemTool("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
    userSid = output.match(/\bS-\d-\d+(?:-\d+)+\b/)?.[0] ?? null;
  } catch { throw new Error("Cannot determine the current Windows user for key file permissions."); }
  if (!userSid) throw new Error("Cannot determine the current Windows user for key file permissions.");
  return userSid;
}

function securePath(path: string, directory = false) {
  if (process.platform !== "win32") {
    if (directory) return;
    try { execFileSync("chmod", ["600", path], { windowsHide: true }); } catch { /* unsupported test host */ }
    return;
  }
  const sid = currentUserSid()!;
  try {
    const icacls = windowsSystemTool("icacls.exe");
    execFileSync(icacls, [path, "/reset"], { encoding: "utf8", windowsHide: true });
    execFileSync(icacls, [path, "/inheritance:r", "/grant:r", `*${sid}:(F)`, "*S-1-5-18:(F)", "*S-1-5-32-544:(F)"], { encoding: "utf8", windowsHide: true });
  } catch { throw new Error(`Cannot secure permissions for ${directory ? "key folder" : "key file"}.`); }
}

function ensureKeyFolder() {
  mkdirSync(KEYS, { recursive: true });
  securePath(KEYS, true);
}

function storedKey(name: string): string | undefined {
  const path = keyPath(name);
  if (!existsSync(path)) return undefined;
  try {
    const text = readFileSync(path, "utf8");
    const value = text.replace(/\r?\n$/, "");
    if (!value || /[\r\n]/.test(value)) throw new Error();
    return value;
  } catch { throw new Error(`Cannot read key file for '${name}'.`); }
}

function legacyKey(name: string): string | undefined {
  const saved = readJson();
  return name === "_relay" ? saved.relay_token : name === "_lead" ? saved.lead_token : saved.tokens?.[name];
}

export function getKey(name: string): string | undefined {
  validateKeyName(name, true);
  return storedKey(name) ?? legacyKey(name);
}
export const getWorkerKey = (name: string) => getKey(validateKeyName(name));
export const getRelayKey = () => getKey("_relay");
export const getLeadKey = () => getKey("_lead");

export function saveKey(name: string, value: string) {
  const path = keyPath(name);
  if (!value || /[\r\n]/.test(value)) throw new Error("Key must be a non-empty single line.");
  ensureKeyFolder();
  const temporary = join(KEYS, `.${name}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${value}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    securePath(temporary);
    const readBack = readFileSync(temporary, "utf8");
    if (readBack !== `${value}\n`) throw new Error();
    renameSync(temporary, path);
    const finalRead = storedKey(name);
    if (finalRead !== value) throw new Error();
  } catch {
    try { unlinkSync(temporary); } catch { /* already moved or removed */ }
    throw new Error(`Cannot safely save key for '${name}'.`);
  }
}
export const saveWorkerKey = (name: string, value: string) => saveKey(validateKeyName(name), value);
export const saveRelayKey = (value: string) => saveKey("_relay", value);
export const saveLeadKey = (value: string) => saveKey("_lead", value);

export function listWorkerKeys() {
  const names = new Set<string>();
  if (existsSync(KEYS)) {
    for (const file of readdirSync(KEYS)) {
      if (!file.endsWith(".key")) continue;
      const name = file.slice(0, -4);
      if (name !== "_relay" && name !== "_lead" && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name) && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name)) names.add(name);
    }
  }
  for (const name of legacyNames(readJson())) {
    try { names.add(validateKeyName(name)); } catch { /* invalid legacy names cannot become file paths */ }
  }
  return [...names].sort();
}

function legacyEntries(saved: LegacyConfig) {
  const entries: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(saved.tokens ?? {})) {
    try { validateKeyName(name); } catch { throw new Error("A worker key in config.json has an invalid name; no legacy keys were removed."); }
    if (typeof value === "string" && value) entries.push([name, value]);
  }
  if (saved.relay_token) entries.push(["_relay", saved.relay_token]);
  if (saved.lead_token) entries.push(["_lead", saved.lead_token]);
  return entries;
}

/** Remove only values present in the read snapshot and verified in their per-name file. */
export function removeMovedLegacyKeys(snapshot: LegacyConfig, latest: LegacyConfig, read: (name: string) => string | undefined) {
  const next: LegacyConfig = { ...latest };
  const tokens = { ...(latest.tokens ?? {}) };
  const remaining = new Set<string>();
  for (const [name, value] of Object.entries(latest.tokens ?? {})) {
    const wasRead = snapshot.tokens?.[name] === value;
    let fileValue: string | undefined;
    try { validateKeyName(name); fileValue = read(name); } catch { remaining.add(name); continue; }
    if (wasRead && typeof value === "string" && fileValue === value) delete tokens[name];
    else remaining.add(name);
  }
  if (Object.keys(tokens).length) next.tokens = tokens;
  else delete next.tokens;

  for (const [field, name] of [["relay_token", "_relay"], ["lead_token", "_lead"]] as const) {
    const value = latest[field];
    if (typeof value !== "string" || !value) { delete next[field]; continue; }
    if (snapshot[field] === value && read(name) === value) delete next[field];
    else remaining.add(name);
  }
  return { config: next, remainingNames: [...remaining].sort() };
}

function writeConfigFile(saved: LegacyConfig) {
  const temporary = `${FILE}.${process.pid}.${randomUUID()}.tmp`;
  try {
    mkdirSync(HOME, { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(saved, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(temporary, FILE);
  } catch {
    try { unlinkSync(temporary); } catch { /* no temporary file remains */ }
    throw new Error("config.json could not be updated; run 'dootz keys move' again.");
  }
}

export function moveLegacyKeys() {
  const movedValues = new Map<string, string>();
  const movedNames = new Set<string>();
  for (let pass = 0; pass < MOVE_PASSES; pass++) {
    const snapshot = readJson();
    const entries = legacyEntries(snapshot);
    if (!entries.length) break;

    for (const [name, value] of entries) {
      const existing = storedKey(name);
      if (existing === undefined || movedValues.get(name) === existing) {
        saveKey(name, value);
        movedValues.set(name, value);
        movedNames.add(name);
      } else {
        securePath(keyPath(name));
      }
    }

    const latest = readJson();
    const reconciled = removeMovedLegacyKeys(snapshot, latest, storedKey);
    if (JSON.stringify(reconciled.config) !== JSON.stringify(latest)) writeConfigFile(reconciled.config);
    if (!legacyEntries(reconciled.config).length) break;
  }

  const remaining = legacyEntries(readJson()).map(([name]) => name);
  if (movedNames.size) console.log(`Moved keys for: ${[...movedNames].sort().join(", ")}`);
  if (remaining.length) console.log(`Kept config.json keys for: ${[...new Set(remaining)].sort().join(", ")}`);
  if (!movedNames.size && !remaining.length) console.log("No legacy keys to move.");
}

export function loadConfig(): Config {
  const saved = readJson();
  if (hasLegacy(saved) && !warnedLegacy) {
    warnedLegacy = true;
    console.warn("dootz: keys are still in config.json; run 'dootz keys move' to move them to per-name key files.");
  }
  return { url: process.env.CODITZ_URL ?? saved.url ?? "http://127.0.0.1:5500" };
}

export function saveConfig(c: Config) {
  mkdirSync(HOME, { recursive: true });
  const saved = readJson();
  writeFileSync(FILE, `${JSON.stringify({ ...saved, ...c }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export const isPaused = () => existsSync(PAUSE);
export function setPaused(on: boolean) {
  mkdirSync(HOME, { recursive: true });
  if (on) writeFileSync(PAUSE, new Date().toISOString());
  else if (existsSync(PAUSE)) unlinkSync(PAUSE);
}
