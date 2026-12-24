'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {youtubeLibrary}=require('./youtube-library.cjs');
const {fixture}=require('./linked-audio.test.cjs');
const {createMatching}=require('./youtube-matches.cjs');
const key=()=>randomBytes(32).toString('base64url');
const url='https://music.youtube.com/watch?v=fixture0001';
const item={track:{key:'example',artist:'Studio',title:'Quiet',duration:120}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function catalogFixture(t,request,now){
  const root=fs.mkdtempSync(path.join(tmpdir(),'jplay-youtube-'));
  let db;
  t.after(()=>{db?.close();fs.rmSync(root,{recursive:true,force:true})});
  return ()=>{
    db?.close();
    db=new DatabaseSync(path.join(root,'test.db'));
    return youtubeLibrary(db,root,request,now);
  };
}

test('public search uses only the admin key and returns sanitized, verified public music to every session',async t=>{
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
  match.find('public',state,worker);await tick();
  assert.deepEqual(match.find('public',state,worker),[],'ambiguous duplicate matches never win');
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
  const connect=await post(owner,'youtube',{action:'connect'});
  const page=new URL(connect.url);
  assert.equal(page.searchParams.get('code_challenge_method'),'S256');
  assert.equal(page.searchParams.get('redirect_uri'),base+'/hub/youtube/return');
  assert.ok(!connect.url.includes(cfg.clientSecret));
  const finish=cookie=>fetch(base+'/hub/youtube/return?code=fixture&state='+page.searchParams.get('state'),{headers:{cookie}});
  assert.equal((await finish('jpyt='+key())).status,400);
  assert.equal((await finish(connect.binding)).status,200);
  assert.equal((await finish(connect.binding)).status,400);
  assert.deepEqual(await post(owner,'youtube',{action:'status'}),{enabled:true,connected:true});
  const {code}=await post(owner,'ticket');
  const {secret,library}=await post({'X-jPlay':'1'},'pair',{code,syncKey:key()});
  const phone={'X-jPlay':'1',authorization:'Bearer '+secret};
  await post(phone,'youtube',{action:'connect'},403);
  base=await lifecycle.restart();owner.origin=base;
  assert.deepEqual(await post(owner,'admin',{action:'youtube'}),{key:true,oauth:true,publicCatalog:false});
  // Updating the public key must preserve both the OAuth client and the owner's refresh token.
  assert.deepEqual(await post(owner,'admin',{action:'youtube',apiKey:key()}),{key:true,oauth:true,publicCatalog:false});
  assert.deepEqual(await post(owner,'youtube',{action:'status'}),{enabled:true,connected:true});
  await post(owner,'downloads',{op:'start',url,tool:'yt-dlp',cache:true});
  const queue={result:{items:[item,{track:{...item.track,key:'public',title:'Public'}}]}};
  const sync=(since,changes={})=>post(phone,'sync',{library,since,changes,events:[],wantSources:true});
  const first=await sync(0,{queue});
  assert.deepEqual(first.cachedSources,[]);
  const reply=await sync(first.rev);
  assert.deepEqual(reply.cachedSources,[['example',url]]);
  assert.equal(reply.rev,first.rev);
  assert.ok(!JSON.stringify(reply).includes('test-access'));
  assert.deepEqual(await post(owner,'youtube',{action:'disconnect'}),{enabled:true,connected:false});
  assert.deepEqual((await sync(reply.rev)).cachedSources,[]);
  assert.deepEqual((await sync(reply.rev)).cachedSources,[['public',url]]);
  await post(owner,'admin',{action:'youtube',apiKey:''});
  assert.deepEqual((await sync(reply.rev)).cachedSources,[]);
  base=await lifecycle.restart();owner.origin=base;
  assert.deepEqual(await post(owner,'admin',{action:'youtube'}),{key:false,oauth:true,publicCatalog:false});
  assert.deepEqual(await post(owner,'youtube',{action:'status'}),{enabled:true,connected:false});
});
