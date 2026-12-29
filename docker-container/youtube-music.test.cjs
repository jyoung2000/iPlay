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
const scope='openid email https://www.googleapis.com/auth/youtube.readonly';

test('Liked Music follows the channel playlist in order, including songs outside category 10',async()=>{
  const get=async(resource,p)=>{
    if(resource==='playlistItems'){
      assert.equal(p.playlistId,'LM');
      if(p.pageToken){assert.equal(p.pageToken,'NEXT');return {items:[]}}
      return {items:['fixture0001','fixture0002'].map(videoId=>({contentDetails:{videoId}})),nextPageToken:'NEXT'};
    }
    assert.equal(p.id,'fixture0001,fixture0002');
    return {items:['fixture0002','fixture0001'].map(id=>({id,snippet:{title:id,channelTitle:'Artist',categoryId:'22'}}))};
  };
  const first=await readMusicPage({action:'likes'},get);
  assert.deepEqual(first.songs.map(s=>s.id),['fixture0001','fixture0002']);
  assert.equal(first.nextPage,'lm_NEXT');
  assert.deepEqual(await readMusicPage({action:'likes',pageToken:first.nextPage},get),{songs:[]});
  const fail=async()=>{throw Object.assign(Error('unavailable'),{status:429})};
  await assert.rejects(readMusicPage({action:'likes'},fail),{status:429});
  await assert.rejects(readMusicPage({action:'likes',pageToken:first.nextPage},async resource=>{
    assert.equal(resource,'playlistItems');
    throw Object.assign(Error('lost'),{status:404});
  }),{status:404});
});

test('Liked Music follows all nine pages even if an entire page is inaccessible',async()=>{
  // The playlist header can report more entries than playlistItems exposes.
  const ids=Array.from({length:401},(_,i)=>'song'+String(i).padStart(7,'0'));
  const unavailable=new Set(ids.slice(50,107));
  const get=async(resource,p)=>{
    if(resource==='playlistItems'){
      assert.equal(p.playlistId,'LM');
      const start=Number(p.pageToken||0);
      return {items:ids.slice(start,start+50).map(videoId=>({contentDetails:{videoId}})),
        nextPageToken:start+50<ids.length?String(start+50):undefined};
    }
    assert.equal(resource,'videos');
    return {items:p.id.split(',').filter(id=>!unavailable.has(id)).reverse()
      .map(id=>({id,snippet:{title:id,channelTitle:'Artist'}}))};
  };
  const songs=[];
  let pageToken;
  for(let page=0;page<9;page++){
    const result=await readMusicPage({action:'likes',pageToken},get);
    songs.push(...result.songs.map(s=>s.id));
    pageToken=result.nextPage;
    assert.equal(!!pageToken,page<8);
  }
  assert.deepEqual(songs,ids.filter(id=>!unavailable.has(id)));
});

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
    if(url==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({email:'listener@example.test'});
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

test('a revoked refresh token disconnects only its grant, while transient failures preserve the choice',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-viewer-refresh-')),db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true})});
  let revoked=false;
  const service=youtubeLibrary(db,root,async(_url,{body})=>{
    if(body.has('code'))return Response.json({scope,access_token:key(),refresh_token:key(),expires_in:1});
    return revoked?Response.json({error:'invalid_grant'},{status:400}):Response.json({error:'unavailable'},{status:503});
  });
  service.configure(cfg);
  const ids=['viewer:'+key(),'viewer:'+key()];
  for(const id of ids){
    const {url,binding}=service.account('connect',id,'https://fixture.test',key());
    const params=new URL(url).searchParams;
    params.set('code','confirmed');
    await service.callback(params,binding,'fixture.test',()=>true);
  }
  const before=ids.map(id=>service.account('status',id));
  const request=()=>service.music(ids[0],{action:'likes',connectionId:before[0].connectionId},()=>true);
  await assert.rejects(request());
  assert.deepEqual(service.account('status',ids[0]),before[0]);
  revoked=true;
  await assert.rejects(request());
  assert.deepEqual(service.account('status',ids[0]),{enabled:true,connected:false});
  assert.deepEqual(service.account('status',ids[1]),before[1]);
});

test('paired HTTPS browsers reuse one OAuth setup and import with independent, revocable Google choices',async t=>{
  const lifecycle={admin:key(),youtube:async(address,options)=>{
    if(address==='https://oauth2.googleapis.com/token'){
      if(!options.body.has('code_verifier'))throw Error('Missing verifier');
      const who=options.body.get('code');
      return Response.json({scope:'https://www.googleapis.com/auth/youtube.readonly',access_token:who+'-access',
        refresh_token:who+'-refresh',expires_in:3600});
    }
    const who=options.headers.Authorization?.match(/^Bearer (owner|first|second|phone)-access$/)?.[1];
    if(!who)throw Error('No personal grant');
    const {pathname,searchParams:p}=new URL(address);
    if(pathname.endsWith('/channels')&&p.get('mine')==='true')
      return Response.json({items:[{snippet:{title:who}}]});
    if(pathname.endsWith('/playlists')&&(p.get('mine')==='true'||p.get('id')==='PL'+who))
      return Response.json({items:[{id:'PL'+who,snippet:{title:who+' playlist'},contentDetails:{itemCount:1}}]});
    if(pathname.endsWith('/playlistItems')&&['LM','PL'+who].includes(p.get('playlistId')))
      return Response.json({items:[{contentDetails:{videoId:'fixture0001'}}]});
    if(pathname.endsWith('/videos')&&(p.get('myRating')==='like'||p.get('id')==='fixture0001'))
      return Response.json({items:[{id:'fixture0001',snippet:{title:'Test',channelTitle:who,categoryId:'10'}}]});
    throw Error('Unexpected metadata request');
  }};
  const base=await fixture(t,null,lifecycle),origin=base.replace('http:','https:');
  const tls={'X-Forwarded-Proto':'https'};
  const browser=async()=>({...tls,origin,'X-jPlay':'guest',cookie:(await fetch(base)).headers.get('set-cookie').split(';')[0]});
  async function post(headers,route,body={},status=200){
    const res=await fetch(base+'/hub/'+route,{headers,method:'POST',body:JSON.stringify(body)});
    assert.equal(res.status,status,route+' '+body.action+' returned '+res.status);
    const data=await res.json();
    if(route==='account'||route==='pair'&&headers.origin){
      headers.cookie=res.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=data.mode||'web';
    }else if(data.url&&headers.origin){
      const cookie=res.headers.get('set-cookie');
      assert.match(cookie,/HttpOnly; SameSite=Lax; Secure/);
      data.cookie=cookie.split(';')[0];
    }
    return data;
  }
  const owner=await browser(),first=await browser(),second=await browser(),guest=await browser();
  await post(owner,'account',{action:'register',name:'Owner',password:key()});
  await post(owner,'admin',{action:'unlock',password:lifecycle.admin});
  await post(owner,'admin',cfg);
  const syncKey=key(),code=(await post(owner,'ticket')).code;
  const {secret,library}=await post({'X-jPlay':'1'},'pair',{code,syncKey});
  const phone={...tls,'X-jPlay':'1',authorization:'Bearer '+secret};
  for(const tab of [first,second])await post(tab,'pair',{code:syncKey});
  const ask=(h,action,extra={},status=200)=>post(h,'youtube',{action,library,...extra},status);
  const status=h=>ask(h,'status');
  const unlinked={enabled:true,connected:false};
  async function begin(h,who){
    const login=who==='admin'?await post(h,'admin',{action:'youtube-signin',operation:'connect'}):await ask(h,'connect');
    assert.ok(!JSON.stringify(login).includes(cfg.clientSecret));
    let google=new URL(login.url),cookie=login.cookie;
    if(h===phone){
      const res=await fetch(base+google.pathname+google.search,{headers:tls,redirect:'manual'});
      google=new URL(res.headers.get('location'));cookie=res.headers.get('set-cookie').split(';')[0];
    }
    assert.equal(google.origin,'https://accounts.google.com');
    assert.equal(google.searchParams.get('client_id'),cfg.clientId);
    assert.equal(google.searchParams.get('prompt'),'select_account consent');
    assert.equal(google.searchParams.get('scope'),scope);
    assert.equal(google.searchParams.get('redirect_uri'),origin+'/hub/youtube/return');
    return async()=>fetch(base+'/hub/youtube/return?state='+google.searchParams.get('state')+'&code='+who,{headers:{...tls,cookie}});
  }
  await ask(guest,'status',{},403);
  await ask({...first,origin:base},'connect',{},403);
  await ask(first,'status',{library:'unrelated'},403);
  await post(first,'admin',cfg,403);
  for(const [h,who] of [[owner,'admin'],[owner,'owner'],[phone,'phone']]){
    const finish=await begin(h,who);
    assert.equal((await finish()).status,200);
  }
  assert.deepEqual(await status(first),unlinked);
  await ask(first,'library',{id:'oauth:public-catalog'},400);
  for(const [h,who] of [[first,'first'],[second,'second']]){
    assert.deepEqual(await status(h),unlinked);
    const finish=await begin(h,who);
    assert.equal((await finish()).status,200);
    assert.equal((await finish()).status,400);
  }
  const saved=new Map();
  for(const [h,who] of [[owner,'owner'],[phone,'phone'],[first,'first'],[second,'second']]){
    const {connectionId}=await status(h);
    saved.set(h,connectionId);
    const result=await ask(h,'library',{connectionId});
    assert.equal(result.channel,who);
    assert.equal(result.playlists[0].id,'PL'+who);
    assert.equal((await ask(h,'items',{connectionId,playlistId:result.playlists[0].id})).songs[0].artist,who);
    assert.equal((await ask(h,'likes',{connectionId})).songs[0].artist,who);
    assert.doesNotMatch(JSON.stringify(result),/access|refresh/);
  }
  assert.equal(new Set(saved.values()).size,4);
  const config={connectionId:saved.get(phone),ids:['PLphone'],likes:false,saveLikes:false};
  await ask(phone,'watch-start',{...config,connectionId:saved.get(second)},400);
  assert.equal((await ask(phone,'watch-start',config)).watching,true);
  const row={id:'71aabf67-a325-4521-ac12-1dc8b74931d9',title:'Phone song',artist:'Fixture',ts:Math.floor(Date.now()/1000)};
  await post(owner,'yt-listens',{library,rows:[row]},403);
  await post(phone,'yt-listens',{library:'other',rows:[row]},400);
  for(let n=0;n<2;n++)assert.equal((await post(phone,'yt-listens',{library,rows:[row]})).ack,row.id);
  // No app or browser requests during this interval. Only the server timer runs.
  await new Promise(resolve=>setTimeout(resolve,5800));
  assert.ok((await ask(owner,'watch-status')).checked);
  const clients=[owner,phone,first,second];
  const cursors=new Map();
  for(const client of clients){
    const delta=await post(client,'sync',{since:0,library,changes:{},events:[]});
    cursors.set(client,delta.rev);
    assert.equal(delta.feedback.filter(e=>e.event_id==='imp-yt-live-'+row.id).length,1);
    assert.ok(Object.entries(delta.records).some(([k,v])=>k.startsWith('playlist:ytm-')&&v.name==='phone playlist'));
    assert.equal(delta.records.queue,undefined);
  }
  // The background service can retry an acknowledged row alongside the next play.
  const next={...row,source:'ytmusic',id:'71aabf67-a325-4521-ac12-1dc8b74931da',title:'Next song',ts:row.ts+40};
  assert.equal((await post(phone,'yt-listens',{library,rows:[row,next]})).ack,next.id);
  for(const client of clients){
    const delta=await post(client,'sync',{since:cursors.get(client),library,changes:{},events:[]});
    assert.deepEqual(delta.feedback.map(e=>[e.event_id,e.track.title,e.listened,e.ts]),
      [['imp-yt-live-'+next.id,next.title,30,next.ts]]);
  }
  assert.equal((await ask(owner,'watch-stop')).watching,false);
  await ask(first,'likes',{connectionId:saved.get(owner)},400);
  await ask(first,'likes',{connectionId:saved.get(second)},400);
  assert.deepEqual(await ask(second,'disconnect'),unlinked);
  assert.equal((await status(first)).connectionId,saved.get(first));
  const revoked=await begin(first,'first');
  const {sessions}=await post(phone,'sessions');
  for(const session of sessions)await post(phone,'revoke',{id:session.id});
  assert.equal((await revoked()).status,400);
  await ask(first,'likes',{},401);
  assert.equal((await status(owner)).connectionId,saved.get(owner));
  assert.equal((await status(phone)).connectionId,saved.get(phone));
  assert.equal((await post(owner,'admin',{action:'youtube'})).catalogConnected,true);
  await lifecycle.restart(db=>assert.equal(db.prepare("SELECT count(*) n FROM youtube_credentials WHERE id LIKE 'viewer:%'").get().n,0));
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
    if(pathname.endsWith('/playlistItems')&&p.get('playlistId')==='LM')
      return Response.json({error:{errors:[{reason:'playlistNotFound'}]}},{status:404});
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

test('two linked clients never overlap credentialed requests for one Google grant',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-grant-lane-')),db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true})});
  let active=0,peak=0;
  const service=youtubeLibrary(db,root,async url=>{
    if(url==='https://oauth2.googleapis.com/token')return Response.json({scope,access_token:key(),refresh_token:key(),expires_in:3600});
    if(url==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({email:'listener@example.test'});
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,10));
    active--;
    return Response.json({items:[]});
  });
  service.configure(cfg);
  const id='phone:'+key();
  const ticket=new URL(service.account('connect',id,'https://fixture.test','session').url).searchParams.get('ticket');
  const {binding,url}=service.launch(ticket,'fixture.test',()=>true);
  const params=new URL(url).searchParams;
  params.set('code','approved');
  await service.callback(params,binding,'fixture.test',()=>true);
  const deadlines=[];
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return timeout(ms)});
  await Promise.all([0,1,2].map(()=>service.music(id,{action:'likes',scheduled:true},()=>true)));
  assert.equal(peak,1);
  assert.deepEqual(deadlines,[8000,8000,8000]);
  await service.music(id,{action:'likes'},()=>true,{scheduled:true});
  assert.equal(deadlines.at(-1),15000);
});

test('a malformed playlist continuation cannot be mistaken for a complete mirror',async()=>{
  await assert.rejects(readMusicPage({action:'items',playlistId:'PLfixture'},
    async()=>({items:[],nextPageToken:'bad token'})),/continuation/);
});
