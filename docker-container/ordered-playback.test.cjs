'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const {chromium}=require('playwright'),{fixture}=require('./linked-audio.test.cjs');
const path=require('node:path');
test('an immediate replay shares an unfinished cache write only within the authorized tab',async()=>{
  const origin='https://fixture.invalid',url=origin+'/local-audio?u=fixture';
  const calls=[];
  let handler,finish;
  const saving=new Promise(resolve=>{finish=resolve});
  const headers=new Headers({'Content-Type':'audio/wav','Content-Length':'8','X-jPlay-File':'session-file'});
  const self={location:{origin},addEventListener(type,fn){if(type==='fetch')handler=fn}};
  const fetch=async(_,opts)=>{
    calls.push(opts?.method||'GET');
    return {headers,status:200,ok:true,clone:()=>({blob:()=>saving})};
  };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(path.join(__dirname,'replay-worker.js'),'utf8'),
    {self,fetch,URL,Headers,Response,setTimeout,clearTimeout});
  const request=(clientId,range)=>new Promise(resolve=>handler({clientId,request:new Request(url,
    {headers:range?{Range:'bytes=1-3'}:{}}),waitUntil(){},respondWith:resolve}));
  await request('same');
  const hit=request('same',true);
  const peer=await request('peer',true);
  assert.equal(peer.headers.get('X-jPlay-Replay'),null);
  finish(new Blob(['abcdefgh'],{type:'audio/wav'}));
  const response=await hit;
  assert.equal(response.headers.get('X-jPlay-Replay'),'hit');
  assert.equal(await response.text(),'bcd');
  assert.equal(calls.filter(x=>x==='GET').length,2);
  assert.ok(calls.includes('HEAD'));
});

test('Discover ZIP prepares the full mixed YouTube queue through Downbeat, including the cold tail', {
  skip:process.env.JPLAY_UI_CHECK!=='1',timeout:70000
},async t=>{
  const base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'));
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1400,height:920},acceptDownloads:true});
  page.setDefaultTimeout(20000);
  const items=Array.from({length:65},(_,i)=>{
    const platform_id='ziptest'+String(i).padStart(4,'0'),provider=i%2?'youtube':'ytmusic';
    const url='https://'+(i%2?'www':'music')+'.youtube.com/watch?v='+platform_id;
    const track={key:provider+':'+platform_id,provider,platform_id,title:'Queue test '+i,artist:'Fixture',artists:['Fixture'],url,duration:40};
    return {track,rank:i+1,playback:{open:[{url,label:'Open'}],preview:null,embed:null}};
  });
  async function post(route,data,headers){
    const res=await page.request.post(base+'/hub/'+route,{headers,data});
    assert.equal(res.status(),200,route);
    return res.json();
  }
  const syncKey=require('crypto').randomBytes(32).toString('base64url');
  const {library,secret}=await post('pair',{code:'new-private-library',syncKey},{'X-jPlay':'1'});
  await post('pair',{code:syncKey},{'X-jPlay':'guest',Origin:base});
  await post('sync',{library,since:0,events:[],changes:{queue:{seeds:[],result:{items}},
    preferences:{discover_while_listening:false}}},{'X-jPlay':'1',authorization:'Bearer '+secret});
  const starts=[];
  // Keep the queue cold until the listener asks for the ZIP.
  await page.route('**/hub/downloads',route=>{
    const body=route.request().postDataJSON();
    if(body.op==='start'){
      if(body.source!=='downbeat')return route.fulfill({json:{job:null}});
      starts.push(body.url);
    }
    return route.continue();
  });
  await page.goto(base);
  await page.getByText('Queue test 0',{exact:true}).first().waitFor();
  const ticket=page.waitForRequest(r=>r.url()===base+'/hub/queue-zip');
  const received=page.waitForEvent('download');
  await page.getByRole('button',{name:'Download now playing queue as ZIP'}).click();
  const [request,download]=await Promise.all([ticket,received]);
  assert.deepEqual(request.postDataJSON().tracks.map(r=>r.url),items.map(r=>r.track.url));
  assert.ok(starts.includes(items.at(-1).track.url));
  assert.equal(new Set(starts).size,starts.length);
  const archive=require('fs').readFileSync(await download.path());
  assert.equal(archive.readUInt16LE(archive.length-12),65);
  assert.match(archive.toString('latin1'),/65 - Queue test 64/);
});

function noise(seconds){
  const wave=Buffer.alloc(44+16000*seconds);
  wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);
  wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(8000,24);wave.writeUInt32LE(16000,28);
  wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(wave.length-44,40);
  // Low-level synthetic noise makes silent playback and stalled decoders observable.
  for(let i=44;i<wave.length;i+=2)wave.writeInt16LE(((i*3917)%513)-256,i);
  return wave;
}

function observeAudio(){
  const connect=AudioNode.prototype.connect;
  const taps=[];
  AudioNode.prototype.connect=function(...args){
    const result=connect.apply(this,args);
    if(args[0] instanceof AudioDestinationNode){
      const meter=this.context.createAnalyser();
      meter.fftSize=512;
      connect.call(this,meter);
      taps.push(meter);
    }
    return result;
  };
  const samples=new Float32Array(512);
  window.signal=()=>taps.some(meter=>{
    meter.getFloatTimeDomainData(samples);
    return samples.some(v=>Math.abs(v)>0.000001);
  });
  document.addEventListener('click',()=>window.clickAt=performance.now(),true);
}

test('offline blue playback honors 15 rapid Next clicks beyond the preload window', {
  skip:process.env.JPLAY_UI_CHECK!=='1',timeout:40000
},async t=>{
  const base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'));
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1250,height:820}});
  page.setDefaultTimeout(10000);
  await page.addInitScript(observeAudio);
  await page.goto(base);
  await page.getByRole('button',{name:'My Music',exact:true}).first().click();
  // Each file has a unique duration so a stale decoder cannot pass just by changing the label.
  await page.getByLabel('Local audio files').setInputFiles(Array.from({length:18},(_,i)=>({
    name:'Track '+String(i).padStart(2,'0')+'.wav',mimeType:'audio/wav',buffer:noise(12+i)
  })));
  const play=page.locator('button[data-ready="true"][aria-label*="Track 00"]').first();
  await play.waitFor();
  await page.context().setOffline(true);
  assert.equal(await page.evaluate(()=>window.signal()),false);
  await play.click();
  await page.waitForFunction(()=>window.signal(),null,{timeout:2000});
  const pcm=await page.evaluate(()=>Math.round(performance.now()-window.clickAt));
  assert.ok(pcm<850,'Offline press to audio took '+pcm+' ms');
  const sounding=i=>page.waitForFunction(n=>window.signal()&&[...document.querySelectorAll('audio')].some(a=>
    !a.paused&&a.duration===12+n&&a.currentTime>0.1),i,{timeout:3000});
  await sounding(0);
  const next=page.getByRole('button',{name:'Next song',exact:true}).first();
  const box=await next.boundingBox();
  // Dispatch separate input events without waiting for a render or decode between presses.
  for(let i=0;i<15;i++)await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await sounding(15);
  assert.match(await page.locator('.np').first().innerText(),/^Track 15\b/);
  await page.getByRole('button',{name:'Previous song',exact:true}).first().click();
  await sounding(14);
  await next.click();
  await sounding(15);
});

test('linked desktop starts the queued file once, even on a slow connection, and walks forward after a jump back', {
  skip:process.env.JPLAY_UI_CHECK!=='1', timeout:70000
},async t=>{
  const wave=noise(40);
  const base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'),{silence:wave});
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1400,height:920}});
  page.setDefaultTimeout(8500);
  const events=[], requests=[];
  page.on('pageerror',e=>events.push(e.message.slice(0,120)));
  const id=n=>'fixture'+String(n).padStart(4,'0');
  const url=n=>'https://music.youtube.com/watch?v='+id(n);
  const tracks=Array.from({length:464},(_,i)=>({key:'ytmusic:'+id(i),id:'ytmusic:'+id(i),
    provider:'ytmusic',platform_id:id(i),title:'Fixture '+i,artist:'Test',artists:['Test'],url:url(i),duration:40}));
  const items=tracks.map((track,i)=>({track,rank:i+1,playback:{open:[{url:track.url,label:'Open'}],preview:null,embed:null}}));
  const post=async(route,data,headers)=>{
    const res=await page.request.post(base+'/hub/'+route,{headers,data});
    assert.equal(res.status(),200,route+' '+res.status());
    return res.json();
  };
  const syncKey=require('crypto').randomBytes(32).toString('base64url');
  const {library,secret}=await post('pair',{code:'new-private-library',syncKey},{'X-jPlay':'1'});
  const phone={'X-jPlay':'1',authorization:'Bearer '+secret};
  const web={'X-jPlay':'guest',Origin:base};
  await post('pair',{code:syncKey},web);
  web['X-jPlay']='web';
  await post('sync',{library,since:0,events:[],changes:{queue:{seeds:[],result:{items}},preferences:{discover_while_listening:false}}},phone);
  for(let i=0;i<28;i++)await post('downloads',{op:'start',url:url(i),tool:'yt-dlp',cache:true},web);
  page.on('response',response=>{
    if(!response.url().includes('/local-audio?')||response.request().method()!=='GET')return;
    const song=Number(new URL(response.url()).searchParams.get('u').slice(-4));
    requests.push(response.headers()['x-jplay-replay']==='hit'?'replay '+song:song);
  });
  await page.addInitScript(observeAudio);
  await page.addInitScript(()=>{
    window.timings=[];
    // A prepared deck now holds a session-local blob URL. Trace its origin
    // through the real Response and Blob, independently of React labels.
    const bodies=new WeakMap(), urls=new Map(), decoded=new Set();
    const read=Response.prototype.blob, create=URL.createObjectURL;
    Response.prototype.blob=async function(...args){
      const body=await read.apply(this,args);
      if(this.url.includes('/local-audio?'))bodies.set(body,this.url);
      return body;
    };
    URL.createObjectURL=function(body){
      const url=create.call(URL,body);
      if(bodies.has(body))urls.set(url,bodies.get(body));
      return url;
    };
    const revoke=URL.revokeObjectURL;
    URL.revokeObjectURL=function(url){
      decoded.delete(url);
      return revoke.call(URL,url);
    };
    const load=HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.load=function(){
      if(this.src.startsWith('blob:'))this.addEventListener('loadeddata',()=>{
        if(this.readyState>=2 && urls.has(this.currentSrc))decoded.add(this.currentSrc);
      },{once:true,capture:true});
      return load.call(this);
    };
    window.mediaFile=src=>urls.get(src)??src;
    window.prepared=k=>[...decoded].some(src=>window.mediaFile(src).endsWith(k));
    const media=navigator.mediaSession;
    const install=media.setActionHandler.bind(media);
    media.setActionHandler=(action,handler)=>{
      if(action==='nexttrack')window.pressNext=handler;
      install(action,handler);
    };
    document.addEventListener('playing',e=>{
      if(e.target.tagName==='AUDIO')window.timings.push([Number(window.mediaFile(e.target.currentSrc).slice(-4)),Math.round(performance.now()-window.clickAt)]);
    },true);
  });
  await page.goto(base);
  const row=n=>page.locator('.rec').filter({has:page.getByText('Fixture '+n,{exact:true})}).first();
  try{
    await row(0).waitFor();
    await page.waitForFunction(()=>navigator.serviceWorker?.controller);
    await page.reload();
    await row(0).waitFor();
    const ready=n=>page.waitForFunction(k=>window.prepared(k) ||
      [...document.querySelectorAll('audio')].some(a=>a.paused&&a.readyState>=3&&window.mediaFile(a.currentSrc).endsWith(k)),id(n));
    const pick=async(n,button)=>{
      const before=await page.evaluate(()=>window.timings.length);
      await button.click();
      await page.waitForFunction(old=>window.timings.length>old,before);
      const [song,time]=await page.evaluate(()=>window.timings.at(-1));
      assert.equal(song,n);
      return time;
    };
    await ready(0);
    const blue=row(0).locator('.playbtn[data-ready="true"]').first();
    await blue.waitFor();
    assert.equal(await page.evaluate(()=>window.signal()),false);
    // A prepared tap must be playable while new requests are stalled. Leave
    // the queue and session intact for the following skips and replay checks.
    const before=requests.filter(id=>id===0||id==='replay 0').length;
    const firstReads=requests.filter(id=>id===0).length;
    const activeSource=()=>page.evaluate(()=>[...document.querySelectorAll('audio')].find(a=>!a.paused)?.currentSrc);
    await page.context().setOffline(true);
    let start;
    try {
      start=await pick(0,blue);
      await page.waitForFunction(()=>window.signal(),null,{timeout:2000});
      const pcm=await page.evaluate(()=>Math.round(performance.now()-window.clickAt));
      console.log('blue press to audio output with network offline (ms)',pcm);
      assert.ok(pcm<850);
      assert.equal(requests.filter(id=>id===0||id==='replay 0').length,before);
    } finally { await page.context().setOffline(false); }
    // Force a heartbeat before clicking Next. A lost offline claim used to
    // turn the first successful update into a pause on the prepared deck.
    const heartbeat=page.waitForResponse(r=>r.url()===base+'/hub/playhead'&&
      r.request().postDataJSON()?.action==='update');
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    const reply=await (await heartbeat).json();
    assert.equal(reply.own,true,'the same device must keep playing on reconnect');
    const remote=await post('playhead',{library,client:'fixture-phone',action:'poll'},phone);
    assert.equal(remote.point?.key,tracks[0].key);
    assert.equal(remote.point.playing,true);
    await page.waitForFunction(()=>window.signal()&&[...document.querySelectorAll('audio')].some(a=>
      !a.paused&&a.currentTime>1&&window.mediaFile(a.currentSrc).endsWith('fixture0000')));
    const next=page.getByRole('button',{name:'Next song',exact:true}).first();
    await ready(1);
    const original=await activeSource();
    const skip=await pick(1,next);
    await ready(2);
    const jump=await pick(2,next);
    const back=await pick(0,row(0).locator('.playbtn').first());
    const reusedBlob=original?.startsWith('blob:') && (await activeSource())===original;
    assert.ok(reusedBlob || requests.includes('replay 0'),'Back must reuse the same blob or a verified replay hit');
    await ready(1);
    const replay=await pick(1,next);
    console.log('click to playing (ms)',{start,skip,jump,back,replay},'file requests',requests);
    assert.ok(Math.max(start,skip,jump,back,replay)<850);
    assert.equal(requests.filter(id=>id===0).length, firstReads,
      'Back must not download the recording again');
    // Send a full burst in one browser turn, without waiting for any render,
    // decoder or network response between media keys. The queue is at row 1.
    await page.evaluate(()=>{
      window.clickAt=performance.now();
      for(let i=0;i<15;i++)window.pressNext();
    });
    await page.waitForFunction(k=>[...document.querySelectorAll('audio')].some(a=>
      !a.paused&&window.mediaFile(a.currentSrc).endsWith(k)&&a.currentTime>0.3),id(16));
    const last=await page.evaluate(()=>window.timings.at(-1));
    console.log('15 media keys through playing (ms)',last[1]);
    assert.equal(last[0],16);
    await ready(17);
    await pick(17,next);
    const file=await page.evaluate(()=>window.mediaFile([...document.querySelectorAll('audio')].find(a=>!a.paused).currentSrc));
    const range=()=>page.evaluate(async url=>{
      const response=await fetch(url,{headers:{Range:'bytes=1-5'}});
      return [response.status,response.headers.get('x-jplay-replay'),(await response.arrayBuffer()).byteLength];
    },file);
    assert.deepEqual(await range(),[206,'hit',5]);
    // A signed-out request must never inherit this tab's credentials.
    assert.equal(await page.evaluate(async url=>(await fetch(url,{credentials:'omit'})).status,file),401);
    // Keep the worker controlling this origin without the app's automatic
    // session-change reload or its background requests issuing guest cookies.
    await page.goto(base+'/hub.js');
    await page.evaluate(async url=>(await fetch(url)).arrayBuffer().then(bytes=>bytes.byteLength),file);
    assert.deepEqual(await range(),[206,'hit',5]);
    await page.context().clearCookies();
    const denied=await range();
    assert.equal(denied[1],null);
    assert.ok(denied[0]>=400);
    assert.deepEqual(events,[]);
  } catch(e){
    console.log('timings',await page.evaluate(()=>window.timings),'requests',requests.slice(-12),events.slice(-5));
    console.log((await page.locator('body').innerText()).slice(0,580));
    throw e;
  }
});

test('linked browsers sync shuffle and repeat and a guest can save a public playlist until revoked', {
  skip:process.env.JPLAY_UI_CHECK!=='1',timeout:95000
},async t=>{
  const base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'));
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage(), other=await browser.newPage(), guest=await browser.newPage();
  for(const p of [page,other,guest])p.setDefaultTimeout(12000);
  async function post(p,route,data,headers){
    const res=await p.request.post(base+'/hub/'+route,{headers,data});
    assert.equal(res.status(),200,route+' '+res.status());
    return res.json();
  }
  const syncKey=require('crypto').randomBytes(32).toString('base64url');
  const {library,secret}=await post(page,'pair',{code:'new-private-library',syncKey},{'X-jPlay':'1'});
  const phone={'X-jPlay':'1',authorization:'Bearer '+secret};
  const tracks=Array.from({length:6},(_,n)=>({title:'Demo '+n,artist:'Fixture',key:'ytmusic:fixture000'+n,
    id:'ytmusic:fixture000'+n,platform_id:'fixture000'+n,provider:'ytmusic',url:'https://music.youtube.com/watch?v=fixture000'+n}));
  const items=tracks.map((track,i)=>({track,rank:i+1,playback:{open:[{url:track.url,label:'Open'}],preview:null,embed:null}}));
  const entries=tracks.map(track=>({key:track.key,added:100}));
  await post(page,'sync',{library,since:0,events:[],changes:{
    queue:{seeds:[],result:{items}},preferences:{discover_while_listening:false},
    'playlist:demo':{id:'demo',name:'Road trip',created:100,entries},
    list_tracks:Object.fromEntries(tracks.map(t=>[t.key,t]))
  }},phone);
  const button=(p,name)=>p.getByRole('button',{name,exact:true}).first();
  const order=async p=>{
    const values=await p.locator('.rec__title').allTextContents();
    assert.equal(values.length,6);
    return values;
  };
  const shuffle=(p,on)=>p.locator('.transport [aria-label="Shuffle"][aria-pressed="'+on+'"]').first().waitFor({timeout:19000});
  for(const p of [page,other]){
    await post(p,'pair',{code:syncKey},{'X-jPlay':'guest',Origin:base});
    await p.goto(base);
    await p.getByText('Demo 0',{exact:true}).first().waitFor();
  }
  try{
    await button(page,'My Music').click();
    await page.locator('.lists__tab').filter({hasText:'Road trip'}).first().click();
    await page.locator('.saved-browser > .music-profile').waitFor();
    await page.locator('.saved-queue .queue__actions button[aria-label="Share playlist"]').click();
    await button(page,'Create public link').click();
    const link=await page.getByLabel('Playlist link',{exact:true}).inputValue();
    assert.ok(link.startsWith(base+'/#playlist='));
    await guest.goto(link);
    await button(guest,'Save a copy').click();
    await guest.locator('.lists__tab').filter({hasText:'Road trip'}).first().waitFor();
    assert.equal(await guest.locator('.saved-library .track').count(),6);
    await button(page,'Remove link').click();
    await page.getByText('Link removed.',{exact:true}).waitFor();
    await button(page,'Close sharing').click();
    await guest.goto(link);
    // Same-tab hash navigation should work without reloading the app.
    await guest.getByText(/The owner may have removed/).first().waitFor();
    await button(page,'Discover').click();
    await page.getByText('Demo 0',{exact:true}).first().waitFor();
    for(const p of [page,other]){
      await p.locator('.rec .playbtn').first().click();
      await shuffle(p,false);
    }
    const initial=await order(page);
    await button(page,'Shuffle').click();
    await shuffle(other,true);
    const repeat=page.locator('.transport [aria-label^="Repeat song"]').first();
    await repeat.click();
    const label=await repeat.getAttribute('aria-label');
    await other.locator('.transport [aria-label="'+label+'"]').first().waitFor({timeout:19000});
    assert.deepEqual(await order(other),await order(page));
    await button(other,'Shuffle').click();
    await shuffle(page,false);
    await shuffle(other,false);
    assert.deepEqual(await order(other),initial);
    assert.deepEqual(await order(page),initial);
  }catch(e){
    for(const p of [page,other,guest])console.log((await p.locator('body').innerText()).slice(0,410));
    throw e;
  }
});

test('phone discovery sliders use the full row below both endpoint labels', {
  skip:process.env.JPLAY_UI_CHECK!=='1', timeout:45000
},async t=>{
  const base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'));
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844}});
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const sliders=page.getByRole('region',{name:'Find recommendations'}).getByRole('slider');
  await sliders.first().waitFor({timeout:8000});
  for(const width of [320,390,430]){
    await page.setViewportSize({width,height:844});
    const rows=await sliders.evaluateAll(inputs=>inputs.map(input=>{
      const row=input.closest('.dial');
      const rect=input.getBoundingClientRect();
      const labels=[...row.querySelectorAll('.dial__end')].map(el=>el.getBoundingClientRect());
      return {track:rect.width,row:row.clientWidth,height:rect.height,
        above:labels.length===2 && labels.every(l=>l.bottom<=rect.top) && labels[0].right<=labels[1].left};
    }));
    assert.equal(rows.length,3);
    for(const row of rows){
      assert.ok(row.track>=row.row-1 && row.track>=width*0.8 && row.row<=width,JSON.stringify({width,...row}));
      assert.ok(row.height>=44 && row.above,JSON.stringify({width,...row}));
    }
  }
});

test('Customize discovery filters and remembers a rapid slider drag without writing on every step', {
  skip:process.env.JPLAY_UI_CHECK!=='1', timeout:45000
},async t=>{
  const base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'));
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  for(const width of [390,834,1366]){
    const page=await browser.newPage({viewport:{width,height:820}});
    page.setDefaultTimeout(8000);
    await page.addInitScript(()=>{
      const setItem=Storage.prototype.setItem;
      window.customWrites=0;
      Storage.prototype.setItem=function(key,value){
        if(key==='jplay.custom-discovery')window.customWrites++;
        return setItem.call(this,key,value);
      };
    });
    await page.goto(base);
    const open=()=>page.getByRole('button',{name:'Customize discovery',exact:true}).first().click();
    await open();
    const search=page.getByRole('searchbox',{name:'Search genres or subgenres'});
    await search.fill('drill');
    await page.getByRole('button',{name:'Collapse Hip-hop',exact:true}).click();
    await page.getByRole('button',{name:'Expand Hip-hop',exact:true}).click();
    await page.locator('.cdisc__check--sub input').first().check();
    await search.fill('a');
    const metrics=await page.evaluate(async()=>{
      const input=document.querySelector('[aria-label="Number of songs"]');
      const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      const rows=document.querySelectorAll('.cdisc__subs li').length;
      const before=window.customWrites;
      const start=performance.now();
      for(let i=1;i<=60;i++){
        set.call(input,i);
        input.dispatchEvent(new Event('input',{bubbles:true}));
        await Promise.resolve();
        void document.body.offsetHeight;
      }
      return {rows,ms:Math.round(performance.now()-start),writes:window.customWrites-before};
    });
    console.log('Customize discovery, 60 slider updates',width,metrics);
    assert.ok(metrics.rows>50);
    assert.equal(metrics.writes,0);
    await page.locator('.cdisc__close').click();
    await open();
    await page.getByRole('button',{name:'Find 60 songs',exact:true}).waitFor();
    await page.locator('.cdisc__chips').waitFor();
    const fits=await page.locator('.cdisc').evaluate(async el=>{
      await Promise.all(el.getAnimations().map(a=>a.finished));
      return el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().bottom<=innerHeight+1;
    });
    assert.ok(fits);
    await page.close();
  }
});
