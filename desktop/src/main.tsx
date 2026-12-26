import {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import "@codexsun/ui/web/styles.css";
import "./style.css";

type Person={inactive?:boolean;canWake:boolean;wakeDetail?:string;name:string;kind:string;role:string;state:string;task?:{number:string;title:string};chatId:string|null;chat:string;since:string|null};
type Wake={name:string;time:string;result:string;detail:string};
type Snapshot={desktop?:{visible:boolean;pid:number|null;services:boolean;ended:boolean;serviceError:boolean;log:string[]};time:string;relay:{running:boolean;paused:boolean;pid:number|null;since:string|null};coditz:{ok:boolean;webOk:boolean;version:string};codexOpen:boolean;people:Person[];wakes:Wake[];problems:string[];notices?:string[];needsYou:number|null};
declare global {interface Window {__TAURI__:{core:{invoke:<T>(name:string,args?:Record<string,unknown>)=>Promise<T>}}}}
const invoke=window.__TAURI__.core.invoke;
const clock=(time:string)=>time?new Date(time).toLocaleTimeString("en-GB"):"—";
function age(time:string|null){
  if(!time)return "—";
  const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(time))/60000));
  return minutes<1?"now":minutes<60?minutes+"m":Math.floor(minutes/60)+"h "+minutes%60+"m";
}
function grouped(wakes:Wake[]){
  const list:(Wake & {count:number})[]=[];
  for(const w of wakes){
    const last=list.at(-1);
    if(w.result==="busy" && last?.result==="busy" && last.name===w.name)last.count++;
    else list.push({...w,count:1});
  }
  return list;
}
function Bell(){
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 10a7 7 0 0 1 14 0c0 5 2 6 2 7H3c0-1 2-2 2-7M10 20a2.5 2.5 0 0 0 4 0M2 8l1-3m19 3-1-3"/>
      </svg>;
}

function WakeButton({person:p,disabled}:{person:Person;disabled:boolean}){
  const [confirm,ask]=useState(false);
  const [sending,setSending]=useState(false);
  const [message,show]=useState("");
  useEffect(()=>{
    if(!message&&!confirm)return;
    const timer=window.setTimeout(()=>{ask(false);show("")},8000);
    return ()=>clearTimeout(timer);
  },[message,confirm]);
  async function send(){
    if(!confirm||sending||disabled||!p.chatId)return;
    ask(false);setSending(true);
    try{
      const result=await invoke<{name:string;detail:string}>("wake_worker",{name:p.name,chatId:p.chatId});
      show(result.name===p.name?result.detail:"Check coditz.");
    }catch{show("Wake not confirmed. Check coditz.")}
    finally{setSending(false)}
  }
  const label="Wake "+p.name;
  return <>
    <button className="bell" aria-label={label} title={!p.chatId?"No chat linked":label}
      disabled={disabled||!p.chatId||sending||!!message} aria-expanded={confirm}
      onClick={()=>ask(!confirm)}>
      <Bell/>
    </button>
    {confirm&&<div className="wake-action">Wake {p.name} only?
      <button onClick={()=>ask(false)}>Cancel</button>
      <button disabled={disabled} onClick={send}>Send wake</button></div>}
    {(sending||message)&&<div role="status" className="wake-action">{sending?"Requesting wake…":message}</div>}
  </>;
}
function App(){
  const [s,set]=useState<Snapshot>();
  const [expanded,expand]=useState(()=>localStorage.getItem("inactive-open")==="yes");
  const [pending,busy]=useState("");
  const [error,fail]=useState("");
  const [stale,setStale]=useState(false);
  async function refresh(){
    try{const next=await invoke<Snapshot>("snapshot");set(next);setStale(false);return next.desktop?.visible}
    catch{setStale(true)}
  }
  useEffect(()=>{
    let timer:number,alive=true;
    async function poll(){
      clearTimeout(timer);
      const visible=await refresh();
      if(alive)timer=window.setTimeout(poll,document.hidden||visible===false?30000:5000);
    }
    void poll(); document.addEventListener("visibilitychange",poll);
    return ()=>{alive=false;clearTimeout(timer);document.removeEventListener("visibilitychange",poll)};
  },[]);
  const open=(target:string)=>invoke("open_link",{target}).catch(()=>fail("Could not open the app. Check it is installed."));
  const local=s?.desktop;
  async function action(name:string){
    if(pending)return;
    busy(name);fail("");
    try{
      await invoke("control",{action:name,pid:s?.relay.pid??null,since:s?.relay.since??null});
      await refresh();
    }catch(e){fail(String(e))}
    finally{busy("")}
  }
  const inactive=s?.people.filter(p=>p.inactive&&p.role!=="owner")??[];
  const offline=inactive.filter(p=>p.canWake && p.chatId && p.state==="offline" && !p.task);
  const [batch,setBatch]=useState("");
  const [cooldown,setCooldown]=useState(false);
  useEffect(()=>{
    if(!cooldown)return;
    const timer=window.setTimeout(()=>{setCooldown(false);setBatch("")},10000);
    return ()=>clearTimeout(timer);
  },[cooldown]);
  async function wakeAll(){
    if(pending||cooldown||!offline.length||stale||!s?.coditz.ok)return;
    const targets=[...new Map(offline.map(p=>[p.name,p])).values()];
    busy("wake_all");
    let accepted=0, skipped=0;
    const failed:string[]=[];
    try{
      for(const [i,p] of targets.entries()){
        setBatch("Requesting wakes "+(i+1)+" of "+targets.length+"…");
        try{
          const result=await invoke<{name:string;skipped:boolean}>("wake_worker",{name:p.name,chatId:p.chatId,offlineOnly:true});
          if(result.name!==p.name)failed.push(p.name);
          else if(result.skipped)skipped++;
          else accepted++;
        }catch{failed.push(p.name)}
      }
      setBatch([accepted+" requested",skipped?skipped+" skipped":"",failed.length?"Not confirmed: "+failed.join(", "):""].filter(Boolean).join(" · "));
      setCooldown(true);
      await refresh();
    }finally{busy("")}
  }
  const problems=[...(s?.problems??[]).filter(p=>!local?.serviceError||!p.startsWith("Coditz is down.")),...(local?.ended&&!s?.relay.running?["Relay ended. Check the log and press Start."]:[]),];
  const notices=[...(s?.notices??[]),...(stale?["No update. Check the dootz path and Node."]:[]),...(error?[error]:[])];
  const count=stale||!s?.coditz.ok?null:s.needsYou;
  const running=s?.relay.running,paused=running&&s?.relay.paused;
  const state=problems.length||local?.serviceError?"Problem":!s?"Checking":!running?"Stopped":paused?"Paused":"Running";
  function person(p:Person){
    return <div className="person-row" key={p.name+":"+p.chatId}><button className="person" disabled={!p.chatId} onClick={()=>p.chatId&&open(p.chatId)}
        title={[p.task?.title,p.chatId?"Open chat · "+p.chat:"No chat linked"].filter(Boolean).join(" · ")}>
        <i>{p.name.slice(0,2).toUpperCase()}</i><span className="who"><strong>{p.name}</strong>
        <span>{p.task?<><b>{p.task.number}</b> {p.task.title}</>:"No task"}</span></span>
        <span className="badge" data-state={p.state}>{p.state}</span><time>{age(p.since)}</time></button>
        {p.canWake&&<WakeButton person={p} disabled={stale||!s?.coditz.ok||!!pending}/>}
      </div>
  }
  function group(title:string,kind:string){
    const people=s?.people.filter(p=>!p.inactive&&p.role!=="owner"&&p.kind===kind)??[];
    return <section><h2>{title}<small>{people.length}</small></h2>
      {people.map(person)}
      {!people.length&&<p>{s?.coditz.ok?"No "+title.toLowerCase():"Waiting for coditz"}</p>}</section>
  }
  return <main>
    <header><div className="identity"><img className="logo" src="./dootz.svg" alt="Dootz" width="1085" height="315"/><h1 data-state={state}>{state}</h1></div>
    <nav>
      <button disabled={!s||!!pending||!!running||!!local?.pid||stale} onClick={()=>action("start")}>{pending==="start"||local?.pid&&!running?"Starting…":"Start"}</button>
      <button disabled={!running||!!pending||stale} onClick={()=>action(paused?"resume":"pause")}>{paused?"Resume":"Pause"}</button>
      <button disabled={!running||!!pending||stale} onClick={()=>action("stop")}>Stop</button>
    </nav></header>
    {(!!problems.length||local?.serviceError)&&<aside role="alert">
      {local?.serviceError&&<div className="restart">Coditz stopped.
        <button disabled={!!pending} onClick={()=>action("start_coditz")}>{pending==="start_coditz"?"Starting…":"Start again"}</button>
      </div>}
      {problems.map(p=><div key={p}>{p}</div>)}</aside>}
    {notices.length>0&&<div className="lines" role="status">{notices.join(" · ")}</div>}
    {local?.ended&&local.log.length>0&&<div className="lines">{local.log.slice(-3).join(" · ")}</div>}
    <div className="stats">
      <article><label>coditz</label><strong>{!s?"—":!s.coditz.ok?"Down":s.coditz.webOk?"Online":"Web down"}</strong><small>{s?.coditz.version}</small></article>
      <article><label>Relay</label><strong>{!s?"—":paused?"Paused":running?"Running":"Stopped"}</strong><small>{running&&(local?.pid===s?.relay.pid?age(s!.relay.since):"Started outside")}</small></article>
      <article><label>Codex</label><strong>{!s?"—":s.codexOpen?"Open":"Closed"}</strong></article>
      <button className="needs" onClick={()=>open("live")} title="Open coditz Live"><span>Needs you ↗</span><strong data-state={count?"needs you":""}>{count??"Open Live"}</strong></button>
    </div>
    <div className="groups">{group("Planners","planner")}{group("Workers","worker")}
    <section className="history"><h2>Last wakes</h2>
    <div className="feed" tabIndex={0} role="region" aria-label="Recent wake history">
    {grouped(s?.wakes??[]).map((w,i)=><div className="wake" key={i}><time>{clock(w.time)}</time><strong>{w.name}</strong>
    <span data-state={w.result}>{w.detail} {w.count>1&&<b>×{w.count}</b>}</span></div>)}
    {!s?.wakes.length&&<p>No recent wakes</p>}</div></section></div>
    {(!!inactive.length||!!batch)&&<section className="inactive-group">
      <button className="bell wake-all" onClick={wakeAll} disabled={!offline.length||!!pending||cooldown||stale||!s?.coditz.ok}
        title={offline.length?"Request a wake for "+offline.length+" offline people":"No offline chats available"}>
        <Bell/>{pending==="wake_all"?"Waking…":"Wake all"}
      </button>
      <details className="inactive" open={expanded} onToggle={e=>{
      const open=e.currentTarget.open;
      expand(open);localStorage.setItem("inactive-open",open?"yes":"no");
    }}>
      <summary>Not active ({inactive.length})</summary>
      <div>{inactive.map(person)}</div>
      </details>
      {batch&&<div className="batch-result" role="status">{batch}</div>}
    </section>}
    {local?.log.length?<details><summary>Relay log</summary>{local.log.map((line,i)=><div key={i}>{line}</div>)}</details>:null}
    <footer><button disabled={!!pending||(!local?.services&&!!(s?.coditz.ok||s?.coditz.webOk))} onClick={()=>action(local?.services?"stop_coditz":"start_coditz")}>
      {pending==="start_coditz"?"Starting coditz…":local?.services?"Stop coditz":"Start coditz"}</button>
    <button onClick={()=>open("codex")}>Open Codex ↗</button><button onClick={()=>open("live")}>Open coditz Live ↗</button>
    <time>{s&&"Updated "+clock(s.time)}</time></footer>
  </main>
}
createRoot(document.getElementById("root")!).render(<App/>);
