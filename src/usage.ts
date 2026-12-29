import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, fstatSync, readdirSync, readFileSync, mkdirSync, renameSync, writeFileSync, unlinkSync, existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join, basename } from "node:path";

const fresh = (ms:number) => Number.isFinite(ms) && ms <= Date.now()+5000 && Date.now()-ms <= 300000;

// Read only a bounded local tail. Never persist or transmit session content.
export function counter(file: string): number | undefined {
  const fd = openSync(file,"r");
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, 1024*1024));
    const n = readSync(fd,buf,0,buf.length,size-buf.length);
    for (const line of buf.toString("utf8",0,n).split("\n").reverse()) {
      if (!/^\s*\{(?:"timestamp":"[^"]+",)?"type":"event_msg","payload":\{"type":"token_count"/.test(line)) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if(row?.type !== "event_msg" || row.payload?.type !== "token_count") continue;
      if(row.timestamp !== undefined && !fresh(Date.parse(row.timestamp))) return;
      const value = row.payload.info?.total_token_usage?.total_tokens;
      return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    }
  } finally { closeSync(fd); }
}

export function meter(home:string, server:string, worker:string, task:string, env=process.env) {
  const id=env.CODEX_THREAD_ID;
  if(!id || !/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return;
  const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
  const path=join(home,"usage",hash(id)+".json");
  const scope=hash(JSON.stringify([server,worker,task]));
  function sample(){
    const root=env.CODEX_HOME || join(homedir(),".codex");
    const index=join(root,"state_5.sqlite");
    // Resumed threads may have a different rollout date and a suffixed file name.
    // Query only the current thread's metadata. Never fall back to an older file on index failure.
    if(existsSync(index)){
      const db=new DatabaseSync(index,{readOnly:true});
      try {
        const row=db.prepare("SELECT rollout_path, updated_at, tokens_used FROM threads WHERE id=?").get(id!);
        if(!row || typeof row.rollout_path!=="string" || !fresh(Number(row.updated_at)*1000)) return;
        const file=basename(row.rollout_path);
        if(!file.startsWith("rollout-") || !(file.endsWith("-"+id+".jsonl") || file.includes("-"+id+"_"))) return;
        const value=row.tokens_used;
        if(typeof value!=="number" || !Number.isSafeInteger(value) || value<0) return;
        return {value,source:hash("index:"+row.rollout_path)};
      } finally { db.close(); }
    }
    const start=parseInt(id!.replaceAll("-","").slice(0,12),16);
    for(const offset of [0,-1,1]){
      const day=new Date(start+offset*86400000).toISOString().slice(0,10);
      const dir=join(env.CODEX_HOME || join(homedir(),".codex"),"sessions",...day.split("-"));
      try {
        const file=readdirSync(dir,{withFileTypes:true}).find(f=>f.isFile() && f.name.startsWith("rollout-") && f.name.endsWith("-"+id+".jsonl"));
        if(file){
          const full=join(dir,file.name);
          if(!fresh(statSync(full).mtimeMs)) return;
          const value=counter(full);
          if(value!==undefined)return {value,source:hash("event:"+full)};
        }
      } catch { /* missing day */ }
    }
  }
  return {
    start(resume=false){
      try {
        if(resume) {
          try {
            const saved=JSON.parse(readFileSync(path,"utf8"));
            if(saved.scope===scope && saved.source && Number.isSafeInteger(saved.base)) return;
          } catch { /* first acknowledgement */ }
        }
        mkdirSync(join(home,"usage"),{recursive:true});
        const temp=path+"."+process.pid;
        const start=sample();
        writeFileSync(temp,JSON.stringify({scope,base:start?.value,source:start?.source}),{mode:0o600});
        renameSync(temp,path);
      } catch { try { unlinkSync(path); } catch {} }
    },
    reading(){
      try {
        const saved=JSON.parse(readFileSync(path,"utf8"));
        const current=sample();
        if(!current || current.source!==saved.source) return;
        const end=current.value;
        if(saved.scope!==scope || !Number.isSafeInteger(saved.base) || saved.base<0 || end===undefined || end<=saved.base || end-saved.base>1e9) return;
        return {run:hash(scope+":"+id+":"+saved.base),tokens:end-saved.base};
      } catch { return; }
    },
    finish(){
      try { if(JSON.parse(readFileSync(path,"utf8")).scope===scope) unlinkSync(path); } catch {}
    }
  };
}
