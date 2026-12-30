const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const {randomBytes}=require('node:crypto');
const base='http://127.0.0.1:14546';
const name='jplay-check-173';
test('mobile guest discovery continues through a frozen page, queue stays scrollable, direct playback works',{skip:process.env.JPLAY_SMOKE!=='1',timeout:85000},async t=>{
  const docker=(...args)=>execFileSync('docker',args,{stdio:['ignore','pipe','pipe']});
  assert.ok(JSON.parse(docker('inspect','--format','{{json .HostConfig.Tmpfs}}',name))['/data']);
  assert.equal(docker('port',name,'4546/tcp').toString().trim(),'127.0.0.1:14546');
  const browser=await chromium.launch({headless:true,executablePath:chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const errors=[];page.on('pageerror',e=>errors.push(e.name));
  page.setDefaultTimeout(15000);
  const start=page.waitForResponse(r=>r.url().endsWith('/hub/discovery')&&r.request().postDataJSON()?.action==='start');
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const {id}=await (await start).json();
  assert.ok(id);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Page.setWebLifecycleState',{state:'frozen'});
  let count=0;
  for(let i=0;i<20&&!count;i++){
    await new Promise(r=>setTimeout(r,1000));
    const r=await page.request.post(base+'/hub/discovery',{headers:{'X-jPlay':'guest'},data:{action:'status',id}});
    const s=await r.json();
    count=s.result?.items?.length||0;
  }
  t.diagnostic('Server found '+count+' songs while browser was frozen');
  await cdp.send('Page.setWebLifecycleState',{state:'active'});
  assert.ok(count>=9);
  await page.waitForFunction(()=>document.querySelectorAll('.pick-grid:first-child .pick-song').length===9);
  await page.getByRole('region',{name:'New from favorite artists'}).waitFor();
  const favorites = page.locator('.pick-grid').nth(1);
  await favorites.locator('.pick-song').first().waitFor({timeout:30000});
  await page.waitForFunction(()=>document.querySelectorAll('.pick-grid:nth-child(2) .pick-song').length===9);
  t.diagnostic('Cold-start artist grid '+await favorites.locator('.pick-song').count());
  for(const [width,height] of [[390,844],[820,1060],[1024,768],[1440,900]]){
    await page.setViewportSize({width,height});
    await page.waitForTimeout(180);
    const layout=await page.evaluate(()=>{
      const q=document.querySelector('.queue'),nav=document.querySelector('.side'),r=document.querySelector('.recs');
      return {width:document.documentElement.scrollWidth,nav:nav.getBoundingClientRect().width,
        clipped:r&&r.scrollHeight>r.clientHeight+2&&getComputedStyle(r).overflowY==='hidden',
        sidebar:q.getBoundingClientRect().left>document.querySelector('.go').getBoundingClientRect().right};
    });
    t.diagnostic(JSON.stringify(layout));
    assert.ok(layout.width<=width&&!layout.clipped);
    assert.equal(layout.sidebar,width>=1024);
  }
  await page.close();
  // Upload a locally generated test tone to the throwaway server.
  const code=docker('exec',name,'node','pair.cjs').toString().trim().split(' ').at(-1);
  const syncKey=randomBytes(32).toString('base64url');
  const post=async(action,data,secret)=>{
    const r=await fetch(base+'/hub/'+action,{method:'POST',headers:{'X-jPlay':'1',...(secret?{Authorization:'Bearer '+secret}:{})},body:JSON.stringify(data)});
    assert.equal(r.status,200);return r.json();
  };
  const {secret,library}=await post('pair',{code,syncKey});
  const denied=await fetch(base+'/hub/work',{method:'POST',headers:{'X-jPlay':'1',Authorization:'Bearer '+secret},body:JSON.stringify({enabled:false})});
  assert.equal(denied.status,403,'Android linking never grants server-wide controls');
  const video='abcdefghij9',url='https://music.youtube.com/watch?v='+video;
  const audio=docker('exec',name,'ffmpeg','-loglevel','error','-f','lavfi','-i','sine=frequency=220:duration=12','-f','webm','-c:a','libopus','pipe:1');
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  p.setDefaultTimeout(10500);
  p.on('pageerror',e=>t.diagnostic(e.stack.slice(0,335)));
  const linked=await p.request.post(base+'/hub/pair',{headers:{Origin:base,'X-jPlay':'guest'},data:{code:syncKey}});
  assert.equal(linked.status(),200);
  // Saved audio is opt-in even for a paired phone. Grant it only in the
  // disposable tmpfs instance after checking that the default rejects it.
  const upload=()=>fetch(base+'/hub/audio?u='+encodeURIComponent(url)+'&ext=webm',{method:'PUT',headers:{'X-jPlay':'1',Authorization:'Bearer '+secret},body:audio});
  assert.equal((await upload()).status,403);
  const password=randomBytes(32).toString('hex');
  execFileSync('docker',['exec','-i',name,'sh','-c','umask 077; cat > /data/.admin-password'],{input:password});
  const admin=data=>p.request.post(base+'/hub/admin',{headers:{Origin:base,'X-jPlay':'web'},data});
  assert.equal((await admin({action:'unlock',password})).status(),200);
  assert.equal((await admin({action:'work',allowSaved:true})).status(),200);
  assert.equal((await upload()).status,200);
  const range=await fetch(base+'/local-audio?apple=1&u='+encodeURIComponent(url),{headers:{Authorization:'Bearer '+secret,Range:'bytes=4-7'}});
  assert.equal(range.status,206);assert.equal(await range.text(),'ftyp');
  const track={provider:'ytmusic',platform_id:video,key:'ytmusic:'+video,title:'Test tone',artists:['Local'],artist:'Local',url,duration_s:12};
  const queue={seeds:[],playlist:null,result:{phase:'final',count:1,items:[{track,rank:1,score:1,reasons:[],added:true,playback:{embed:{provider:'ytmusic',url},open:[]},sources:[],characteristics:{},factors:{},weights:{},uncertainty:[]}],timings:{},audio:{},sources:{},transfer:{}}};
  const snapshot=await post('sync',{since:0,library,changes:{},events:[]},secret);
  await post('sync',{since:snapshot.rev,library,changes:{queue},events:[]},secret);
  await p.goto(base,{waitUntil:'domcontentloaded'});
  const [file]=await Promise.all([
    p.waitForEvent('download'),
    p.locator('.queue .rowdl').first().click(),
  ]);
  assert.match(file.suggestedFilename(),/^Test tone.*\.mp3$/);
  const bytes=require('node:fs').readFileSync(await file.path());
  assert.equal(bytes.subarray(0,3).toString(),'ID3');
  t.diagnostic('Local MP3 browser download '+bytes.length+' bytes');
  await p.locator('.queue .rec__art').first().click();
  await p.waitForFunction(()=>Array.from(document.querySelectorAll('audio')).some(a=>!a.paused&&a.currentTime>0.3));
  const state=await p.evaluate(()=>({playing:navigator.mediaSession?.playbackState,src:Array.from(document.querySelectorAll('audio')).some(a=>a.src.includes('local-audio'))}));
  t.diagnostic(JSON.stringify(state));assert.ok(state.src);assert.equal(state.playing,'playing');
  assert.deepEqual(errors,[]);
});
