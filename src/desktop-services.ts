import { spawn, type ChildProcess } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { HOME } from "./config.ts";

const scope=createHash("sha256").update(resolve(HOME).toLowerCase()).digest("hex").slice(0,24);
const pipe=process.platform==="win32" ? "\\\\.\\pipe\\dootz-coditz-"+scope : join(tmpdir(),"dootz-coditz-"+scope+".sock");
const outside="This window did not start coditz. Nothing changed.";
// After a Windows restart the origin is only in the coditz .env. Then the API serves the web page too.
function publicOrigin(dir:string){
  if(process.env.CODITZ_PUBLIC_ORIGIN!==undefined)return Boolean(process.env.CODITZ_PUBLIC_ORIGIN);
  try{return Boolean(parseEnv(readFileSync(join(dir,".env"),"utf8")).CODITZ_PUBLIC_ORIGIN);}catch{return false;}
}
const parts=["api","web"] as const;
type Part=typeof parts[number];
const valid=(s:string)=>s==="api"||s==="web"||s==="all";

async function free(port:number) {
  const server=createServer();
  server.listen({host:"127.0.0.1",port,exclusive:true});
  await once(server,"listening");
  await new Promise<void>(resolve=>server.close(()=>resolve()));
}

export async function services(dir:string,api=5500,web=5000,notify=(message:string)=>{void message;}) {
  const ports={api,web};
  const sharedWeb=publicOrigin(dir);
  const processes:readonly Part[]=sharedWeb?["api"]:parts;
  const children=new Map<Part,ChildProcess>();
  let closed=false,busy=false;
  const missing=()=>processes.filter(p=>!children.has(p));
  async function stopOne(part:Part){
    const child=children.get(part);
    if (!child) return;
    children.delete(part);
    if (child.exitCode===null && child.signalCode===null){
      const gone=once(child,"exit");
      child.kill();
      await gone;
    }
  }
  async function stop(){
    closed=true;
    await Promise.all(processes.map(stopOne));
  }
  function start(part:Part){
    if(closed) throw new Error("Window closed");
    const args=part==="api" ? ["--import","tsx",join(dir,"api/src/server.ts")]
      : [join(dir,"node_modules/vite/bin/vite.js"),"--config","web/vite.config.ts","--port",String(web),"--strictPort"];
    const child=spawn(process.execPath,args,{cwd:dir,stdio:"ignore",windowsHide:true,
      env:{...process.env,API_PORT:String(api),WEB_PORT:String(web)}});
    children.set(part,child);
    const dropped=()=>{
      if(children.get(part)!==child)return;
      children.delete(part);
      notify("stopped");
    };
    child.once("exit",dropped);
    child.once("error",dropped);
  }
  async function answers(part:Part) {
    const owner=sharedWeb?"api":part;
    const child=children.get(owner);
    if(!child)return false;
    try{
      const path=part==="api"?"/health":"/";
      const r=await fetch("http://127.0.0.1:"+ports[part]+path,{redirect:"error",signal:AbortSignal.timeout(650)});
      const ok=part==="api"?r.ok && (await r.json() as {ok?:boolean}).ok===true:r.ok;
      if(part==="web") await r.body?.cancel();
      return ok && children.get(owner)===child;
    }catch{return false;}
  }
  async function launch(requested:readonly Part[]){
    const checks=sharedWeb?parts:requested;
    await Promise.all(checks.map(p=>free(ports[p])));
    if(closed)throw new Error("Window closed");
    try{
      requested.forEach(start);
      const deadline=Date.now()+30000;
      while(Date.now()<deadline && requested.every(p=>children.has(p))){
        if((await Promise.all(checks.map(answers))).every(Boolean))return;
        await delay(250);
      }
      throw new Error("Coditz did not answer");
    }catch(e){await Promise.all(requested.map(stopOne));throw e;}
  }
  async function restart(which:string){
    if(closed)return outside;
    if(busy)return "Coditz is busy. Try again.";
    if(!valid(which)&&which!=="recover")return "Choose api, web or all.";
    const wanted=which==="recover"?missing():which==="all"||sharedWeb?processes:[which as Part];
    if(!wanted.length)return "OK Coditz is running.";
    busy=true;
    try{
      await Promise.all(wanted.map(stopOne));
      await launch(wanted);
      if(!missing().length)notify("ready");
      return "OK Restarted coditz "+wanted.join(" and ")+". Ready.";
    }catch{
      if(!closed)notify("stopped");
      return "Could not start coditz "+wanted.join(" and ")+". Check the ports and database.";
    }finally{busy=false;}
  }
  await launch(processes);
  return {stop,restart};
}

// The window keeps stdin open. The listener exists only for this owned pair.
export async function runServices(dir:string,api=5500,web=5000){
  const closed=once(process.stdin,"end");
  process.stdin.resume();
  let disconnected=false;
  void closed.then(()=>{disconnected=true;});
  const pair=await services(dir,api,web,line=>console.log(line));
  const server=createServer(socket=>{
    socket.on("error",()=>{});
    socket.setTimeout(2000,()=>socket.destroy());
    let input="";
    socket.setEncoding("utf8");
    socket.on("data",chunk=>{
      input+=chunk;
      if(input.length>16){socket.destroy();return;}
      if(!input.includes("\n"))return;
      socket.pause();
      socket.setTimeout(0);
      if(disconnected){socket.end(outside);return;}
      void pair.restart(input.trim()).then(result=>socket.end(result));
    });
  });
  try{
    server.listen(pipe);
    await once(server,"listening");
    console.log("ready");
    await closed;
  }finally{
    server.close();
    await pair.stop();
    process.stdin.pause();
  }
}

export async function requestRestart(part:string,internal=false) {
  if(!valid(part)&&!(internal&&part==="recover"))throw new Error("Use dootz coditz restart [api|web|all]");
  const answer=await new Promise<string>(resolve=>{
    const socket=createConnection(pipe);
    let result="",connected=false;
    socket.setTimeout(35000,()=>socket.destroy());
    socket.once("connect",()=>{connected=true;socket.write(part+"\n");});
    socket.setEncoding("utf8");
    socket.on("data",chunk=>{result+=chunk;if(result.length>256)socket.destroy();});
    socket.on("error",()=>{});
    socket.once("close",()=>resolve(result || (connected?"No reply. Check the desktop window.":outside)));
  });
  if(!answer.startsWith("OK "))throw new Error(answer);
  return answer.slice(3);
}
