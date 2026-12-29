'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {State}=require('./state.cjs');
const {musicWatch,phoneListens,applyMusic}=require('./youtube-watch.cjs');

test('a paused source cannot repopulate history or removed playlists, even after restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-music-pause-'));
  let state=new State(dir);
  t.after(()=>{state.db.close();rmSync(dir,{recursive:true,force:true})});
  const library=state.library;
  const sync=(changes={})=>state.sync({since:0,library,events:[],changes});
  const song={title:'Listen',artist:'Artist',id:'fixture0001'};
  const list={type:'playlist',id:'PLfixture',mirror:true,name:'Road',songs:[song]};
  const listen={...song,id:'71aabf67-a325-4521-ac12-1dc8b74931d9',ts:100,source:'ytmusic'};
  const pause=value=>state.sync({since:sync().rev,library,changes:{preferences:{import_pauses:value}},events:[]});
  pause({youtube:'all',secret:'private'});
  state.db.close();state=new State(dir);
  const other={...listen,id:'71aabf67-a325-4521-ac12-1dc8b74931da',source:'spotify'};
  assert.equal(phoneListens(state,{library,rows:[listen,other]}).ack,other.id);
  applyMusic(state,[list,{type:'likes',songs:[song]}],Date.now());
  const read=sync();
  assert.deepEqual(read.records.preferences.import_pauses,{youtube:'all'});
  assert.deepEqual(read.feedback.map(row=>row.origin),['import:spotify']);
  assert.equal(Object.keys(read.records).some(k=>k.startsWith('playlist:')),false);
  pause({youtube:'history'});
  applyMusic(state,[list,{type:'likes',songs:[song]}],Date.now());
  assert.equal(sync().feedback.length,1);
  assert.equal(Object.keys(sync().records).some(k=>k.startsWith('playlist:ytm-')),true);
  pause({});
  phoneListens(state,{library,rows:[listen]});
  assert.equal(sync().feedback.length,2);
});
test('removal covers a concurrent watch commit and an offline device cannot restore the playlist',t=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-watch-race-'));
  const state=new State(dir),library=state.library;
  t.after(()=>{state.db.close();rmSync(dir,{recursive:true,force:true})});
  const read=()=>state.sync({since:0,library,events:[],changes:{}});
  const before=read().rev;
  const songs=[{title:'Listen',artist:'Artist',id:'fixture0001'}];
  applyMusic(state,[{type:'playlist',id:'PLfixture',mirror:true,name:'Road',songs},{type:'likes',songs}],Date.now());
  const snapshot=read();
  const key=Object.keys(snapshot.records).find(id=>id.startsWith('playlist:ytm-'));
  assert.ok(key);
  assert.equal(snapshot.feedback.length,1);
  const result=state.sync({since:before,library,events:[],changes:{preferences:{import_pauses:{youtube:'all'}}}});
  assert.deepEqual(result.deleted,[snapshot.feedback[0].event_id]);
  assert.equal(result.records[key],null);
  assert.deepEqual(result.records.list_tracks,{});
  state.sync({since:result.rev,library,events:[],changes:{[key]:snapshot.records[key],list_tracks:snapshot.records.list_tracks}});
  assert.equal(read().records[key],null);
  assert.deepEqual(read().records.list_tracks,{});
});

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'jplay-music-watch-'));
  let state=new State(dir),clock=1000000,grant='personal',fault=false,later,reads=0;
  const songs=['First','Second'].map((title,i)=>({title,artist:'Fixture',id:'fixture000'+i}));
  const ctx={library:state.library,owner:'owner',session:'device',grantId:'user'};
  const youtube={
    account:()=>({connectionId:grant}),
    async music(id,p,valid){
      assert.equal(id,'user');
      assert.ok(valid());
      reads++;
      if(p.action==='playlist')return {id:p.playlistId,name:'Road',count:songs.length};
      if(p.action==='likes')return {songs};
      if(!p.pageToken)return {songs:songs.slice(0,1),nextPage:'more'};
      if(later)await later;
      if(fault)throw Error('source unavailable');
      return {songs:songs.slice(1)};
    }
  };
  const make=()=>musicWatch({db:state.db,youtube,valid:()=>true,library:(_,fn)=>fn(state),now:()=>clock});
  let watcher=make();
  t.after(()=>{state.db.close();rmSync(dir,{recursive:true,force:true})});
  const control=(action,extra)=>watcher.control(ctx,{action,...extra});
  const start=(extra={})=>control('watch-start',{ids:['PLfixture'],likes:false,saveLikes:false,connectionId:'personal',...extra});
  const data=()=>state.sync({since:0,library:ctx.library,events:[],changes:{}});
  return {youtube,ctx,legacyLikes:()=>state.db.exec('ALTER TABLE music_watch DROP COLUMN refreshLikes'),logout:()=>state.db.exec("INSERT INTO devices VALUES('device','account',0);DELETE FROM devices WHERE id='device'"),start,control,data,songs,tick:()=>watcher.tick(),advance:(ms=300000)=>clock+=ms,reads:()=>reads,
    block:promise=>later=promise,fail:value=>fault=value,revoke:()=>grant='new',
    restart(){state.db.close();state=new State(dir);watcher=make()}};
}

test('owner watches survive logout and restart and disclose empty likes on a second device',async t=>{
  const f=setup(t);
  f.ctx.ownerLogin=true;
  f.start({ids:[],likes:true});
  f.logout();
  f.restart();
  f.ctx.session='second';
  f.songs.splice(0);
  await f.tick();
  assert.equal(f.control('watch-status').likedCount,0);
  f.songs.push({title:'New',artist:'Fixture',id:'fixture0003'});
  f.advance();
  await f.tick();
  assert.equal(f.control('watch-status').likedCount,1);
});

test('mixed video likes beyond page 15 survive a failed first scan and do not starve playlists',async t=>{
  const f=setup(t),read=f.youtube.music;
  let failed=true;
  f.youtube.music=async(id,p,valid)=>{
    if(p.action!=='likes')return read(id,p,valid);
    const n=Number(p.pageToken||0);
    if(failed&&n===15)throw Error('Interrupted');
    return n===60?{songs:f.songs}:{songs:[],nextPage:String(n+1)};
  };
  f.start({likes:true,saveLikes:true});
  await f.tick();
  assert.equal(f.data().rev,0);
  failed=false;f.advance();f.restart();await f.tick();
  assert.equal(f.control('watch-status').likedCount,2);
  f.advance();await f.tick();
  assert.equal(Object.keys(f.data().records).filter(k=>k.startsWith('playlist:')).length,2);
  const before=f.data();
  f.youtube.music=async()=>({songs:[],nextPage:'repeat'});
  f.advance();await f.tick();
  assert.ok(f.control('watch-status').retrying);
  assert.deepEqual(f.data(),before);
});

test('upgrading legacy likes refreshes the music feed once and resumes the next playlist',async t=>{
  const f=setup(t);
  f.start({likes:true,saveLikes:true});
  await f.tick();
  f.legacyLikes();
  f.songs.push({title:'Other category',artist:'Fixture',id:'fixture0003'});
  f.restart();await f.tick();
  assert.equal(f.control('watch-status').likedCount,3);
  f.advance();f.restart();await f.tick();
  assert.ok(Object.values(f.data().records).some(row=>row.name==='Road'));
});

test('closed clients, restart, same-size reorder, deletion, empty playlist and idempotent checks',async t=>{
  const f=setup(t);
  f.start();
  f.restart();
  await f.tick();
  const initial=f.data(),id=Object.keys(initial.records).find(key=>key.startsWith('playlist:'));
  const order=()=>f.data().records[id].entries.map(e=>e.key);
  const before=order();
  assert.equal(before.length,2);
  await f.tick();
  assert.equal(f.reads(),3);
  f.advance();await f.tick();
  assert.equal(f.data().rev,initial.rev);
  f.songs.reverse();f.advance();await f.tick();
  assert.deepEqual(order(),before.reverse());
  f.songs.pop();f.advance();await f.tick();
  assert.equal(order().length,1);
  f.songs.pop();f.advance();await f.tick();
  assert.deepEqual(order(),[]);
});

test('private-only playlist keeps its mirror without multiplying the backoff for unrelated playlists',async t=>{
  const f=setup(t),read=f.youtube.music;
  f.start({ids:['PLprivate','PLslow','PLnext']});
  await f.tick();
  const initial=f.data();
  let last;
  f.youtube.music=async(id,p,valid,options)=>{
    assert.equal(options.scheduled,true);
    last=p.playlistId;
    if(last==='PLnext'||last==='PLslow')throw Object.assign(Error('network'),{timedOut:true});
    if(p.action==='items')return {songs:[]};
    return read(id,p,valid,options);
  };
  f.advance();await f.tick();
  f.advance();await f.tick();
  assert.equal(last,'PLnext');
  f.advance(600000);await f.tick();
  assert.equal(last,'PLprivate');
  assert.deepEqual(f.data(),initial);
  f.youtube.music=read;
  f.restart();
  f.advance(99999);await f.tick();
  assert.deepEqual(f.data(),initial);
  f.advance(1);await f.tick();
  assert.equal(f.control('watch-status').retrying,false);
  assert.equal(Object.keys(f.data().records).filter(k=>k.startsWith('playlist:')).length,2);
});

test('incomplete pages preserve the last good copy and retry after backoff',async t=>{
  const f=setup(t);
  f.start();await f.tick();
  const initial=f.data();
  f.fail(true);f.songs.reverse();f.advance();await f.tick();
  assert.equal(f.control('watch-status').retrying,true);
  assert.deepEqual(f.data(),initial);
  f.fail(false);await f.tick();
  assert.equal(f.reads(),6);
  f.advance();await f.tick();
  assert.ok(f.data().rev>initial.rev);
});

test('replaced grants and stop requests invalidate in-flight pages without writing',async t=>{
  for(const cancel of ['stop','revoke']){
    const f=setup(t);
    f.start();
    let release;
    f.block(new Promise(resolve=>release=resolve));
    const work=f.tick();
    await new Promise(resolve=>setImmediate(resolve));
    await f.tick();
    assert.equal(f.reads(),3);
    if(cancel==='stop')f.control('watch-stop');else f.revoke();
    release();await work;
    assert.equal(f.data().rev,0);
    assert.equal(f.control('watch-status').watching,false);
  }
});

test('likes use shared immutable events and their own mirror without touching the queue',async t=>{
  const f=setup(t);
  f.start({ids:[],likes:true,saveLikes:true});
  await f.tick();f.restart();f.advance();await f.tick();
  assert.equal(f.data().feedback.length,2);
  assert.equal(f.data().records.queue,undefined);
  assert.ok(Object.values(f.data().records).some(list=>list.name==='Liked Music'));
});

test('a late second device cannot replace the first Docker watch during adoption',async t=>{
  const f=setup(t);
  f.start();
  const row=f.control('watch-adopt',{connectionId:'other',ids:[],likes:true,saveLikes:true});
  assert.equal(row.count,1);
  assert.equal(row.likes,false);
  await f.tick();
  assert.equal(f.reads(),3);
});

test('existing watches migrate intact and named Google accounts independently mirror likes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'jplay-watch-upgrade-'));
  const state=new State(dir),db=state.db;
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});
  db.exec(`CREATE TABLE music_watch(library TEXT PRIMARY KEY, token TEXT, owner TEXT, session TEXT, grantId TEXT, connection TEXT,
    selection TEXT, due INTEGER, checked INTEGER, failures INTEGER, cursor INTEGER);
    CREATE TRIGGER remove_music_watch AFTER DELETE ON devices BEGIN DELETE FROM music_watch WHERE session=OLD.id; END;`);
  const selection={ids:[],likes:true,saveLikes:true};
  db.prepare('INSERT INTO music_watch VALUES(?,?,?,?,?,?,?,0,0,0,0)').run(state.library,'legacy','owner','dev','main','main',JSON.stringify(selection));
  const youtube={account:(_,id)=>({connectionId:id}),music:async id=>({songs:[{title:id,artist:'artist',id:'fixture0001'}]})};
  const make=()=>musicWatch({db,youtube,valid:()=>true,library:(_,fn)=>fn(state)});
  let watcher=make();
  const ctl=(grantId,action)=>watcher.control({owner:'owner',library:state.library,session:'dev',grantId},
    {action,connectionId:grantId,...selection});
  const second='yt:owner:secondaccount';
  assert.ok(ctl('main','watch-status').watching);
  ctl(second,'watch-start');
  watcher=make();
  await watcher.tick();await watcher.tick();
  assert.equal(db.prepare("select count(*) n from records where id like 'playlist:ytm-%'").get().n,2);
  assert.equal(ctl(second,'watch-stop').watching,false);
  assert.ok(ctl('main','watch-status').watching);
  assert.equal(db.prepare("select count(*) n from sqlite_master where name='remove_music_watch'").get().n,1);
});
