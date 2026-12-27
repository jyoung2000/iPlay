'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {youtubeLibrary,catalogWaitMs}=require('./youtube-library.cjs');
const {googleLookup,googleRequest}=require('./google-http.cjs');
const {fixture}=require('./linked-audio.test.cjs');
const {createMatching}=require('./youtube-matches.cjs');
const key=()=>randomBytes(32).toString('base64url');
const url='https://music.youtube.com/watch?v=fixture0001';
const item={track:{key:'example',artist:'Studio',title:'Quiet',duration:120}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function catalogFixture(t,request,now,report){
  const root=fs.mkdtempSync(path.join(tmpdir(),'jplay-youtube-'));
  let db;
  t.after(()=>{db?.close();fs.rmSync(root,{recursive:true,force:true})});
  return ()=>{
    db?.close();
    db=new DatabaseSync(path.join(root,'test.db'));
    return youtubeLibrary(db,root,request,now,report);
  };
}

test('Google DNS shares only simultaneous lookups and refuses non-public or redirected destinations',async()=>{
  let calls=0;
  const lookup=googleLookup({resolve4:async()=>++calls===1?['1.1.1.1']:['1.1.1.1','127.0.0.1']});
  const run=all=>new Promise((resolve,reject)=>lookup('youtube.googleapis.com',{all},
    (err,value)=>err?reject(err):resolve(value)));
  assert.deepEqual(await Promise.all([run(true),run(false)]),[[{address:'1.1.1.1',family:4}],'1.1.1.1']);
  assert.equal(calls,1);
  await assert.rejects(run(true),/public address/);
  const v6=googleLookup({resolve4:async()=>[],resolve6:async()=>['2606:4700:4700::1111']});
  assert.equal(await new Promise((resolve,reject)=>v6('oauth2.googleapis.com',{},
    (err,_,family)=>err?reject(err):resolve(family))),6);
  for(const address of ['https://example.org/token','http://youtube.googleapis.com/youtube/v3/search',
    'https://youtube.googleapis.com:444/youtube/v3/search','https://oauth2.googleapis.com/token']){
    await assert.rejects(googleRequest(address,{}),/Unexpected Google endpoint/);
  }
});

test('a cold catalog shares one refresh, then gives search and details independent deadlines',async t=>{
  const deadlines=new Map(),logs=[];
  t.mock.method(AbortSignal,'timeout',ms=>{
    const controller=new AbortController();
    deadlines.set(controller.signal,{controller,ms});
    return controller.signal;
  });
  const signals=[];
  let refreshed=0,finish;
  const open=catalogFixture(t,async(address,{signal,body})=>{
    if(body?.get('code')){
      return Response.json({access_token:key(),refresh_token:key(),scope:'https://www.googleapis.com/auth/youtube.readonly',expires_in:3600});
    }
    signals.push(signal);
    if(body){
      refreshed++;
      await new Promise(resolve=>{finish=resolve});
      return Response.json({access_token:key(),expires_in:3600});
    }
    if(address.includes('/search?')){
      // Model a completed search whose original deadline expires before details arrive.
      deadlines.get(signal).controller.abort();
      return Response.json({items:[{id:{videoId:'fixture0001'}}]});
    }
    signal.throwIfAborted();
    return Response.json({items:[{id:'fixture0001',status:{privacyStatus:'public',uploadStatus:'processed'},
      snippet:{title:'Example',channelTitle:'Studio',channelId:'UC'+'1'.repeat(22)},contentDetails:{duration:'PT2M'}}]});
  },undefined,event=>logs.push(event));
  const admin=open();
  admin.configure({clientId:'test.apps.googleusercontent.com',clientSecret:key()});
  const {url,binding}=admin.catalogAccount('connect','https://fixture.test','session');
  const params=new URL(url).searchParams;
  params.set('code','fixture');
  await admin.callback(params,binding,'fixture.test',()=>true);
  const service=open();
  const pending=Promise.all([service.search('query one'),service.search('query two')]);
  await tick();
  assert.equal(refreshed,1);
  finish();
  const results=await pending;
  assert.deepEqual(results.map(rows=>rows.length),[1,1]);
  assert.equal(new Set(signals).size,5);
  const budgets=signals.map(signal=>deadlines.get(signal).ms);
  assert.ok(catalogWaitMs>budgets[0]+budgets[1]+budgets[3]);
  assert.equal(logs.filter(e=>e.stage==='refresh'&&e.status===200).length,1);
  for(const event of logs)assert.deepEqual(Object.keys(event).sort(),['ms','stage','status']);
});

test('timeouts and provider denials get safe diagnostics without automatic quota retries',async t=>{
  const events=[];
  let n=0,time=Date.now();
  const lib=catalogFixture(t,async()=>{
    if(++n===1)throw new DOMException('private input','TimeoutError');
    return Response.json({error:'private input'},{status:403});
  },()=>time,e=>events.push(e))();
  lib.configure({apiKey:key(),publicCatalog:true});
  assert.deepEqual(await lib.search('private input'),[]);
  time+=60001;
  assert.deepEqual(await lib.search('private input'),[]);
  assert.equal(n,2);
  assert.deepEqual(events.map(e=>e.status),['timeout',403]);
  assert.doesNotMatch(JSON.stringify(events),/private input/);
});

test('key-only public search returns sanitized, verified public music to every session',async t=>{
  const calls=[],apiKey=key();
  const ids=['fixture0001','fixture0002','fixture0003','fixture0004','fixture0005','fixture0006'];
  const open=catalogFixture(t,async(address,options)=>{
    calls.push({url:new URL(address),options});
    if(calls.at(-1).url.pathname.endsWith('/search'))return Response.json({items:ids.slice(0,-1).map(videoId=>({id:{videoId}}))});
    return Response.json({items:ids.map((id,i)=>({
      id,status:{privacyStatus:['public','private','unlisted','public','public','public'][i],uploadStatus:i===3?'failed':'processed'},
      snippet:{channelTitle:'Studio',channelId:'UC'+'1'.repeat(22),title:'Example Mashup',liveBroadcastContent:i===4?'live':'none',
        publishedAt:'2026-01-02T00:00:00Z',description:'private details',thumbnails:{high:{url:'https://example.invalid'}}},
      contentDetails:{duration:'PT3M5S'},other:apiKey
    }))});
  });
  const service=open();
  assert.throws(()=>service.configure({publicCatalog:true}));
  assert.throws(()=>service.configure({publicCatalog:1}));
  service.configure({apiKey});
  assert.equal(service.publicEnabled(),false);
  assert.deepEqual(await service.search('Example Mashup'),[]);
  assert.equal(calls.length,0);
  assert.deepEqual(service.configure({publicCatalog:true}),{key:true,oauth:false,publicCatalog:true});
  const fresh=open();
  assert.equal(fresh.publicEnabled(),true);
  const [first,second]=await Promise.all([fresh.search('Example Mashup'),fresh.search(' example   mashup ',1)]);
  assert.deepEqual(first,[{id:ids[0],title:'Example Mashup',channelTitle:'Studio',channelId:'UC'+'1'.repeat(22),publishedAt:'2026-01-02T00:00:00.000Z',
    duration:185,thumbnail:'https://i.ytimg.com/vi/fixture0001/hqdefault.jpg'}]);
  assert.deepEqual(first,second);
  assert.deepEqual(await fresh.search('Example Mashup'),first);
  assert.equal(calls.length,2);
  assert.equal(calls[0].url.searchParams.get('type'),'video');
  assert.equal(calls[0].url.searchParams.get('videoCategoryId'),'10');
  for(const {url,options} of calls){
    assert.equal(url.origin,'https://youtube.googleapis.com');
    assert.ok(!url.href.includes(apiKey));
    assert.deepEqual(options.headers,{'X-Goog-Api-Key':apiKey});
    assert.equal(options.redirect,'error');
  }
  fresh.configure({publicCatalog:false});
  assert.deepEqual(await fresh.search('Example Mashup'),[],'disabling access invalidates cached results');
  fresh.configure({publicCatalog:true});
  fresh.configure({apiKey:''});
  assert.equal(fresh.publicEnabled(),false);
  fresh.configure({apiKey:key()});
  assert.equal(fresh.publicEnabled(),false,'replacing a removed key requires fresh consent');
});

test('quota guards survive restarts and a revoked key cannot finish a pending search',async t=>{
  let reply,calls=0,time=Date.parse('2026-01-02T22:00:00Z');
  const open=catalogFixture(t,async()=>{
    calls++;
    if(calls===1)return new Promise(resolve=>{reply=resolve});
    return Response.json({items:[]});
  },()=>time);
  const initial=open();
  initial.configure({apiKey:key(),publicCatalog:true});
  const pending=initial.search('obsolete');
  initial.configure({apiKey:key()});
  reply(Response.json({items:[{id:{videoId:'fixture0001'}}]}));
  assert.deepEqual(await pending,[]);
  assert.equal(calls,1,'rotation prevents a second request with the old key');
  for(let i=0;i<7;i++)await initial.search('test '+i);
  const restarted=open();
  await restarted.search('minute limit');
  assert.equal(calls,8);
  for(let i=8;i<90;i++){
    if(i%8===0)time+=60001;
    await restarted.search('test '+i);
  }
  assert.equal(calls,90);
  time+=3600000;
  await open().search('daily limit');
  assert.equal(calls,90);
  time=Date.parse('2026-01-03T08:00:01Z');
  await open().search('next day');
  assert.equal(calls,91);
});

test('YouTube matching is nonblocking, library-scoped, exact, and checks disk again after eviction',async()=>{
  let stored=true,now=0,calls=0;
  const batch=Array.from({length:51},(_,i)=>url.slice(0,-4)+String(i+1).padStart(4,'0'));
  const worker={knownUrls:()=>batch,hasLocal:()=>stored};
  const state={db:{prepare:()=>({get:()=>({body:JSON.stringify({result:{items:[item,
    {track:{...item.track,key:'other',artist:'Different'}},{track:{...item.track,key:'long',duration:127}},
    {track:{...item.track,key:'edit',version:'live'}}]}})})})}};
  const match=createMatching(async(id,ids)=>{
    calls++;assert.ok(ids.length<=50);
    if(id==='private')throw Error('Offline');
    return [{id:ids[0],snippet:{title:'Quiet',channelTitle:'Studio - Topic'},contentDetails:{duration:'PT2M'}}];
  },()=>now);
  assert.deepEqual(match.find('public',state,worker,false),[]);
  await tick();
  assert.equal(calls,0,'web sync must not start a provider lookup');
  assert.deepEqual(match.find('public',state,worker),[]);
  assert.deepEqual(match.find('public',state,worker),[]);
  await tick();
  assert.equal(calls,1);
  assert.deepEqual(match.find('public',state,worker),[['example',url]]);
  assert.deepEqual(match.find('private',state,worker),[]);
  await tick();
  assert.deepEqual(match.find('private',state,worker),[]);
  assert.equal(calls,2);
  stored=false;
  assert.deepEqual(match.find('public',state,worker),[]);
  stored=true;now=3500;
  assert.deepEqual(match.find('public',state,worker,false),[['example',url]]);
  await tick();
  assert.equal(calls,2,'a browser cannot request another metadata batch');
  match.find('public',state,worker);await tick();
  assert.deepEqual(match.find('public',state,worker),[],'ambiguous duplicate matches never win');
});

test('admin Google account picker authorizes only public catalog results, without an API key or personal grant',async t=>{
  const lifecycle={admin:key(),youtube:async(address,options)=>{
    if(address==='https://oauth2.googleapis.com/token'){
      const refresh=options.body.get('refresh_token');
      if(refresh?refresh!=='server-refresh':!options.body.get('code_verifier'))throw Error('Unexpected exchange');
      return Response.json({scope:'https://www.googleapis.com/auth/youtube.readonly',access_token:'server-access',refresh_token:'server-refresh',expires_in:3600});
    }
    if(options.headers.Authorization!=='Bearer server-access'||options.headers['X-Goog-Api-Key'])throw Error('Unexpected credential');
    const ids=['fixture0001','fixture0002'];
    if(new URL(address).pathname.endsWith('/search'))return Response.json({items:ids.map(videoId=>({id:{videoId}}))});
    return Response.json({items:ids.map((id,i)=>({id,status:{privacyStatus:i?'private':'public',uploadStatus:'processed'},
      snippet:{title:'Fixture',channelTitle:'Studio',channelId:'UC'+'1'.repeat(22)},contentDetails:{duration:'PT2M'}}))});
  }};
  let base=await fixture(t,null,lifecycle);
  const guest=async()=>({'X-jPlay':'guest',cookie:(await fetch(base)).headers.get('set-cookie').split(';')[0]});
  const a=await guest(),b=await guest();
  const post=async(h,data,status=200,route='admin')=>{
    const r=await fetch(base+'/hub/'+route,{method:'POST',headers:{...h,origin:base},body:JSON.stringify(data)});
    assert.equal(r.status,status);
    const reply=await r.json();
    if(reply.url)reply.cookie=r.headers.get('set-cookie').split(';')[0];
    return reply;
  };
  const unlock=()=>post(a,{action:'unlock',password:lifecycle.admin});
  const connect={action:'youtube-signin',operation:'connect'};
  const finish=({cookie,url})=>fetch(base+'/hub/youtube/return?code=fixture&state='+new URL(url).searchParams.get('state'),{headers:{cookie}});
  await unlock();
  const client={clientId:'picker.apps.googleusercontent.com',clientSecret:key()};
  await post(a,{action:'youtube',...client});
  await post(b,connect,403);
  const cancelled=await post(a,connect);
  await post(a,{action:'lock'});
  assert.equal((await finish(cancelled)).status,400,'admin lost access during consent');
  await unlock();
  const attempt=await post(a,connect);
  assert.equal(new URL(attempt.url).searchParams.get('prompt'),'select_account consent');
  assert.ok(!attempt.url.includes(client.clientSecret));
  assert.equal((await finish(attempt)).status,200);
  assert.equal((await finish(attempt)).status,400,'single use callback');
  const status=()=>post(a,{action:'youtube'});
  const discover=()=>post(b,{query:'Example remix',limit:10},200,'youtube-public');
  assert.deepEqual(await status(),{key:false,oauth:true,catalogConnected:true,publicCatalog:true});
  for(const iteration of [1,2]){
    if(iteration===2)base=await lifecycle.restart();
    const result=await discover();
    assert.deepEqual(result.items.map(x=>x.id),['fixture0001']);
    assert.doesNotMatch(JSON.stringify(result),/server-access|server-refresh/);
  }
  await post(a,{action:'youtube',publicCatalog:false});
  assert.deepEqual(await discover(),{items:[],status:'disabled'});
  await post(a,{action:'youtube',publicCatalog:true});
  assert.equal((await discover()).items.length,1);
  await post(a,{action:'youtube-signin',operation:'disconnect'});
  assert.deepEqual(await discover(),{items:[],status:'disabled'});
  assert.deepEqual(await status(),{key:false,oauth:true,publicCatalog:false});
});

test('only an owner can authorize server-side metadata for a linked APK, only verified local sources reach sync',async t=>{
  // No Google, music or external requests. Exercise the real HTTP and SQLite boundaries.
  const lifecycle={admin:key(),youtube: async (address,options)=>{
    if(address==='https://oauth2.googleapis.com/token'){
      if(!options.body.get('code_verifier')&&!options.body.get('refresh_token'))throw Error('Missing verifier');
      return Response.json({scope:'https://www.googleapis.com/auth/youtube.readonly',access_token:'test-access',refresh_token:'test-refresh',expires_in:3600});
    }
    if(!address.startsWith('https://youtube.googleapis.com/youtube/v3/videos?')||!address.includes('fixture0001'))throw Error('Unexpected request');
    const auth=options.headers.Authorization;
    const title=auth==='Bearer test-access'?'Quiet':options.headers['X-Goog-Api-Key']?'Public':'';
    return Response.json({items:[{id:'fixture0001',snippet:{title,channelTitle:'Studio - Topic'},contentDetails:{duration:'PT2M'}}]});
  }};
  let base=await fixture(t,null,lifecycle);
  const guest=async()=>({origin:base,'X-jPlay':'guest',cookie:(await fetch(base)).headers.get('set-cookie').split(';')[0]});
  const post=async(headers,route,data={},status=200)=>{
    const response=await fetch(base+'/hub/'+route,{headers,method:'POST',body:JSON.stringify(data)});
    assert.equal(response.status,status,route);
    const result=await response.json();
    if(route==='account'&&result.mode){
      headers.cookie=response.headers.get('set-cookie').split(';')[0];headers['X-jPlay']=result.mode;
    }
    if(route==='youtube'&&result.url)result.binding=response.headers.get('set-cookie').split(';')[0];
    return result;
  };
  const owner=await guest(),other=await guest();
  await post(owner,'account',{action:'register',name:'Owner',password:key()});
  const cfg={action:'youtube',apiKey:key(),clientId:'fixture.apps.googleusercontent.com',clientSecret:key()};
  await post(other,'admin',cfg,403);
  await post(owner,'admin',{action:'unlock',password:lifecycle.admin});
  assert.deepEqual(await post(owner,'admin',cfg),{key:true,oauth:true,publicCatalog:false});
  await post(other,'youtube',{action:'connect'},403);
  // Native Windows has a protected jPlay session, independent of the browser.
  const desktop=await fetch(base+'/hub/youtube',{headers:owner,method:'POST',body:JSON.stringify({action:'connect',externalBrowser:true})});
  assert.equal(desktop.status,200);
  const launch=await desktop.json();
  assert.equal(new URL(launch.url).origin,base);
  assert.equal(desktop.headers.get('set-cookie'),null);
  const popup=await fetch(launch.url,{redirect:'manual'});
  assert.equal(popup.status,302);
  assert.match(popup.headers.get('set-cookie'),/^jpyt=/);
  assert.equal(new URL(popup.headers.get('location')).origin,'https://accounts.google.com');
  assert.equal((await fetch(launch.url,{redirect:'manual'})).status,400);
  const connect=await post(owner,'youtube',{action:'connect'});
  const page=new URL(connect.url);
  assert.equal(page.searchParams.get('prompt'),'select_account consent');
  assert.equal(page.searchParams.get('code_challenge_method'),'S256');
  assert.equal(page.searchParams.get('redirect_uri'),base+'/hub/youtube/return');
  assert.ok(!connect.url.includes(cfg.clientSecret));
  const finish=cookie=>fetch(base+'/hub/youtube/return?code=fixture&state='+page.searchParams.get('state'),{headers:{cookie}});
  assert.equal((await finish('jpyt='+key())).status,400);
  assert.equal((await finish(connect.binding)).status,200);
  assert.equal((await finish(connect.binding)).status,400);
  const linked=await post(owner,'youtube',{action:'status'});
  assert.match(linked.connectionId,/^[\w-]{43}$/);
  assert.deepEqual(linked,{enabled:true,connected:true,connectionId:linked.connectionId});
  const {code}=await post(owner,'ticket');
  const {secret,library}=await post({'X-jPlay':'1'},'pair',{code,syncKey:key()});
  const phone={'X-jPlay':'1',authorization:'Bearer '+secret};
  await post(phone,'youtube',{action:'connect'},403);
  base=await lifecycle.restart();owner.origin=base;
  assert.deepEqual(await post(owner,'admin',{action:'youtube'}),{key:true,oauth:true,publicCatalog:false});
  // Updating the public key must preserve both the OAuth client and the owner's refresh token.
  assert.deepEqual(await post(owner,'admin',{action:'youtube',apiKey:key()}),{key:true,oauth:true,publicCatalog:false});
  assert.deepEqual(await post(owner,'youtube',{action:'status'}),linked);
  await post(owner,'downloads',{op:'start',url,tool:'yt-dlp',cache:true});
  const queue={result:{items:[item,{track:{...item.track,key:'public',title:'Public'}}]}};
  const sync=(since,changes={})=>post(phone,'sync',{library,since,changes,events:[],wantSources:true});
  const first=await sync(0,{queue});
  assert.deepEqual(first.cachedSources,[]);
  const reply=await sync(first.rev);
  assert.deepEqual(reply.cachedSources,[['example',url]]);
  assert.equal(reply.rev,first.rev);
  assert.ok(!JSON.stringify(reply).includes('test-access'));
  const browserSync=()=>post(owner,'sync',{library,since:reply.rev,changes:{},events:[],wantSources:true});
  assert.deepEqual((await browserSync()).cachedSources,reply.cachedSources);
  assert.deepEqual(await post(owner,'youtube',{action:'disconnect'}),{enabled:true,connected:false});
  assert.deepEqual((await browserSync()).cachedSources,[]);
  assert.deepEqual((await sync(reply.rev)).cachedSources,[]);
  assert.deepEqual((await sync(reply.rev)).cachedSources,[['public',url]]);
  await post(owner,'admin',{action:'youtube',apiKey:''});
  assert.deepEqual((await sync(reply.rev)).cachedSources,[]);
  base=await lifecycle.restart();owner.origin=base;
  assert.deepEqual(await post(owner,'admin',{action:'youtube'}),{key:false,oauth:true,publicCatalog:false});
  assert.deepEqual(await post(owner,'youtube',{action:'status'}),{enabled:true,connected:false});
});

if(process.env.JPLAY_GOOGLE_UI==='1')test('Chromium opens an account chooser and confirms admin sign-in through Docker',async t=>{
  const web=fs.mkdtempSync(path.join(tmpdir(),'jplay-picker-'));
  t.after(()=>fs.rmSync(web,{recursive:true,force:true}));
  fs.writeFileSync(path.join(web,'index.html'),'<html><head></head><body><main></main><script src="/app.js"></script></body></html>');
  require('esbuild').buildSync({bundle:true,jsx:'automatic',outfile:path.join(web,'app.js'),
    define:{'process.env.NODE_ENV':'"production"'},
    stdin:{resolveDir:path.join(__dirname,'../discovery-demo/web/src'),loader:'tsx',contents:
      "import {createRoot} from 'react-dom/client';import {DockerYouTubeAdmin} from './DockerYouTube';createRoot(document.querySelector('main')).render(<DockerYouTubeAdmin/>);"}});
  const lifecycle={admin:key(),youtube:async(address,options)=>{
    if(address!=='https://oauth2.googleapis.com/token'||options.body.get('code')!=='confirmed')throw Error('Offline test');
    return Response.json({scope:'https://www.googleapis.com/auth/youtube.readonly',access_token:'test',refresh_token:'fixture',expires_in:3600});
  }};
  const base=await fixture(t,web,lifecycle);
  const {chromium}=require('playwright');
  const browser=await chromium.launch({executablePath:chromium.executablePath()});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  await context.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin===base)return route.continue();
    if(u.origin==='https://accounts.google.com'&&u.searchParams.get('prompt')==='select_account consent'&&
       u.searchParams.get('redirect_uri')===base+'/hub/youtube/return'){
      const back=base+'/hub/youtube/return?code=confirmed&state='+encodeURIComponent(u.searchParams.get('state'));
      return route.fulfill({contentType:'text/html',body:'<a href="'+back+'">Choose fixture</a>'});
    }
    return route.abort();
  });
  await page.goto(base);
  assert.equal(await page.evaluate(async password=>(await fetch('/hub/admin',{method:'POST',
    headers:{'X-jPlay':'guest'},body:JSON.stringify({action:'unlock',password})})).status,lifecycle.admin),200);
  await page.getByText('YouTube sign-in',{exact:true}).click();
  await page.getByText(/Public YouTube search is off/).waitFor();
  const webClient={client_id:'fixture.apps.googleusercontent.com',client_secret:key(),redirect_uris:[base+'/hub/youtube/return']};
  await page.getByLabel('Import Google client JSON').setInputFiles({name:'web.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({web:webClient}))});
  const popup=context.waitForEvent('page',{timeout:8000});
  await page.getByRole('button',{name:'Sign in with Google'}).click();
  const chooser=await popup;
  await chooser.getByText('Choose fixture').click({timeout:8000});
  await page.getByText(/Public YouTube search is on/).waitFor();
  await page.getByRole('button',{name:'Disconnect YouTube'}).click();
  await page.getByText(/Public YouTube search is off/).waitFor();
});
