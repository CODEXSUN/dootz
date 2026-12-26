import { getLeadKey, loadConfig, validateKeyName } from "./config.ts";
import { call, type Json } from "./coditz.ts";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const wakeLabels:Record<string,string> = {
  open:"Waiting to send", sent:"Sent to the Codex window", seen:"Worker checked in",
  busy:"Chat is busy, waiting", pending:"Waiting to send", failed:"Could not send",
  stopped:"Stopped", server_down:"Open Codex", attempted:"Wake requested"
};

export function canWake(role:unknown) {
  return role==="worker" || role==="planner" || role==="junior_planner";
}

// The board is the only source of role and current binding. Never send to a changed row.
export async function wakeWorker(name:string,chatId:string,offlineOnly=false) {
  validateKeyName(name);
  const key=getLeadKey();
  if (!key || !uuid.test(chatId)) throw new Error("Check lead access and worker chat.");
  const {url}=loadConfig();
  const board=await call<{workers:Json[];open?:Json[]}>(url,key,"GET","/board",undefined,3000);
  const worker=board.workers.find(w=>w.name===name);
  if (!worker || !canWake(worker.role) || worker.chat_id!==chatId) throw new Error("Person or chat changed.");
  if (offlineOnly && (worker.state!=="offline" || worker.thread || !Array.isArray(board.open) ||
      board.open.some(task=>task.worker===name))) {
    return {name,skipped:true,detail:"No longer offline or has work"};
  }
  const target=encodeURIComponent(name);
  const wake=await call<Json|null>(url,key,"POST","/workers/"+target+"/wake",{},6000);
  if (!wake?.id) throw new Error("Wake not confirmed.");
  if (offlineOnly) return {name,skipped:false,detail:"Wake requested"};
  // Never retry a write. A slow read does not undo an accepted request.
  const list=await call<Json[]>(url,key,"GET","/wakes?worker="+target,undefined,2000).catch(()=>[]);
  const current=list.find(w=>w.worker===name && w.id===wake.id);
  const result=String(current?.status??wake.status);
  return {name,detail:Object.hasOwn(wakeLabels,result)?wakeLabels[result]:"Wake requested"};
}
