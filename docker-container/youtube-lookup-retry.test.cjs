'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {scheduleLookups,locate}=require('./youtube-lookup-retry.cjs');

function fixture(t){
  const db=new DatabaseSync(':memory:');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-retry-'));
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true})});
  db.exec(`CREATE TABLE devices(id,kind);CREATE TABLE accounts(id,disabled);
    CREATE TABLE account_sessions(account,device);CREATE TABLE account_cache(account,directory);
    INSERT INTO devices VALUES(1,'android');CREATE TABLE meta(id,value);CREATE TABLE records(id,body)`);
  const rows=Array.from({length:50},(_,i)=>({key:'k'+i,title:'Song '+(i+1),artist:'Band, Guest & Duo'}));
  db.prepare("INSERT INTO records VALUES('queue',?)").run(JSON.stringify({result:{items:rows.map(track=>({track}))}}));
  const now=Date.UTC(2027,0,1,8,0,5),calls=[];
  const plan={start:new Date(now).toISOString(),slots:[1,2,3,4,5,6,7,8,9,15,19],
    window:rows.map(t=>createHash('sha256').update(t.key).digest('hex').slice(0,12))};
  const file=path.join(root,'lookup-retry.json');
  fs.writeFileSync(file,JSON.stringify(plan));
  let clock=now-1000,run;
  const opts={root,db,now:()=>clock,later:(fn,delay)=>{
    run=async()=>{clock+=delay;run=null;await fn()};return {unref(){}};
  },youtube:{publicEnabled:()=>true,searchResult:async (query,limit,bg,valid)=>{
    assert.equal(bg,true);assert.equal(valid(),true);calls.push(query);return {status:'ok',items:[{}]};
  }},workerFor:()=>({hasLocal:()=>false})};
  return {opts,plan,calls,file,start:()=>{run=null;scheduleLookups(opts)},tick:()=>run?.(),
    advance:ms=>{clock+=ms},status:()=>JSON.parse(fs.readFileSync(path.join(root,'lookup-retry-status.json'),'utf8'))};
}
test('the clock, signed queue window and restart progress bound the one-shot public lookups',async t=>{
  const f=fixture(t);
  assert.equal(locate(f.opts,f.plan).count,11);
  f.start();assert.deepEqual(f.calls,[]);
  await f.tick();assert.deepEqual(f.calls,['Band Song 1']);
  f.start();
  for(let i=0;i<10;i++)await f.tick();
  f.start();await f.tick();
  assert.deepEqual(f.calls,f.plan.slots.map(n=>'Band Song '+n));
  assert.equal(f.status().done,'complete');
  assert.ok(!JSON.stringify(f.status()).includes('Band'));
});
test('held files skip search and a disconnected phone stops subsequent lookups',async t=>{
  const f=fixture(t);
  f.opts.workerFor=()=>({hasLocal:()=>true,savedSources:()=>[['k0','https://music.youtube.com/watch?v=abcdefghijk']]});
  f.start();await f.tick();
  assert.equal(f.status().results[0].status,'held');
  f.opts.db.exec('DELETE FROM devices');
  await f.tick();assert.equal(f.status().done,'queue-changed');assert.deepEqual(f.calls,[]);
});
test('a provider pause persists across restart and quota stops remaining work',async t=>{
  const f=fixture(t);
  const until=Date.parse(f.plan.start)+60000;
  f.opts.youtube.searchResult=async()=>({status:'cooldown',retryAt:until,items:[]});
  f.start();await f.tick();assert.ok(f.status().next>until);assert.equal(f.status().results.length,0);
  f.opts.youtube.searchResult=async()=>({status:'quota',items:[]});
  f.start();await f.tick();assert.ok(f.opts.now()>until);assert.equal(f.status().done,'quota');
});
test('an expired or cancelled plan cannot start a search',async t=>{
  const f=fixture(t);f.start();fs.unlinkSync(f.file);
  await f.tick();assert.equal(f.status().done,'cancelled');assert.deepEqual(f.calls,[]);
  const g=fixture(t);g.advance(3*3600000);g.start();await g.tick();
  assert.equal(g.status().done,'expired');assert.deepEqual(g.calls,[]);
});
