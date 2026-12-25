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
  const server = createServer((req,res)=>{
    const data:Record<string,unknown> = {
      "/health":{ok:true,version:"1.2.3",queue:"1"},
      "/board":{workers:[{name:"alex",role:"planner",chat_id:"invalid",thread:{number:"T1",title:"Task",body:"private-text"}}]},
      "/me/summary":{items:[{thread:"T1",text:"private-text"}]},
      "/wakes":Array(25).fill({worker:"alex",status:"busy",detail:"private-text"}),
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
  await t.test("safe fields, closed Codex, 20 wakes",async()=>{
    const s = await snapshot();
    assert.equal(s.coditz.webOk,true);
    assert.equal(s.codexOpen,false);
    assert.equal(s.people[0].state,"needs you");
    assert.equal(s.people[0].chatId,null);
    assert.equal(s.wakes.length,20);
    assert.doesNotMatch(JSON.stringify(s),/private-text|hidden-key/);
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
    } finally {child.kill();await exit;}
    assert.equal((await snapshot()).relay.running,false);
  });
  await t.test("dead lock and unavailable API still give valid JSON",async()=>{
    server.close();server.closeAllConnections();
    const s = await snapshot();
    assert.equal(s.coditz.ok,false);
    assert.equal(s.relay.running,false);
    assert.ok(s.problems.length);
  });
});
