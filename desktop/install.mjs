// Run through pnpm desktop:install from the dootz checkout to build.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

if(process.platform!=="win32")throw new Error("Windows is required.");
const desktop=fileURLToPath(new URL(".",import.meta.url));
const settings=JSON.parse(readFileSync(join(desktop,"settings.json"),"utf8"));
const main=resolve(settings.dootz);
if(main.toLowerCase()!=="c:\\workspace\\devkits\\dootz" || realpathSync(main).toLowerCase()!==main.toLowerCase()){
  throw new Error("The installed app must use the main dootz folder.");
}
if(!existsSync(join(main,"src/cli.ts")))throw new Error("Main dootz is missing.");
const modules=join(desktop,"node_modules");
const shared=join(settings.coditz,"node_modules");
const link=!existsSync(modules);
function run(command,args,cwd=desktop){
  execFileSync(command,args,{cwd,stdio:"inherit",windowsHide:true});
}
// Use the existing UI tools when this nested package has no local dependencies.
if(link){
  if(!existsSync(join(shared,"vite/bin/vite.js")))throw new Error("Build the workspace UI dependencies first.");
  symlinkSync(shared,modules,"junction");
}
const project=join(desktop,"src-tauri");
const target=join(project,"target","daily");
try{
  run(process.execPath,[join(modules,"typescript/bin/tsc"),"--noEmit"]);
  run(process.execPath,[join(modules,"vite/bin/vite.js"),"build"]);
  run("cargo.exe",["build","--locked","--release","--no-default-features","--target-dir",target],project);
}finally{
  if(link && realpathSync(modules)===realpathSync(shared))unlinkSync(modules);
}
// A versioned executable lets Windows keep an open copy running until the next launch.
const source=join(target,"release","dootz-desktop.exe");
const version=createHash("sha256").update(readFileSync(source)).digest("hex").slice(0,16);
const dir=join(process.env.LOCALAPPDATA,"Programs","dootz",version);
mkdirSync(dir,{recursive:true});
const exe=join(dir,"dootz.exe");
if(!existsSync(exe))copyFileSync(source,exe);
run(join(process.env.SystemRoot,"System32","cscript.exe"),["//NoLogo","//E:jscript",join(desktop,"shortcuts.js"),exe,main]);
console.log("Updated dootz on the Desktop and Start menu.");
