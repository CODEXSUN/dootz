import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,appendFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {meter} from "../src/usage.ts";
import {createServer} from "node:http";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {once} from "node:events";
import {DatabaseSync} from "node:sqlite";

test("current thread index supersedes old dated rollout and fails closed across source changes",t=>{
 const home=mkdtempSync(join(tmpdir(),"usage-index-"));
 const db=new DatabaseSync(join(home,"state_5.sqlite"));
 t.after(()=>{db.close();rmSync(home,{recursive:true,force:true});});
 const id="019affff-ffff-7000-9000-000000000000";
 const env={CODEX_THREAD_ID:id,CODEX_HOME:home};
 const dir=join(home,"sessions",...new Date(0x019affffffff).toISOString().slice(0,10).split("-"));
 mkdirSync(dir,{recursive:true});
 appendFileSync(join(dir,"rollout-"+id+".jsonl"),JSON.stringify({type:"event_msg",payload:{type:"token_count",info:{total_token_usage:{total_tokens:9}}}})+"\n");
 db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, updated_at INTEGER, tokens_used INTEGER)");
 const save=(tokens:number|null,age=0,file="rollout-"+id+"_update.jsonl")=>
   db.prepare("INSERT OR REPLACE INTO threads VALUES(?,?,?,?)").run(id,join(home,file),Math.floor(Date.now()/1000)-age,tokens);
 const task=meter(home,"server","demo","T1",env)!;
 task.start();save(100);assert.equal(task.reading(),undefined);
 save(100,3600);task.start();save(200);assert.equal(task.reading(),undefined);
 task.start();save(220);assert.equal(task.reading()?.tokens,20);
 const run=task.reading()?.run;
 task.start(true);save(230);assert.equal(task.reading()?.run,run);
 save(240,3600);assert.equal(task.reading(),undefined);
 save(null);assert.equal(task.reading(),undefined);
 save(10);assert.equal(task.reading(),undefined);
 save(300,0,"rollout-"+id+"_other.jsonl");assert.equal(task.reading(),undefined);
 save(310,0,"rollout-other.jsonl");assert.equal(task.reading(),undefined);
 save(320);task.finish();assert.equal(task.reading(),undefined);
});
import {fileURLToPath} from "node:url";

test("CLI sends usage only on a successful report attempt to a disposable API",async t=>{
 const home=mkdtempSync(join(tmpdir(),"meter-cli-"));
 const id="019affff-ffff-7000-9000-000000000000";
 const dir=join(home,"sessions",...new Date(0x019affffffff).toISOString().slice(0,10).split("-"));
 mkdirSync(dir,{recursive:true});
 mkdirSync(join(home,"keys"));
 appendFileSync(join(home,"keys","demo.key"),"fixture-only");
 const record=(n:number)=>appendFileSync(join(dir,"rollout-"+id+".jsonl"),JSON.stringify({type:"event_msg",payload:{type:"token_count",info:{total_token_usage:{total_tokens:n}}}})+"\n");
 const messages: Array<{kind:string;usage?:{run:string;tokens:number}}>=[];
 const server=createServer(async(req,res)=>{
   let body="";
   for await(const chunk of req)body+=chunk;
   if(req.url?.endsWith("/messages")) messages.push(JSON.parse(body));
   res.setHeader("content-type","application/json");
   res.end(JSON.stringify({status:"working",messages:[]}));
 });
 server.listen(0,"127.0.0.1");
 await once(server,"listening");
 t.after(()=>{server.close();rmSync(home,{recursive:true,force:true});});
 const address=server.address();
 assert.ok(address && typeof address==="object");
 const env={...process.env,CODEX_HOME:home,DOOTZ_HOME:home,CODEX_THREAD_ID:id,CODITZ_URL:"http://127.0.0.1:"+address.port};
 const cli=(action:string,...args:string[])=>promisify(execFile)(process.execPath,[fileURLToPath(new URL("../src/cli.ts",import.meta.url)),"demo",action,"T17",...args],{cwd:home,env});
 record(500);
 await cli("claim");
 record(600);
 await cli("ack","starting");
 record(800);
 await cli("report","Changes: sample\nCommit: none\nChecks: manual\nAssumptions: none\nOpen: none","--no-code");
 assert.equal(messages[0]?.usage,undefined);
 assert.equal(messages[1]?.usage?.tokens,300);
});

test("only the claim-to-report delta leaves the active session, retries keep one ID", t=>{
 const home=mkdtempSync(join(tmpdir(),"usage-"));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const id="019affff-ffff-7000-9000-000000000000";
 const env={CODEX_THREAD_ID:id,CODEX_HOME:home};
 const dir=join(home,"sessions",...new Date(0x019affffffff).toISOString().slice(0,10).split("-"));
 mkdirSync(dir,{recursive:true});
 const file=join(dir,"rollout-"+id+".jsonl");
 function record(total_tokens:number){
  appendFileSync(file,JSON.stringify({type:"event_msg",payload:{type:"token_count",info:{total_token_usage:{total_tokens}}}})+"\n");
 }
 const task=meter(home,"local","test","T1",env)!;
 assert.equal(meter(home,"local","test","T1",{}),undefined);
 task.start(); record(1200); assert.equal(task.reading(),undefined);
 task.start(); assert.equal(task.reading(),undefined);
 record(1234); appendFileSync(file,'{"type":"message","text":"private"}\n{bad\n');
 const usage=task.reading()!;
 assert.deepEqual(Object.keys(usage),["run","tokens"]);
 assert.equal(usage.tokens,34);
 assert.match(usage.run,/^[0-9a-f]{64}$/);
 record(1250); assert.equal(task.reading()?.run,usage.run);
 assert.equal(meter(home,"local","test","T2",env)?.reading(),undefined);
 record(50); assert.equal(task.reading(),undefined);
 task.finish(); record(1900); assert.equal(task.reading(),undefined);
});
