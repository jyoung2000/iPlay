'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {catalogHealth,musicSearch}=require('./catalog-health.cjs');
const search={url:'https://music.youtube.com/youtubei/v1/search?alt=json',method:'POST'};
const sorry={status:403,headers:{'content-type':'text/html; charset=UTF-8'},body:Buffer.from('<title>Sorry...</title>automated queries').toString('base64')};

test('anonymous search refusals cool down the whole server, with one recovery probe and no shared results',async()=>{
  let now=100;
  const first=musicSearch({now:()=>now});
  const second=musicSearch({shared:structuredClone(first.shared),now:()=>now});
  const unexpected=()=>assert.fail('another upstream request');
  assert.equal(await first.request(search,async()=>sorry),sorry);
  const blocked=await second.request(search,unexpected);
  assert.equal(blocked.status,429);
  assert.equal(blocked.deferred,true);
  assert.equal(blocked.body,'');
  assert.equal(blocked.headers['retry-after'],'300');
  now+=300000;
  let finish;
  const probe=second.request(search,()=>new Promise(resolve=>{finish=resolve}));
  assert.equal((await first.request(search,unexpected)).deferred,true);
  finish({status:200,body:'private'});
  assert.equal((await probe).status,200);
  assert.deepEqual(await first.request(search,async()=>({status:200})),{status:200});
});

test('only anonymous Music searches affect the hold and a late success cannot erase a refusal',async()=>{
  let now=123;
  const guard=musicSearch({now:()=>now});
  for(const req of [{...search,headers:{Authorization:'Bearer example'}},{...search,headers:{cookie:'example'}},
    {...search,url:'https://music.youtube.com/youtubei/v1/browse'},{...search,url:'https://youtube.googleapis.com/youtube/v3/search'}]){
    assert.equal(await guard.request(req,async()=>sorry),sorry);
  }
  await guard.request(search,async()=>({status:403,headers:{'content-type':'application/json'}}));
  let finish;
  const prior=guard.request(search,()=>new Promise(resolve=>{finish=resolve}));
  await guard.request(search,async()=>({...sorry,headers:{...sorry.headers,'retry-after':'900'}}));
  finish({status:200});
  await prior;
  assert.equal((await guard.request(search,()=>assert.fail())).headers['retry-after'],'900');
  assert.equal((await guard.request({...search,headers:{cookie:'example'}},async()=>({status:200}))).status,200);
  now+=900000;
  await guard.request(search,async()=>({status:429,headers:{'retry-after':'20'}}));
  assert.equal((await guard.request(search,()=>assert.fail())).headers['retry-after'],'20');
});

test('sustained slow search cancellations back off, quick skips do not count and an abandoned probe expires',async()=>{
  let now=100;
  const guard=musicSearch({now:()=>now});
  const cancel=ms=>guard.request(search,async()=>{now+=ms;return {error:'AbortError: The operation was aborted'}});
  for(let n=0;n<5;n++)await cancel(80);
  for(let n=0;n<3;n++)assert.match((await cancel(3900)).error,/AbortError/);
  assert.equal((await guard.request(search,()=>assert.fail())).deferred,true);
  now+=60000;
  void guard.request(search,()=>new Promise(()=>{}));
  assert.equal((await guard.request(search,()=>assert.fail())).deferred,true);
  now+=30000;
  assert.equal((await guard.request(search,async()=>({status:200}))).status,200);
});

test('replacing the queue worker retains the refusal and reaches the authorized catalog without another HTTP request',async t=>{
  const {Worker}=require('node:worker_threads');
  const {once}=require('node:events');
  const {shared}=musicSearch();
  const engine=require.resolve('./engine.dist.cjs');
  const track={key:'fixture',provider:'deezer',title:'Demo',artists:['Artist'],duration:154};
  const run=async()=>{
    const requests=[];
    const worker=new Worker(`
      const {parentPort,workerData}=require('node:worker_threads');
      const code=require('node:fs').readFileSync(workerData.engine,'utf8');
      const load=require('node:module').createRequire(workerData.engine);
      const bridge={request:async input=>{
          parentPort.postMessage({host:new URL(JSON.parse(input).url).hostname});
          return workerData.fixture;
      }};
      new Function('require',code)(name=>name==='./bridge.cjs'?bridge:load(name));
    `,{eval:true,workerData:{engine,musicHold:shared,fixture:{...sorry,wire:64},feedback:[],fields:{settings:{}},seeds:[],
      publicCatalog:true,catalogWaitMs:1000,resolveTracks:[{track,exclude:[]}],parallel:1}});
    t.after(()=>worker.terminate());
    const exited=once(worker,'exit');
    let matched,calls=0;
    worker.on('message',m=>{
      if(m.host)requests.push(m.host);
      if(m.catalogId&&m.fallback){
        calls++;
        worker.postMessage({catalogId:m.catalogId,items:[{id:'abcdefghijk',channelId:'UC'+'a'.repeat(22),
          channelTitle:'Artist - Topic',title:'Demo',duration:154}]});
      }
      if(m.key===track.key)matched=m.url;
      if(m.done)void worker.terminate();
    });
    await exited;
    assert.equal(matched,'https://music.youtube.com/watch?v=abcdefghijk');
    assert.equal(calls,1);
    return requests;
  };
  assert.deepEqual(await run(),['music.youtube.com']);
  assert.deepEqual(await run(),[]);
});
test('three stalled requests cool down just the affected host and later recover',async()=>{
  let now=1,attempts=0;
  const health=catalogHealth({now:()=>now});
  const stalled=async()=>{attempts++;return {error:'SocketTimeoutException: timed out'}};
  const ok=async()=>({status:200});
  for(let i=0;i<3;i++)await health.request('one',stalled);
  await assert.rejects(health.request('one',stalled),/timeout/);
  assert.equal(attempts,3);
  assert.equal((await health.request('two',ok)).status,200);
  now+=30000;
  assert.equal((await health.request('one',ok)).status,200);
});
test('individual missing recordings leave the provider usable, 429 pauses a pass',async()=>{
  const health=catalogHealth();
  for(let i=0;i<4;i++)await health.request('a',async()=>({status:404}));
  await health.request('a',async()=>({status:429}));
  await assert.rejects(health.request('a',async()=>assert.fail('rate limited')),/429/);
});

test('a long discovery pass can resume at Retry-After with a separate deadline for each host',async()=>{
  let now=1000;
  const health=catalogHealth({now:()=>now});
  for(const host of ['one','two'])await health.request(host,async()=>({status:429,headers:host==='one'?{'retry-after':'5'}:{}}));
  now=5999;
  await assert.rejects(health.request('one',async()=>assert.fail()),/429/);
  now=6000;
  assert.equal((await health.request('one',async()=>({status:200}))).status,200);
  await assert.rejects(health.request('two',async()=>assert.fail()),/429/);
  now=61000;
  assert.equal((await health.request('two',async()=>({status:200}))).status,200);
});
