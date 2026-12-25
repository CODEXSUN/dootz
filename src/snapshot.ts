import { recent } from "./desktop-history.ts";
import { getLeadKey, getWorkerKey, getRelayKey, isPaused, loadConfig } from "./config.ts";
import { chatOwner, codexAppOpen } from "./codex.ts";
import { relayOwner } from "./relay-lock.ts";
import { loadWakes } from "./wake.ts";

type Row = Record<string,unknown>;
const rows = (v: unknown): Row[] => Array.isArray(v) ? v.filter(x=>x && typeof x==="object") : [];
const date = (v:unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
import { canWake, wakeLabels as results } from "./desktop-worker.ts";

export async function snapshot() {
  const {url} = loadConfig();
  const relayKey = getRelayKey();
  const key = getLeadKey() ?? relayKey;
  const clean = (v:unknown) => typeof v === "string" && ![key,relayKey].some(k=>k && v.includes(k)) ? v.slice(0,180) : "";
  async function read(path:string,auth=key) {
    try {
      const r = await fetch(url + path,{redirect:"error",signal:AbortSignal.timeout(1800),
        headers:auth && path!=="/health" ? {Authorization:"Bearer "+auth} : {}});
      return r.ok ? await r.json() as Row : null;
    } catch { return null; }
  }
  const web = process.env.CODITZ_WEB_URL ?? new URL(url).origin.replace(/:\d+$/,":5000");
  const boardRequest=read("/board");
  const liveRequest=boardRequest.then(board=>{
    const people=rows(board?.workers);
    const localKey=(w:Row)=>{
      try {return getWorkerKey(String(w.name));} catch {return undefined;}
    };
    const account=people.find(w=>w.role==="owner");
    const ownerKey=account && localKey(account);
    // A planner's Live queue belongs to the planner, even if stored as _lead.
    if (!ownerKey && (!key || key===relayKey || people.some(w=>w.role!=="owner" && localKey(w)===key))) return null;
    return read("/live",ownerKey??key);
  });
  const [health,board,live,history,webOk,owner,codexOpen] = await Promise.all([
    read("/health"),boardRequest,liveRequest,read("/wakes"),
    fetch(web,{redirect:"error",signal:AbortSignal.timeout(1800)}).then(r=>r.ok,()=>false),
    relayOwner().catch(()=>undefined),codexAppOpen()
  ]);
  const problems:string[] = [];
  if (!health?.ok) problems.push("Coditz is down. Start coditz.");
  else {
    if (!webOk) problems.push("The web page is down. Check coditz.");
    if (!board) problems.push("Cannot read people. Check dootz access.");
    if (typeof live?.needs_count!=="number") problems.push("Needs you is unavailable. Connect the owner account or open Live.");
    if (health.queue==="1" && !history) problems.push("Cannot read wakes. Check lead access.");
  }
  if (!relayKey) problems.push("Relay access is missing. Set up dootz.");
  if (owner===undefined) problems.push("Cannot check the relay. Check Windows access.");
  if (!codexOpen) problems.push("Codex is closed. Open Codex.");
  const needs=rows(live?.needs);
  const assigned=new Set(rows(board?.open).map(t=>t.worker));
  const cutoff=Date.now()-12*60*60*1000;
  const people = rows(board?.workers).filter(w=>w.role!=="relay").map(w=>{
    const t = w.thread as Row | null;
    const chatId = uuid.test(clean(w.chat_id)) ? clean(w.chat_id) : null;
    const role = clean(w.role);
    const needsYou=needs.some(item=>item.author===w.name || (!!t?.number && item.number===t.number));
    const inactive=!t && !assigned.has(w.name) && (!w.last_seen_at || Date.parse(String(w.last_seen_at))<=cutoff);
    const state = ["working","waiting","offline","listening","idle"].includes(String(w.state))
      ? String(w.state) : t?.status==="waiting" ? "waiting" : needsYou ? "needs you" : "idle";
    const lastWake = rows(history).find(item=>item.worker===w.name);
    const wakeStatus = String(lastWake?.status);
    const wakeDetail = Object.hasOwn(results,wakeStatus) ? results[wakeStatus] : null;
    return {name:clean(w.name),role,canWake:canWake(role),inactive,needsYou,wakeDetail,kind:["planner","junior_planner","supervisor","owner"].includes(role) ? "planner":"worker",
      task:t ? {number:clean(t.number),title:clean(t.title)} : null,state,since:date(t?.updated_at ?? w.last_seen_at),
      chatId,chat:codexOpen && chatId && chatOwner(chatId)==="held" ? "window":"closed"};
  });
  const local = recent();
  const source:Row[] = !history && local.length ? local.map(w=>({created_at:w.time,worker:w.name,status:w.result})) : rows(history);
  const wakes = source.slice(0,20).map(w=>{
    const result = clean(w.status);
    return {time:date(w.created_at),name:clean(w.worker),result:Object.hasOwn(results,result)?result:"unknown",detail:Object.hasOwn(results,result)?results[result]!:"Check coditz"};
  });
  if (!wakes.length && !history && health?.queue!=="1") {
    for (const [name,w] of [...loadWakes()].sort((a,b)=>b[1].at-a[1].at).slice(0,20))
      if (Number.isFinite(w.at)) wakes.push({name:clean(name),time:new Date(w.at).toISOString(),result:"attempted",detail:results.attempted!});
  }
  if (wakes[0]?.result==="failed") problems.push("A wake failed. Check the chat in Codex.");
  return {time:new Date().toISOString(),coditz:{ok:health?.ok===true,version:clean(health?.version),webOk},
    relay:{running:!!owner,pid:owner?.pid??null,since:owner?.since??null,paused:isPaused()},codexOpen,people,wakes,problems,needsYou:typeof live?.needs_count==="number"?live.needs_count:null};
}
