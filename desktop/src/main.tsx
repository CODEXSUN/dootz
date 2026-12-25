import {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import "@codexsun/ui/web/styles.css";
import "./style.css";

type Person={name:string;kind:string;role:string;state:string;task?:{number:string;title:string};chatId:string|null;chat:string;since:string|null};
type Wake={name:string;time:string;result:string;detail:string};
type Snapshot={desktop?:{visible:boolean;pid:number|null;services:boolean;ended:boolean;serviceError:boolean;log:string[]};time:string;relay:{running:boolean;paused:boolean;pid:number|null;since:string|null};coditz:{ok:boolean;webOk:boolean;version:string};codexOpen:boolean;people:Person[];wakes:Wake[];problems:string[];needsYou:number};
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
function App(){
  const [s,set]=useState<Snapshot>();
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
  const problems=[...(s?.problems??[]),...(local?.ended&&!s?.relay.running?["Relay ended. Check the log and press Start."]:[]),...(local?.serviceError?["Coditz stopped. Check the database and start coditz."]:[]),...(stale?["No update. Check the dootz path and Node."]:[]),...(error?[error]:[])];
  const running=s?.relay.running,paused=running&&s?.relay.paused;
  const state=problems.length?"Problem":!s?"Checking":!running?"Stopped":paused?"Paused":"Running";
  function group(title:string,kind:string){
    const people=s?.people.filter(p=>p.kind===kind)??[];
    return <section><h2>{title}<small>{people.length}</small></h2>
      {people.map(p=><button className="person" key={p.name} disabled={!p.chatId} onClick={()=>p.chatId&&open(p.chatId)}
        title={p.chatId?"Open chat · "+p.chat:"No chat linked"}>
        <i>{p.name.slice(0,2).toUpperCase()}</i><span className="who"><strong>{p.name}</strong>
        <span>{p.task?<><b>{p.task.number}</b> {p.task.title}</>:"No task"}</span></span>
        <span className="badge" data-state={p.state}>{p.state}</span><time>{age(p.since)}</time></button>)}
      {!people.length&&<p>{s?.coditz.ok?"No "+title.toLowerCase():"Waiting for coditz"}</p>}</section>
  }
  return <main>
    <header><div className="logo">d</div><div><div className="brand">dootz</div><h1 data-state={state}>{state}</h1></div>
    <nav>
      <button disabled={!s||!!pending||!!running||!!local?.pid||stale} onClick={()=>action("start")}>{pending==="start"||local?.pid&&!running?"Starting…":"Start"}</button>
      <button disabled={!running||!!pending||stale} onClick={()=>action(paused?"resume":"pause")}>{paused?"Resume":"Pause"}</button>
      <button disabled={!running||!!pending||stale} onClick={()=>action("stop")}>Stop</button>
    </nav></header>
    {!!problems.length&&<aside role="alert">{problems.map(p=><div key={p}>{p}</div>)}</aside>}
    {local?.ended&&local.log.length>0&&<div className="lines">{local.log.slice(-3).join(" · ")}</div>}
    <div className="stats">
      <article><label>coditz</label><strong>{!s?"—":!s.coditz.ok?"Down":s.coditz.webOk?"Online":"Web down"}</strong><small>{s?.coditz.version}</small></article>
      <article><label>Relay</label><strong>{!s?"—":paused?"Paused":running?"Running":"Stopped"}</strong><small>{running&&(local?.pid===s?.relay.pid?age(s!.relay.since):"Started outside")}</small></article>
      <article><label>Codex</label><strong>{!s?"—":s.codexOpen?"Open":"Closed"}</strong></article>
      <article><label>Needs you</label><strong data-state={s?.needsYou?"needs you":""}>{s?.needsYou??"—"}</strong></article>
    </div>
    <div className="groups">{group("Planners","planner")}{group("Workers","worker")}</div>
    <section><h2>Last wakes</h2>
    {grouped(s?.wakes??[]).map((w,i)=><div className="wake" key={i}><time>{clock(w.time)}</time><strong>{w.name}</strong>
    <span data-state={w.result}>{w.detail} {w.count>1&&<b>×{w.count}</b>}</span></div>)}
    {!s?.wakes.length&&<p>No recent wakes</p>}</section>
    {local?.log.length?<details><summary>Relay log</summary>{local.log.map((line,i)=><div key={i}>{line}</div>)}</details>:null}
    <footer><button disabled={!!pending||(!local?.services&&!!(s?.coditz.ok||s?.coditz.webOk))} onClick={()=>action(local?.services?"stop_coditz":"start_coditz")}>
      {pending==="start_coditz"?"Starting coditz…":local?.services?"Stop coditz":"Start coditz"}</button>
    <button onClick={()=>open("codex")}>Open Codex ↗</button><button onClick={()=>open("live")}>Open coditz Live ↗</button>
    <time>{s&&"Updated "+clock(s.time)}</time></footer>
  </main>
}
createRoot(document.getElementById("root")!).render(<App/>);
