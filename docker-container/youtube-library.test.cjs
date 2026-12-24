'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');
const {createMatching}=require('./youtube-matches.cjs');
const key=()=>randomBytes(32).toString('base64url');
const url='https://music.youtube.com/watch?v=fixture0001';
const item={track:{key:'example',artist:'Studio',title:'Quiet',duration:120}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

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
  assert.deepEqual(await post(owner,'admin',cfg),{key:true,oauth:true});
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
  assert.deepEqual(await post(owner,'admin',{action:'youtube'}),{key:true,oauth:true});
  // Updating the public key must preserve both the OAuth client and the owner's refresh token.
  assert.deepEqual(await post(owner,'admin',{action:'youtube',apiKey:key()}),{key:true,oauth:true});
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
  assert.deepEqual(await post(owner,'admin',{action:'youtube'}),{key:false,oauth:true});
  assert.deepEqual(await post(owner,'youtube',{action:'status'}),{enabled:true,connected:false});
});
