import { services } from "../src/desktop-services.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("desktop CLI with isolated homes and fake coditz", async t=>{
  const home = mkdtempSync(join(tmpdir(),"dootz-test-"));
  mkdirSync(join(home,"keys"));
  writeFileSync(join(home,"keys","_relay.key"),"hidden-key");
  const writes:string[]=[];
  const id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  writeFileSync(join(home,"keys","_lead.key"),"fake-lead");
  let countStatus=200;
  let count:unknown=3;
  let wrongAccount=false;
  let forbiddenReads=0;
  const server = createServer((req,res)=>{
    if(req.url==="/live"||req.url==="/me/summary")forbiddenReads++;
    if(req.url==="/live/owner-count"){
      if(req.headers.authorization!=="Bearer fake-lead" || req.method!=="GET")wrongAccount=true;
      res.writeHead(countStatus);
      res.end(JSON.stringify({count,stuck:0}));
      return;
    }
    if(req.method==="POST")writes.push(req.url!);
    const data:Record<string,unknown> = {
      "/health":{ok:true,version:"1.2.3",queue:"1"},
      "/board":{open:[{worker:"sky"}],workers:[{name:"alex",role:"planner",chat_id:"invalid",thread:{number:"T1",title:"Task",body:"private-text"}},{name:"fern",role:"worker",last_seen_at:new Date(Date.now()-13*3600000),state:"offline",chat_id:id},{name:"sky",role:"worker",state:"waiting",chat_id:id},{name:"lead",role:"planner",last_seen_at:new Date(Date.now()-11*3600000),chat_id:id},{name:"junior",role:"junior_planner",state:"offline",last_seen_at:new Date(Date.now()-9*3600000),chat_id:id},{name:"owner",role:"owner",chat_id:id}]},
      "/wakes":[{worker:"fern",status:"seen"},{worker:"sky",status:"open"},...Array(25).fill({worker:"alex",status:"busy",detail:"private-text"})],
      "/workers/lead/wake":{id:31,status:"open"},
      "/workers/junior/wake":{id:32,status:"open"},
      "/wakes?worker=lead":[{worker:"lead",id:31,status:"sent"}],
      "/wakes?worker=junior":[{worker:"junior",id:32,status:"seen"}],
      "/workers/fern/wake":{id:23,status:"open"},
      "/wakes?worker=fern":[{worker:"fern",id:23,status:"sent",detail:"private-text"}],
      "/wakes/next?wait=25":{wakes:[]}
    };
    res.end(JSON.stringify(data[req.url!]??{}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = "http://127.0.0.1:"+(server.address() as {port:number}).port;
  const env = {...process.env,DOOTZ_HOME:home,CODEX_HOME:home,CODITZ_URL:url,CODITZ_WEB_URL:url};
  const run = (...args:string[])=>promisify(execFile)(process.execPath,["src/cli.ts",...args],{env,timeout:6000});
  const snapshot = async()=>JSON.parse((await run("snapshot","--json")).stdout);
  t.after(()=>{server.close();server.closeAllConnections();rmSync(home,{recursive:true,force:true});});
  await t.test("restart leaves an outside service alone",async()=>{
    for(const part of ["api","web","all"]){
      await assert.rejects(run("coditz","restart",part),/did not start coditz/);
      assert.equal((await fetch(url+"/health")).ok,true);
    }
    await assert.rejects(run("coditz","restart","other"),/Use dootz coditz restart/);
    assert.ok(server.listening);
  });
  await t.test("a busy port blocks both services", async()=>{
    const port=(server.address() as {port:number}).port;
    await assert.rejects(services(home,port,0),{code:"EADDRINUSE"});
    assert.equal((await snapshot()).coditz.ok,true);
  });
  await t.test("only the fake API and web started here are stopped",async()=>{
    const ports=await Promise.all([0,1].map(async()=>{
      const socket=createServer();
      socket.listen(0,"127.0.0.1");
      await once(socket,"listening");
      return socket;
    }));
    const [api,web]=ports.map(s=>(s.address() as {port:number}).port) as [number,number];
    for(const socket of ports) { socket.close(); await once(socket,"close"); }
    for(const path of ["api/src","node_modules/tsx","node_modules/vite/bin"])mkdirSync(join(home,path),{recursive:true});
    writeFileSync(join(home,"package.json"),'{"type":"commonjs"}');
    writeFileSync(join(home,"node_modules/tsx/index.js"),"");
    const serve=(port:number)=>"require('node:http').createServer((_,res)=>res.end(JSON.stringify({ok:true}))).listen("+port+",'127.0.0.1')";
    writeFileSync(join(home,"api/src/server.ts"),serve(api));
    writeFileSync(join(home,"node_modules/vite/bin/vite.js"),serve(web));
    const started=await services(home,api,web);
    try{
      assert.ok((await fetch("http://127.0.0.1:"+web)).ok);
      assert.ok((await fetch("http://127.0.0.1:"+api+"/health")).ok);
    }finally{await started.stop();}
    assert.equal((await snapshot()).coditz.ok,true);
  });
  await t.test("production mode starts and restarts both ports through one child",async()=>{
    const ports=await Promise.all([0,1].map(async()=>{
      const socket=createServer();
      socket.listen(0,"127.0.0.1");
      await once(socket,"listening");
      return socket;
    }));
    const [api,web]=ports.map(s=>(s.address() as {port:number}).port) as [number,number];
    for(const socket of ports) { socket.close(); await once(socket,"close"); }
    writeFileSync(join(home,"api/src/server.ts"),`
      for(const port of [${api},${web}]) {
        require("node:http").createServer((_,res)=>res.end(JSON.stringify({ok:true,pid:process.pid}))).listen(port,"127.0.0.1");
      }
    `);
    writeFileSync(join(home,"node_modules/vite/bin/vite.js"),"throw new Error('Vite must not launch');");
    const read=async(port:number)=>(await fetch("http://127.0.0.1:"+port+"/health")).json() as Promise<{pid:number}>;
    const previous=process.env.CODITZ_PUBLIC_ORIGIN;
    process.env.CODITZ_PUBLIC_ORIGIN="https://coditz.codexsun.com";
    let started:Awaited<ReturnType<typeof services>>|undefined;
    try{
      started=await services(home,api,web);
      const before=(await read(api)).pid;
      assert.equal((await read(web)).pid,before);
      assert.match(await started.restart("web"),/^OK /);
      const after=(await read(api)).pid;
      assert.notEqual(after,before);
      assert.equal((await read(web)).pid,after);
    }finally{
      if(previous===undefined)delete process.env.CODITZ_PUBLIC_ORIGIN;
      else process.env.CODITZ_PUBLIC_ORIGIN=previous;
      await started?.stop();
    }
  });
  await t.test("safe fields, closed Codex, 20 wakes",async()=>{
    const s = await snapshot();
    assert.equal(s.coditz.webOk,true);
    assert.equal(s.codexOpen,false);
    assert.equal(s.needsYou,3);
    assert.equal(s.people[0].state,"idle");
    assert.ok(s.people.every((p:Record<string,unknown>)=>!("needsYou" in p) && p.role!=="owner"));
    assert.deepEqual(s.problems,["Codex is closed. Open Codex."]);
    assert.equal(s.people[0].chatId,null);
    assert.equal(s.people[1].state,"offline");
    assert.equal(s.people[2].state,"waiting");
    assert.equal(s.wakes[0].detail,"Worker checked in");
    assert.equal(s.wakes[1].detail,"Waiting to send");
    assert.equal(s.wakes.length,20);
    assert.doesNotMatch(JSON.stringify(s),/private-text|hidden-key/);
  });
  await t.test("inactive after 12 hours except for active or assigned open work",async()=>{
    const s=await snapshot();
    assert.deepEqual(s.people.slice(0,5).map((p:{inactive:boolean})=>p.inactive),[false,true,false,false,true]);
  });
  await t.test("only the dedicated count is used, including a known zero",async()=>{
    count=0;
    assert.equal((await snapshot()).needsYou,0);
    count=3;
    assert.equal((await snapshot()).needsYou,3);
    assert.equal(wrongAccount,false);
    assert.equal(forbiddenReads,0);
  });
  await t.test("404 and errors do not invent a number or an alert",async()=>{
    for(countStatus of [404,403,500]){
      const s=await snapshot();
      assert.equal(s.needsYou,null);
      assert.deepEqual(s.problems,["Codex is closed. Open Codex."]);
      assert.deepEqual(s.notices,[]);
    }
    countStatus=200;
    for(count of [null,-1,1.5,"0",undefined])assert.equal((await snapshot()).needsYou,null);
    count=3;
    assert.equal(forbiddenReads,0);
  });
  await t.test("wake only a selected worker with an unchanged binding",async()=>{
    for(const name of ["alex","missing","../sky","owner"])await assert.rejects(run("desktop-wake",name,id));
    await assert.rejects(run("desktop-wake","fern",id.replace("a","b")));
    assert.deepEqual(writes,[]);
    const response=await run("desktop-wake","fern",id);
    assert.deepEqual(JSON.parse(response.stdout),{name:"fern",detail:"Sent to the Codex window"});
    assert.deepEqual(writes,["/workers/fern/wake"]);
  });
  await t.test("planners and junior planners can be selected individually",async()=>{
    const s=await snapshot();
    assert.deepEqual(s.people.slice(-2).map((p:{canWake:boolean})=>p.canWake),[true,true]);
    for (const [name,detail] of [["lead","Sent to the Codex window"],["junior","Worker checked in"]] as const){
      const before=writes.length;
      await assert.rejects(run("desktop-wake",name,id.replace("a","b")));
      const response=await run("desktop-wake",name,id);
      assert.deepEqual(JSON.parse(response.stdout),{name,detail});
      assert.deepEqual(writes.slice(before),["/workers/"+name+"/wake"]);
    }
  });
  await t.test("group wakes recheck offline state, work, identity and binding before sending",async()=>{
    const before=writes.length;
    for(const name of ["lead","sky"]){
      assert.equal(JSON.parse((await run("desktop-wake-offline",name,id)).stdout).skipped,true);
    }
    for(const name of ["owner","missing","alex"])await assert.rejects(run("desktop-wake-offline",name,id));
    await assert.rejects(run("desktop-wake-offline","fern",id.replace("a","b")));
    for(const name of ["fern","junior"]){
      assert.equal(JSON.parse((await run("desktop-wake-offline",name,id)).stdout).skipped,false);
    }
    assert.deepEqual(writes.slice(before),["/workers/fern/wake","/workers/junior/wake"]);
  });
  await t.test("stale lock with an unrelated live PID, second start, pause and exit",async()=>{
    writeFileSync(join(home,"relay.lock"),JSON.stringify({pid:process.pid}));
    await run("pause");
    const child = spawn(process.execPath,["src/cli.ts","relay"],{env});
    const exit = once(child,"exit");
    try {
      await once(child.stdout,"data",{signal:AbortSignal.timeout(6000)});
      const s = await snapshot();
      assert.equal(s.relay.pid,child.pid);
      assert.equal(s.relay.paused,true);
      await assert.rejects(run("relay"),new RegExp("already running .*"+child.pid));
      await assert.rejects(run("desktop-stop",String(child.pid),"wrong"),/Relay changed/);
      if (process.platform==="win32") await run("desktop-stop",String(child.pid),s.relay.since);
    } finally {child.kill();await exit;}
    assert.equal((await snapshot()).relay.running,false);
  });
  await t.test("busy results survive without the original text",async()=>{
    const script = "import {noteWake} from './src/desktop-history.ts'; for(let i=0;i<22;i++)noteWake('wake alex: busy (private-text)')";
    await promisify(execFile)(process.execPath,["--input-type=module","-e",script],{env});
    const s=await snapshot();
    assert.equal(s.wakes.length,20);
    assert.equal(s.wakes[0].result,"seen");
    assert.doesNotMatch(JSON.stringify(s),/private-text/);
  });
  await t.test("dead lock and unavailable API still give valid JSON",async()=>{
    server.close();server.closeAllConnections();
    const s = await snapshot();
    assert.equal(s.coditz.ok,false);
    assert.equal(s.needsYou,null);
    assert.ok(s.problems.includes("Coditz is down. Start coditz."));
    assert.equal(s.wakes[0].result,"busy");
    assert.equal(s.relay.running,false);
    assert.ok(s.problems.length);
  });
});
