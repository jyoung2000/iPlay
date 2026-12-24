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
  db.exec('CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT);CREATE TABLE records(id TEXT PRIMARY KEY,body TEXT)');
  const state={db,library:token()};
  const secret=token();
  const put=(id,body)=>db.prepare('INSERT OR REPLACE INTO records VALUES(?,?)').run(id,JSON.stringify(body));
  const ask=(input,now=10000)=>playhead(state,secret,{library:state.library,client,...input},now);
  return {ask,put};
}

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
