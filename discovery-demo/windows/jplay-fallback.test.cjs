'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createFallback}=require('./jplay-fallback.cjs');
const base='https://jplay.jymedia.cc';
const watch='https://music.youtube.com/watch?v=abcdefghijk';
const token='jp='+'g'.repeat(43);
const guest=()=>new Response(null,{headers:{'set-cookie':token+'; Secure'}});
const req={headers:new Headers({range:'bytes=0-',authorization:'private',cookie:'private'})};
const miss=async()=>new Response(null,{status:404});
test('only public sources recover and account, age, throttle and loop guards hold',async()=>{
  const f=createFallback(()=>assert.fail('unexpected remote'));
  assert.equal(f.canUse({headers:{host:'jplay.jymedia.cc:443'}}),false);
  assert.equal(f.canUse({headers:{'x-jplay-fallback':'1'}}),false);
  for (const url of ['https://example.com/',watch+'&token=private',watch.replace('.com','.com.example.org')])
    assert.equal((await f.serve(req,url,miss)).status,404);
  for (const r of [new Response('ok'),new Response(null,{status:429}),new Response(null,{status:404,headers:{'x-stream-error':'age-verification'}})])
    assert.equal(await f.serve(req,watch,()=>r),r);
  assert.equal((await f.search({query:'https://private'})).status,'unavailable');
});
test('single guest session, isolated catalog payload, ranged audio and pinned continuation',async()=>{
  let count=0;
  const f=createFallback(async(url,init)=>{
    assert.equal(init.redirect,'error');
    if(url===base+'/'){count++; return guest();}
    assert.equal(init.headers.cookie,token);
    assert.equal(init.headers.authorization,undefined);
    if(url.endsWith('youtube-public')){
      assert.deepEqual(JSON.parse(init.body),{query:'test',limit:10,background:false});
      return Response.json({status:'ok',items:[{id:'abcdefghijk'}]});
    }
    assert.equal(url,base+'/stream-audio?u='+encodeURIComponent(watch));
    const start=init.headers.range==='bytes=0-'?0:1;
    return new Response('ab'.slice(start),{status:206,headers:{'content-range':'bytes '+start+'-1/2','content-type':'audio/webm','set-cookie':'sensitive'}});
  });
  const [catalog,first]=await Promise.all([f.search({query:'test',secret:'private'}),f.serve(req,watch,miss)]);
  assert.equal(catalog.status,'ok');assert.equal(first.headers.get('set-cookie'),null);
  assert.equal(await first.text(),'ab');
  const next=await f.serve({headers:new Headers({range:'bytes=1-'})},watch,()=>assert.fail('pin lost'));
  assert.equal(await next.text(),'b');assert.equal(count,1);
});
test('invalid audio fails closed and hosted rate limits stop subsequent requests',async()=>{
  let hits=0;
  const f=createFallback(async url=>{
    if(url===base+'/')return guest();
    return ++hits===1?new Response('login'):new Response(null,{status:429,headers:{'retry-after':'60'}});
  });
  for(let n=0;n<3;n++)assert.equal((await f.serve(req,watch,miss)).status,404);
  assert.equal(hits,2);
});
