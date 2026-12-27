'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {State}=require('./state.cjs');
const {createPreloadLog}=require('./preload-log.cjs');
const {createDownloads}=require('../discovery-demo/windows/downloads.cjs');
const {randomUUID}=require('node:crypto');
const {fixture}=require('./linked-audio.test.cjs');

function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jplay-events-'));
  let state=new State(dir);
  t.after(()=>{state.db.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:3})});
  return {dir,log:createPreloadLog(state.db),size:()=>state.db.prepare('SELECT COUNT(*) AS n FROM preload_events').get().n,
    restart:()=>{state.db.close();state=new State(dir);return createPreloadLog(state.db)}};
}
test('preload logs redact raw source messages, preserve opaque IDs after restart and bound storage',t=>{
  const db=setup(t),log=db.log,scope=log.accountScope('private-user');
  const url='https://example.test/private-song?token=sensitive';
  log.event('started',scope,{url});
  log.event('failed',scope,{url,error:'ENOSPC /private/music '+url});
  log.event('cached',scope,{url,reason:'private password',bytes:123});
  log.event('unexpected','private-user',{url});
  const next=db.restart();
  next.event('evicted',scope,{url,reason:'Cache limit reached'});
  const rows=next.latest();
  assert.equal(rows.length,4);
  assert.match(rows[0].track,/^[0-9a-f]{8}$/);
  assert.equal(rows[3].track,rows[0].track);
  assert.equal(rows[2].reason,'Disk full');
  assert.doesNotMatch(JSON.stringify(rows),/https|private|sensitive|password/);
  for(let i=0;i<300;i++)next.event('cached','Shared',{url,bytes:i});
  assert.equal(next.latest().length,60);
  assert.equal(next.latest()[0].bytes,299);
  assert.equal(db.size(),304);
  const page=next.latest(undefined,500);
  assert.equal(page.length,304);
  assert.equal(next.latest(page[59].id)[0].id,page[60].id);
  t.mock.method(Date,'now',()=>page[0].at+86400001);
  assert.equal(next.latest().length,0);
  next.event('cached','Discovery pool',{bytes:77});
  assert.equal(db.size(),1);
});

test('ambiguous SoundCloud failures get a short first retry across devices and longer holds on repeat failures',t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const db=setup(t),scope=db.log.accountScope('first'),url='https://soundcloud.com/artist/track';
  const alias='https://m.soundcloud.com/artist/track/';
  db.log.event('failed',scope,{url,error:'fragment unavailable fixture-token'});
  assert.equal(db.log.retryAt(scope,alias),now+30000);
  assert.equal(db.log.retryAt(db.log.accountScope('second'),url),0);
  const log=db.restart();
  assert.equal(log.retryAt(scope,alias),now+30000);
  assert.doesNotMatch(JSON.stringify(log.latest()),/fixture-token/);
  now+=30000;
  assert.equal(log.retryAt(scope,url),0);
  log.event('failed',scope,{url:alias,error:'transfer failed'});
  assert.equal(log.retryAt(scope,url),now+120000);
  log.event('cached',scope,{url});
  assert.equal(log.retryAt(scope,alias),0);
  log.event('failed',scope,{url,error:'HTTP 403 forbidden'});
  assert.equal(log.retryAt(scope,alias),now+900000);
});

test('failed recordings report a safe cause and retain the appropriate cooldown without provider output',t=>{
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const db=setup(t),scope=db.log.accountScope('fixture');
  for(const [i,[error,reason,minutes]] of [
    ['HTTP Error 404: Not Found','Source missing',15],
    ['Requested format is not available','No playable format',15],
    ['The downloaded audio file was empty.','Invalid audio output',15],
    ['getaddrinfo ENOTFOUND','Network unavailable',2],
    ['HTTP Error 503: Service Unavailable','Network unavailable',2],
    ['ERROR: rejected synthetic request','Source unavailable',15],
  ].entries()){
    const url='https://private.test/song-'+i;
    db.log.event('failed',scope,{url,error:error+' private-token '+url});
    const row=db.log.latest()[0];
    assert.equal(row.reason,reason);
    assert.equal(db.log.retryAt(scope,url),now+minutes*60000);
    assert.doesNotMatch(JSON.stringify(row),/private|https|token/);
  }
});

test('background retry deadlines survive restarts and stay scoped to the failed source and library',t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const db=setup(t),log=db.log,scope=log.accountScope('one');
  const url='https://example.test/source',other=url+'-other';
  log.event('failed',scope,{url,error:'403'});
  log.event('failed',scope,{url:other,error:'timeout'});
  log.event('failed',scope,{url:'full',error:'ENOSPC'});
  assert.equal(log.retryAt(scope,'full'),0);
  assert.equal(log.retryAt(log.accountScope('two'),url),0);
  assert.equal(log.retryAt(scope,other),now+120000);
  for(let i=0;i<100;i++)log.event('failed',scope,{url:'test-'+i,error:'unavailable'});
  const next=db.restart();
  assert.equal(next.retryAt(scope,url),now+900000);
  now+=120000;
  assert.equal(next.retryAt(scope,other),0);
  next.event('cached',scope,{url});
  assert.equal(next.retryAt(scope,url),0);
  next.event('failed',scope,{url:other,error:'429'});
  const last=db.restart();
  assert.equal(last.retryAt(scope,url),0);
  assert.equal(last.retryAt(scope,other),now+900000);
  now+=900000;
  assert.equal(last.retryAt(scope,other),0);
});

test('unavailable URLs back off across devices, host aliases and restarts, then reset after a verified cache fill',t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const db=setup(t),scope=db.log.accountScope('one'),other=db.log.accountScope('two');
  const url='https://music.youtube.com/watch?v=fixture0001';
  const alias=url.replace('music.','www.');
  let log=db.log;
  for(const minutes of [15,60,360,360]){
    log.event('failed',scope,{url,error:'unavailable'});
    log=db.restart();
    assert.equal(log.retryAt(scope,alias),now+minutes*60000);
    assert.equal(log.retryAt(other,url),0);
    assert.equal(log.retryAt(scope,url+'&list=other'),0);
    now+=minutes*60000;
    assert.equal(log.retryAt(scope,url),0);
  }
  log.event('cached',scope,{url:alias,bytes:10});
  log=db.restart();
  log.event('failed',scope,{url,error:'unavailable'});
  assert.equal(log.retryAt(scope,url),now+15*60000);
  log.event('cached',scope,{url:alias,bytes:15});
  assert.equal(db.restart().retryAt(scope,url),0);
});

test('worker defers duplicate background fill but allows manual Play and joining that job',t=>{
  const {dir,log}=setup(t);
  const url='https://music.youtube.com/watch?v=fixture0001';
  const dl=createDownloads({toolsDir:dir,tempRoot:dir,cacheDir:path.join(dir,'Cache'),saveDir:path.join(dir,'Saved'),
    cacheRetryAt:u=>log.retryAt('Shared',u),spawnImpl:()=>assert.fail('no provider calls')});
  const req={op:'start',url,tool:'yt-dlp',format:'original',cache:true,background:true};
  log.event('failed','Shared',{url,error:'403'});
  try{
    assert.throws(()=>dl.handle(req),{retryAt:log.retryAt('Shared',url)});
    assert.equal(dl.handle({op:'jobs'}).jobs.length,0);
    const manual=dl.handle({...req,background:false}).job;
    assert.ok(manual.id);
    assert.equal(dl.handle(req).job.id,manual.id);
  }finally{dl.shutdown()}
});

test('real downloader reports restored, missing, deliberately removed and cleared cache entries',async t=>{
  const {log,dir}=setup(t);
  const cacheDir=path.join(dir,'Cache');
  fs.mkdirSync(cacheDir);
  const links=['fixture0001','fixture0002','fixture0003'].map(id=>'https://music.youtube.com/watch?v='+id);
  const index={};
  for(const url of links){
    const name=randomUUID()+'.m4a';
    index[url]={name,at:Date.now()};
    fs.writeFileSync(path.join(cacheDir,name),Buffer.alloc(48));
  }
  fs.writeFileSync(path.join(cacheDir,'index.json'),JSON.stringify(index));
  const dl=createDownloads({toolsDir:dir,tempRoot:dir,cacheDir,saveDir:path.join(dir,'saved'),cacheScope:'Shared',
    onCacheEvent:(action,details)=>log.event(action,'Shared',details)});
  t.after(()=>dl.shutdown());
  assert.equal(dl.cacheStatus().count,3);
  assert.equal(dl.cacheStatus().bytes,144);
  fs.unlinkSync(path.join(cacheDir,index[links[0]].name));
  assert.equal(dl.localFile(links[0]),null);
  await dl.handle({op:'evict',url:links[1]});
  await dl.handle({op:'cache-clear'});
  assert.equal(dl.cacheStatus().count,0);
  assert.deepEqual(log.latest().map(e=>e.action),['cleared','evicted','missing','restored']);
  assert.equal(log.latest()[1].reason,'Removed from queue');
  assert.equal(log.latest()[2].reason,'File missing on disk');
});

test('only a currently unlocked admin session can read live diagnostics',async t=>{
  const lifecycle={admin:randomUUID()};
  const base=await fixture(t,null,lifecycle);
  const session=async()=>{
    const page=await fetch(base);
    const cookie=page.headers.get('set-cookie').split(';')[0];
    await page.text();
    return (action,fields={})=>fetch(base+'/hub/admin',{method:'POST',headers:{cookie,origin:base,'X-jPlay':'guest'},
      body:JSON.stringify({action,...fields})});
  };
  const owner=await session(),guest=await session();
  assert.equal((await owner('preload-log')).status,403);
  assert.ok((await (await owner('unlock',{password:lifecycle.admin})).json()).admin);
  const activity=await (await owner('preload-log')).json();
  assert.ok(activity.admin&&Array.isArray(activity.events)&&Array.isArray(activity.caches));
  assert.equal((await guest('preload-log')).status,403);
  assert.equal((await owner('lock')).status,200);
  assert.equal((await owner('preload-log')).status,403);
});

test('a rate-limited watch ID shares its retry budget across public mobile URLs only',()=>{
  const {retrySource}=require('./preload-log.cjs');
  const music='https://music.youtube.com/watch?v=fixture0001';
  assert.equal(retrySource(music.replace('music.','m.')),music);
  assert.equal(retrySource('https://youtu.be/fixture0001'),music);
  assert.notEqual(retrySource('https://youtu.be/fixture0001?list=other'),music);
});
