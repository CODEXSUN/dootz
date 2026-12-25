const {chromium}=require(process.env.PLAYWRIGHT_PATH||"playwright");
const {spawn,execFileSync}=require("node:child_process");
const {join}=require("node:path");
const {tmpdir}=require("node:os");
const fs=require("node:fs");
const {once}=require("node:events");
const {setTimeout:delay}=require("node:timers/promises");
const assert=require("node:assert/strict");
const http=require("node:http");

async function main(){
  const home=fs.mkdtempSync(join(tmpdir(),"dootz-pair-"));
  const exe=join(__dirname,"src-tauri/target/fixture/release/dootz-desktop.exe");
  const dir=join(home,"fake-coditz");
  for(const path of ["api/src","node_modules/tsx","node_modules/vite/bin"])fs.mkdirSync(join(dir,path),{recursive:true});
  fs.writeFileSync(join(home,"fixture-only"),"");
  fs.mkdirSync(join(home,"desktop"));
  fs.writeFileSync(join(home,"desktop/close-choice"),"stop");
  fs.mkdirSync(join(home,"keys"));
  for(const key of ["_lead","_relay"])fs.writeFileSync(join(home,"keys",key+".key"),"fake-only");
  fs.writeFileSync(join(dir,"node_modules/tsx/index.js"),"");
  const service=(port)=>"const http=require('node:http');setTimeout(()=>http.createServer((req,res)=>{res.setHeader('connection','close');res.end(JSON.stringify({pid:process.pid,ok:true,version:'fake',needs_count:0,needs:[],workers:[]}));if(req.url==='/fixture-exit')setTimeout(()=>process.exit(5),30)}).listen(Number(process.env."+port+"),'127.0.0.1'),350)";
  fs.writeFileSync(join(dir,"api/src/server.ts"),service("API_PORT"));
  fs.writeFileSync(join(dir,"node_modules/vite/bin/vite.js"),service("WEB_PORT"));
  const servers=[http.createServer(),http.createServer()];
  for(const server of servers){server.listen(0,"127.0.0.1");await once(server,"listening");}
  const [a,b]=servers.map(s=>String(s.address().port));
  const url=port=>"http://127.0.0.1:"+port;
  const env={...process.env,DOOTZ_HOME:home,CODEX_HOME:home,CODITZ_URL:url(a),CODITZ_WEB_URL:url(b),
    FIXTURE_API:a,FIXTURE_WEB:b,WEBVIEW2_USER_DATA_FOLDER:join(home,"browser"),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port=0"};
  const run=(...args)=>execFileSync(process.execPath,[join(__dirname,"../src/cli.ts"),"coditz","restart",...args],{env,windowsHide:true,encoding:"utf8",stdio:"pipe",timeout:39000});
  const pid=async port=>fetch(url(port),{signal:AbortSignal.timeout(800)}).then(r=>r.json()).then(r=>r.pid,()=>null);
  const pids=()=>Promise.all([pid(a),pid(b)]);
  for(const s of servers)await new Promise(done=>s.close(done));
  const app=spawn(exe,[],{env,windowsHide:true,stdio:"ignore"});
  const exit=once(app,"exit");
  let browser;
  try{
    let port;
    for(let i=0;i<120&&!port;i++){
      await delay(180);
      assert.equal(app.exitCode,null);
      const profile=env.WEBVIEW2_USER_DATA_FOLDER;
      const f=fs.existsSync(profile)&&fs.readdirSync(profile,{recursive:true}).find(p=>p.endsWith("DevToolsActivePort"));
      if(f)port=Number(fs.readFileSync(join(profile,f),"utf8").split("\n")[0]);
    }
    assert.ok(port);
    browser=await chromium.connectOverCDP("http://127.0.0.1:"+port);
    const page=browser.contexts()[0].pages()[0];
    page.setDefaultTimeout(18000);
    const button=name=>page.getByRole("button",{name,exact:true});
    const click=name=>button(name).click();
    await page.getByText("Down",{exact:true}).waitFor();
    assert.throws(()=>run(),/did not start coditz/);
    assert.deepEqual(await pids(),[null,null]);
    await click("Start coditz");await button("Stop coditz").waitFor();
    let [api,web]=await pids();
    assert.ok(api&&web);
    console.log("No ownership and Start coditz passed");
    for(const part of ["api","web","all",""]){
      assert.match(run(...(part?[part]:[])),/Ready/);
      const [x,y]=await pids();
      assert.ok(x&&y);
      assert.equal(api===x,part==="web");
      assert.equal(web===y,part==="api");
      [api,web]=[x,y];
    }
    console.log("Restart api/web/all/default and readiness passed");
    await fetch(url(a)+"/fixture-exit");
    await button("Start again").waitFor();
    await delay(1000);
    assert.deepEqual(await pids(),[null,web]);
    await click("Start again");await page.locator(".restart").waitFor({state:"hidden"});
    await page.getByText("Online",{exact:true}).waitFor();
    const [newApi,oldWeb]=await pids();
    assert.ok(newApi&&newApi!==api);assert.equal(oldWeb,web);
    console.log("Exit, no auto restart and manual recovery passed");
    await click("Stop coditz");await button("Start coditz").waitFor();
    assert.deepEqual(await pids(),[null,null]);
    assert.throws(()=>run("web"),/did not start coditz/);
    console.log("Stop coditz passed");
    await click("Start coditz");await button("Stop coditz").waitFor();
    assert.ok((await pids()).every(Boolean));
    execFileSync("powershell.exe",["-NoProfile","-Command","(Get-Process -Id "+app.pid+").CloseMainWindow()"],{windowsHide:true});
    await Promise.race([exit,delay(6000)]);
    assert.equal(app.exitCode,0);
    assert.deepEqual(await pids(),[null,null]);
    console.log("Stop and close passed");
  }finally{
    if(app.exitCode===null)app.kill();
    await browser?.close().catch(()=>{});
    fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:200});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
