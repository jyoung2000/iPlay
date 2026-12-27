'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {youtubeLibrary}=require('./youtube-library.cjs');
const {youtubeAccounts}=require('./youtube-accounts.cjs');
const key=()=>randomBytes(24).toString('base64url');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const denied=(reason,status=403)=>Response.json({error:{message:'PRIVATE',errors:[{reason}]}},{status});
const empty=()=>Response.json({items:[]});
async function fixture(t,count,handler){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-catalog-'));
  const db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const state={time:Date.parse('2026-03-08T09:00:00Z'),calls:[],ids:[],logs:[]};
  const request=async(address,{body,headers})=>{
    if(body){
      const code=body.get('code')||body.get('refresh_token');
      return Response.json({access_token:code,refresh_token:code,scope:'https://www.googleapis.com/auth/youtube.readonly',expires_in:3600});
    }
    const url=new URL(address);
    const call={path:url.pathname,params:url.searchParams,auth:headers.Authorization,apiKey:headers['X-Goog-Api-Key']};
    state.calls.push(call);
    return handler(call,state.calls.length);
  };
  state.open=()=>youtubeLibrary(db,dir,request,()=>state.time,log=>state.logs.push(log));
  const service=state.service=state.open();
  state.registry=youtubeAccounts(db);
  if(!count)service.configure({apiKey:key(),publicCatalog:true});
  else service.configure({clientId:'catalog.apps.googleusercontent.com',clientSecret:key()});
  for(let i=0;i<count;i++){
    const id=state.registry.mutate('catalog',i,'add',{label:'Account '+i}).added.id;
    state.ids.push(id);
    const {url,binding}=service.catalogAccount('connect','https://fixture.test','session',id);
    const params=new URL(url).searchParams;
    params.set('code','auth-'+i);
    await service.callback(params,binding,'fixture.test',()=>true);
  }
  return state;
}

test('project quota survives restart, split and retry until Pacific midnight across DST',async t=>{
  const f=await fixture(t,3,(_,n)=>n===1?denied('quotaExceeded'):empty());
  f.registry.mutate('catalog',3,'spread',{enabled:true});
  const retryAt=Date.parse('2026-03-09T07:00:00Z');
  assert.deepEqual(await f.service.searchResult('PRIVATE'),{items:[],status:'quota',retryAt});
  const service=f.open();
  const snap=service.catalogAccountsView();
  assert.equal(snap.quotaUntil,retryAt);
  assert.equal(snap.activeId,f.ids[0]);
  assert.equal(snap.lastAutoSwitch,null);
  assert.equal(snap.accounts[0].diagnostics.requestsToday,1);
  assert.equal(snap.accounts[0].diagnostics.reason,'quota');
  assert.equal(snap.accounts[0].diagnostics.lastFailure,f.time);
  assert.equal(snap.accounts[0].health.docker.scope,'project');
  await service.probe('ytcat:'+f.ids[1],'retry',()=>true);
  assert.equal((await service.searchResult('next')).status,'quota');
  assert.equal(f.calls.length,1);
  assert.doesNotMatch(JSON.stringify([snap,f.logs]),/PRIVATE|auth-0/);
  f.time=retryAt;
  assert.equal(service.catalogAccountsView().accounts[0].diagnostics.requestsToday,0);
  assert.equal((await service.searchResult('next')).status,'empty');
  assert.equal(f.calls.length,2);
});

for(const [reason,code,status] of [['PRIVATE',403,'denied'],['rateLimitExceeded',403,'cooldown'],['unknown',429,'cooldown'],['timeout',0,'unavailable']]){
  test('no alternate or leaked details on '+reason,async t=>{
    const f=await fixture(t,2,()=>{
      if(!code)throw new DOMException('PRIVATE','TimeoutError');
      return denied(reason,code);
    });
    const result=await f.service.searchResult('PRIVATE');
    assert.equal(result.status,status);
    assert.ok(result.retryAt>f.time);
    const snap=f.service.catalogAccountsView();
    assert.equal(snap.accounts[0].diagnostics.reason,code===0?'timeout':status==='cooldown'?'rate-limited':'denied');
    assert.equal(snap.activeId,f.ids[0]);
    assert.doesNotMatch(JSON.stringify([result,snap,f.logs]),/PRIVATE/);
    await f.service.search('next');
    assert.equal(f.calls.length,1);
  });
}

test('only one alternate per search; cooling grants are skipped, then rejoin split',async t=>{
  const f=await fixture(t,3,(_,n)=>n<=2?denied('userRateLimitExceeded'):empty());
  assert.equal((await f.service.searchResult('one')).status,'cooldown');
  assert.deepEqual(f.calls.map(c=>c.auth),['Bearer auth-0','Bearer auth-1']);
  const snap=f.service.catalogAccountsView();
  const until=snap.accounts[0].diagnostics.cooldownUntil;
  assert.ok(until>f.time);
  f.registry.mutate('catalog',snap.rev,'spread',{enabled:true});
  await f.service.search('two');
  assert.equal(f.calls.at(-1).auth,'Bearer auth-2');
  f.time=until+1;
  for(const q of ['a','b','c'])await f.service.search(q);
  assert.equal(new Set(f.calls.slice(-3).map(c=>c.auth)).size,3);
  const d=f.service.catalogAccountsView().accounts[0].diagnostics;
  assert.equal(d.lastSuccess,f.time);
  assert.ok(d.lastFailure<d.lastSuccess);
  assert.equal(d.reason,'rate-limited');
  assert.equal(f.service.catalogAccountsView().accounts[0].health.docker.state,'available');
  assert.equal(d.cooldownUntil,undefined);
});

test('foreground jumps background work, coalesces, caches empty, leaves two slots under minute cap',async t=>{
  const f=await fixture(t,0,empty);
  const ask=(q,bg=false)=>f.service.searchResult(q,5,bg);
  await Promise.all([ask('bg',true),ask('fg'),ask(' FG ',true)]);
  assert.deepEqual(f.calls.map(c=>c.params.get('q')),['fg','bg']);
  assert.deepEqual(await ask('Fg'),{items:[],status:'empty',cached:true});
  for(let i=0;i<4;i++)await ask('other'+i,true);
  assert.equal((await ask('reserve',true)).status,'cooldown');
  assert.equal((await ask('reserve')).status,'empty');
  assert.equal((await ask('final')).status,'empty');
  assert.equal((await ask('overflow')).status,'cooldown');
  assert.equal(f.calls.length,8);
});

test('a removed grant cannot finish or cache a late search, or restore deleted diagnostics',async t=>{
  let finish;
  const f=await fixture(t,2,()=>new Promise(resolve=>{finish=resolve}));
  const pending=f.service.searchResult('late');
  await tick();
  assert.equal(f.service.catalogAccountsView().accounts[0].diagnostics.inFlight,1);
  assert.equal(f.service.catalogAccountsView().accounts[0].diagnostics.searchesInFlight,1);
  f.service.catalogAccount('disconnect','','',f.ids[0]);
  finish(Response.json({items:[{id:{videoId:'fixture0001'}}]}));
  assert.deepEqual((await pending).items,[]);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.service.catalogAccountsView().accounts[0].diagnostics,{requestsToday:0,inFlight:0,searchesInFlight:0});
});

test('a session revoked during a channel test cannot commit a late success',async t=>{
  let finish,valid=true;
  const f=await fixture(t,1,()=>new Promise(resolve=>{finish=resolve}));
  const pending=f.service.probe('ytcat:'+f.ids[0],'test',()=>valid);
  await tick();
  assert.equal(f.calls[0].path,'/youtube/v3/channels');
  assert.equal(f.calls[0].params.get('mine'),'true');
  valid=false;
  finish(empty());
  await assert.rejects(pending);
  const d=f.service.catalogAccountsView().accounts[0].diagnostics;
  assert.equal(d.lastSuccess,undefined);
  assert.equal(d.inFlight,0);
});

test('profile retry of a revoked grant reports reauthorization without reviving the credential',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-probe-'));
  const db=new DatabaseSync(':memory:');
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const service=youtubeLibrary(db,dir,async(address,{body})=>{
    if(!body)return empty();
    if(body.has('code'))return Response.json({scope:'https://www.googleapis.com/auth/youtube.readonly',access_token:key(),refresh_token:key(),expires_in:3600});
    return Response.json({error:'invalid_grant',error_description:'PRIVATE'},{status:400});
  });
  service.configure({clientId:'catalog.apps.googleusercontent.com',clientSecret:key()});
  const id='yt:'+key()+':'+key();
  const {url,binding}=service.account('connect',id,'https://fixture.test','session');
  const params=new URL(url).searchParams;
  params.set('code','fixture');
  await service.callback(params,binding,'fixture.test',()=>true);
  await service.probe(id,'test',()=>true);
  await service.probe(id,'retry',()=>true);
  const status=service.account('status',id);
  assert.equal(status.connected,false);
  assert.equal(status.diagnostics.reason,'needs-sign-in');
  assert.equal(status.diagnostics.requestsToday,1);
  assert.equal(status.diagnostics.inFlight,0);
  assert.ok(status.diagnostics.lastFailure>=status.diagnostics.lastSuccess);
  assert.doesNotMatch(JSON.stringify(status),/PRIVATE/);
  service.account('disconnect',id);
  assert.deepEqual(service.account('status',id).diagnostics,{requestsToday:0,inFlight:0});
});

test('a failed probe cannot switch to another account on a catalog denial',async t=>{
  const f=await fixture(t,2,()=>denied('forbidden'));
  await f.service.probe('ytcat:'+f.ids[0],'test',()=>true);
  assert.equal((await f.service.searchResult('next')).status,'denied');
  assert.equal(f.calls.length,1);
  assert.equal(f.service.catalogAccountsView().activeId,f.ids[0]);
});

test('personal keys stay isolated through restart, coalescing, quota pauses and removal',async t=>{
  const f=await fixture(t,0,(_,n)=>n===2?denied('quotaExceeded'):empty());
  const owner=randomBytes(32).toString('base64url'),other=randomBytes(32).toString('base64url');
  const apiKey=key();
  assert.deepEqual(f.service.profileSearch(owner,{apiKey}),{hasKey:true,useAccount:false});
  const service=f.open();
  const lookup=(query,id=owner)=>service.searchResult(query,10,false,()=>true,id);
  await Promise.all([lookup('title'),lookup('title')]);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].apiKey,apiKey);
  assert.equal((await lookup('other title')).status,'quota');
  assert.equal((await lookup('pause')).status,'quota');
  assert.equal((await lookup('title',other)).status,'empty');
  assert.equal(f.calls.length,3);
  assert.notEqual(f.calls[2].apiKey,apiKey);
  assert.deepEqual(service.profileSearch(owner,{apiKey:''}),{hasKey:false,useAccount:false});
  await lookup('after removal');
  assert.equal(f.calls[3].apiKey,f.calls[2].apiKey);
  assert.equal(JSON.stringify([service.profileSearch(owner),f.logs]).includes(apiKey),false);
});

test('personal Google grants only back public metadata with explicit consent',async t=>{
  const f=await fixture(t,1,()=>empty());
  const owner=randomBytes(32).toString('base64url');
  const {url,binding}=f.service.account('connect',owner,'https://fixture.test','session');
  const params=new URL(url).searchParams;
  params.set('code','personal');
  await f.service.callback(params,binding,'fixture.test',()=>true);
  const lookup=()=>f.service.searchResult('title',10,false,()=>true,owner);
  await lookup();
  assert.notEqual(f.calls[0].auth,'Bearer personal');
  f.service.profileSearch(owner,{useAccount:true});
  await lookup();
  assert.equal(f.calls[1].auth,'Bearer personal');
  f.service.account('disconnect',owner,'','');
  await lookup();
  assert.equal(f.calls.length,2);
});

test('a shared Retry-After pauses all accounts and survives a service restart',async t=>{
  const f=await fixture(t,2,(_,n)=>n===1 ? Response.json({error:{status:'RESOURCE_EXHAUSTED'}},
    {status:429,headers:{'retry-after':'165'}}) : empty());
  f.registry.mutate('catalog',2,'spread',{enabled:true});
  const result=await f.service.searchResult('first');
  assert.equal(result.status,'cooldown');
  assert.equal(result.retryAt,f.time+165000);
  f.time+=90000;
  assert.equal((await f.open().searchResult('second')).status,'cooldown');
  assert.equal(f.calls.length,1);
  f.time+=76000;
  assert.equal((await f.service.searchResult('third')).status,'empty');
});
test('split searches prefer a free account while another request is still in flight',async t=>{
  let finish;
  const f=await fixture(t,2,(_,n)=>n===1?new Promise(done=>{finish=done}):empty());
  f.registry.mutate('catalog',2,'spread',{enabled:true});
  const first=f.service.searchResult('slow');
  await tick();
  try {
    await f.service.searchResult('second');
    await f.service.searchResult('third');
    assert.deepEqual(f.calls.map(x=>x.auth),['Bearer auth-0','Bearer auth-1','Bearer auth-1']);
  } finally {finish(empty());await first}
});
