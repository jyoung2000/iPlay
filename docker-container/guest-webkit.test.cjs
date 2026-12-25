'use strict';
const {fixture}=require('./linked-audio.test.cjs');
const {execFileSync}=require('node:child_process');
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {test}=require('node:test'),assert=require('node:assert/strict');
// Run with JPLAY_TEST_IMAGE and JPLAY_SAFARI_SMOKE=1 after building the web app.
test('WebKit guest advances three tracks on one iPad tap and supports manual switching on iPhone', {
 skip: !process.env.JPLAY_TEST_IMAGE || process.env.JPLAY_SAFARI_SMOKE!=='1',
 timeout: 60000
}, async t=>{
 const {webkit,devices}=require('playwright');
 const life={};let base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'),life);
 const key=crypto.randomBytes(32).toString('base64url');
 fs.writeFileSync(path.join(life.data,'.diagnostics-mcp.sha256'),crypto.createHash('sha256').update(key).digest('hex'));
 const wav=execFileSync('docker',['run','--rm','--network','none','--entrypoint','cat',process.env.JPLAY_TEST_IMAGE,'/app/silent-check.wav']);
 const browser=await webkit.launch();t.after(()=>browser.close());
 const queue=Array.from({length:138},(_,n)=>({key:'dz:'+n,id:String(n),provider:'deezer',platform_id:String(n),artist:'Fixture '+n,artists:['Fixture '+n],title:'Silent '+n,duration:12}));
 const sources=queue.map((r,n)=>[r.key,'https://music.youtube.com/watch?v='+String(n).padStart(11,'0')]);
 const {State}=require('./state.cjs'),{accounts}=require('./accounts.cjs');
 const state=new State(life.data),owner=accounts(state,life.data).privateBrowser('Test');
 try{
   const local=path.join(life.data,'fixture.wav');
   fs.writeFileSync(local,wav);
   const worker=require('./saved-audio.cjs').savedAudio(state.db,life.data,()=>({savedGb:1,savedBytes:0}))
     .attach({localFile:()=>null},path.join(life.data,'Accounts',owner.id,'Audio'));
   for(const [id,url] of sources)assert.deepEqual(worker.saveUpload(id,url,local).saved,[id]);
   const offer=require('./guest-start.cjs').guestStart(state.db,()=>worker)
     .publish(owner.id,{queue,sources,quick:queue.slice(0,9),artists:queue.slice(9,18)},worker,new Map());
   assert.equal(offer.guestCount,queue.length);
 }finally{state.db.close()}
 base=await life.restart();
 await Promise.all(['iPad Pro 11','iPhone 13'].map(async name=>{
 const page=await browser.newPage(devices[name]);
 page.setDefaultTimeout(13000);
 const errors=[];
 // Desktop Playwright WebKit normally reports no native HLS. Reproduce an
 // iPad that advertises it but fails to load segments after registration.
 if(name.startsWith('iPad'))await page.addInitScript(()=>{
   const canPlay=HTMLMediaElement.prototype.canPlayType;
   HTMLMediaElement.prototype.canPlayType=function(type){
     return /mpegurl/i.test(type)?'probably':canPlay.call(this,type);
   };
   window.endedTracks=[];
   document.addEventListener('ended',e=>{
     if(e.target instanceof HTMLAudioElement)window.endedTracks.push(e.target.src);
   },true);
 });
 const registrations=[];
 page.on('request',req=>{if(req.url().endsWith('/hub/apple-queue'))registrations.push(req.method())});
 page.on('pageerror',e=>errors.push(e.message.slice(0,130)));
 await page.goto(base,{waitUntil:'domcontentloaded'});
 await page.getByText('Guest picks · Ready to play',{exact:true}).nth(1).waitFor({state:'attached'});
 for(const i of [0,1,2]){
   const row=page.locator('.queue .rec__art').nth(i);
   if(i===0||!name.startsWith('iPad'))await row.click();
   const current=await page.waitForFunction(index=>{
     const id=String(index).padStart(11,'0');
     return Array.from(document.querySelectorAll('audio')).some(a=>
       !a.paused && !a.muted && a.volume>0 && a.currentTime>0.2 && a.src.includes(id) && a.src.includes('jp_guest='));
   },i,{timeout:18000});
   await current.dispose();
   await page.waitForFunction(index=>{
     const row=document.querySelectorAll('.queue .rec__art')[index];
     const disc=row?.closest('.rec')?.querySelector('.rec__actions .playbtn');
     const header=document.querySelector('.queue .queue__play');
     return [row,disc,header].every(el=>el?.getAttribute('aria-label')?.startsWith('Pause '));
   },i,{timeout:3000});
 }
 if(name.startsWith('iPad')){
   assert.deepEqual(registrations,[]);
   assert.deepEqual(await page.evaluate(()=>window.endedTracks.map(src=>new URL(src).searchParams.get('u'))),sources.slice(0,2).map(pair=>pair[1]));
 }
 assert.deepEqual(errors,[]);
 await page.close();
 }));
 const rpc=await fetch(base+'/mcp/diagnostics',{
   method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},
   body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name:'jplay_sessions',arguments:{guestsOnly:true}}})
 });
 const {sessions}=JSON.parse((await rpc.json()).result.content[0].text);
 const profiles=new Set(sessions.map(s=>s.browser+' '+s.device));
 for(const device of ['Safari iPhone','Safari iPad'])assert.ok(profiles.has(device),device);
});
