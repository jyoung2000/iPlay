'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {queueBudget}=require('./queue-budget.cjs');
const {createDownloads}=require('../discovery-demo/windows/downloads.cjs');
const GB=1024**3;
test('shares one total across active libraries, not devices, and redistributes capped shares',()=>{
  let now=100;
  const pool=queueBudget(new Map([['idle',8*GB]]),()=>now);
  const a=pool.open('a'),b=pool.open('b'),guest=pool.open('guest');
  a.touch();pool.open('a').touch();b.touch();
  assert.equal(a.limit(),146*GB);
  assert.equal(pool.snapshot().queueShares,2);
  guest.cap(2*GB);guest.touch();
  assert.equal(b.limit(),145*GB);
  a.cap(30*GB);
  assert.equal(b.limit(),260*GB);
  b.update(225*GB);
  a.cap(200*GB);
  assert.equal(b.limit(),145*GB);
  assert.equal(a.limit(),65*GB,'the first library keeps its files');
  assert.equal(pool.snapshot().queueBytes,233*GB);
  now+=1800001;
  a.touch();
  assert.equal(a.limit(),67*GB,'dormant caches still consume space');
  pool.forget('idle');
  assert.equal(a.limit(),75*GB);
  pool.configure(250,false);
  assert.equal(a.limit(),25*GB);
  assert.equal(b.limit(),250*GB);
  pool.configure(100,true);
  assert.equal(a.limit(),0);
  assert.equal(pool.snapshot().queueBytes,225*GB);
  assert.throws(()=>pool.configure(301,true));
});
test('disabling automatic shares retains aggregate enforcement and custom caps',()=>{
  const pool=queueBudget([]);
  const a=pool.open('a'),b=pool.open('b');
  a.touch();b.touch();a.cap(50*GB);b.cap(300*GB);
  assert.equal(b.limit(),250*GB);
  pool.configure(300,false);
  assert.equal(a.limit(),50*GB);
  assert.equal(b.limit(),300*GB);
  a.update(11*GB);
  assert.equal(b.limit(),289*GB);
  pool.configure(300,true);
  assert.equal(b.limit(),250*GB);
});
test('two simultaneous phone uploads cannot spend the same bytes, and clear returns the space',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-budget-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const pool=queueBudget([['inactive',GB/4-30]]);
  pool.configure(0.25,false);
  const worker=id=>{
    const base=path.join(dir,id);
    const dl=createDownloads({saveDir:base,cacheDir:path.join(base,'Cache'),tempRoot:base,
      toolsDir:base,queueBudget:pool.open(id),retainQueue:true,spawnImpl(){throw Error('Offline test')}});
    dl.handle({op:'cache-config',limitGb:0.25});
    t.after(()=>dl.shutdown());
    return dl;
  };
  const a=worker('a'),b=worker('b');
  const url='https://music.youtube.com/watch?v=test0000001';
  const stage=dl=>{
    const file=dl.stageCache('fixture',url,'wav',20);
    fs.writeFileSync(file.file,Buffer.alloc(20));
    return file;
  };
  const one=stage(a),two=stage(b);
  try{
    const completed=await Promise.allSettled([one.publish(()=>{}),two.publish(()=>{})]);
    assert.equal(completed[0].status,'fulfilled');
    assert.equal(completed[1].reason.code,507);
    assert.equal(pool.snapshot().queueBytes,GB/4-10);
    assert.equal(b.health().cache_limit_bytes,10);
  }finally{await one.close();await two.close()}
  await a.handle({op:'cache-clear'});
  assert.equal(b.health().cache_limit_bytes,30);
  assert.equal(b.hasLocal(url),false);
  const retry=stage(b);
  try{await retry.publish(()=>{})}finally{await retry.close()}
  assert.equal(b.hasLocal(url),true);
  assert.equal(a.hasLocal(url),false);
});
