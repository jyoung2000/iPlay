'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {catalogPool}=require('./catalog-pool.cjs');
const {fixture}=require('./linked-audio.test.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const dz='https://api.deezer.com/search?q=Example&limit=12';
const apple='https://itunes.apple.com/search?term=Example&entity=song&limit=10';
const input={url:dz,method:'GET',headers:{'User-Agent':'AirwaveDiscovery/0.18.13'},maxBytes:4000000,timeoutMs:20000};
const answer=(n,headers={})=>({status:200,headers:{'content-type':'application/json',...headers},
  body:Buffer.from(JSON.stringify({data:[{id:n}]})).toString('base64'),wire:20,metered:false});

test('a disconnected tab stops its own provider POST without cancelling a shared read',async()=>{
  const controller=new AbortController(), signals=[];
  const request=catalogPool(async(_,signal)=>{signals.push(signal);return answer(1)});
  await Promise.all([request('a',{...input,method:'POST'},{signal:controller.signal}),
    request('a',input,{signal:controller.signal}),request('b',input)]);
  controller.abort();
  assert.equal(signals.length,2);
  assert.equal(signals[0].aborted,true);
  assert.equal(signals[1].aborted,false);
});

test('100 concurrent listeners share one matching public search with individual replies and no persistent cache',async()=>{
  let count=0;
  const request=catalogPool(async()=>answer(++count));
  const results=await Promise.all(Array.from({length:100},(_,i)=>request('user-'+i,{...input})));
  assert.equal(count,1);
  for(const result of results)assert.deepEqual(result,answer(1));
  results[0].headers.private=true;
  assert.equal(results[1].headers.private,undefined);
  assert.deepEqual(await request('next',input),answer(2));
  const appleSearch={...input,url:apple,headers:{}};
  await Promise.all([request('a',appleSearch),request('b',appleSearch),
    request('c',{...appleSearch,maxBytes:120000}),request('d',{...appleSearch,headers:{Accept:'application/json'}})]);
  assert.equal(count,5,'distinct limits and header sets are independent');
});

test('personal, credentialed, file, malformed and non-GET requests never enter the shared pool',async()=>{
  let count=0;
  const request=catalogPool(async()=>answer(++count));
  for(const patch of [
    {method:'POST'}, {method:'HEAD'}, {body:''}, {headers:{Authorization:'fixture'}}, {headers:{cookie:'fixture'}},
    {headers:{'x-request-id':'fixture'}}, {headers:{'Client-Token':'fixture'}}, {headers:{range:'bytes=0-1'}},
    {url:dz+'&access_token=fixture'}, {url:dz+'&q=duplicate'}, {url:apple+'&callback=fn'},
    {url:'https://api.deezer.com/user/1'}, {url:'https://api.deezer.com/playlist/1'},
    {url:'https://audio-ssl.itunes.apple.com/example.m4a'}, {url:'https://private.invalid/search?q=Example'},
    {url:dz.replace('https://','https://user@')}, {url:dz.replace('https://','http://')}
  ]){
    const read={...input,...patch};
    const [a,b]=await Promise.all([request('a',read),request('b',read)]);
    assert.notEqual(a.body,b.body,JSON.stringify(patch));
  }
  const [a,b]=await Promise.all(['a','b'].map(id=>request(id,input,{allHeadersAccepted:false})));
  assert.notEqual(a.body,b.body,'stripped headers cannot silently turn sensitive requests into public ones');
});

test('sensitive or unexpected provider responses go only to their original caller',async()=>{
  for(const patch of [
    {'Set-Cookie':'fixture'}, {'cache-control':'private'}, {'CDN-Cache-Control':'no-store'},
    {Vary:'Cookie'}, {vary:'*'}, {'content-type':'audio/mp4'}, {Location:dz},
    {'www-authenticate':'fixture'}, {'X-Session':'fixture'}, {'content-range':'bytes 0-12/13'}
  ]){
    let count=0;
    const request=catalogPool(async()=>answer(++count,patch));
    const [a,b,c]=await Promise.all(['a','b','c'].map(id=>request(id,input)));
    assert.equal(count,3,JSON.stringify(patch));
    assert.equal(new Set([a.body,b.body,c.body]).size,3);
  }
});

test('per-library concurrency, fair rotation, bounded fanout and capacity leave room for new listeners',async()=>{
  const sent=[],finish=[];
  const request=catalogPool(query=>new Promise(resolve=>{
    sent.push(query.url);finish.push(()=>resolve(answer(1)));
  }),{parallel:2,perLibrary:1,capacity:7,libraryCapacity:3,fanout:2});
  const get=(id,n)=>request(id,{...input,url:dz+n});
  const responses=[get('a',1),get('a',2),get('a',3)];
  assert.equal((await get('a',4)).status,503);
  responses.push(get('b',5),get('c',6),get('d',1));
  assert.equal((await get('e',7)).status,503);
  await tick();
  assert.deepEqual(sent,[dz+1,dz+5]);
  finish.shift()();await tick();
  assert.equal(sent.at(-1),dz+2);
  finish.shift()();await tick();
  assert.equal(sent.at(-1),dz+6);
  finish.shift()();await tick();
  assert.equal(sent.at(-1),dz+3);
  for(const done of finish)done();
  for(const result of await Promise.all(responses))assert.equal(result.status,200);
  assert.equal(sent.length,5);
});

test('fanout, queue timeout and provider exceptions release capacity for the next request',async()=>{
  let release;
  const request=catalogPool(()=>new Promise(resolve=>{release=resolve}),{parallel:1,fanout:2,waitMs:20});
  const a=request('a',input),b=request('b',input);
  assert.equal((await request('c',input)).status,503);
  const overflow=await request('d',{...input,url:apple});
  assert.equal(overflow.status,503);
  release(answer(1));await Promise.all([a,b]);
  const next=request('e',{...input,url:apple});
  await tick();release(answer(2));assert.deepEqual(await next,answer(2));
  let calls=0;
  const retry=catalogPool(async()=>{if(!calls++)throw Error('private');return answer(2)},{parallel:1});
  assert.equal((await retry('a',input)).error,'Catalog request failed.');
  assert.deepEqual(await retry('a',input),answer(2));
});

test('Play promotes a queued public lookup into reserved capacity without exceeding the global limit',async()=>{
  const sent=[],finish=[];
  const request=catalogPool(query=>new Promise(resolve=>{
    sent.push(query.url);finish.push(()=>resolve(answer(1)));
  }),{parallel:6,perLibrary:6});
  const get=(scope,n,foreground=false)=>request(scope,{...input,url:dz+n},{foreground});
  const calls=Array.from({length:7},(_,i)=>get('library',i));
  await tick();assert.equal(sent.length,5);
  calls.push(get('listener',6,true),get('other',8,true));
  await tick();
  assert.deepEqual(sent,[0,1,2,3,4,6].map(i=>dz+i));
  finish.shift()();await tick();
  assert.equal(sent.at(-1),dz+8);
  for(const done of finish.splice(0))done();
  await tick();assert.equal(sent.at(-1),dz+5);
  for(const done of finish)done();
  for(const result of await Promise.all(calls))assert.equal(result.status,200);
  assert.equal(sent.length,8);
});

test('a public provider failure cannot cause a retry storm or leak private response data',async()=>{
  let calls=0;
  const request=catalogPool(async()=>{calls++;return {...answer(1,{'set-cookie':'private'}),status:429}});
  const [first,...others]=await Promise.all(Array.from({length:100},(_,id)=>request(id,input)));
  assert.equal(calls,1);assert.equal(first.status,429);
  for(const result of others){
    assert.equal(result.status,503);assert.equal(result.body,'');assert.equal(result.headers['set-cookie'],undefined);
  }
});

test('the real Docker request route authenticates each guest and strips sensitive responses after checking sharing',async t=>{
  const base=await fixture(t,undefined,{catalog:async(json,signal,lookup)=>{
    if(typeof lookup!=='function')throw Error('missing public DNS check');
    const {url,foreground}=JSON.parse(json),headers={'content-type':'application/json'};
    if(foreground!==undefined)throw Error('internal priority flag escaped');
    const id=globalThis.fixtureSeq=(globalThis.fixtureSeq||0)+1;
    if(url.includes('private'))headers['set-cookie']='fixture';
    await new Promise(resolve=>setTimeout(resolve,120));
    return {status:200,wire:12,headers,body:Buffer.from(JSON.stringify({data:[{id}]})).toString('base64')};
  }});
  const guest=async()=>{
    const r=await fetch(base);await r.text();
    return {origin:base,'X-jPlay':'guest',cookie:r.headers.get('set-cookie').split(';')[0]};
  };
  const [first,second]=await Promise.all([guest(),guest()]);
  assert.notEqual(first.cookie,second.cookie);
  const call=(headers,url)=>fetch(base+'/hub/request',{method:'POST',headers,body:JSON.stringify({...input,url,foreground:headers===second})});
  const get=async(headers,url)=>{
    const r=await call(headers,url);assert.equal(r.status,200);
    const result=await r.json();
    assert.equal(result.wire,12);assert.equal(result.headers['set-cookie'],undefined);
    return result.body;
  };
  const [a,b]=await Promise.all([get(first,dz),get(second,dz)]);
  assert.equal(a,b);
  const privateRead=dz.replace('Example','private');
  const [c,d]=await Promise.all([get(first,privateRead),get(second,privateRead)]);
  assert.notEqual(c,d);
  const denied=await call({...first,cookie:''},dz);
  assert.equal(denied.status,401);
});
