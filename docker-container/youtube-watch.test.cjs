'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {State}=require('./state.cjs');
const {musicWatch}=require('./youtube-watch.cjs');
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
  return {start,control,data,songs,tick:()=>watcher.tick(),advance:()=>clock+=300000,reads:()=>reads,
    block:promise=>later=promise,fail:value=>fault=value,revoke:()=>grant='new',
    restart(){state.db.close();state=new State(dir);watcher=make()}};
}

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
