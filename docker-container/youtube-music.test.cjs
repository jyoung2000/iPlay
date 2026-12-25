'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {State}=require('./state.cjs');
const {fixture}=require('./linked-audio.test.cjs');
const {youtubeLibrary}=require('./youtube-library.cjs');
const {readMusicPage}=require('./youtube-music.cjs');
const key=()=>randomBytes(32).toString('base64url');
const cfg={action:'youtube',clientId:'fixture.apps.googleusercontent.com',clientSecret:key()};
const scope='https://www.googleapis.com/auth/youtube.readonly';

test('selected playlists keep the source order and unavailable rows cannot erase page cursors',async()=>{
  const seen=[];
  const request=async(resource,p)=>{
    seen.push(resource);
    if(resource==='playlistItems'){
      assert.equal(p.pageToken,'PAGE==');
      assert.equal(p.playlistId,'PLfixture');
      return {items:['fixture0002','fixture0001','missing0000','bad'].map(videoId=>({contentDetails:{videoId}})),nextPageToken:'NEXT'};
    }
    assert.equal(p.id,'fixture0002,fixture0001,missing0000');
    return {items:['fixture0001','fixture0002','fixture0003'].map(id=>({id,snippet:{title:id,
      channelTitle:'Artist - Topic',description:'Private'},contentDetails:{duration:'PT3M2S'}}))};
  };
  const ask={action:'items',pageToken:'PAGE==',playlistId:'PLfixture'};
  assert.deepEqual(await readMusicPage(ask,request),{songs:[
    {id:'fixture0002',title:'fixture0002',artist:'Artist',duration:182},
    {id:'fixture0001',title:'fixture0001',artist:'Artist',duration:182}],nextPage:'NEXT'});
  await assert.rejects(readMusicPage({...ask,playlistId:'https://example.invalid/'},request));
  await assert.rejects(readMusicPage({...ask,pageToken:'x'.repeat(1025)},request));
  assert.deepEqual(seen,['playlistItems','videos']);
  assert.deepEqual(await readMusicPage(ask,async()=>({items:[],nextPageToken:'AFTER'})),{songs:[],nextPage:'AFTER'});
});

test('a late page cannot escape a disconnect, grant switch or cancelled phone link',async t=>{
  let time=1000;
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-grant-')),db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true})});
  let finish,started,ok=true;
  const queued=new Promise(resolve=>started=resolve);
  const service=youtubeLibrary(db,root,async url=>{
    if(url==='https://oauth2.googleapis.com/token')return Response.json({scope,access_token:key(),refresh_token:key(),expires_in:3600});
    started();
    return new Promise(resolve=>{finish=()=>resolve(Response.json({items:[]}))});
  },()=>time);
  service.configure(cfg);
  const id='phone:'+key();
  const begin=()=>new URL(service.account('connect',id,'https://fixture.test','test-session').url).searchParams.get('ticket');
  const expired=begin();
  time+=91000;
  assert.throws(()=>service.launch(expired,'fixture.test',()=>true));
  const authorize=async()=>{
    const {binding,url}=service.launch(begin(),'fixture.test',()=>true);
    const params=new URL(url).searchParams;
    params.set('code','confirmed');
    await service.callback(params,binding,'fixture.test',()=>true);
    return service.account('status',id).connectionId;
  };
  const first=await authorize();
  const pending=service.music(id,{action:'likes',connectionId:first},()=>ok);
  await queued;
  const second=await authorize();
  assert.notEqual(first,second);
  finish();
  await assert.rejects(pending);
  await assert.rejects(service.music(id,{action:'likes',connectionId:first},()=>true));
  ok=false;
  await assert.rejects(service.music(id,{action:'likes',connectionId:second},()=>ok));
  service.account('disconnect',id);
  await assert.rejects(service.music(id,{action:'likes'},()=>true));
});

for(const legacy of [false,true])test((legacy?'a legacy Android owner':'a linked Android phone')+
  ' chooses its own Google account and imports music privately through Docker',async t=>{
  const lifecycle={admin:key(),youtube:async(address,options)=>{
    if(address==='https://oauth2.googleapis.com/token'){
      if(!options.body.has('code_verifier'))throw Error('No verifier');
      return Response.json({scope:'https://www.googleapis.com/auth/youtube.readonly',refresh_token:'private-refresh',
        access_token:'private-access',expires_in:3600});
    }
    if(options.headers.Authorization!=='Bearer private-access')throw Error('No personal grant');
    const {pathname,searchParams:p}=new URL(address);
    if(pathname.endsWith('/channels')&&p.get('mine')==='true')
      return Response.json({items:[{snippet:{title:'Studio',description:'private'}}]});
    if(pathname.endsWith('/playlists')&&p.get('mine')==='true')
      return Response.json({items:[{id:'PLfixture',snippet:{title:'Drive'},contentDetails:{itemCount:2}}],nextPageToken:'A'});
    if(pathname.endsWith('/playlists')&&p.get('id')==='PLsaved')
      return Response.json({items:[{id:'PLsaved',snippet:{title:'Saved'},contentDetails:{itemCount:4}}]});
    if(pathname.endsWith('/videos')&&p.get('myRating')==='like')
      return Response.json({items:['10','22'].map((categoryId,i)=>({id:'fixture000'+i,
        snippet:{title:'Recording',categoryId,channelTitle:'Studio - Topic'},contentDetails:{duration:'PT4M5S'}}))});
    throw Error('Unexpected metadata request');
  }};
  const base=await fixture(t,null,lifecycle);
  const owner={origin:base,'X-jPlay':'guest',cookie:(await fetch(base)).headers.get('set-cookie').split(';')[0]};
  async function post(headers,route,body={},status=200){
    const res=await fetch(base+'/hub/'+route,{headers,method:'POST',body:JSON.stringify(body)});
    assert.equal(res.status,status,route+' '+body.action);
    const data=await res.json();
    if(route==='account'||route==='pair'&&headers.origin){
      headers.cookie=res.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=route==='pair'?'web':data.mode;
    }
    return data;
  }
  await post(owner,'account',{action:'register',name:'Owner',password:key()});
  await post(owner,'admin',{action:'unlock',password:lifecycle.admin});
  await post(owner,'admin',cfg);
  const syncKey=key();
  function pairingCode(){
    const state=new State(lifecycle.data);
    try{return state.code()}finally{state.db.close()}
  }
  const code=legacy?pairingCode():(await post(owner,'ticket')).code;
  const {secret,library}=await post({'X-jPlay':'1'},'pair',{code,syncKey});
  const insecure={'X-jPlay':'1',authorization:'Bearer '+secret};
  const tls={'X-Forwarded-Proto':'https'},phone={...insecure,...tls};
  const viewer={origin:base,'X-jPlay':'guest',cookie:(await fetch(base)).headers.get('set-cookie').split(';')[0]};
  await post(viewer,'youtube',{action:'library'},403);
  await post(viewer,'pair',{code:syncKey});
  await post(viewer,'youtube',{action:'library'},403);
  await post(insecure,'youtube',{action:'connect',library},403);
  await post(phone,'youtube',{action:'connect',library:'other'},403);
  const ask=(action,data={},status=200)=>post(phone,'youtube',{action,library,...data},status);
  const launch=async()=>{
    const connect=await ask('connect');
    const page=new URL(connect.url);
    assert.equal(page.origin,base.replace('http:','https:'));
    assert.equal(page.pathname,'/hub/youtube/launch');
    assert.match(page.searchParams.get('ticket'),/^[\w-]{43}$/);
    assert.ok(!connect.url.includes(secret));
    const get=()=>fetch(base+page.pathname+page.search,{headers:tls,redirect:'manual'});
    const res=await get();
    assert.equal(res.status,302);
    assert.equal((await get()).status,400,'launch is single use');
    const google=new URL(res.headers.get('location'));
    assert.equal(google.origin,'https://accounts.google.com');
    assert.equal(google.searchParams.get('prompt'),'select_account consent');
    assert.equal(google.searchParams.get('scope'),scope);
    assert.equal(google.searchParams.get('redirect_uri'),page.origin+'/hub/youtube/return');
    const cookie=res.headers.get('set-cookie').split(';')[0];
    return () =>fetch(base+'/hub/youtube/return?code=confirmed&state='+google.searchParams.get('state'),{headers:{...tls,cookie}});
  };
  const finish=await launch();
  const connected=await finish();
  assert.match(await connected.text(),/Return to the jPlay app/);
  const {connectionId}=await ask('status');
  assert.match(connectionId,/^[\w-]{43}$/);
  assert.deepEqual(await ask('library',{connectionId}),{channel:'Studio',playlists:[{id:'PLfixture',name:'Drive',count:2}],nextPage:'A'});
  assert.deepEqual(await ask('playlist',{connectionId,playlistId:'PLsaved'}),{id:'PLsaved',name:'Saved',count:4});
  assert.deepEqual(await ask('likes',{connectionId}),{songs:[{id:'fixture0000',title:'Recording',artist:'Studio',duration:245}]});
  assert.deepEqual(await post(owner,'youtube',{action:'status'}),{enabled:true,connected:false});
  await post(owner,'youtube',{action:'library'},400);
  if(legacy){
    assert.deepEqual(await ask('disconnect'),{enabled:true,connected:false});
    await ask('likes',{connectionId},400);
    const reconnect=await launch();
    assert.equal((await reconnect()).status,200);
    assert.notEqual((await ask('status')).connectionId,connectionId);
  }
  const revoked=await launch();
  if(legacy){
    const replacement=await post({'X-jPlay':'1'},'pair',{code:pairingCode(),syncKey:key()});
    assert.equal(replacement.library,library);
    const headers={...phone,authorization:'Bearer '+replacement.secret};
    assert.deepEqual(await post(headers,'youtube',{action:'status',library}),{enabled:true,connected:false});
  }else await post(owner,'disconnect');
  assert.equal((await revoked()).status,400);
  await ask('likes',{},401);
  await lifecycle.restart(db=>assert.equal(db.prepare("SELECT count(*) n FROM youtube_credentials WHERE id LIKE 'phone:%'").get().n,0));
});
