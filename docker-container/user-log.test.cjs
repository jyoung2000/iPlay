'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {EventEmitter}=require('node:events');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {fixture}=require('./linked-audio.test.cjs');
const {createUserLog}=require('./user-log.cjs');
const {createPreloadLog}=require('./preload-log.cjs');

function setup(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE meta(id TEXT PRIMARY KEY,value TEXT); CREATE TABLE accounts(id TEXT PRIMARY KEY,display_name TEXT)');
  let now=Date.now();
  const preload=createPreloadLog(db,(...args)=>log.preload(...args));
  const log=createUserLog(db,preload.accountScope,()=>now);
  return {db,preload,log,line:event=>new Date(now).toISOString()+' '+event,advance:ms=>now+=ms};
}

test('download failures identify the operation without a URL or request body',t=>{
  const {log}=setup(t),response=new EventEmitter();
  response.statusCode=400;
  log.observe('Shared','/hub/downloads',response);
  response.jplayOperation='cache-config';
  response.emit('finish');
  assert.equal(log.latest({}).events[0].event,'downloads failed 400 cache-config');
});

test('failed web reads are distinct from Android range probes and optional whole-file cache misses',t=>{
  const {log}=setup(t);
  for(const kind of ['android-range','android-file',null]){
    const res=new EventEmitter();
    res.statusCode=404;
    log.observe('Shared','/local-audio',res,false,kind);
    res.emit('finish');
  }
  assert.deepEqual(log.latest({}).events.map(e=>e.event),[
    'audio-cache failed 404','audio-cache miss 404 android-file','audio-cache miss 404 android-range'
  ]);
});

test('Apple measurements have server time, bounded counts and a 24 hour lifetime',t=>{
  const {log,advance}=setup(t);
  const sample={stage:'passed',hiddenMs:25000,advancedMs:24000,transitions:2,mediaError:0};
  for(const bad of [{stage:'other'},{advancedMs:'24000'},{mediaError:5},{transitions:1},{hiddenMs:-1},{advancedMs:0}]){
    assert.equal(log.appleCheck('Guest 123456',{...sample,...bad}),false);
  }
  assert.equal(log.appleCheck('Guest 123456',{...sample,at:0}),true);
  assert.equal(log.latest({}).events[0].event,'apple-check passed 25000 24000 2 0');
  const attempt={...sample,run:'deadbeef',device:'iPad',clockMs:25500,ready:4,network:1};
  for(const bad of [{run:'https://bad.test'},{device:'private account'},{clockMs:37001},{network:-1},{ready:9}]){
    assert.equal(log.appleCheck('Guest 123456',{...attempt,...bad}),false);
  }
  assert.equal(log.appleCheck('Guest 123456',attempt),true);
  assert.equal(log.latest({search:'deadbeef'}).events[0].event,'apple-check passed 25000 24000 2 0 #deadbeef iPad clock-ms 25500 ready 4 network 1');
  const response=new (require('node:events').EventEmitter)();
  response.statusCode=200;response.writableFinished=true;
  log.appleManifest('deadbeef',response);log.appleManifest('deadbeef',response);
  log.appleManifest('not a code',response);
  response.emit('finish');response.emit('close');
  const receipts=log.latest({scope:'Apple check'}).events;
  assert.deepEqual(receipts.map(x=>x.event),['apple-check manifest 200 #deadbeef']);
  advance(86400001);log.prune();
  assert.deepEqual(log.latest({}).events,[]);
});

test('diagnostics accept only the client vocabulary and fixed non-negative counts',t=>{
  const {log,line,preload}=setup(t);
  const src=fs.readFileSync(path.join(__dirname,'../discovery-demo/web/src/engine/diagnostics.ts'),'utf8');
  for(const name of ['events','states']){
    const list=src.split('const '+name+' = [')[1].split('] as const')[0].match(/[a-z-]+/g);
    for(const item of list)assert.ok(log.receive('Shared','web',[line(name==='events'?item+' failed':'api '+item)]),item);
  }
  assert.ok(log.receive('Shared','android',[line('discovery gathering 7 10 1 2')]));
  assert.ok(!log.receive('Shared','server',[line('playback playing')]));
  assert.ok(!log.receive('private','web',[line('playback playing')]));
  assert.ok(!log.receive('Shared','web',Array(51).fill(line('playback playing'))));
  assert.ok(!log.receive('Shared','web',[new Date(Date.now()+86400000).toISOString()+' playback playing']));
  for(const value of ['api failed 0 0 0 0 0','api failed -1','api failed 1234567890','api failed\nadmin',
    'api token','secret failed','app started https://secret.example/','sync failed 401\nplayback playing']){
    assert.equal(log.receive('Shared','web',[line('playback playing'),line(value)]),false);
  }
  preload.event('failed','Guest ab120d',{url:'https://secret.example/test',error:'ENOSPC secret'});
  const batch=log.latest({history:true});
  assert.equal(batch.events[0].event,'preload failed Disk full');
  assert.equal(batch.events[0].source,'server');
  assert.doesNotMatch(JSON.stringify(batch),/private|secret|playback playing/);
});

test('Safari range logs distinguish a short probe from a full held file',t=>{
  const {log,advance}=setup(t);
  for(const size of [2,3000000]){
    const res=new EventEmitter();
    res.statusCode=size===2?206:200;
    res.getHeader=name=>name==='Content-Length'?String(size):'secret';
    log.observe('Guest abcdef','/local-audio',res,true);
    advance(24);
    res.emit('finish');
  }
  assert.deepEqual(log.latest({search:'apple-file'}).events.map(r=>r.event),[
    'audio-cache response 200 apple-file 3000000 bytes 24 ms','audio-cache response 206 apple-file 2 bytes 24 ms',
  ]);
});
test('Safari diagnostics record first reads and failures without paths, tokens or polling noise',t=>{
  const {log,advance}=setup(t);
  const scope='Guest abcdef',id=randomBytes(16).toString('hex'),root='/hub/apple-queue';
  const request=(file,status=200,who=scope,grant=id)=>{
    const res=new EventEmitter();
    log.observe(who,file?root+'/'+grant+'/'+file:root,res);
    res.statusCode=status;
    res.writableFinished=!!status;
    if(status)res.emit('finish');
    res.emit('close');
  };
  request('',404);request('');
  request('queue.m3u8',503);request('queue.m3u8');
  for(let i=0;i<30;i++){
    request('queue.m3u8');
    request('timeline.json');
    request('0-0.ts',i%2?200:206);
    request('0-1.ts');
    request('0-2.ts',404);
    request('timeline.json',503);
    request('secret.mp3',409);
  }
  request('1-0.ts',0);request('1-0.ts');
  request('0-0.ts',200,'Shared');
  request('queue.m3u8',200,scope,'f'.repeat(32));
  const entries=log.latest({scope}).events.reverse();
  assert.deepEqual(entries.map(e=>e.event),[
    'apple-queue failed 404','apple-queue response 200',
    'apple-manifest failed 503','apple-manifest response 200',
    'apple-segment response 206','apple-segment failed 404','apple-timeline failed 503',
    'apple-segment interrupted','apple-segment response 200','apple-manifest response 200'
  ]);
  assert.ok(entries.every(e=>e.source==='server'));
  assert.equal(log.latest({scope:'Shared'}).events.length,1);
  assert.ok(!JSON.stringify(entries).includes(id));
  advance(60000);
  request('0-0.ts');request('0-2.ts',404);
  assert.equal(log.latest({scope}).events.length,entries.length+1);
});

test('cursor export stays stable during activity and respects user, date, literal search and retention',t=>{
  const {db,log,line,advance}=setup(t);
  const scope='Guest abcdef';
  log.receive('Shared','web',[line('playback paused')]);
  advance(11*60000);
  for(let n=0;n<21;n++)
    assert.equal(log.receive(scope,'web',Array.from({length:50},(_,i)=>line('queue ready '+(n*50+i)))),true);
  assert.equal(log.latest({}).events.length,100);
  const filters={history:true,scope,minutes:10,search:'QuEuE'};
  const first=log.latest(filters);
  assert.equal(first.events.length,1000);
  assert.ok(first.more);
  assert.equal(first.events[0].event,'queue ready 1049');
  assert.equal(first.scopes.length,2);
  assert.equal(log.latest({minutes:10,search:'paused'}).events.length,0);
  assert.equal(log.latest({minutes:60,search:'paused'}).events.length,1);
  assert.equal(log.latest({search:'%'}).events.length,0);
  assert.equal(log.latest({scope:'Shared'}).events.length,1);
  log.receive(scope,'web',[line('queue ready 1050')]);
  const next=log.latest({...filters,before:first.events.at(-1).id});
  assert.equal(next.more,false);
  assert.deepEqual(next.events.map(r=>r.event),Array.from({length:50},(_,i)=>'queue ready '+(49-i)));
  for(const bad of [{scope:'guest'},{before:-1},{search:'x'.repeat(81)},{minutes:1441}])
    assert.throws(()=>log.latest(bad),{code:400});
  advance(86400000);
  assert.equal(log.latest({}).events.length,0);
  log.prune();
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_events').get().n,0);
});

test('a burst is capped to the newest 100,000 rows and a full export can traverse every retained row',t=>{
  const {db,log,line}=setup(t);
  db.prepare(`WITH RECURSIVE entries(n) AS (
    SELECT 1 UNION ALL SELECT n+1 FROM entries WHERE n<100000
  ) INSERT INTO user_events(at,scope,source,event) SELECT ?,'Shared','web','queue ready '||n FROM entries`).run(Date.now());
  log.receive('Shared','web',Array(50).fill(line('playback playing')));
  let before,count=0,pages=0;
  do{
    const {events,more}=log.latest({before,history:true});
    assert.ok(events[0].id<(before??Infinity));
    count+=events.length;
    pages++;
    before=events.at(-1).id;
    if(!more)break;
  }while(pages<101);
  assert.equal(pages,100);
  assert.equal(count,100000);
  assert.equal(before,51);
});

test('only unlocked Admin can read all scopes, including linked clients and guest playback failures',async t=>{
  const key=()=>randomBytes(32).toString('base64url');
  const life={admin:key()};
  let base=await fixture(t,undefined,life);
  async function guest(){
    const r=await fetch(base);
    await r.text();
    return {'X-jPlay':'guest',cookie:r.headers.get('set-cookie').split(';')[0]};
  }
  async function post(device,path,data,status=200){
    const headers=device.cookie?{...device,origin:base}:device;
    const r=await fetch(base+'/hub/'+path,{method:'POST',headers,body:JSON.stringify(data)});
    const reply=await r.json();
    assert.equal(r.status,status,path+' '+(data.action||''));
    if(r.headers.has('set-cookie')){
      device.cookie=r.headers.get('set-cookie').split(';')[0];
      device['X-jPlay']=reply.mode||'web';
    }
    return reply;
  }
  const event=name=>new Date().toISOString()+' '+name;
  const visitor=await guest(),admin=await guest(),account=await guest(),desktop=await guest();
  const query={action:'user-log',history:true};
  await post({'X-jPlay':'guest'},'diagnostics',{events:[event('status started')]},401);
  await post(visitor,'admin',query,403);
  await post(visitor,'diagnostics',{scope:'Shared',source:'server',events:[event('playback blocked')]});
  await post(visitor,'diagnostics',{events:[event('runtime error secret')]},400);
  await post(visitor,'diagnostics',{events:[event('playback playing')],large:'x'.repeat(9000)},413);
  const missing=await fetch(base+'/local-audio?u='+encodeURIComponent('https://music.youtube.com/watch?v=fixture0001'),{headers:visitor});
  assert.equal(missing.status,404);
  await missing.text();
  const queueId=randomBytes(16).toString('hex');
  await post(visitor,'apple-queue',{id:queueId,urls:[]},400);
  const segment=await fetch(base+'/hub/apple-queue/'+queueId+'/0-0.ts',{headers:visitor});
  assert.equal(segment.status,404);
  await segment.text();
  await post(account,'account',{action:'register',name:'Listener',email:'hidden@example.test',password:key()});
  await post(account,'admin',query,403);
  await post(account,'diagnostics',{events:[event('discovery gathering 9 10 1 2')]});
  const sample={stage:'started',hiddenMs:0,advancedMs:0,transitions:0,mediaError:0,scope:'Shared'};
  const check=(who, data=sample, session, origin=base)=>fetch(base+'/apple-check/report',{
    method:'POST',headers:{...who,origin,'X-jPlay':'apple-check',...(session?{'X-jPlay-Page':session}:{})},
    body:JSON.stringify(data)
  });
  assert.equal((await check(visitor,sample,null,'https://unrelated.test')).status,403);
  assert.equal((await check(visitor,sample,null,'null')).status,403);
  const direct=await check({});
  assert.equal(direct.status,200);
  assert.match(direct.headers.get('set-cookie'),/^jp=/);
  const {session}=await (await check(visitor)).json();
  assert.match(session,/^[a-f0-9]{32}$/);
  const passed={...sample,stage:'passed',hiddenMs:26000,advancedMs:25990,transitions:2};
  assert.equal((await check(account,passed,session)).status,409);
  assert.equal((await check(visitor,passed,session)).status,200);
  assert.equal((await check(account)).status,200);
  const {code}=await post(account,'ticket',{});
  const syncKey=key();
  const {secret,library}=await post({'X-jPlay':'1'},'pair',{code,syncKey});
  const phone={'X-jPlay':'1',authorization:'Bearer '+secret};
  await post(desktop,'pair',{code:syncKey});
  const sync={library,since:0,events:[],changes:{}};
  await post(phone,'admin',query,403);
  await post(phone,'sync',{...sync,diagnostics:[event('playback docker-streaming')],diagnosticsPlatform:'windows'});
  await post(phone,'sync',{...sync,diagnostics:[event('secret failed')]});
  await post(desktop,'sync',{...sync,diagnostics:[event('queue ready 88')],diagnosticsPlatform:'windows'});
  await post(admin,'admin',{action:'unlock',password:life.admin});
  const read=await post(admin,'admin',query);
  const guestScope=read.events.find(e=>e.event==='playback blocked').scope;
  assert.match(guestScope,/^Guest [a-f0-9]{6}$/);
  assert.ok(read.events.some(e=>e.scope===guestScope&&e.event==='apple-check passed 26000 25990 2 0'));
  assert.ok(read.events.some(e=>e.scope===guestScope&&e.source==='server'&&e.event==='audio-cache failed 404'));
  for(const event of ['apple-queue failed 400','apple-segment failed 404'])
    assert.ok(read.events.some(e=>e.scope===guestScope&&e.source==='server'&&e.event===event));
  const personal=read.scopes.find(e=>e.name==='Listener').scope;
  assert.match(personal,/^Account [a-f0-9]{6}$/);
  const entries=read.events.filter(e=>e.scope===personal);
  assert.ok(entries.some(e=>e.event==='apple-check started 0 0 0 0'));
  assert.equal(entries.some(e=>e.event.includes('passed')),false);
  assert.ok(entries.some(e=>e.source==='android'&&e.event==='playback docker-streaming'));
  assert.ok(entries.some(e=>e.source==='windows'&&e.event==='queue ready 88'));
  assert.ok(entries.some(e=>e.source==='web'&&e.event==='discovery gathering 9 10 1 2'));
  assert.doesNotMatch(JSON.stringify(read.events),/secret|Listener|https|hidden|fixture/);
  for(const value of [secret,life.admin,syncKey,library,queueId])assert.ok(!JSON.stringify(read).includes(value));
  base=await life.restart();
  assert.equal((await post(admin,'admin',{...query,scope:guestScope})).events.length,6);
  await post(admin,'admin',{action:'lock'});
  await post(admin,'admin',{...query,before:read.events[0].id},403);
});

test('source attribution uses fixed names and categories without search terms, secrets or arbitrary hosts',t=>{
  const {log,line,preload}=setup(t);
  log.receive('Shared','android',[line('status sources-failed 3 1 2')]);
  log.source('Shared','catalog',{status:'cooldown',secret:'PRIVATE'});
  log.source('Shared','catalog',{status:'PRIVATE'});
  log.source('Shared','music.youtube.com',{status:403,body:'PRIVATE'});
  log.source('Shared','api-v2.soundcloud.com',{error:'timeout PRIVATE'});
  log.source('Shared','api.deezer.com',{status:200});
  log.source('Shared','PRIVATE.youtube.com',{status:500});
  preload.event('failed','Shared',{url:'https://www.youtube.com/watch?v=PRIVATE',error:'PRIVATE'});
  assert.deepEqual(log.latest({}).events.map(e=>e.event),[
    'preload failed Source unavailable youtube','source soundcloud timeout','source ytmusic failed 403',
    'source youtube-catalog cooldown','source soundcloud discovery denied 2'
  ]);
});
