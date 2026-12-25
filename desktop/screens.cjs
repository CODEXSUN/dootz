const {chromium}=require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert=require('node:assert/strict');
const fs=require('fs');const path=require('path');
(async()=>{
fs.mkdirSync('screenshots',{recursive:true});
const browser=await chromium.launch();
try{
for(const name of ['normal','problem','stopped','narrow','dark']){
const page=await browser.newPage({viewport:{width:name==='narrow'?420:900,height:640},colorScheme:name==='dark'?'dark':'light'});
page.on('pageerror',e=>console.log(e.message));
await page.route('http://127.0.0.1/**',r=>r.fulfill({path:path.resolve('dist',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
await page.addInitScript(name=>{
const ago=n=>new Date(Date.now()-n*60000).toISOString();
const down=name==='problem',running=name!=='stopped',people=['Avery','Jules','Sam','Kai','Lee'].map((name,i)=>({name,kind:i<2?'planner':'worker',canWake:true,role:i===0?'planner':i===1?'junior_planner':'worker',chatId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',state:['working','needs you','working','waiting','idle'][i],since:ago(i*7+3),task:i===4?null:{number:'T'+(210+i),title:['Plan the next release','Review the dashboard','Build the Live page','Check the new layout'][i]}}));
const s={desktop:{pid:running?123:null,log:[]},time:ago(0),relay:{running,paused:false,pid:running?123:null,since:ago(71)},coditz:{ok:!down,webOk:!down,version:down?'':'1.26.0'},codexOpen:!down,people:down?[]:people,needsYou:down?0:1,wakes:['sent','busy','busy','sent'].map((result,i)=>({time:ago(i+1),name:['Sam','Kai','Kai','Jules'][i],result,detail:result==='busy'?'Chat is busy, waiting':'Sent to the Codex window'})),problems:down?['Coditz is down. Start coditz.','Codex is closed. Open Codex.']:[]};
window.__TAURI__={core:{invoke:async c=>c==='snapshot'?s:{owned:true,log:[]}}}
},name);
await page.goto('http://127.0.0.1/');await page.waitForSelector('.wake',{timeout:3500});
console.log(name,await page.evaluate(()=>[document.documentElement.scrollWidth,document.body.scrollHeight,document.querySelectorAll('.wake').length,document.querySelector('h1').textContent]));
await page.screenshot({path:'screenshots/'+name+'.png',fullPage:true});
if(name==='normal'){
  for(const width of [360,420,600,740,741,850,900,1280,1600,1920]){
    await page.setViewportSize({width,height:720});
    const size=await page.evaluate(()=>({
      page:document.documentElement.scrollWidth,
      main:document.querySelector('main').clientWidth,
      stacked:document.querySelector('.groups').children[1].offsetTop!==document.querySelector('.groups').children[0].offsetTop,
      bells:[...document.querySelectorAll('.bell')].every(b=>b.getBoundingClientRect().right<=innerWidth)
    }));
    assert.deepEqual(size,{page:width,main:width,stacked:width<=740,bells:true});
    if(width===1600)await page.screenshot({path:'screenshots/wide.png',fullPage:true});
  }
  console.log("10 responsive widths passed");
}
await page.close()
}
}finally{await browser.close()}
})()
