// Local release smoke test. Only uses a temporary profile and a fake loopback board.
const { chromium }=require(process.env.PLAYWRIGHT_PATH || "playwright");
const {spawn,execFileSync}=require("node:child_process");
const {join}=require("node:path");
const {tmpdir}=require("node:os");
const fs=require("node:fs");
const {once}=require("node:events");
const {setTimeout:delay}=require("node:timers/promises");
const assert=require("node:assert/strict");
const http=require("node:http");

async function main(){
  const home=fs.mkdtempSync(join(tmpdir(),"dootz-smoke-"));
  const exe=join(__dirname,"src-tauri/target/fixture/release/dootz-desktop.exe");
  fs.writeFileSync(join(home,"fixture-only"),"");
  fs.mkdirSync(join(home,"keys"));
  fs.mkdirSync(join(home,"desktop"));
  fs.writeFileSync(join(home,"keys/_relay.key"),"fake-only");
  const choice=join(home,"desktop/close-choice");
  fs.writeFileSync(choice,"tray");
  fs.writeFileSync(join(home,"keys/_lead.key"),"fake-lead");
  const writes=[], reads=[];
  const workers=["ada","ben","lead","junior","owner"].map((name,i)=>({name,last_seen_at:new Date().toISOString(),role:["worker","worker","planner","junior_planner","owner"][i],state:"offline",chat_id:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa"+i}));
  const api=http.createServer((req,res)=>{
    if(req.method==="POST")writes.push(req.url);
    else reads.push(req.url);
    const data={"/workers/ada/wake":{id:9,status:"open"},"/wakes?worker=ada":[{worker:"ada",id:9,status:"seen"}],"/health":{ok:true,version:"test",queue:"1"},"/board":{workers,open:[]},"/live/owner-count":{count:0,stuck:0},"/wakes":[]};
    for(const name of ["lead","junior"]){
      data["/workers/"+name+"/wake"]={id:10,status:"open"};
      data["/wakes?worker="+name]=[{worker:name,id:10,status:"sent"}];
    }
    setTimeout(()=>res.end(JSON.stringify(data[req.url]??{wakes:[]})),100);
  });
  api.listen(0,"127.0.0.1"); await once(api,"listening");
  const url="http://127.0.0.1:"+api.address().port;
  const env={...process.env,DOOTZ_HOME:home,CODEX_HOME:home,CODITZ_URL:url,CODITZ_WEB_URL:url,
    WEBVIEW2_USER_DATA_FOLDER:join(home,"browser"),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port=0"};
  const launch=()=>spawn(exe,[],{env,windowsHide:true,stdio:"ignore"});
  const app=launch();
  const exit=once(app,"exit");
  const windowState=(action)=>execFileSync("powershell.exe",["-NoProfile","-Command","$p=Get-Process -Id "+app.pid+"; "+action],{windowsHide:true,encoding:"utf8"}).trim();
  const snap=()=>JSON.parse(execFileSync(process.execPath,["../src/cli.ts","snapshot","--json"],{env,windowsHide:true,encoding:"utf8"}));
  let browser;
  try{
    let port;
    for(let i=0;i<75 && !port;i++){
      await delay(200);
      assert.equal(app.exitCode,null,"Use a separate session with no window running");
      const dir=env.WEBVIEW2_USER_DATA_FOLDER;
      const f=fs.existsSync(dir)&&fs.readdirSync(dir,{recursive:true}).find(p=>p.endsWith("DevToolsActivePort"));
      if(f)port=Number(fs.readFileSync(join(dir,f),"utf8").split("\n")[0]);
    }
    assert.ok(port,"No isolated WebView");
    browser=await chromium.connectOverCDP("http://127.0.0.1:"+port);
    const page=browser.contexts()[0].pages()[0];
    page.setDefaultTimeout(12000);
    const click=name=>page.getByRole("button",{name,exact:true}).click();
    await page.getByText("test",{exact:true}).waitFor();
    assert.equal(snap().relay.running,false);
    await page.getByText("Not active (4)",{exact:true}).click();
    await click("Wake ada");
    await click("Cancel");
    assert.deepEqual(writes,[]);
    await click("Wake ada");
    await click("Send wake");
    await page.getByRole("status").getByText("Worker checked in").or(page.getByRole("status").filter({hasText:"Worker checked in"})).first().waitFor();
    assert.deepEqual(writes,["/workers/ada/wake"]);
    assert.deepEqual(reads.filter(x=>x.startsWith("/wakes?worker=")),["/wakes?worker=ada"]);
    assert.ok(await page.getByRole("button",{name:"Wake ben",exact:true}).isEnabled());
    assert.equal(await page.getByRole("button",{name:"Wake owner",exact:true}).count(),0);
    for(const name of ["lead","junior"]){
      writes.length=0;reads.length=0;
      await click("Wake "+name);
      await click("Cancel");
      assert.deepEqual(writes,[]);
      await click("Wake "+name);
      await click("Send wake");
      const row=page.locator(".person-row").filter({has:page.getByRole("button",{name:"Wake "+name,exact:true})});
      await row.getByText("Sent to the Codex window",{exact:true}).waitFor();
      assert.deepEqual(writes,["/workers/"+name+"/wake"]);
      assert.deepEqual(reads.filter(x=>x.startsWith("/wakes?worker=")),["/wakes?worker="+name]);
    }
    console.log("Isolated worker, planner and junior planner controls OK");
    writes.length=0;
    await page.getByText("Not active (4)",{exact:true}).click();
    await click("Wake all");
    await page.getByText("3 requested · Not confirmed: ben",{exact:true}).waitFor();
    assert.deepEqual(writes,["ada","ben","lead","junior"].map(name=>"/workers/"+name+"/wake"));
    assert.equal(await page.locator(".inactive").getAttribute("open"),null);
    assert.ok(await page.getByRole("button",{name:"Wake all",exact:true}).isDisabled());
    console.log("One click from collapsed group: one request per eligible person, no retry after failure");
    if(process.argv.includes("--bells-only"))return;
    await click("Start");
    await page.getByText("Running",{exact:true}).first().waitFor();
    assert.equal(snap().relay.running,true);
    console.log("Start OK");
    await click("Pause");await page.getByText("Resume",{exact:true}).waitFor();
    assert.equal(snap().relay.paused,true);
    await click("Resume");await page.getByText("Pause",{exact:true}).waitFor();
    assert.equal(snap().relay.paused,false);
    await click("Stop");await page.getByText("Stopped",{exact:true}).waitFor();
    assert.equal(snap().relay.running,false);
    console.log("Pause, resume and stop OK");
    fs.renameSync(join(home,"keys/_relay.key"),join(home,"test-key"));
    await click("Start");
    await page.getByText("Relay ended. Check the log and press Start.",{exact:true}).waitFor();
    await page.getByText("Set up relay access",{exact:true}).first().waitFor();
    assert.equal(snap().relay.running,false);
    console.log("Unexpected relay exit and safe log OK");
    assert.equal(windowState("$p.CloseMainWindow()"),"True");
    await delay(1800);
    const visible=()=>page.evaluate(async()=> (await window.__TAURI__.core.invoke("snapshot")).desktop.visible);
    assert.equal(await visible(),false);
    const second=launch();
    assert.equal((await once(second,"exit",{signal:AbortSignal.timeout(8000)}))[0],0);
    await delay(600);
    assert.equal(await visible(),true);
    console.log("Tray, second launch and reopen OK");
    fs.writeFileSync(choice,"stop");
    windowState("$p.CloseMainWindow()");
    await Promise.race([exit,delay(5000)]);
    assert.equal(app.exitCode,0);
    console.log("Stop and close OK");
  } finally {
    if(app.exitCode===null)app.kill();
    await browser?.close().catch(()=>{});
    const status=snap();
    if(status.relay.running)execFileSync(process.execPath,["../src/cli.ts","desktop-stop",String(status.relay.pid),status.relay.since],{env,windowsHide:true});
    api.close();api.closeAllConnections();
    fs.rmSync(home,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
