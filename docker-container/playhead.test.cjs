'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {fixture}=require('./linked-audio.test.cjs');
const {playhead}=require('./playhead.cjs');

const token=()=>randomBytes(32).toString('base64url');
const point={session:'listen-1',key:'song-1',positionMs:12000,durationMs:180000,playing:true,
  order:['song-1','song-3','song-2'],heard:['song-2'],shuffle:true,repeat:'all'};
const client='player-001';
function setup(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT);CREATE TABLE records(id TEXT PRIMARY KEY,body TEXT,rev INTEGER DEFAULT 0)');
  const state={db,library:token()};
  const secret=token();
  const put=(id,body)=>db.prepare('INSERT OR REPLACE INTO records(id,body) VALUES(?,?)').run(id,JSON.stringify(body));
  const ask=(input,now=10000,wake)=>playhead(state,secret,{library:state.library,client,...input},now,wake);
  return {ask,put};
}

test('accepted changes to playback wake the preloader without polling, rejected updates or position noise',t=>{
  const {ask}=setup(t);
  let count=0;
  const post=input=>ask(input,10000,()=>count++);
  post({action:'claim',point});
  assert.equal(count,1);
  post({action:'poll'});
  post({action:'update',point:{...point,positionMs:18000}});
  post({action:'update',client:'another-device',point:{...point,key:'song-3'}});
  assert.equal(count,1);
  post({action:'update',point:{...point,key:'song-3'}});
  post({action:'claim',client:'another-device',point});
  post({action:'clear',client:'another-device'});
  assert.equal(count,4);
});

test('an offline Play can recover an unchanged idle session but cannot undo a handoff or clear',t=>{
  const {ask}=setup(t);
  const retry={action:'update',point,recoverClaim:true,since:-1};
  const first=ask(retry);
  assert.equal(first.own,true);
  const peer={client:'another-device',action:'claim',point:{...point,key:'song-3'}};
  const paused={...peer,point:{...peer.point,playing:false}};
  assert.equal(ask(paused).accepted,false,'a queued pause cannot displace a playing device');
  assert.equal(ask({...retry,client:peer.client,since:first.revision}).accepted,false);
  const takeover=ask(peer);
  assert.equal(takeover.own,true);
  assert.equal(ask({...retry,since:first.revision}).accepted,false);
  const idle=ask({...paused,action:'update'});
  assert.equal(ask({...retry,since:first.revision}).accepted,false);
  assert.equal(ask({...retry,since:idle.revision,recoverClaim:false}).accepted,false);
  assert.equal(ask({...retry,since:idle.revision}).own,true);
  ask({action:'clear'});
  assert.equal(ask({...retry,since:idle.revision}).accepted,false);
  assert.equal(ask({action:'poll'}).point,null);
});

test('only a playing owner heartbeat refreshes activity, and stale playback stays resumable',t=>{
  const {ask}=setup(t);
  assert.equal(ask({action:'poll'}).point,null);
  const first=ask({action:'claim',point:{...point,updatedAt:80000}});
  assert.equal(first.point.updatedAt,10000);
  assert.equal(first.own,true);
  assert.equal(ask({action:'poll'},35000).point.playing,true);
  const expired=ask({action:'poll'},35001);
  assert.equal(expired.point.playing,false);
  assert.equal(expired.point.positionMs,point.positionMs);
  assert.equal(expired.revision,first.revision);
  const update=ask({action:'update',point:{session:point.session,key:point.key,
    playing:true,positionMs:39000,durationMs:point.durationMs}},36000);
  assert.equal(update.point.playing,true);
  assert.deepEqual(update.point.order,point.order);
  assert.deepEqual(update.point.heard,point.heard);
  const paused=ask({action:'update',point:{...point,positionMs:42000,playing:false}},37000);
  assert.equal(paused.accepted,true);
  const later=ask({action:'poll'},37000+9*86400000);
  assert.deepEqual(later.point,paused.point);
  assert.equal(later.revision,paused.revision);
});

test('handoffs keep the shared Discover round across partial phone and car heartbeats',t=>{
  const {ask}=setup(t);
  ask({action:'claim',point:{...point,heard:['a','b','c']}});
  const car={client:'car-00001',point:{...point,key:'d',heard:['c','d']}};
  assert.deepEqual(ask({...car,action:'claim'}).point.heard,['a','b','c',point.key,'d']);
  const stale=ask({...car,action:'update',point:{...car.point,heard:[]}});
  assert.deepEqual(stale.point.heard,['a','b','c',point.key,'d']);
  const next=ask({action:'claim',point:{...point,session:'new',heard:['e']}});
  assert.deepEqual(next.point.heard,['e']);
  const list=ask({action:'update',point:{...point,session:'new',list:'album',heard:['f']}});
  assert.deepEqual(list.point.heard,['f']);
  assert.deepEqual(ask({action:'update',point:{...point,session:'new',heard:[]}}).point.heard,[]);
});

test('pausing before a car claim cannot reopen a started song or mark an idle preview as heard',t=>{
  const {ask}=setup(t);
  const paused={...point,playing:false,positionMs:0,heard:[]};
  ask({action:'claim',point:{...paused,key:'preview'}});
  const start=ask({action:'update',point:{...paused,playing:true}});
  assert.deepEqual(start.point.heard,[]);
  ask({action:'update',point:paused});
  const car=ask({action:'claim',client:'car-00001',point:{...paused,key:'next',playing:true}});
  assert.deepEqual(car.point.heard,[point.key]);
});

test('a large shuffle round keeps the most recent 500 distinct heard keys',t=>{
  const {ask}=setup(t);
  const heard=Array.from({length:500},(_,i)=>String(i));
  ask({action:'claim',point:{...point,heard}});
  const next=ask({action:'update',point:{...point,key:'next',heard:['next']}});
  assert.deepEqual(next.point.heard,[...heard.slice(2),point.key,'next']);
});

test('progress changes reach the other player without echoing unchanged orders',t=>{
  const {ask}=setup(t);
  const sent=ask({action:'claim',compact:true,point});
  assert.equal(sent.point,null);
  const device={client:'desk-0001',compact:true,action:'poll'};
  assert.equal(ask({...device,since:0}).point.positionMs,point.positionMs);
  assert.equal(ask({...device,since:sent.revision}).point,null);
  assert.equal(ask({action:'poll',compact:true}).point.key,point.key);
  ask({action:'claim',client:'desk-0001',point});
  const old=ask({action:'update',point,compact:true});
  assert.equal(old.own,false);
  assert.equal(old.point.key,point.key);
});

test('order and metadata are bounded, server-selected and retained through queue rollover',t=>{
  const {ask,put}=setup(t);
  const track={key:point.key,title:'T'.repeat(260),artist:'Example',artists:[true,...Array(25).fill('Singer')],
    duration:180,provider:'catalog',platform_id:'123',url:'private-source',extra:'private-data'};
  put('queue',{result:{items:[{track}]},seeds:[{...track,key:'seed-id',title:'Seed'}]});
  put('list_tracks',{saved:{...track,key:'saved',title:'Saved'},local:{...track,key:'local',provider:'imported'}});
  const unsafe=[null,4,'','\u0000','file:///local','content://item','IMPORTED:abc','https://invalid.example','x'.repeat(513)];
  const first=ask({action:'claim',point:{...point,positionMs:190000,list:'invalid/playlist',
    order:['song-3',...unsafe,'song-1','song-3'],heard:[...unsafe,'song-2','song-2'],
    track:{title:'Forged',url:'private-data'},owner:'forged',url:'private-data'}});
  assert.equal(first.point.positionMs,point.durationMs);
  assert.equal(first.point.list,undefined);
  assert.deepEqual(first.point.order,['song-3','song-1']);
  assert.deepEqual(first.point.heard,['song-2']);
  assert.deepEqual(first.point.track,{key:point.key,title:'T'.repeat(250),artist:'Example',
    artists:Array(20).fill('Singer'),duration:180,provider:'catalog',platform_id:'123'});
  assert.doesNotMatch(JSON.stringify(first),/private-data|private-source|owner|forged/i);
  put('queue',{result:{items:[]},seeds:[{...track,key:'seed-id',title:'Seed'}]});
  assert.deepEqual(ask({action:'update',point}).point.track,first.point.track);
  const next=ask({action:'update',point:{...point,key:'seed-id',session:'another-session',
    shuffle:undefined,repeat:'bad',order:Array(501).fill('x'),heard:undefined}});
  assert.equal(next.point.track.title,'Seed');
  assert.deepEqual(next.point.order,[]);
  assert.deepEqual(next.point.heard,[]);
  assert.equal(next.point.repeat,'off');
  assert.equal(next.point.shuffle,false);
  assert.equal(ask({action:'update',point:{...point,key:'saved'}}).point.track.title,'Saved');
  assert.equal(ask({action:'update',point:{...point,key:'local'}}).point.track,undefined);
});

test('invalid library, client, action, key and progress cannot mutate playback',t=>{
  const {ask}=setup(t);
  const first=ask({action:'claim',point});
  const invalid=[{action:'replace'},{action:'update',library:'other',point},
    {action:'clear',client:'a'},{action:'claim',client:'z'.repeat(97),point},{action:'claim',point:null}];
  for(const key of ['','imported:track','content://local','FILE:///song','http://localhost','https://example.invalid','line\nbreak','x'.repeat(513)]){
    invalid.push({action:'update',point:{...point,key}});
  }
  for(const patch of [{positionMs:-1},{durationMs:-1},{positionMs:1.1},{durationMs:NaN},{playing:1},
    {positionMs:86400001},{durationMs:86400001},{session:''},{session:'bad/session'},{session:'x'.repeat(97)}]){
    invalid.push({action:'update',point:{...point,...patch}});
  }
  for(const input of invalid)assert.equal(ask(input),undefined);
  assert.deepEqual(ask({action:'poll'}),first);
});

test('compact watches see linked play, reorder, clear, reconnect and revocation without waiting on a database lock',async t=>{
  const base=await fixture(t);
  const post=async(who,route,input,status=200)=>{
    const res=await fetch(base+'/hub/'+route,{method:'POST',headers:who,body:JSON.stringify(input),signal:AbortSignal.timeout(4500)});
    assert.equal(res.status,status,route);
    const json=await res.json();
    if(res.headers.has('set-cookie')){
      who.cookie=res.headers.get('set-cookie').split(';')[0];
      who['X-jPlay']=json.mode||'web';
    }
    return json;
  };
  const syncKey=token(),pair=await post({'X-jPlay':'1'},'pair',{code:'new-private-library',syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+pair.secret},web={origin:base,'X-jPlay':'guest'};
  const {library}=pair;
  await post(web,'pair',{code:syncKey});
  const sync=(who,since,changes={},data={})=>post(who,'sync',{library,since,changes,events:[],queueCleared:false,...data});
  const poll={action:'poll',client,library,compact:true};
  const watch=(who,rev=0,order=0,playback=0,status=200)=>post(who,'playhead',{...poll,watchQueue:{rev,order,playback}},status);
  const pause=()=>new Promise(resolve=>setTimeout(resolve,60));
  const queue={seeds:[],result:{items:[{track:{key:point.key}}]}};
  const added=watch(web);
  await pause();
  const first=await sync(phone,0,{queue});
  assert.equal((await added).queueRev,first.rev);
  const reordered=watch(phone,first.rev);
  await pause();
  await sync(web,first.rev,{},{queueOrder:{version:0,keys:[point.key]}});
  assert.equal((await reordered).queueOrderVersion,1);
  const playing=watch(web,first.rev,1);
  await pause();
  const claim=await post(phone,'playhead',{action:'claim',library,client,point});
  assert.equal((await playing).revision,claim.revision);
  const cleared=watch(phone,first.rev,1,claim.revision);
  await pause();
  const reset=await sync(web,first.rev,{queue:null},{queueCleared:true});
  const notice=await cleared;
  assert.equal(notice.queueResetRev,reset.rev);
  assert.equal(notice.revision,claim.revision+1);
  assert.equal(notice.queueOrderVersion,2);
  assert.equal(notice.point,null);
  const stale=await post(phone,'playhead',{action:'update',library,client,point});
  assert.equal(stale.accepted,false);
  assert.equal(stale.point,null);
  assert.equal((await sync(phone,first.rev,{queue})).records.queue,null);
  const second=await sync(web,reset.rev,{queue});
  assert.equal((await watch(phone,reset.rev,2,notice.revision)).queueRev,second.rev);
  const removed=await sync(phone,second.rev,{}, {queueCleared:true});
  assert.equal((await sync(web,second.rev)).queueResetRev,removed.rev);
  await post(web,'playhead',{...poll,watchQueue:{rev:-1,order:3,playback:notice.revision}},400);
  const fresh=await post(phone,'playhead',{...poll,watchQueue:{rev:0,order:0,playback:0,sync:0}});
  const waitForData=post(phone,'playhead',{...poll,watchQueue:{rev:fresh.queueRev,order:fresh.queueOrderVersion,
    playback:fresh.revision,sync:fresh.syncVersion}});
  await pause();
  await sync(web,removed.rev,{preferences:{mix:0.45}});
  const data=await waitForData;
  assert.ok(data.syncVersion>fresh.syncVersion);
  assert.equal(data.queueRev,fresh.queueRev);
  assert.equal(data.point,null);
  const revoke=watch(web,removed.rev,3,notice.revision+1,401);
  await pause();
  await post(phone,'rotate',{syncKey:token()});
  await sync(phone,removed.rev,{queue});
  await revoke;
});

test('non-admin phone and browser can hand off and resume after restart, with stale writes rejected',async t=>{
  const lifecycle={};
  let base=await fixture(t,undefined,lifecycle);
  async function browser(){
    const page=await fetch(base);await page.text();
    return {'X-jPlay':'guest',cookie:page.headers.get('set-cookie').split(';')[0]};
  }
  async function post(headers,route,input={},status=200){
    const response=await fetch(base+'/hub/'+route,{method:'POST',body:JSON.stringify(input),
      headers:{...headers,...(headers.cookie?{origin:base}:{})}});
    assert.equal(response.status,status,route);
    const result=await response.json();
    if(response.headers.has('set-cookie')){
      headers.cookie=response.headers.get('set-cookie').split(';')[0];
      headers['X-jPlay']=result.mode||'web';
    }
    return result;
  }
  const owner=await browser(),other=await browser();
  await post(owner,'account',{action:'register',name:'Listener',password:token()});
  const {library}=await post(owner,'info');
  const {code}=await post(owner,'ticket');
  const paired=await post({'X-jPlay':'1'},'pair',{code,syncKey:token()});
  const phone={'X-jPlay':'1',authorization:'Bearer '+paired.secret};
  assert.equal(paired.library,library);
  const poll={library,action:'poll',client};
  await post(other,'playhead',poll,403);
  await post(other,'account',{action:'register',name:'Other',password:token()});
  await post(other,'playhead',poll,400);
  const otherLibrary=(await post(other,'info')).library;
  const write=(headers,action,details)=>post(headers,'playhead',{library,client,action,point:details});
  const first=await write(phone,'claim',point);
  assert.equal(first.own,true);
  const read=await post(owner,'playhead',poll);
  assert.equal(read.own,false,'matching client IDs in two sessions do not confer ownership');
  assert.deepEqual(read.point,first.point);
  const takeover=await write(owner,'claim',{...point,key:'song-3',positionMs:38000});
  assert.equal(takeover.own,true);
  assert.equal(takeover.revision,first.revision+1);
  base=await lifecycle.restart();
  const resumed=await post(owner,'playhead',poll);
  assert.equal(resumed.own,true);
  assert.deepEqual(resumed.point,takeover.point);
  for(const action of ['update','clear']){
    const stale=await write(phone,action,{...point,playing:false});
    assert.equal(stale.accepted,false);
    assert.equal(stale.revision,takeover.revision);
    assert.deepEqual(stale.point,takeover.point);
  }
  assert.equal((await post(other,'playhead',{...poll,library:otherLibrary})).point,null);
  const cleared=await write(owner,'clear');
  assert.equal(cleared.accepted,true);
  assert.equal(cleared.revision,takeover.revision+1);
  assert.equal(cleared.point,null);
  assert.equal((await write(phone,'update',point)).accepted,false);
  assert.equal((await post(owner,'playhead',poll)).point,null);
  assert.equal((await post(phone,'sync',{library,since:0,events:[],changes:{}})).rev,0);
});
