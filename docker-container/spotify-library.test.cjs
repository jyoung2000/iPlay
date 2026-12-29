'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {State}=require('./state.cjs');
const {spotifyLibrary}=require('./spotify-library.cjs');
const playlist='P'.repeat(22);
async function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-spotify-'));
  let state=new State(root),time=1000000,fail=false,permitted=true,flip=false;
  t.after(()=>{state.db.close();fs.rmSync(root,{recursive:true,force:true})});
  // Upgrade the previous one-account schema and both device and token triggers.
  state.db.exec(`CREATE TABLE spotify_links(library TEXT PRIMARY KEY, owner TEXT, session TEXT, grant TEXT,
    selection TEXT, mirror INTEGER, cursor INTEGER, due INTEGER, checked INTEGER, failures INTEGER);
    CREATE TRIGGER drop_spotify_session AFTER DELETE ON devices BEGIN DELETE FROM spotify_links WHERE session=OLD.id; END;
    CREATE TRIGGER drop_spotify_token AFTER DELETE ON spotify_links BEGIN DELETE FROM spotify_credentials WHERE id=OLD.grant; END;`);
  const ctx={library:state.library,session:'one',owner:'user',ownerLogin:true};
  const site='https://music.example';
  const calls=[];
  async function request(url,options){
    const u=new URL(url);
    calls.push(u.pathname);
    assert.equal(options.redirect,'error');
    if(u.pathname==='/api/token'){
      const form=options.body;
      if(form.get('grant_type')==='authorization_code')assert.equal(form.get('code_verifier').length,43);
      else assert.equal(form.get('refresh_token'),'private');
      return Response.json({access_token:'access',refresh_token:'private'});
    }
    assert.equal(options.headers.Authorization,'Bearer access');
    if(u.pathname.endsWith('me/playlists'))return Response.json({items:[{id:playlist,name:'Road',items:{total:2}}]});
    if(u.pathname.endsWith(playlist))return Response.json({id:playlist,name:'Road',snapshot_id:'snapshot'});
    const offset=Number(u.searchParams.get('offset'));
    if(fail==='private'&&u.pathname.endsWith('items'))return new Response('',{status:403});
    if(offset&&fail===true)return new Response('',{status:429,headers:{'Retry-After':'360'}});
    const index=flip?1-offset:offset;
    const song={id:String(index).repeat(22),name:['Apple','Banana'][index],type:'track',artists:[{name:'Test'}],duration_ms:150000};
    song.album={images:[{width:300,url:index?'https://example.com/not-an-album':'https://i.scdn.co/image/0123456789abcdef'}]};
    return Response.json({offset,total:2,items:[u.pathname.endsWith('items')?{item:song}:{track:song}],next:offset?null:'unused'});
  }
  const init=()=>spotifyLibrary({db:state.db,root,library:(_,fn)=>fn(state),valid:r=>permitted&&r.owner===ctx.owner,request,now:()=>time});
  let sp=init();
  sp.configure({clientId:'a'.repeat(32)});
  const op=(action,extra={})=>sp.control(ctx,{library:ctx.library,action,...extra},site);
  const {url}=await op('connect');
  const ticket=new URL(url).searchParams.get('ticket');
  const auth=sp.launch(ticket,'music.example');
  assert.throws(()=>sp.launch(ticket,'music.example'));
  const params=new URL(auth.url).searchParams;
  assert.equal(params.get('code_challenge_method'),'S256');
  assert.equal(params.get('redirect_uri'),site+'/hub/spotify/return');
  params.set('code','approved');
  await assert.rejects(sp.callback(params,'wrong','music.example'));
  await sp.callback(params,auth.binding,'music.example');
  await assert.rejects(sp.callback(params,auth.binding,'music.example'));
  const {connectionId}=await op('status');
  assert.ok(connectionId);
  assert.ok(!Buffer.from(state.db.prepare('select sealed from spotify_credentials').get().sealed).includes('private'));
  async function add(profile){
    const link=await op('connect',{profile});
    const auth=sp.launch(new URL(link.url).searchParams.get('ticket'),'music.example');
    const params=new URL(auth.url).searchParams;
    params.set('code','approved');
    await sp.callback(params,auth.binding,'music.example');
    return (await op('status',{profile})).connectionId;
  }
  return {ctx,add,op:(action,extra)=>op(action,{connectionId,...extra}),tick:()=>sp.tick(),calls,
    records:()=>state.sync({since:0,library:ctx.library,events:[],changes:{}}).records,
    advance:(ms=300000)=>time+=ms,fail:x=>fail=x,reverse:()=>flip=true,revoke:()=>permitted=false,
    restart(){state.db.close();state=new State(root);sp=init()},
    anotherOwner:()=>sp.control({...ctx,session:'new-owner-login'},{library:ctx.library,action:'library',connectionId},site),
    logout:()=>state.db.exec("INSERT INTO devices VALUES('one','account',0);DELETE FROM devices WHERE id='one'"),
    other:()=>sp.control({...ctx,session:'other',ownerLogin:false},{library:ctx.library,action:'library',connectionId},site)};
}
test('Spotify PKCE, session isolation, saved music, owned playlists and restart',async t=>{
  const f=await setup(t);
  await assert.rejects(f.other());
  f.logout();
  assert.equal((await f.anotherOwner()).playlists[0].name,'Road');
  await assert.rejects(f.op('save',{ids:['../bad']}));
  assert.equal((await f.op('library')).playlists[0].name,'Road');
  await f.op('save',{ids:['saved',playlist]});
  f.restart();
  await f.tick();await f.tick();
  const records=f.records();
  assert.equal(Object.keys(records).filter(id=>id.startsWith('playlist:sp-')).length,2);
  assert.deepEqual(Object.values(records.list_tracks).map(x=>x.title),['Apple','Banana']);
  assert.deepEqual(Object.values(records.list_tracks).map(x=>x.artwork??null),['https://i.scdn.co/image/0123456789abcdef',null]);
  assert.equal((await f.op('status')).ids.length,0);
  await f.op('disconnect');
  assert.equal((await f.op('status')).connected,false);
});
test('Spotify keeps the last complete list through rate limiting and replaces it in order',async t=>{
  const f=await setup(t);
  await f.op('save',{ids:[playlist],mirror:true});
  await f.tick();
  const list=()=>Object.entries(f.records()).find(([id])=>id.startsWith('playlist:'))[1].entries.map(row=>row.key);
  const before=list();
  f.advance();f.reverse();f.fail(true);await f.tick();
  assert.equal((await f.op('status')).retrying,true);
  const n=f.calls.length;
  f.advance();await f.tick();assert.equal(f.calls.length,n);
  assert.deepEqual(list(),before);
  f.advance(60000);f.fail(false);await f.tick();
  assert.deepEqual(list(),before.reverse());
  f.revoke();f.advance();await f.tick();
  await assert.rejects(f.op('status'));
});

test('only a signed-in owner or paired phone can start Spotify consent for that library',async t=>{
  const {fixture}=require('./linked-audio.test.cjs');
  const secret=()=>require('node:crypto').randomBytes(32).toString('base64url');
  const lifecycle={admin:secret()};
  const base=await fixture(t,null,lifecycle),origin=base.replace('http:','https:');
  const tls={'X-Forwarded-Proto':'https'};
  const guest=async()=>({...tls,origin,'X-jPlay':'guest',cookie:(await fetch(base)).headers.get('set-cookie').split(';')[0]});
  const owner=await guest();
  async function post(headers,route,body={},status=200){
    const res=await fetch(base+'/hub/'+route,{headers,method:'POST',body:JSON.stringify(body)});
    assert.equal(res.status,status,route+' '+body.action+' returned '+res.status);
    if(status!==200)return;
    const data=await res.json();
    if(route==='account'){
      headers.cookie=res.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=data.mode||'web';
    }
    return data;
  }
  await post(owner,'account',{action:'register',name:'Owner',password:secret()});
  await post(owner,'admin',{action:'unlock',password:lifecycle.admin});
  const clientId='a'.repeat(32);
  await post(owner,'admin',{action:'spotify',clientId});
  const code=(await post(owner,'ticket')).code;
  const {secret:phoneKey,library}=await post({'X-jPlay':'1'},'pair',{code,syncKey:secret()});
  const phone={...tls,'X-jPlay':'1',authorization:'Bearer '+phoneKey};
  await post(await guest(),'spotify',{library,action:'connect'},403);
  await post(owner,'spotify',{library:'unrelated',action:'connect'},400);
  for(const h of [owner,phone]){
    const {url}=await post(h,'spotify',{library,action:'connect'});
    const launch=new URL(url);
    assert.equal(launch.origin,origin);
    const response=await fetch(base+launch.pathname+launch.search,{headers:tls,redirect:'manual'});
    assert.equal(response.status,302);
    assert.match(response.headers.get('set-cookie'),/HttpOnly; SameSite=Lax; Secure/);
    const oauth=new URL(response.headers.get('location'));
    assert.equal(oauth.origin,'https://accounts.spotify.com');
    assert.equal(oauth.searchParams.get('client_id'),clientId);
    assert.equal(oauth.searchParams.get('redirect_uri'),origin+'/hub/spotify/return');
    assert.equal(oauth.searchParams.get('code_challenge_method'),'S256');
    assert.equal((await fetch(base+'/hub/spotify/return?state='+oauth.searchParams.get('state')+'&code=test',{headers:tls})).status,400);
  }
});

test('an inaccessible last Spotify playlist does not block later changes to Liked Songs',async t=>{
  const f=await setup(t);
  await f.op('save',{ids:['saved',playlist],mirror:true});
  await f.tick();
  const likes=()=>Object.entries(f.records()).find(([id])=>id.startsWith('playlist:'))[1].entries.map(row=>row.key);
  const before=likes();
  f.fail('private');f.advance();await f.tick();
  assert.equal((await f.op('status')).retrying,true);
  f.reverse();f.advance();await f.tick();
  assert.deepEqual(likes(),before.reverse());
});

test('two Spotify connections keep distinct saved lists, grants and schedules across restart',async t=>{
  const f=await setup(t);
  await f.op('save',{ids:['saved'],mirror:true});
  const profile='Work', connectionId=await f.add(profile);
  await assert.rejects(f.op('save',{profile,ids:['saved'],mirror:true}));
  await f.op('save',{profile,connectionId,ids:['saved'],mirror:true});
  f.restart();
  await f.tick();await f.tick();
  assert.equal(Object.keys(f.records()).filter(k=>k.startsWith('playlist:sp-')).length,2);
  assert.deepEqual((await f.op('status')).profiles,['','Work']);
  await f.op('disconnect',{profile,connectionId});
  assert.equal((await f.op('status',{profile})).connected,false);
  assert.equal((await f.op('status')).connected,true);
  f.advance();await f.tick();
  assert.equal((await f.op('status')).retrying,false);
});
