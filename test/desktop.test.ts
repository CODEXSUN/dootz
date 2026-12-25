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
  const server = createServer((req,res)=>{
    if(req.method==="POST")writes.push(req.url!);
    const data:Record<string,unknown> = {
      "/health":{ok:true,version:"1.2.3",queue:"1"},
      "/board":{open:[{worker:"sky"}],workers:[{name:"alex",role:"planner",chat_id:"invalid",thread:{number:"T1",title:"Task",body:"private-text"}},{name:"fern",role:"worker",last_seen_at:new Date(Date.now()-13*3600000),state:"offline",chat_id:id},{name:"sky",role:"worker",state:"waiting",chat_id:id},{name:"lead",role:"planner",last_seen_at:new Date(Date.now()-11*3600000),chat_id:id},{name:"junior",role:"junior_planner",chat_id:id},{name:"owner",role:"owner",chat_id:id}]},
      "/live":req.headers.authorization==="Bearer owner-live"?{needs_count:0,needs:[]}:{needs_count:6,needs:[{number:"T1",author:"alex",text:"private-text"},{number:"S13",author:"fern"}]},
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
  await t.test("safe fields, closed Codex, 20 wakes",async()=>{
    const s = await snapshot();
    assert.equal(s.coditz.webOk,true);
    assert.equal(s.codexOpen,false);
    assert.equal(s.needsYou,6);
    assert.equal(s.people[0].state,"needs you");
    assert.equal(s.people[1].needsYou,true);
    assert.equal(s.people[2].needsYou,false);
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
    assert.deepEqual(s.people.slice(0,4).map((p:{inactive:boolean})=>p.inactive),[false,true,false,false]);
  });
  await t.test("do not show planner needs as owner needs",async()=>{
    writeFileSync(join(home,"keys","lead.key"),"fake-lead");
    assert.equal((await snapshot()).needsYou,null);
    writeFileSync(join(home,"keys","owner.key"),"owner-live");
    const owner=await snapshot();
    assert.equal(owner.needsYou,0);
    assert.ok(owner.people.every((p:{needsYou:boolean})=>!p.needsYou));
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
    assert.deepEqual(s.people.slice(-3).map((p:{canWake:boolean})=>p.canWake),[true,true,false]);
    for (const [name,detail] of [["lead","Sent to the Codex window"],["junior","Worker checked in"]] as const){
      const before=writes.length;
      await assert.rejects(run("desktop-wake",name,id.replace("a","b")));
      const response=await run("desktop-wake",name,id);
      assert.deepEqual(JSON.parse(response.stdout),{name,detail});
      assert.deepEqual(writes.slice(before),["/workers/"+name+"/wake"]);
    }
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
    assert.equal(s.wakes[0].result,"busy");
    assert.equal(s.relay.running,false);
    assert.ok(s.problems.length);
  });
});
