'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {appleAudio}=require('./apple-audio.cjs');

// Use marker files and a controllable child process. These tests never start
// ffmpeg, fetch media, or depend on the speed of an encoder.
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-apple-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const work=[];
  function encode(_bin,args){
    const input=args[args.indexOf('-i')+1],output=args.at(-1);
    let resolve,reject;
    const task=new Promise((yes,no)=>{resolve=yes;reject=no});
    fs.writeFileSync(output,'partial');
    const child={
      name:path.basename(input),
      done(){fs.writeFileSync(output,'complete');resolve()},
      kill(){child.killed=true;reject(Error('cancelled'))},
      fail(){reject(Error('failed'))},
    };
    work.push(child);
    task.child=child;
    return task;
  }
  const compatible=appleAudio(root,encode);
  function read(name,options){
    const input=path.join(root,name);
    if(!fs.existsSync(input))fs.writeFileSync(input,'marker');
    return compatible(input,options);
  }
  return {work,read,root};
}

test('Apple playback waits for capacity, takes precedence over HEADs and shares range work',async t=>{
  const {read,work}=fixture(t);
  const a=read('a.webm',{warm:true}),b=read('b.ogg',{warm:true});
  assert.equal(work.length,1);
  const c=read('c.mka'),d=read('d.opus'),range=read('d.opus');
  assert.deepEqual(work.map(w=>w.name),['a.webm','c.mka']);
  work[0].done();await a;
  assert.equal(work[2].name,'d.opus');
  work[1].done();await c;
  assert.equal(work[3].name,'b.ogg');
  work[2].done();work[3].done();await b;
  const dest=await d;
  assert.equal(await range,dest);
  assert.equal(await read('d.opus'),dest);
  assert.match(await read('e.mp3'),/e\.mp3$/);
  assert.equal(work.length,4);
});

test('Apple GET promotes a waiting warmup and survives HEAD cancellation',async t=>{
  const {read,work}=fixture(t);
  const first=read('a.webm',{warm:true});
  const response=new EventEmitter();
  const head=read('b.ogg',{warm:true,response});
  const play=read('b.ogg');
  assert.equal(work.length,2);
  response.emit('close');
  assert.equal(await head,null);
  work[1].done();
  assert.equal(fs.readFileSync(await play,'utf8'),'complete');
  assert.equal(response.listenerCount('close'),0);
  work[0].done();await first;
});

test('Apple abandons stale warmups but keeps the encoder through a short probe-to-play transition',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {read,work,root}=fixture(t);
  const playing=new EventEmitter(),pending=new EventEmitter(),stale=new EventEmitter();
  const head=read('a.webm',{warm:true,response:playing});
  const queued=read('b.oga',{warm:true,response:pending});
  pending.emit('close');playing.emit('close');
  assert.deepEqual(await Promise.all([head,queued]),[null,null]);
  t.mock.timers.tick(100);
  const get=read('a.webm');
  const abandoned=read('c.webm',{warm:true,response:stale});
  stale.emit('close');assert.equal(await abandoned,null);
  const next=read('d.webm');
  t.mock.timers.tick(500);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(work.map(w=>w.name),['a.webm','c.webm','d.webm']);
  assert.equal(work[1].killed,true);
  work[0].done();work[2].done();await Promise.all([get,next]);
  assert.ok(!fs.readdirSync(root).some(n=>n.endsWith('.part')));
});

test('Apple bounds pending demand and wait time, then releases failed slots and allows retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {read,work}=fixture(t);
  const first=read('a.webm'),second=read('b.webm');
  const pending=Array.from({length:8},(_,i)=>read(i+'.webm'));
  await assert.rejects(read('overflow.webm'),{code:429});
  assert.equal(work.length,2);
  const waiting=Promise.all(pending.map(p=>assert.rejects(p,{code:429})));
  t.mock.timers.tick(15000);await waiting;
  const next=read('next.webm');
  work[0].fail();await assert.rejects(first,/failed/);
  assert.equal(work[2].name,'next.webm');
  const retry=read('a.webm');
  work[1].done();await second;
  assert.equal(work[3].name,'a.webm');
  work[2].done();work[3].done();await Promise.all([next,retry]);
});
