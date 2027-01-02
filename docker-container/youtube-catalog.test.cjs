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
  const state={db,time:Date.parse('2026-03-08T09:00:00Z'),calls:[],ids:[],logs:[]};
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
  state.registry=youtubeAccounts(db,{now:()=>state.time});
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

function musicPage(call) {
  const ids=['example0001','example0002'];
  if(call.path.endsWith('/search'))return Response.json({items:ids.map(videoId=>({id:{videoId}}))});
  return Response.json({items:ids.map(id=>({id,status:{privacyStatus:'public',uploadStatus:'processed'},
    snippet:{title:'Fixture',channelTitle:'Artist - Topic',channelId:'UC'+'a'.repeat(22),description:'omit-this'},
    contentDetails:{duration:'PT2M3S'}}))});
}

test('Galaxy, Windows, web and queue workers share a verified page across restarts and project holds',async t=>{
  const f=await fixture(t,1,call=>call.params.get('q')==='limit'?denied('quotaExceeded'):musicPage(call));
  const ask=(service,q,limit=10,owner=key())=>service.searchResult(q,limit,false,()=>true,owner);
  const [phone,windows]=await Promise.all([ask(f.service,'Private Query Café',1),ask(f.service,'private  query CAFE\u0301')]);
  assert.equal(phone.items.length,1);
  assert.equal(windows.items.length,2);
  phone.items[0].title='changed locally';
  assert.equal(windows.items[0].title,'Fixture');
  assert.equal(f.calls.length,2);
  f.time+=3600000;
  assert.equal((await ask(f.service,'limit')).status,'quota');
  const web=f.open();
  assert.deepEqual(await ask(web,' PRIVATE query café '),{...windows,cached:true});
  assert.deepEqual(await web.search('private query café',10,true,()=>true,key()),windows.items);
  assert.equal(web.catalogAccountsView().searchBudget.used,2);
  assert.equal(f.calls.length,3);
  const rows=f.db.prepare('SELECT * FROM youtube_lookup_cache').all();
  assert.equal(rows.length,1);
  assert.doesNotMatch(JSON.stringify(rows),/private query|omit-this|https?:|auth-0/i);
  f.time+=7*86400000;
  assert.equal((await ask(f.open(),'private query café')).status,'ok');
  assert.equal(f.calls.length,5);
});

test('private results never enter the hub disk cache and changing public credentials invalidates saved pages',async t=>{
  const f=await fixture(t,0,musicPage);
  const owner=randomBytes(32).toString('base64url');
  f.service.profileSearch(owner,{apiKey:key()});
  await f.service.search('question',10,false,()=>true,owner);
  assert.equal(f.db.prepare('SELECT count(*) n FROM youtube_lookup_cache').get().n,0);
  await f.service.search('question');
  assert.equal(f.calls.length,4);
  f.service.configure({apiKey:key(),publicCatalog:true});
  assert.equal(f.db.prepare('SELECT count(*) n FROM youtube_lookup_cache').get().n,0);
  await f.open().search('question');
  assert.equal(f.calls.length,6);
});

test('automatic routing uses an unused account before sending a new search and coalesces duplicates',async t=>{
  const f=await fixture(t,2,empty);
  await f.service.search('first');
  await f.service.search('FIRST');
  assert.equal(f.service.catalogAccountsView().activeId,f.ids[0],'cache hits do not switch accounts');
  await Promise.all([f.service.search('second'),f.service.search(' SECOND ')]);
  const snap=f.service.catalogAccountsView();
  assert.deepEqual(f.calls.map(c=>c.auth),['Bearer auth-0','Bearer auth-1']);
  assert.equal(snap.activeId,f.ids[1]);
  assert.equal(snap.lastAutoSwitch.reason,'unused');
  await f.service.search('third');
  assert.equal(f.calls.at(-1).auth,'Bearer auth-1','stay on the selected account once both are used');
});

test('one account-specific retry prefers another idle unused account in a larger pool',async t=>{
  const f=await fixture(t,3,(_,n)=>n===2?denied('userRateLimitExceeded'):empty());
  await f.service.search('first');
  await f.service.search('second');
  assert.deepEqual(f.calls.map(c=>c.auth),['Bearer auth-0','Bearer auth-1','Bearer auth-2']);
  const snap=f.service.catalogAccountsView();
  assert.equal(snap.activeId,f.ids[2]);
  assert.equal(snap.lastAutoSwitch.reason,'rate-limited');
});

test('an unused account on cooldown becomes eligible only after recovery',async t=>{
  const f=await fixture(t,2,empty);
  f.registry.mutate('catalog',2,'health',{accountId:f.ids[1],platform:'docker',
    state:'temporarily_unavailable',scope:'account',cooldownUntil:f.time+60000,lastCheckedAt:f.time});
  await f.service.search('first');
  await f.service.search('second');
  f.time+=61000;
  await f.service.search('third');
  assert.deepEqual(f.calls.map(c=>c.auth),['Bearer auth-0','Bearer auth-0','Bearer auth-1']);
});

test('a reconnected catalog account with zero requests takes over without replaying requests',async t=>{
  const f=await fixture(t,2,empty);
  const [first,other]=f.ids;
  f.service.catalogAccount('disconnect','','',other);
  for(let n=0;n<11;n++){
    if(n===7)f.time+=61000;
    await f.service.search('song '+n);
  }
  assert.equal(f.service.catalogAccountsView().activeId,first);
  const {url,binding}=f.service.catalogAccount('connect','https://fixture.test','session',other);
  const params=new URL(url).searchParams;
  params.set('code','renewed');
  await f.service.callback(params,binding,'fixture.test',()=>true);
  const snap=f.service.catalogAccountsView();
  assert.equal(snap.activeId,other);
  assert.deepEqual(snap.accounts.map(a=>a.diagnostics.requestsToday),[11,0]);
  assert.deepEqual(snap.searchBudget,{used:11,limit:90});
  assert.equal(f.calls.length,11);
  await f.service.search('new');
  assert.equal(f.calls.at(-1).auth,'Bearer renewed');
});

test('an unused account cannot override manual mode or the daily server cap',async t=>{
  const f=await fixture(t,2,empty);
  f.registry.mutate('catalog',2,'auto-switch',{enabled:false});
  for(let n=0;n<90;n++){
    if(n%8===0)f.time+=61000;
    assert.equal((await f.service.searchResult('query '+n)).status,'empty');
  }
  assert.ok(f.calls.every(c=>c.auth==='Bearer auth-0'));
  f.registry.mutate('catalog',3,'auto-switch',{enabled:true});
  const reopened=f.open();
  const result=await reopened.searchResult('waiting');
  assert.equal(result.status,'quota');
  assert.equal(f.calls.length,90);
  const snap=reopened.catalogAccountsView();
  assert.deepEqual(snap.searchBudget,{used:90,limit:90});
  assert.equal(snap.quotaUntil,result.retryAt);
  assert.equal(snap.lastAutoSwitch,null);
  f.time=result.retryAt;
  assert.equal((await reopened.searchResult('waiting')).status,'empty');
  assert.deepEqual(reopened.catalogAccountsView().searchBudget,{used:1,limit:90});
});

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

test('a burst on one grant stops at the first 429 and charges only the dispatch',async t=>{
  let finish;
  const f=await fixture(t,1,(_,n)=>n===1?new Promise(done=>{finish=done}):empty());
  const pending=Array.from({length:8},(_,i)=>f.service.searchResult('row '+i));
  await tick();
  assert.equal(f.calls.length,1);
  const until=f.time+185000;
  finish(Response.json({}, {status:429,headers:{'retry-after':new Date(until).toUTCString()}}));
  const replies=await Promise.all(pending);
  assert.equal(f.calls.length,1);
  for(const r of replies)assert.deepEqual(r,{items:[],status:'cooldown',retryAt:until});
  assert.equal(f.service.catalogAccountsView().accounts[0].diagnostics.requestsToday,1);
  assert.equal(f.service.catalogAccountsView().searchBudget.used,1);
  f.time=until-1;
  assert.equal((await f.open().searchResult('after restart')).status,'cooldown');
  f.time++;
  assert.equal((await f.service.searchResult('recovered')).status,'empty');
  assert.equal(f.calls.length,2);
});

test('a disconnected waiter spends no search slot and cannot suppress the next lookup',async t=>{
  let finish,valid=true;
  const f=await fixture(t,0,(_,n)=>n===1?new Promise(done=>{finish=done}):empty());
  const first=f.service.searchResult('first');
  const abandoned=f.service.searchResult('abandoned',5,false,()=>valid);
  const next=f.service.searchResult('next');
  await tick();
  valid=false;
  finish(empty());
  assert.equal((await first).status,'empty');
  assert.equal((await abandoned).status,'disabled');
  assert.equal((await next).status,'empty');
  assert.deepEqual(f.calls.map(c=>c.params.get('q')),['first','next']);
  assert.equal(f.service.catalogAccountsView().searchBudget.used,2);
});

test('overlapping grants keep the longest project hold even across the quota reset',async t=>{
  const resolvers=[];
  const f=await fixture(t,2,()=>new Promise(done=>resolvers.push(done)));
  f.registry.mutate('catalog',2,'spread',{enabled:true});
  const a=f.service.searchResult('a'),b=f.service.searchResult('b');
  await tick();
  assert.equal(resolvers.length,2);
  const retryAt=f.time+86400000;
  resolvers[0](Response.json({},{status:429,headers:{'retry-after':'86400'}}));
  assert.equal((await a).retryAt,retryAt);
  resolvers[1](denied('quotaExceeded'));
  assert.deepEqual(await b,{status:'quota',items:[],retryAt});
  const recovered=f.open();
  assert.equal(recovered.catalogAccountsView().quotaUntil,retryAt);
  f.time=retryAt-1;
  assert.deepEqual(await recovered.searchResult('still held'),{status:'quota',items:[],retryAt});
  assert.equal(f.calls.length,2);
});

test('the production Google transport exposes only Retry-After from a rejected request',async t=>{
  const {EventEmitter}=require('node:events');
  const {googleRequest}=require('./google-http.cjs');
  t.mock.method(require('node:https'),'request',(_url,_opts,receive)=>{
    const req=new EventEmitter();
    req.end=()=>{
      const res=Object.assign(new EventEmitter(),{statusCode:429,headers:{'retry-after':'183','set-cookie':'private'}});
      receive(res);
      res.emit('data',Buffer.from('{}'));
      res.emit('end');
    };
    return req;
  });
  const response=await googleRequest('https://youtube.googleapis.com/youtube/v3/search',{});
  assert.equal(response.status,429);
  assert.equal(response.headers.get('retry-after'),'183');
  assert.equal(response.headers.get('set-cookie'),null);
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
