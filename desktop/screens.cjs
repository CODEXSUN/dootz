const {chromium}=require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert=require('node:assert/strict');
const fs=require('fs');const path=require('path');
(async()=>{
fs.mkdirSync('screenshots',{recursive:true});
const browser=await chromium.launch();
try{
for(const name of ['normal','problem','stopped','narrow','dark','inactive','clear','missing']){
const page=await browser.newPage({viewport:{width:name==='narrow'?420:900,height:640},colorScheme:name==='dark'?'dark':'light'});
page.on('pageerror',e=>console.log(e.message));
await page.route('http://127.0.0.1/**',r=>r.fulfill({path:path.resolve('dist',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
await page.addInitScript(name=>{
const ago=n=>new Date(Date.now()-n*60000).toISOString();
const down=name==='problem',running=name!=='stopped',people=['Avery','Jules','Sam','Kai','Lee'].map((name,i)=>({name,kind:i<2?'planner':'worker',canWake:true,role:i===0?'planner':i===1?'junior_planner':'worker',chatId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',state:['working','idle','working','waiting','idle'][i],since:ago(i*7+3),task:i===4?null:{number:'T'+(210+i),title:['Plan the next release','Review the dashboard','Build the Live page','Check the new layout'][i]}}));
for(let i=0;i<11;i++)people.push({name:["Robin","Eli","Gray","Lake","Sky","Dev","Nico","Asha","Alex","Rae","Noor"][i],
  kind:i<6?"planner":"worker",role:i<6?"junior_planner":"worker",state:["listening","idle","idle"][i%3],
  canWake:true,chatId:people[0].chatId,since:ago(67+i*3),task:null});
const s={desktop:{serviceError:down,pid:running?123:null,log:[]},time:ago(0),relay:{running,paused:false,pid:running?123:null,since:ago(71)},coditz:{ok:!down,webOk:!down,version:down?'':'1.26.0'},codexOpen:!down,people:down?[]:people,needsYou:down||name==='missing'?null:3,wakes:['sent','busy','busy','sent'].map((result,i)=>({time:ago(i+1),name:['Sam','Kai','Kai','Jules'][i],result,detail:result==='busy'?'Chat is busy, waiting':'Sent to the Codex window'})),problems:down?['Coditz is down. Start coditz.','Codex is closed. Open Codex.']:[]};
while(s.wakes.length<20){
  const i=s.wakes.length;
  s.wakes.push({time:ago(i*4),name:people[i%16].name,result:"seen",detail:"Worker checked in"});
}
if(name==="clear"){s.needsYou=0;people[1].state="idle";people[1].task=null;}
if(["inactive","missing"].includes(name))for(const [i,p] of people.slice(name==="missing"?-7:-6).entries())Object.assign(p,{inactive:true,state:"offline",since:ago(865+i*35)});
window.__TAURI__={core:{invoke:async(c,args)=>{if(c==='open_link')window.opened=args.target;return c==='snapshot'?s:{owned:true,log:[]}}}}
},name);
await page.goto('http://127.0.0.1/');await page.waitForSelector('.wake',{timeout:3500});
assert.equal(await page.locator('h1').textContent(),name==='problem'?'Problem':name==='stopped'?'Stopped':'Running');
assert.equal(await page.locator(".needs strong").textContent(),["missing","problem"].includes(name)?"Open Live":name==="clear"?"0":"3");
assert.equal(await page.locator(".person-row").getByText("Needs you").count(),0);
if(name==="missing")assert.equal(await page.locator("aside").count(),0);
if(["normal","missing","problem"].includes(name)){
  await page.locator('.needs').click();
  assert.equal(await page.evaluate(()=>window.opened),"live");
  await page.mouse.move(0,0);
}
console.log(name,await page.evaluate(()=>[document.documentElement.scrollWidth,document.body.scrollHeight,document.querySelectorAll('.wake').length,document.querySelector('h1').textContent]));
await page.screenshot({path:'screenshots/'+name+'.png',fullPage:true});
if(name==='inactive'){
  assert.equal(await page.locator("details[open]").count(),0);
  await page.locator("summary").click();
  await page.waitForFunction(()=>localStorage.getItem("inactive-open")==="yes");
  await page.reload();
  await page.waitForSelector("details[open] .person-row");
  await page.screenshot({path:"screenshots/expanded.png",fullPage:true});
  await page.locator("summary").click();
  await page.waitForFunction(()=>localStorage.getItem("inactive-open")==="no");
  await page.reload();
  await page.waitForSelector("summary");
  assert.equal(await page.locator("details[open]").count(),0);
}
if(name==='normal'){
  for(const width of [360,420,600,740,741,850,879,880,900,1280,1600,1920]){
    await page.setViewportSize({width,height:640});
    const size=await page.evaluate(()=>({
      page:document.documentElement.scrollWidth,
      main:document.querySelector('main').clientWidth,
      stacked:document.querySelector('.groups').children[1].offsetTop!==document.querySelector('.groups').children[0].offsetTop,
      bells:[...document.querySelectorAll('.bell')].every(b=>b.getBoundingClientRect().right<=innerWidth)
    }));
    assert.deepEqual(size,{page:width,main:width,stacked:width<=740,bells:true});
    if(width>=880){
      const geometry=await page.evaluate(()=>{
        const history=document.querySelector(".history"),feed=history.querySelector(".feed");
        return [history.offsetLeft>history.previousElementSibling.offsetLeft,
          document.querySelectorAll(".person-row").length,
          [...document.querySelectorAll(".person-row")].every(row=>row.getBoundingClientRect().bottom<=innerHeight),
          document.documentElement.scrollHeight<=innerHeight,feed.scrollHeight>feed.clientHeight];
      });
      assert.deepEqual(geometry,[true,16,true,true,true]);
    }
    if(width<880)assert.ok(await page.evaluate(()=>document.querySelector('.history').offsetTop>document.querySelector('.history').previousElementSibling.offsetTop));
    if(width===1600)await page.screenshot({path:'screenshots/wide.png',fullPage:true});
  }
  console.log("12 responsive widths passed");
}
await page.close()
}
}finally{await browser.close()}
})()
