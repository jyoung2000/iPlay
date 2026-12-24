'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const {tmpdir}=require('node:os');
const {State,hash}=require('./state.cjs');
const {accounts}=require('./accounts.cjs');
const {linkedQueue,queuePlan}=require('./linked-queue.cjs');
const {fixture}=require('./linked-audio.test.cjs');
const {queueSources}=require('./queue-sources.cjs');
const {playhead}=require('./playhead.cjs');
const token=()=>randomBytes(32).toString('base64url');
const media=id=>'https://music.youtube.com/watch?v=fixture000'+id;
const song=id=>({track:{provider:'ytmusic',platform_id:'fixture000'+id,key:'test-'+id}});
const from=items=>({result:{items,count:items.length},seeds:[song(1).track]});
const write=(s,changes,events=[])=>s.sync({library:s.library,since:Number(s.db.prepare("SELECT value FROM meta WHERE id='revision'").get()?.value||0),changes,events});
const readQueue=s=>JSON.parse(s.db.prepare("SELECT body FROM records WHERE id='queue'").get().body);
const enabled={preload:true,automatic:true};
function worker(){
  const local=new Set(),starts=[];
  return {local,starts,hasLocal:u=>local.has(u),
    handle(p){
      if(p.op==='start'){local.add(p.url);starts.push(p.url);return {job:{id:p.url}}}
      if(p.op==='local')return {running:false};
      return {};
    }};
}
function setup(t){
  const dir=fs.mkdtempSync(path.join(tmpdir(),'jplay-linked-queue-'));
  const state=new State(dir);
  const users=accounts(state,dir),dl=worker(),owned=new Map();
  const privateDownloads=u=>{
    if(!owned.has(u.id))owned.set(u.id,worker());
    return owned.get(u.id);
  };
  const jobs=[],resolvers=[],gate=new Int32Array(1);
  const search={handle(owner,p){
    if(p.action==='start'){jobs.push({owner,p});return {id:String(jobs.length)}}
    const job=jobs[Number(p.id)-1];
    assert.equal(job.owner,owner);
    if(p.action==='status')return {done:!!job.items,result:{items:job.items}};
    job.ended=p.action;return {ok:true};
  }};
  const opts={now:Date.now(),automatic:true,songs:100};
  function open(){
    const service=linkedQueue({state,accounts:users,privateDownloads,dl,held:dl.hasLocal,allowed:()=>true,
      network:{gate},searches:search,now:()=>opts.now,automatic:()=>opts.automatic,
      linked:()=>!!state.db.prepare("SELECT value FROM meta WHERE id='sync'").get(),
      limits:()=>({parallel:3,songs:opts.songs}),prioritize(){},schedule(){},
      resolveWorker:input=>{
        const task=new EventEmitter();
        task.terminate=()=>task.emit('exit');resolvers.push({input,task});return task;
      }});
    t.after(()=>service.stop());
    return service;
  }
  function phone(){
    const link=users.privatePhone(token(),'synthetic');
    const user=users.profile(link.secret);
    return {user,id:hash(link.secret),dl:privateDownloads(user),library:fn=>users.library(user,fn)};
  }
  t.after(()=>{state.db.close();fs.rmSync(dir,{recursive:true,force:true})});
  return {state,dl,opts,gate,phone,open,jobs,resolvers,users};
}

test('phone policy, global switch, network backoff and unlink gate each private library across restarts',async t=>{
  const {state,phone,open,gate,opts}=setup(t);
  const a=phone(),b=phone();
  for(const [idx,link] of [a,b].entries())link.library(s=>write(s,{queue:from([song(idx)]),preferences:{discover_while_listening:false}}));
  const first=open();
  await first.tick();
  assert.deepEqual(a.dl.starts,[]);
  assert.throws(()=>first.control(a.user,a.id,{automatic:true,preload:'on'}));
  first.control(a.user,a.id,enabled);
  first.control(b.user,b.id,{...enabled,automatic:false});
  first.stop();
  const service=open();
  gate[0]=1;await service.tick();
  gate[0]=0;opts.automatic=false;await service.tick();
  assert.deepEqual(a.dl.starts,[]);
  opts.automatic=true;await service.tick();
  assert.deepEqual(a.dl.starts,[media(0)]);
  assert.deepEqual(b.dl.starts,[]);
  service.control(a.user,a.id,{...enabled,preload:false});
  a.library(s=>write(s,{queue:from([song(2)])}));
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(0)]);
  service.control(a.user,a.id,enabled);
  state.db.prepare('DELETE FROM devices WHERE id=?').run(a.id);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(0)]);
  assert.equal(state.db.prepare('SELECT 1 FROM queue_work WHERE device=?').get(a.id),undefined);
});

test('playhead order, skips, taste, artists and mood drive append-only discovery without overwriting manual edits',async t=>{
  const {state,dl,open,jobs,opts}=setup(t);
  const link=state.pair(state.code(),'android','test',token());
  const settings={adventurous:0.7,popularity:0.2,queue_size:50};
  const queue=from([song(1),song(2),song(3),song(4),song(5),{track:{key:'imported:local',provider:'imported'}}]);
  const feedback=[{event_id:'skip',key:'test-4',kind:'skip',ts:opts.now/1000,track:song(4).track}];
  write(state,{queue,preferences:settings,favourite_artists:['Example'],mood_manual:['Indie'],mood_log:['Folk']},feedback);
  playhead(state,link.secret,{action:'claim',client:'abcdefgh',library:state.library,point:{
    key:'test-2',session:'session',playing:true,positionMs:42,durationMs:1000,
    order:['test-1','test-2','test-5','test-4','test-3'],heard:['test-1']}},opts.now);
  const engine=open();
  engine.control(null,hash(link.secret),enabled);
  await engine.tick();
  assert.deepEqual(dl.starts,[media(2),media(5),media(3)]);
  assert.equal(jobs.length,1);
  assert.deepEqual(jobs[0].p.body,{current_key:'test-2'});
  assert.deepEqual(jobs[0].p.fields.settings,settings);
  assert.deepEqual(jobs[0].p.fields.favourite_artists,['Example']);
  assert.deepEqual(jobs[0].p.fields.mood_manual,['Indie']);
  assert.deepEqual(jobs[0].p.fields.mood_log,['Folk']);
  assert.deepEqual(jobs[0].p.feedback,feedback);
  assert.equal(jobs[0].p.fields.last_result.items.length,5);
  jobs[0].items=[song(5),song(6),song(6)];
  await engine.tick();
  assert.deepEqual(readQueue(state).result.items,[...queue.result.items,song(6)]);
  await engine.tick();
  assert.deepEqual(dl.starts,[media(2),media(5),media(3),media(6)],'appending a result must not reload skipped songs');
  assert.deepEqual(queuePlan(state.db,opts.now+26000).ahead.map(t=>t.key),
    ['test-1','test-2','test-5','test-3','test-6'],'idle starts with the first visible song even after a previous listen');
  opts.now+=70000;await engine.tick();
  jobs[1].items=[song(7)];
  const replacement=from([song(9)]);
  write(state,{queue:replacement});
  await engine.tick();
  assert.equal(jobs[1].ended,'stop');
  assert.deepEqual(readQueue(state),replacement);
  engine.control(null,hash(link.secret),{...enabled,automatic:false});
  await engine.tick();
  assert.equal(jobs.length,2);
});

test('a foreground search takes precedence while resolved URLs persist only in the correct library',async t=>{
  const {phone,open,jobs,resolvers,opts}=setup(t);
  const a=phone(),b=phone(),engine=open();
  a.library(s=>write(s,{queue:from([{track:{key:'metadata',provider:'catalog'}}])}));
  engine.control(a.user,a.id,enabled);
  engine.client(a.user);
  await engine.tick();
  assert.equal(jobs.length,0);
  assert.equal(resolvers.length,1);
  const {input,task}=resolvers[0];
  assert.equal(input.resolveTracks[0].track.key,'metadata');
  task.emit('message',{key:'metadata',url:media(7)});
  task.emit('message',{done:true});
  await engine.tick();await engine.tick();
  assert.deepEqual(a.dl.starts,[media(7)]);
  const hint=link=>link.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},link.dl.hasLocal).cachedSources);
  assert.deepEqual(hint(a),[['metadata',media(7)]]);
  assert.deepEqual(hint(b),[]);
  opts.now+=50000;await engine.tick();
  assert.equal(jobs.length,1);
  engine.client(a.user);
  assert.equal(jobs[0].ended,'stop');
  engine.stop();
  const next=open();
  await next.tick();
  assert.equal(resolvers.length,1);
  assert.deepEqual(hint(a),[['metadata',media(7)]]);
});

test('a private cache at its allowance only makes space for the next song after a skip',async t=>{
  const {state,phone,open,opts,resolvers}=setup(t);
  const a=phone(),engine=open();
  a.library(s=>write(s,{queue:from([song(2),song(1)]),preferences:{discover_while_listening:false}}));
  a.dl.local.add(media(1));
  const handle=a.dl.handle;
  const released=[];
  a.dl.handle=p=>{
    if(p.op==='health')return {cache_limit_bytes:120,cache_bytes:120,cache_reclaimable_bytes:released.length*60};
    if(p.op==='evict'){assert.equal(p.ifNeeded,true);released.push(p.url)}
    return handle(p);
  };
  engine.control(a.user,a.id,enabled);
  await engine.tick();
  assert.equal(resolvers.length,0);
  assert.deepEqual(a.dl.starts,[]);
  assert.deepEqual(released,[]);
  a.library(s=>write(s,{},[{kind:'skip',key:'test-1',event_id:'event-1',ts:opts.now/1000}]));
  await engine.tick();
  await engine.tick();
  assert.deepEqual(a.dl.starts,[media(2)]);
  assert.deepEqual(released,[media(1)]);
  opts.now=state.db.prepare('SELECT seen FROM sessions WHERE id=?').get(a.id).seen+3600001;
  a.library(s=>write(s,{queue:from([song(3)])}));
  await engine.tick();
  assert.deepEqual(a.dl.starts,[media(2)],'no new work after the last active session goes idle');
});

test('All songs preloads a 221-track queue past 51 upcoming songs and a rejected source without reloading ready songs',async t=>{
  const {state,dl,open,opts}=setup(t);
  const {secret}=state.pair(state.code(),'android','test',token());
  const items=Array.from({length:221},(_,i)=>({track:{key:'k'+i,platform_id:'fixture'+String(i).padStart(4,'0'),provider:'ytmusic'}}));
  const url=i=>'https://music.youtube.com/watch?v='+items[i].track.platform_id;
  const queue=from(items);
  write(state,{queue,preferences:{discover_while_listening:false}});
  const order=items.map(row=>row.track.key);
  playhead(state,secret,{library:state.library,client:'queue-test',action:'claim',point:{
    key:'k170',playing:true,session:'test',positionMs:0,durationMs:150000,order,heard:order.slice(0,170)}},opts.now);
  opts.songs=10000;
  const handle=dl.handle;
  let errors=0;
  dl.handle=p=>{
    if(p.op==='start'&&p.url===url(0)&&!errors++){
      throw Error('Synthetic rejection');
    }
    return handle(p);
  };
  dl.health=()=>({cache_bytes:dl.local.size*20*1024**2,cache_limit_bytes:100*1024**3});
  const service=open();
  for(let n=0;n<80;n++)await service.tick();
  assert.deepEqual(dl.starts.slice(0,51),items.slice(170).map((_,i)=>url(i+170)));
  assert.equal(dl.local.size,220);
  assert.ok(dl.local.has(url(169)),'a rejected song did not block subsequent requests');
  assert.equal(errors,1);
  opts.now+=61000;
  await service.tick();
  assert.equal(dl.local.size,221);
  assert.equal(dl.starts.length,221);
  assert.deepEqual(readQueue(state),queue);
});

test('real private sync activates Docker preloading without a browser and native discovery is session scoped',async t=>{
  const base=await fixture(t);
  async function post(secret,action,input,status=200){
    const response=await fetch(base+'/hub/'+action,{method:'POST',headers:{'X-jPlay':'1',...(secret?{authorization:'Bearer '+secret}:{})},body:JSON.stringify(input)});
    assert.equal(response.status,status,action);
    return response.json();
  }
  const pair=()=>post(null,'pair',{code:'new-private-library',syncKey:token()});
  const a=await pair(),b=await pair();
  const input={library:a.library,since:0,changes:{queue:from([song(3)]),preferences:{discover_while_listening:false}},events:[],queueWork:enabled};
  const reply=await post(a.secret,'sync',input);
  const point={key:'test-3',positionMs:3000,durationMs:200000,playing:true,session:'abc',order:['test-3'],heard:[]};
  const client='test-client-01';
  const claim=await post(a.secret,'playhead',{action:'claim',library:a.library,client,point});
  assert.equal(claim.accepted,true);
  assert.equal(claim.point.key,point.key);
  const other=await post(b.secret,'playhead',{action:'poll',library:b.library,client});
  assert.equal(other.point,null);
  let ready;
  for(let i=0;i<30;i++){
    await new Promise(r=>setTimeout(r,50));
    ready=await post(a.secret,'sync',{library:a.library,since:reply.rev,changes:{},events:[],wantSources:true});
    if(ready.cachedSources?.length)break;
  }
  assert.deepEqual(ready.cachedSources,[['test-3',media(3)]]);
  assert.equal(ready.rev,reply.rev);
  const audio=secret=>fetch(base+'/local-audio?u='+encodeURIComponent(media(3)),{headers:{authorization:'Bearer '+secret,range:'bytes=8-11'}});
  assert.equal(await (await audio(a.secret)).text(),'0123');
  assert.equal((await audio(b.secret)).status,404);
  const {id}=await post(a.secret,'discovery',{action:'start',seeds:[],feedback:[],avoid:[],fields:{},body:{}});
  assert.ok(id);
  assert.equal((await post(b.secret,'discovery',{action:'status',id})).missing,true);
  assert.equal((await post(a.secret,'discovery',{action:'stop',id})).ok,true);
  await post(a.secret,'queue-work',{...enabled,automatic:false,library:b.library},400);
  assert.equal((await post(a.secret,'work',{})).enabled,true);
  await post(a.secret,'queue-work',{...enabled,automatic:false});
  assert.equal((await post(a.secret,'work',{})).enabled,false);
  assert.equal((await post(a.secret,'preload',{urls:[media(4)]})).count,0);
});
