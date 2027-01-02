'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomBytes,createHash}=require('node:crypto');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

// Use the server's directory selection but never start a download or open an
// external connection. A second worker in the same directory can read the file.
function createDownloads({cacheDir,onCacheEvent}){
  fs.mkdirSync(cacheDir,{recursive:true});
  const file=url=>path.join(cacheDir,createHash('sha256').update(url).digest('hex')+(url.endsWith('ziptest0001')?'.mp3':'.bin'));
  const localFile=url=>fs.existsSync(file(url))?file(url):null;
  let limitBytes=0;
  const health=()=>({tools:[],cache_limit_bytes:limitBytes});
  const sources=new Set();
  return {localFile,knownUrls:()=>sources.keys(),hasLocal:url=>!!localFile(url),busy:()=>false,pump(){},shutdown(){},health,updateReleases(){},
    handle({op,url,urls,limitGb,background}){
      if(op==='health')return health();
      if(op==='cache-config'){
        limitBytes=limitGb*1024**3;
        return {bytes:0,limitBytes};
      }
      if(op==='start'){
        if(background&&url.endsWith('cooldown001'))throw Object.assign(new Error('private'),{retryAt:Date.now()+90000});
        sources.add(url);
        fs.writeFileSync(file(url),'fixture:0123456789');
        onCacheEvent?.('cached',{url,bytes:18});
        return {ok:true,job:{id:'fixture-job'}};
      }
      if(op==='local-batch')return {items:Object.fromEntries(urls.map(u=>[u,{cached:!!localFile(u),kept:false}]))};
      if(op==='local'){
        const name=localFile(url);
        return {ok:true,cached:!!name,kept:false,running:false,file:name?{name:path.basename(name),bytes:fs.statSync(name).size}:null};
      }
      return {ok:true,tools:[],jobs:[]};
    }};
}

// Recreate the Dockerfile's flat /app layout on loopback and keep SQLite, the
// HTTP routes, session checks, URL validation and Range handling real.
async function fixture(t,webDir,lifecycle={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-linked-'));
  const copy=(from,file)=>fs.copyFileSync(path.join(from,file),path.join(dir,file));
  let child;
  async function stop(){
    if(child && child.exitCode===null && !child.signalCode){
      const exited=once(child,'exit');
      child.kill();
      await exited;
    }
  }
  t.after(async()=>{
    await stop();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  for(const name of ['radio','zip-archive','bridge','downloads','yt-cookies','hosts','metered','streams','jplay-fallback','hls','sc-hls'])
    copy(path.join(__dirname,'../discovery-demo/windows'),name+'.cjs');
  for(const file of fs.readdirSync(__dirname))
    if(['hub.js','replay-worker.js','recording-id.js','discovery-reserve.js','page-guard.js','apple-check.html','apple-check.css','apple-check.js'].includes(file)||(file.endsWith('.cjs')&&!file.endsWith('.test.cjs')&&file!=='engine.dist.cjs'))copy(__dirname,file);
  fs.writeFileSync(path.join(dir,'engine.dist.cjs'),"require('node:worker_threads').parentPort.postMessage({done:true,result:{items:[]}})");
  fs.mkdirSync(path.join(dir,'data'));
  if(!webDir){
    webDir=path.join(dir,'web');
    fs.mkdirSync(webDir);
    fs.writeFileSync(path.join(webDir,'index.html'),'<html><head></head><body></body></html>');
  }
  const entry=path.join(dir,'server.cjs');
  const original=fs.readFileSync(entry,'utf8');
  const root="const root='/data', web=path.resolve(__dirname,'web');";
  const listen="server.listen(4546,'0.0.0.0');";
  assert.ok(original.includes(root)&&original.includes(listen),'Check the disposable server paths and binding before starting');
  const catalog=lifecycle.catalog?.toString()||"async()=>{throw Error('Offline fixture')}";
  // Queue upload tests exercise the real private cache and ffprobe on
  // synthetic WAVs. No provider worker or external transport may run.
  const downloads=lifecycle.realCache?`
    const makeDownloads=require('./downloads.cjs').createDownloads;
    require('./downloads.cjs').createDownloads=options=>makeDownloads({...options,spawnImpl(){throw Error('Offline fixture')}});
    const makeScheduler=require('./background.cjs').background;
    require('./background.cjs').background=options=>{const bg=makeScheduler(options);bg.close();return bg};
  `:`require('./downloads.cjs').createDownloads=require(${JSON.stringify(__filename)}).createDownloads;`;
  const streamStub=lifecycle.streamServe?`require('./streams.cjs').createStreams=()=>({serve:(${lifecycle.streamServe.toString()})});`:'';
  const offline=downloads+'\n'+streamStub+`require('./bridge.cjs').request=(${catalog});`;
  const mock=lifecycle.youtube?"require('./google-http.cjs').googleRequest=("+lifecycle.youtube.toString()+");":'';
  // Delay only the synthetic fixture body. HEAD, access checks and
  // Range handling still run through the production server.
  let source=original;
  // Simulate an eviction and immediate refill at the exact point that
  // the response starts reading. The old and new files have equal lengths.
  if(lifecycle.swapOnRead)source=`
    {
      const io=require('node:fs'),stream=io.createReadStream;
      io.createReadStream=function(file,options){
        if(typeof file==='string'&&file.endsWith('.bin')&&!io.existsSync(file+'.old')){
          io.renameSync(file,file+'.old');
          io.writeFileSync(file,'fixture:9876543210');
        }
        return stream.call(this,file,options);
      };
    }
  `+source;
  if(lifecycle.silence){
    fs.writeFileSync(path.join(dir,'silence.wav'),lifecycle.silence);
    source=source.replaceAll('return await send(req,res,media);',
      "if(!media)fail(404);if(req.method==='GET')await new Promise(r=>setTimeout(r,950));return await send(req,res,path.join(__dirname,'silence.wav'));");
  }
  fs.writeFileSync(entry,offline+'\n'+mock+'\n'+source
    .replace(root,`const root=path.join(__dirname,'data'), web=${JSON.stringify(webDir)};`)
    .replace(listen,"server.listen(0,'127.0.0.1',()=>process.send(server.address().port));"));
  lifecycle.data=path.join(dir,'data');
  lifecycle.restart=async edit=>{
    await stop();
    if(edit){
      const db=new (require('node:sqlite').DatabaseSync)(path.join(lifecycle.data,'jplay.db'));
      try{edit(db)}finally{db.close()}
    }
    child=fork(entry,[],{cwd:dir,execArgv:[],env:{NODE_ENV:'test',JPLAY_ADMIN_PASSWORD:lifecycle.admin||'',
      ...(lifecycle.realCache?{PATH:process.env.PATH}:{})},stdio:['ignore','ignore','inherit','ipc']});
    const port=await new Promise((resolve,reject)=>{
      child.once('message',resolve);
      child.once('error',reject);
      child.once('exit',()=>reject(Error('Disposable server stopped before listening')));
    });
    return 'http://127.0.0.1:'+port;
  };
  return lifecycle.restart();
}
module.exports={fixture,createDownloads};

if(require.main===module)test('Safari without AbortSignal.timeout retries guest and loader checks, never a download',async()=>{
  const window={},calls=new Map();
  const context={
    window,AbortSignal:{},AbortController,setTimeout,clearTimeout,
    document:{currentScript:{dataset:{mode:'guest'}},documentElement:{classList:{add(){}}}},
    fetch:async(route,options)=>{
      const op=JSON.parse(options.body).op||route;
      calls.set(op,(calls.get(op)||0)+1);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.headers['X-jPlay'],'guest');
      if(calls.get(op)===1){
        if(op==='local-batch')return Response.json({error:'busy'},{status:503});
        throw Error('connection reset');
      }
      return Response.json({ok:true});
    },
  };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'hub.js'),'utf8'),context);
  const post=p=>new Promise(resolve=>{
    window.__awDl=(_,json)=>resolve(JSON.parse(json));
    window.AirwaveNative.downloads(1,JSON.stringify(p));
  });
  assert.deepEqual(await post({op:'hub',action:'guest-start'}),{ok:true});
  for(const op of ['local-batch','cache-config','local'])assert.deepEqual(await post({op}),{ok:true});
  assert.deepEqual(await post({op:'start'}),{error:'Music server unavailable'});
  assert.deepEqual([...calls.values()],[2,2,2,2,1]);
});

if(require.main===module)test('an old guest request cannot reload over a single-code queue import',async()=>{
  const requests=[];
  let reloads=0;
  const window={};
  const context={
    window,AbortSignal,location:{reload:()=>reloads++},
    document:{currentScript:{dataset:{mode:'guest'}},documentElement:{classList:{add(){}}}},
    fetch:(route,options)=>new Promise(resolve=>requests.push({route,options,resolve})),
  };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'hub.js'),'utf8'),context);
  const post=(id,body)=>new Promise(resolve=>{
    const previous=window.__awDl;
    window.__awDl=(n,json)=>n===id?resolve(JSON.parse(json)):previous?.(n,json);
    window.AirwaveNative.downloads(id,JSON.stringify(body));
  });
  const background=post(1,{op:'health'});
  const ticket=post(2,{op:'hub',action:'ticket'});
  requests[1].resolve(Response.json({upgraded:true,mode:'account-example'}));
  await ticket;
  requests[0].resolve(Response.json({error:'stale guest'},{status:409}));
  await background;
  assert.equal(reloads,0);
  const sync=post(3,{op:'hub',action:'sync'});
  assert.equal(requests[2].options.headers['X-jPlay'],'account-example');
  requests[2].resolve(Response.json({error:'expired'},{status:401}));
  await sync;
  assert.equal(reloads,1);
});

const key=()=>randomBytes(32).toString('base64url');
const url='https://music.youtube.com/watch?v=fixture0001';
async function browser(base){
  const page=await fetch(base);
  assert.equal(page.status,200);
  await page.text();
  return {origin:base,'X-jPlay':'guest',cookie:cookie(page)};
}
function cookie(reply){
  const value=reply.headers.get('set-cookie')?.split(';')[0];
  assert.ok(value?.startsWith('jp='));
  return value;
}

if(require.main===module)test('rotating from Windows revokes Android and the browser, and phone logout revokes Windows',async t=>{
  const base=await fixture(t);
  async function post(headers,action,body={},status=200){
    const response=await fetch(base+'/hub/'+action,{method:'POST',headers,body:JSON.stringify(body)});
    assert.equal(response.status,status,action);
    if(status!==200){await response.text();return}
    const data=await response.json();
    if(response.headers.has('set-cookie')){
      headers.cookie=cookie(response);
      headers['X-jPlay']=data.mode||'web';
    }
    return data;
  }
  const owner=await browser(base),login={name:'Music fan',password:key()};
  await post(owner,'account',{action:'register',...login});
  const phone=async user=>{
    const {code}=await post(user,'ticket');
    const {secret}=await post({'X-jPlay':'1'},'pair',{code,syncKey:key()});
    return {'X-jPlay':'1',Authorization:'Bearer '+secret};
  };
  const android=await phone(owner);
  let saved;
  const desktop=require('../discovery-demo/windows/desktop-hub.cjs').createDesktopHub({
    file:'memory',fs:{existsSync:()=>!!saved,readFileSync:()=>saved,writeFileSync:(_,data)=>{saved=data},rmSync:()=>{saved=null}},
    safeStorage:{isEncryptionAvailable:()=>true,encryptString:value=>value,decryptString:value=>value}
  });
  const connect=()=>desktop.send({action:'native-login',payload:{url:base,...login}});
  await connect();
  const library=desktop.scope();
  const replacement=await desktop.send({action:'refresh-code'});
  assert.ok(replacement.ok&&replacement.code.length===43);
  await post(android,'info',{},401);
  await post(owner,'info',{},401);
  const viewer=await browser(base);
  await post(viewer,'pair',{code:replacement.code});
  await post(viewer,'refresh-code',{},403);
  const back=await browser(base);
  await post(back,'account',{...login,action:'login'});
  const mobile=await phone(back);
  const next=await post(mobile,'refresh-code');
  assert.ok(next.ok);
  assert.equal((await desktop.send({action:'info'})).connected,false);
  assert.equal(desktop.scope(),'');
  await connect();
  assert.ok(desktop.scope()===library);
  assert.ok((await post(mobile,'signout-all')).ok);
  await post(mobile,'info',{},401);
  assert.equal((await desktop.send({action:'info'})).connected,false);
  await post(await browser(base),'pair',{code:next.code},401);
  await connect();
  assert.equal((await desktop.send({action:'signout-all'})).ok,true);
  assert.equal(desktop.scope(),'');
});

if(require.main===module)test('progressive audio forwards the song URL and byte range independently of Apple queues',async t=>{
  const base=await fixture(t,null,{streamServe:async(req,source)=>{
    if(req.headers.get('range')==='bytes=4-7')return new Response('TAIL',{status:206,headers:{'Content-Range':'bytes 4-7/8'}});
    if(req.headers.get('range')!=='bytes=0-3'||req.method!=='GET'||req.signal.aborted)return new Response(null,{status:416});
    return new Response(source.includes('music.youtube.com')?'MUSI':'VIDE',{status:206,headers:{'Content-Range':'bytes 0-3/8'}});
  }});
  const headers={...await browser(base),Range:'bytes=0-3'};
  for(const [source,expected] of [[url,'MUSI'],[url.replace('music.','www.'),'VIDE']]){
    const r=await fetch(base+'/stream-audio?u='+encodeURIComponent(source),{headers});
    assert.equal(r.status,206);
    assert.equal(r.headers.get('content-range'),'bytes 0-3/8');
    assert.equal(await r.text(),expected);
  }
  assert.equal((await fetch(base+'/stream-audio?u='+encodeURIComponent('http://localhost/private'),{headers})).status,400);
  const first = await browser(base);
  const prepared = await fetch(base+'/hub/downloads',{method:'POST',headers:first,body:JSON.stringify({op:'start',url,tool:'yt-dlp',cache:true})});
  assert.equal(prepared.status,200);
  for (const source of [url,url.replace('music.','www.')]) {
    const r=await fetch(base+'/stream-audio?u='+encodeURIComponent(source),{headers:{...first,Range:'bytes=8-11'}});
    assert.equal(r.status,206);
    assert.equal(await r.text(),'0123');
  }
  // An in-flight listener must finish the original representation even if
  // a different encoding lands in this guest's library between ranges.
  const route=base+'/stream-audio?u='+encodeURIComponent(url);
  await fetch(base+'/hub/downloads',{method:'POST',headers,body:JSON.stringify({op:'start',url,tool:'yt-dlp',cache:true})});
  assert.equal(await (await fetch(route,{headers:{...headers,Range:'bytes=4-7'}})).text(),'TAIL');
  assert.equal(await (await fetch(route,{headers:{...headers,Range:'bytes=0-3'}})).text()!=='MUSI',true);
  // A second guest cannot read the prepared file.
  const unlinked={...await browser(base),Range:'bytes=0-3'};
  assert.equal(await (await fetch(base+'/stream-audio?u='+encodeURIComponent(url),{headers:unlinked})).text(),'MUSI');
});

if(require.main===module)test('a cache replacement cannot switch a promised range to another file before the first read',async t=>{
  const base=await fixture(t,null,{swapOnRead:true});
  const headers=await browser(base);
  const prepared=await fetch(base+'/hub/downloads',{method:'POST',headers,body:JSON.stringify({op:'start',url,tool:'yt-dlp',cache:true})});
  assert.equal(prepared.status,200);
  const range=()=>fetch(base+'/local-audio?u='+encodeURIComponent(url),{headers:{...headers,Range:'bytes=8-11'}});
  const first=await range();
  assert.equal(first.status,206);
  assert.equal(await first.text(),'0123');
  const next=await range();
  assert.equal(next.status,206);
  assert.equal(await next.text(),'9876');
});

if(require.main===module)test('background cooldown reaches the browser without reloading the current session',async t=>{
  const base=await fixture(t),headers=await browser(base);
  const window={};
  let reloads=0;
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'hub.js'),'utf8'),{
    window,AbortSignal,location:{reload:()=>reloads++},
    document:{currentScript:{dataset:{mode:'guest'}},documentElement:{classList:{add(){}}}},
    fetch:(route,options)=>fetch(base+route,{...options,headers:{...options.headers,...headers}}),
  });
  const start=background=>new Promise(resolve=>{
    window.__awDl=(_,json)=>resolve(JSON.parse(json));
    window.AirwaveNative.downloads(1,JSON.stringify({op:'start',url:url.replace('fixture0001','cooldown001'),tool:'yt-dlp',cache:true,background}));
  });
  const before=Date.now();
  const {retryAt,...deferred}=await start(true);
  assert.deepEqual(deferred,{job:null,error:'Background retry deferred.'});
  assert.ok(retryAt>=before+90000&&retryAt<=Date.now()+90000);
  assert.ok((await start(false)).job.id);
  assert.equal(reloads,0);
});

if(require.main===module)test('guest queue audio survives a restart until the guest actually expires',async t=>{
  const lifecycle={};
  let base=await fixture(t,undefined,lifecycle);
  const headers=await browser(base);
  const dir=path.join(lifecycle.data,'Guests',createHash('sha256').update(headers.cookie.slice(3)).digest('hex'));
  const response=await fetch(base+'/hub/downloads',{method:'POST',headers,body:JSON.stringify({op:'start',url,tool:'yt-dlp',cache:true})});
  assert.equal(response.status,200);
  assert.ok(fs.existsSync(dir));
  base=await lifecycle.restart();
  const audio=()=>fetch(base+'/local-audio?u='+encodeURIComponent(url),{headers:{cookie:headers.cookie,range:'bytes=8-11'}});
  assert.equal(await (await audio()).text(),'0123');
  base=await lifecycle.restart(db=>db.exec('UPDATE sessions SET seen=0'));
  assert.equal((await audio()).status,401);
  assert.equal(fs.existsSync(dir),false);
});

if(require.main===module)test('a direct browser cache fill wakes a linked phone without waiting for a queue edit',async t=>{
  const base=await fixture(t),web=await browser(base);
  const post=async(headers,route,input)=>{
    const response=await fetch(base+'/hub/'+route,{method:'POST',headers,body:JSON.stringify(input),signal:AbortSignal.timeout(5000)});
    assert.equal(response.status,200,route);
    const result=await response.json();
    if(response.headers.has('set-cookie')){
      headers.cookie=cookie(response);
      headers['X-jPlay']=result.mode||'web';
    }
    return result;
  };
  const syncKey=key();
  const {library,secret}=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+secret};
  await post(web,'pair',{code:syncKey});
  const queue={result:{items:[{track:{key:'song',url}}]}};
  const sync={library,since:0,events:[],changes:{queue},wantSources:true};
  const initial=await post(phone,'sync',sync);
  assert.deepEqual(initial.cachedSources,[]);
  const poll={library,action:'poll',client:'phone-test',compact:true,watchQueue:{rev:0,order:0,playback:0,sync:0}};
  const before=await post(phone,'playhead',poll);
  const watch=post(phone,'playhead',{...poll,watchQueue:{rev:before.queueRev,order:before.queueOrderVersion,
    playback:before.revision,sync:before.syncVersion}});
  await post(web,'downloads',{op:'start',url,tool:'yt-dlp',cache:true});
  const after=await watch;
  assert.ok(after.syncVersion>before.syncVersion);
  assert.equal(after.queueRev,before.queueRev);
  const ready=await post(phone,'sync',{...sync,since:initial.rev,changes:{},wantSources:initial.sourceVersion});
  assert.deepEqual(ready.cachedSources,[['song',url]]);
});

if(require.main===module)for(const registered of [true,false]){
  test((registered?'registered':'upgraded guest')+' browser shares a private queue and cache only with linked sessions',{timeout:20000},async t=>{
    const lifecycle={};
    let base=await fixture(t,undefined,lifecycle);
    const owner=await browser(base),other=await browser(base);
    async function post(headers,route,input={},status=200){
      const response=await fetch(base+'/hub/'+route,{method:'POST',headers,body:JSON.stringify(input)});
      assert.equal(response.status,status,route+' HTTP '+response.status);
      const data=await response.json();
      if(response.headers.has('set-cookie')){
        headers.cookie=cookie(response);
        headers['X-jPlay']=data.mode||'web';
      }
      return data;
    }
    const limit=async()=> (await post(owner,'downloads',{op:'cache-config',limitGb:2})).limitBytes;
    const workerLimit=async()=> (await post(owner,'downloads',{op:'health'})).cache_limit_bytes;
    assert.equal(await workerLimit(),1024**3);
    assert.equal(await limit(),1024**3);
    const before=owner.cookie;
    const beforeLink='https://music.youtube.com/watch?v=fixture0003';
    await post(owner,'downloads',{op:'start',url:beforeLink,tool:'yt-dlp',cache:true});
    if(registered)await post(owner,'account',{action:'register',name:'Listener',password:key()});
    else{
      const upgraded=await post(owner,'ticket');
      assert.equal(upgraded.upgraded,true);
      assert.ok(!upgraded.code);
    }
    assert.ok(owner.cookie!==before && owner['X-jPlay'].startsWith('account-'));
    assert.equal(await workerLimit(),300*1024**3,'The existing worker adopts the Docker limit when its guest signs in');
    assert.equal(await limit(),300*1024**3,'The client cannot replace the server quota');
    const {library}=await post(owner,'info');
    const sync=(headers,since=0,changes={},status=200)=>post(headers,'sync',{library,since,changes,events:[]},status);
    const queue={seeds:[],result:{phase:'final',items:[{track:{key:'fixture',title:'Test row',url}}]}};
    await post(other,'queue-work',{library,automatic:true,preload:true},403);
    await post(owner,'queue-work',{library:'wrong',automatic:true,preload:true},400);
    // Do not let the background timer cache the deliberately missing URL
    // between the initial grant and the request that disables queue work.
    await post(owner,'sync',{library,since:0,changes:{},events:[],queueWork:{automatic:true,preload:true}});
    await post(owner,'queue-work',{library,automatic:false,preload:false});
    await sync(owner,0,{queue});
    const {code}=await post(owner,'ticket');
    assert.ok(code&&library);
    const syncKey=key();
    const paired=await post({'X-jPlay':'1'},'pair',{code,syncKey});
    assert.ok(paired.secret&&paired.personal&&paired.library===library);
    await post({'X-jPlay':'1'},'pair',{code,syncKey:key()},401);
    const phone={'X-jPlay':'1',authorization:'Bearer '+paired.secret};
    for(const address of ['imported:phone','file:///private/example','https://example.invalid/album']){
      assert.deepEqual(await post(owner,'downloads',{op:'local',url:address}),
        {file:null,cached:false,kept:false,running:false});
    }
    await post(owner,'downloads',{op:'local'},400);
    await post(owner,'downloads',{op:'start',url:'imported:phone',tool:'yt-dlp',cache:true},400);
    const initial=await sync(phone);
    assert.deepEqual(initial.records.queue,queue);
    assert.equal(initial.profile,undefined);
    if(registered){
      const changes={library,since:initial.rev,changes:{},events:[],profileIcon:''};
      await post(owner,'avatar',{avatar:'pixels:'+Buffer.alloc(96*96*4,128).toString('base64')});
      const {profile}=await post(phone,'sync',changes);
      assert.equal(profile.name,'Listener');
      assert.match(profile.png,/^iVBORw0KGgo/);
      assert.deepEqual(Object.keys(profile).sort(),['avatar','name','png']);
      assert.equal((await post(owner,'sync',changes)).profile,undefined);
      changes.profileIcon=profile.avatar;
      assert.equal((await post(phone,'sync',changes)).profile.png,undefined);
      await post(owner,'avatar',{avatar:'wave'});
      assert.deepEqual((await post(phone,'sync',changes)).profile,{name:'Listener',avatar:'wave'});
    }
    queue.result.items.push({track:{key:'second',title:'Second row'}});
    const fromPhone=await sync(phone,initial.rev,{queue});
    const fromBrowser=await sync(owner);
    assert.deepEqual(fromBrowser.records.queue,queue);
    queue.result.items.reverse();
    await sync(owner,fromBrowser.rev,{queue});
    assert.deepEqual((await sync(phone,fromPhone.rev)).records.queue,queue);

    async function range(headers,status,source=url){
      const response=await fetch(base+'/local-audio?u='+encodeURIComponent(source),{headers:{...headers,range:'bytes=8-11'}});
      assert.equal(response.status,status,'local-audio HTTP '+response.status);
      const body=await response.text();
      if(status===206){
        assert.equal(response.headers.get('content-range'),'bytes 8-11/18');
        assert.equal(body,'0123');
      }
    }
    await range(phone,404);
    assert.equal((await fetch(base+'/local-audio?u='+encodeURIComponent(url),{headers:phone})).status,404);
    await range(phone,206,beforeLink);
    await range(other,404,beforeLink);
    base=await lifecycle.restart(db=>db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('server_limits_v4',JSON.stringify({limitGb:4})));
    owner.origin=other.origin=base;
    assert.equal(await workerLimit(),4*1024**3);
    assert.equal(await limit(),4*1024**3);
    await range(phone,206,beforeLink);
    await post(owner,'downloads',{op:'start',url,tool:'yt-dlp',cache:true});
    await range(owner,206);
    await range(phone,206);
    await range(other,404);
    const {DatabaseSync}=require('node:sqlite');
    const telemetry=new DatabaseSync(path.join(lifecycle.data,'jplay.db'),{readOnly:true});
    try{
      const hits=telemetry.prepare("SELECT track,bytes FROM preload_events WHERE action='android-range'").all();
      assert.equal(hits.length,3,'Only successful native GET ranges appear in the log');
      assert.ok(hits.every(e=>e.bytes===4&&/^[a-f0-9]{8}$/.test(e.track)));
      const misses=telemetry.prepare("SELECT event FROM user_events WHERE source='server' AND event LIKE 'audio-cache miss%' ORDER BY id").all();
      assert.deepEqual(misses.map(row=>row.event),['audio-cache miss 404 android-range','audio-cache miss 404 android-file']);
    }finally{telemetry.close()}
    // Source matches move independently of queue edits and are omitted on repeat polls.
    const cursor={library,since:(await sync(phone)).rev,changes:{},events:[]};
    const cachedSources=[['fixture',url],['missing','https://music.youtube.com/watch?v=missing0001'],
      ['private',url+'&token=private'],['local','file:///tmp/example']];
    const written=await post(owner,'sync',{...cursor,cachedSources});
    assert.equal(written.rev,cursor.since);
    const hints=await post(phone,'sync',{...cursor,wantSources:true});
    assert.deepEqual(hints.cachedSources,[['fixture',url]]);
    assert.ok(hints.sourceVersion);
    assert.deepEqual(hints.records,{});
    assert.equal((await post(phone,'sync',{...cursor,wantSources:hints.sourceVersion})).cachedSources,undefined);
    // A client with a saved public www watch link sees the same bytes,
    // including after a server restart. A different library still misses.
    const alias=url.replace('music.','www.'),signed=alias+'&token=private';
    await range(phone,206,alias);
    await range(owner,206,alias);
    await range(other,404,alias);
    await range(owner,404,signed);
    const details=await post(owner,'downloads',{op:'local',url:alias});
    assert.equal(details.file.bytes,18);
    assert.equal(details.cached,true);
    assert.equal((await post(other,'downloads',{op:'local',url:alias})).file,null);
    const facts=await post(owner,'downloads',{op:'local-batch',urls:[alias,signed]});
    assert.equal(facts.items[alias].cached,true);
    assert.equal(facts.items[signed].cached,false);
    assert.equal((await post(phone,'preload',{urls:[alias]})).count,0);
    const reused=await post(owner,'downloads',{op:'start',url:alias,cache:true,tool:'yt-dlp'});
    assert.equal(reused.job,null);
    assert.equal(reused.file.bytes,18);
    const next='https://music.youtube.com/watch?v=fixture0002';
    assert.deepEqual(await post(phone,'work'),{personal:true,enabled:true,savedCopy:true,allowSaved:false});
    const deferred=Array.from({length:11},(_,i)=>'https://soundcloud.com/test/'+i+'cooldown001');
    assert.equal((await post(phone,'preload',{urls:[url,...deferred,next,next]})).count,1);
    assert.equal((await post(phone,'preload',{urls:[next]})).count,0);
    await range(owner,206,next);
    await range(phone,206,next);
    await range(other,404,next);
    await post(other,'account',{action:'register',name:'Other listener',password:key()});
    await range(other,404);
    if(registered){
      const viewer=await browser(base);
      await post(viewer,'pair',{code:syncKey});
      const updated=key();
      assert.deepEqual(await post(viewer,'password',{password:updated}),{ok:true});
      await post(viewer,'profile',{action:'signin',password:key()},403);
      assert.deepEqual(await post(viewer,'profile',{action:'signin',password:updated}),{ok:true});
    }
    await post(owner,'disconnect');
    await range(phone,401);
    await sync(phone,0,{},401);
    await range(owner,206);
  });
}
