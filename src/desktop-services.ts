import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function free(port:number) {
  const server = createServer();
  server.listen({host:"127.0.0.1",port,exclusive:true});
  await once(server,"listening");
  server.close();
  await once(server,"close");
}

// One supervisor per window. Only its own children can be stopped, including on a broken pipe.
export async function services(dir:string, api=5500, web=5000) {
  await Promise.all([free(api),free(web)]);
  const children:ChildProcess[] = [];
  const stop = () => { for (const child of children) if (child.exitCode===null) child.kill(); };
  const start = (args:string[])=>{
    const child = spawn(process.execPath,args,{cwd:dir,stdio:"ignore",windowsHide:true});
    children.push(child);
    return child;
  };
  try {
    const a = start(["--import","tsx",join(dir,"api/src/server.ts")]);
    const b = start([join(dir,"node_modules/vite/bin/vite.js"),"--config","web/vite.config.ts","--port",String(web),"--strictPort"]);
    const ended = Promise.race(children.map(c=>once(c,"exit").then(()=>{throw new Error("Coditz stopped");})));
    const check = async (url:string,health=false)=>{
      const response = await fetch(url,{signal:AbortSignal.timeout(600),redirect:"error"});
      if (health) return response.ok && (await response.json() as {ok:boolean}).ok;
      await response.body?.cancel();
      return response.ok;
    };
    const deadline = Date.now()+30000;
    while (Date.now()<deadline) {
      const ready = await Promise.race([ended,Promise.all([
        check("http://127.0.0.1:"+api+"/health",true),check("http://127.0.0.1:"+web)
      ]).then(([x,y])=>x&&y,()=>false)]);
      if (ready && a.exitCode===null && b.exitCode===null) return {stop,ended};
      await Promise.race([delay(350),ended]);
    }
    throw new Error("Coditz did not start");
  } catch(e) { stop(); throw e; }
}

export async function runServices(dir:string){
  const closed = Promise.race([once(process.stdin,"end"),once(process.stdin,"data")]);
  process.stdin.resume();
  const pair = await services(dir);
  try {
    console.log("ready");
    await Promise.race([closed,pair.ended]);
  } finally {pair.stop();process.stdin.pause();}
}
