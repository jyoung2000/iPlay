'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {radioService,directory,stationAddress}=require('./radio-service.cjs');
const {createRadio}=require('../discovery-demo/windows/radio.cjs');
const {fixture}=require('./linked-audio.test.cjs');
const listener='0'.repeat(32),stationId='11111111-2222-3333-4444-555555555555';
const url='https://broadcaster.example.test/live',search='https://de1.api.radio-browser.info/json/stations/search?limit=24';
const directoryResponse=[{stationuuid:stationId,name:'Test station',url}];

test('Docker directory requests read public station metadata and validate redirect destinations',async t=>{
  let calls=0;
  const service=radioService({createRadio,openPublic:async(raw,_headers,_hops,policy)=>{
    calls++;
    assert.equal(raw,search);
    assert.ok(policy.allow(new URL(raw)));
    assert.ok(!policy.allow(new URL('https://another.example.test/')));
    assert.ok(!policy.publicIP({address:'192.168.8.119',family:4}));
    return Readable.from([Buffer.from(JSON.stringify(directoryResponse))]);
  }});
  t.after(()=>service.shutdown());
  const get=url=>service.handle('user',{op:'request',listener,url});
  const responses=await Promise.all([get(search),get(search)]);
  assert.equal(calls,1);
  assert.deepEqual(JSON.parse(responses[0].text),directoryResponse);
  for(const raw of ['http://localhost/',url,search.replace('stations/search','serverconfig'),search.replace('de1.','bad.'),search.replace('de1.','user@de1.')])await assert.rejects(get(raw));
  assert.equal(calls,1);
  for(const host of ['de1','fi1','at1'])assert.ok(directory(new URL(search.replace('de1.',host+'.'))));
  assert.ok(!stationAddress(new URL('https://radio.example.test:22')));
  assert.ok(!stationAddress(new URL('file:///data/jplay.db')));
});
function offline(t){
  let now=0,stopped=0;
  const urls=[];
  const service=radioService({now:()=>now,createRadio(){
    let current;
    return {handle:async cmd=>{
      if(cmd.op==='request'){
        urls.push(cmd.url);
        return {text:JSON.stringify(directoryResponse)};
      }
      if(cmd.op==='start')current={id:'opaque',url:cmd.url};
      if(cmd.op==='metadata')return {state:'failed',detail:'private address'};
      if(!current)throw Error('No session');
      return {...current,...cmd};
    },shutdown(){if(current)stopped++;current=null}};
  }});
  t.after(()=>service.shutdown());
  return {urls,stopped:()=>stopped,advance:()=>{now+=91000},
    run:(op,fields={},owner='one')=>service.handle(owner,{op,listener,...fields})};
}
test('one decoder per tab, private controls and cleanup on stop or lost connection',async t=>{
  const {run,advance,stopped}=offline(t);
  await run('request',{url:search});
  assert.equal((await run('start',{url,stationId})).url,url);
  for(const op of ['state','pause','rewind','live','pull','shuffle','sample']){
    assert.equal((await run(op)).op,op);
    await assert.rejects(run(op,{},'other'));
    await assert.rejects(run(op,{listener:'a'.repeat(32)}));
  }
  assert.equal((await run('metadata',{url})).detail,undefined);
  await run('stop');
  assert.equal(stopped(),1);
  await assert.rejects(run('pull'));
  await run('start',{url,stationId});
  advance();
  await run('start',{url,stationId},'two');
  assert.equal(stopped(),2);
  await assert.rejects(run('pull'));
});
test('a saved station can be restored by its directory id without trusting the old address',async t=>{
  const {run,urls}=offline(t);
  const saved=await run('start',{url:'https://stale.example.test/live',stationId});
  assert.ok(urls[0].endsWith('/json/stations/byuuid/'+stationId));
  assert.equal(saved.url,url);
  await assert.rejects(run('start',{url:'https://unrelated.example.test/',stationId:'unknown'}));
  assert.equal(urls.length,1);
});
test('Radio POST enforces the session, origin and mode on the same path as the app',async t=>{
  const base=await fixture(t);
  const page=await fetch(base);
  const cookie=page.headers.get('set-cookie').split(';')[0];
  await page.text();
  const send=(extra={},op='stop')=>fetch(base+'/hub/radio',{method:'POST',
    headers:{cookie,origin:base,'X-jPlay':'guest',...extra},body:JSON.stringify({op,listener,url:'http://localhost/'})});
  assert.deepEqual(await (await send()).json(),{stopped:true});
  assert.equal((await send({cookie:''})).status,401);
  assert.equal((await send({origin:'https://foreign.example.test'})).status,403);
  assert.equal((await send({'X-jPlay':'web'})).status,409);
  assert.equal((await send({},'request')).status,400);
  assert.equal((await send({},'pull')).status,400);
});

test('directory recovers from malformed and timed-out mirrors, coalesces requests and expires stale replies',async t=>{
  let now=0,down=false;
  const urls=[];
  const service=radioService({now:()=>now,createRadio:()=>({shutdown(){},async handle({url}){
    urls.push(url);
    if(down||url.includes('fi1.'))throw Error('timeout');
    return {text:url.includes('de1.')?'{}':JSON.stringify(directoryResponse)};
  }})});
  t.after(()=>service.shutdown());
  const get=url=>service.handle('user',{op:'request',listener,url});
  const [a,b]=await Promise.all([get(search),get(search.replace('de1','at1'))]);
  assert.deepEqual(JSON.parse(a.text),directoryResponse);
  assert.deepEqual(a,b);assert.equal(urls.length,3);
  await get(search);assert.equal(urls.length,3);
  await assert.rejects(get(search.replace('de1.','bad.')));
  now=60000;down=true;
  assert.deepEqual(await get(search),a);
  now=301000;
  await assert.rejects(get(search),/timeout/);
});
