import { coditzLivePath, services, type TaskRunner } from "../src/desktop-services.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function port() {
  const server=createTcpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const value=(server.address() as {port:number}).port;
  server.close();
  await once(server,"close");
  return value;
}

function apiServer(api:number) {
  const server=createServer((request,response)=>{
    if(request.url==="/health")response.end(JSON.stringify({ok:true}));
    else response.end("web");
  });
  return new Promise<Server>((resolve,reject)=>{
    server.once("error",reject);
    server.listen(api,"127.0.0.1",()=>{
      server.removeListener("error",reject);
      resolve(server);
    });
  });
}

async function closeServer(server:Server|undefined) {
  if(!server)return;
  if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
}

function fakeTask(wait=0) {
  let server:Server|undefined;
  let starts=0,stops=0,checks=0;
  const runner:TaskRunner={
    enabled:async()=>{checks++;return true;},
    start:async()=>{starts++;await delay(wait);server=await apiServer(testApi);},
    stop:async()=>{stops++;await closeServer(server);server=undefined;},
  };
  return {runner,counts:()=>({starts,stops}),checks:()=>checks,close:()=>closeServer(server),setServer:(value:Server)=>{server=value;}};
}

let testApi=0,testWeb=0;
async function setupPorts(){testApi=await port();testWeb=await port();}

test("live Coditz path uses the named setting and defaults to the source path",t=>{
  const home=mkdtempSync(join(tmpdir(),"dootz-settings-test-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  mkdirSync(join(home,"desktop"));
  writeFileSync(join(home,"desktop/settings.json"),JSON.stringify({dootz:"C:/workspace/devkits/dootz",coditz:"C:/workspace/devkits/coditz",coditz_live:"D:/cx-app/coditz"}));
  assert.equal(coditzLivePath(home),"D:/cx-app/coditz");
  writeFileSync(join(home,"desktop/settings.json"),JSON.stringify({dootz:"C:/workspace/devkits/dootz",coditz:"C:/workspace/devkits/coditz"}));
  assert.equal(coditzLivePath(home),"C:/workspace/devkits/coditz");
});

test("production live path reads the Dootz module settings, not the Coditz source directory",()=>{
  const settings=JSON.parse(readFileSync(new URL("../desktop/settings.json",import.meta.url),"utf8"));
  assert.equal(coditzLivePath(),settings.coditz_live || settings.coditz || "C:/workspace/devkits/coditz");
});

test("task mode waits then starts a slow task once and never needs owned children",async t=>{
  await setupPorts();
  const fixture=fakeTask(45);
  const started=await services(".",testApi,testWeb,()=>{},{task:fixture.runner,initialWaitMs:0,startWaitMs:500,taskPollMs:20});
  t.after(async()=>{await started.stop();await fixture.close();});
  assert.deepEqual(fixture.counts(),{starts:1,stops:0});
  assert.equal((await fetch(`http://127.0.0.1:${testApi}/health`)).ok,true);
});

test("task mode is ready immediately when the task already serves health on occupied ports",async t=>{
  await setupPorts();
  const server=await apiServer(testApi);
  const web=createServer((_,response)=>response.end("web"));
  web.listen(testWeb,"127.0.0.1");
  await once(web,"listening");
  let starts=0,checks=0;
  const task:TaskRunner={enabled:async()=>{checks++;return true;},start:async()=>{starts++;},stop:async()=>{}};
  const started=await services(".",testApi,testWeb,()=>{},{task,initialWaitMs:200,startWaitMs:200,taskPollMs:20});
  t.after(async()=>{await started.stop();await closeServer(server);await new Promise<void>(resolve=>web.close(()=>resolve()));});
  assert.equal(starts,0);
  assert.equal(checks,1);
});

test("task mode restart api, web, all and recover ends and starts only the fixed task",async t=>{
  await setupPorts();
  const fixture=fakeTask();
  const started=await services(".",testApi,testWeb,()=>{},{task:fixture.runner,initialWaitMs:0,startWaitMs:500,taskPollMs:20,portWaitMs:500});
  t.after(async()=>{await started.stop();await fixture.close();});
  for(const part of ["api","web","all","recover"]){
    assert.match(await started.restart(part),/^OK Restarted coditz all\. Ready\.$/);
  }
  assert.deepEqual(fixture.counts(),{starts:5,stops:4});
  assert.equal(fixture.checks(),5,"task mode is checked again before every restart");
});

test("closing the window leaves task mode alive and the monitor reports a stopped task",async t=>{
  await setupPorts();
  const fixture=fakeTask();
  const notices:string[]=[];
  const started=await services(".",testApi,testWeb,message=>notices.push(message),{task:fixture.runner,initialWaitMs:0,startWaitMs:500,taskPollMs:20});
  await started.stop();
  assert.deepEqual(fixture.counts(),{starts:1,stops:0});
  assert.equal((await fetch(`http://127.0.0.1:${testApi}/health`)).ok,true);
  await fixture.close();
  const monitoring=fakeTask();
  const tracked=await services(".",testApi,testWeb,message=>notices.push(message),{task:monitoring.runner,initialWaitMs:0,startWaitMs:500,taskPollMs:20});
  await monitoring.runner.stop();
  for(let i=0;i<20&&!notices.includes("stopped");i++)await delay(10);
  assert.ok(notices.includes("stopped"));
  await tracked.stop();
  await monitoring.close();
  t.after(async()=>{await tracked.stop();await monitoring.close();});
});

test("a classic-to-task restart switches monitoring to task health",async t=>{
  await setupPorts();
  const home=mkdtempSync(join(tmpdir(),"dootz-transition-test-"));
  mkdirSync(join(home,"api/src"),{recursive:true});
  mkdirSync(join(home,"node_modules/tsx"),{recursive:true});
  writeFileSync(join(home,"node_modules/tsx/index.js"),"");
  writeFileSync(join(home,"package.json"),'{"type":"commonjs"}');
  writeFileSync(join(home,"api/src/server.ts"),`for(const port of [${testApi},${testWeb}])require('node:http').createServer((_,res)=>res.end(JSON.stringify({ok:true}))).listen(port,'127.0.0.1')`);
  const previous=process.env.CODITZ_PUBLIC_ORIGIN;
  process.env.CODITZ_PUBLIC_ORIGIN="https://coditz.example";
  let checks=0,taskServer:Server|undefined;
  const notices:string[]=[];
  const task:TaskRunner={
    enabled:async()=>++checks>1,
    start:async()=>{taskServer=await apiServer(testApi);},
    stop:async()=>{await closeServer(taskServer);taskServer=undefined;},
  };
  const started=await services(home,testApi,testWeb,message=>notices.push(message),{task,startWaitMs:500,taskPollMs:20,portWaitMs:500});
  t.after(async()=>{await started.stop();await task.stop();rmSync(home,{recursive:true,force:true});if(previous===undefined)delete process.env.CODITZ_PUBLIC_ORIGIN;else process.env.CODITZ_PUBLIC_ORIGIN=previous;});
  assert.equal((await fetch(`http://127.0.0.1:${testApi}/health`)).ok,true);
  assert.match(await started.restart("all"),/^OK Restarted coditz all\. Ready\.$/);
  assert.equal(checks,2);
  await task.stop();
  for(let i=0;i<20&&!notices.includes("stopped");i++)await delay(10);
  assert.ok(notices.includes("stopped"),"task stop is reported after switching from classic mode");
});

for(const missing of ["task missing","current.txt missing"])test(`classic child mode is used when ${missing}`,async t=>{
  await setupPorts();
  const home=mkdtempSync(join(tmpdir(),"dootz-task-test-"));
  mkdirSync(join(home,"api/src"),{recursive:true});
  mkdirSync(join(home,"node_modules/tsx"),{recursive:true});
  writeFileSync(join(home,"node_modules/tsx/index.js"),"");
  writeFileSync(join(home,"package.json"),'{"type":"commonjs"}');
  writeFileSync(join(home,"api/src/server.ts"),`for(const port of [${testApi},${testWeb}])require('node:http').createServer((_,res)=>res.end(JSON.stringify({ok:true}))).listen(port,'127.0.0.1')`);
  const task:TaskRunner={enabled:async()=>false,start:async()=>{assert.fail("disabled task must not start");},stop:async()=>{assert.fail("disabled task must not stop");}};
  const previous=process.env.CODITZ_PUBLIC_ORIGIN;
  process.env.CODITZ_PUBLIC_ORIGIN="https://coditz.example";
  let started:Awaited<ReturnType<typeof services>>|undefined;
  t.after(async()=>{await started?.stop();rmSync(home,{recursive:true,force:true});if(previous===undefined)delete process.env.CODITZ_PUBLIC_ORIGIN;else process.env.CODITZ_PUBLIC_ORIGIN=previous;});
  started=await services(home,testApi,testWeb,()=>{},{task});
  assert.equal((await fetch(`http://127.0.0.1:${testApi}/health`)).ok,true);
  assert.equal((await fetch(`http://127.0.0.1:${testWeb}/`)).ok,true);
});
