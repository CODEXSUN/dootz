import { createServer, createConnection } from "node:net";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { HOME } from "./config.ts";

const file = join(HOME, "relay.lock");
const normal = resolve(HOME).toLowerCase() === resolve(homedir(), ".dootz").toLowerCase();
const id = normal ? "desktop" : createHash("sha256").update(resolve(HOME).toLowerCase()).digest("hex").slice(0,24);
const pipe = process.platform === "win32" ? "\\\\.\\pipe\\dootz-relay-" + id : join(tmpdir(), "dootz-" + id + ".sock");
type Owner = { pid: number; since: string };

// Older relays have no lock. Check only the normal home, never a test sandbox.
async function legacy(): Promise<Owner | null> {
  if (!normal || process.platform !== "win32") return null;
  const script = "$p=Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" -ErrorAction Stop | Where-Object { $_.ProcessId -ne " + process.pid +
    " -and $_.CommandLine -match 'dootz[\\\\/]src[\\\\/]cli\\.ts\"?\\s+relay(\\s|$)' } | Select-Object -First 1; if($p){ @{pid=$p.ProcessId;since=$p.CreationDate.ToUniversalTime().ToString('o')} | ConvertTo-Json -Compress }";
  const {stdout} = await promisify(execFile)("powershell.exe", ["-NoProfile","-NonInteractive","-Command",script], {windowsHide:true,timeout:3000});
  return stdout.trim() ? JSON.parse(stdout) : null;
}

// Ask the live owner. A leftover file or a reused PID cannot answer this probe.
export async function relayOwner(): Promise<Owner | null> {
  const owner = await new Promise<Owner | null>((done) => {
    const socket = createConnection(pipe);
    let data = "";
    socket.setTimeout(800, () => socket.destroy());
    socket.on("data", chunk => { data += chunk; if (data.length > 256) socket.destroy(); });
    socket.on("error", () => done(null));
    socket.on("close", () => {
      try {
        const v = JSON.parse(data);
        if (v.engine === "dootz" && Number.isSafeInteger(v.pid) && v.pid > 0 && Number.isFinite(Date.parse(v.since)))
          return done({pid:v.pid,since:v.since});
      } catch {}
      done(null);
    });
  });
  return owner ?? legacy();
}

export async function lockRelay() {
  const me = {engine:"dootz",pid:process.pid,since:new Date().toISOString()};
  const busy = (pid?:number) => new Error("The relay is already running (process " + (pid ?? "unknown") + ")");
  const old = await relayOwner();
  if (old) throw busy(old.pid);
  mkdirSync(HOME,{recursive:true});
  // The OS arbitrates simultaneous starts and releases the pipe even on a crash.
  const server = createServer(socket => { socket.on("error",()=>{}); socket.end(JSON.stringify(me)); });
  try {
    await new Promise<void>((ok,fail) => { server.once("error",fail); server.listen(pipe,ok); });
  } catch (e) {
    const owner = await relayOwner();
    if (owner) throw busy(owner.pid);
    throw e;
  }
  try { writeFileSync(file,JSON.stringify(me)); }
  catch (e) { server.close(); throw e; }
  const clean = () => rmSync(file,{force:true});
  process.once("exit",clean);
  return () => { process.off("exit",clean); try { clean(); } finally { server.close(); } };
}

/** Called only after the native confirmation. Pin the process handle before checking its identity. */
export async function stopOutside(pid:number,since:string) {
  const owner = await relayOwner();
  if (!owner || owner.pid!==pid || owner.since!==since || !Number.isSafeInteger(pid) || pid<=0) throw new Error("Relay changed");
  if (process.platform !== "win32") throw new Error("Windows required");
  const stamp = Date.parse(since);
  if (!Number.isFinite(stamp)) throw new Error("Invalid start time");
  const script = "$ErrorActionPreference='Stop'; $p=Get-Process -Id "+pid+"; $handle=$p.Handle; " +
    "$cmd=(Get-CimInstance Win32_Process -Filter 'ProcessId="+pid+"').CommandLine; " +
    "if($p.ProcessName -ne 'node' -or $cmd -notmatch 'cli[.]ts[\\x22]?\\s+relay(\\s|$)' -or $p.HasExited -or " +
    "[math]::Abs(([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()-"+stamp+") -gt 15000){exit 1}; $p.Kill()";
  await promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],{windowsHide:true,timeout:5000});
}
