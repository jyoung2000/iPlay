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
const {linkedQueue,queuePlan,queueUnheard}=require('./linked-queue.cjs');
const {fixture}=require('./linked-audio.test.cjs');
const {queueSources}=require('./queue-sources.cjs');
const {playhead}=require('./playhead.cjs');
const token=()=>randomBytes(32).toString('base64url');
const media=id=>'https://music.youtube.com/watch?v=fixture000'+id;
const song=id=>({track:{provider:'ytmusic',platform_id:'fixture000'+id,key:'test-'+id}});
const from=(items,seeds=[])=>({result:{items,count:items.length},seeds});
const write=(s,changes,events=[])=>s.sync({library:s.library,since:Number(s.db.prepare("SELECT value FROM meta WHERE id='revision'").get()?.value||0),changes,events});
const readQueue=s=>JSON.parse(s.db.prepare("SELECT body FROM records WHERE id='queue'").get().body);
const enabled={preload:true,automatic:true};
function worker(){
  const local=new Set(),starts=[];
  return {local,starts,hasLocal:u=>local.has(u),
    updateReleases(drop,keep){
      for(const url of drop)this.handle({op:'evict',url,ifNeeded:true});
      for(const url of keep)this.hold?.(url);
    },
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
    if(opts.busyAccount===u.id)throw Object.assign(Error('No idle worker'),{code:429});
    if(!owned.has(u.id))owned.set(u.id,worker());
    return owned.get(u.id);
  };
  const jobs=[],resolvers=[],gate=new Int32Array(1);
  const search={handle(owner,p){
    if(p.action==='start'){jobs.push({owner,p});return {id:String(jobs.length)}}
    const job=jobs[Number(p.id)-1];
    assert.equal(job.owner,owner);
    if(p.action==='status')return {done:!!job.items,result:{items:job.items},queue_flow:job.flow};
    job.ended=p.action;return {ok:true};
  }};
  const opts={now:Date.now(),automatic:true,songs:100};
  function open(){
    const service=linkedQueue({state,accounts:users,youtube:opts.youtube,privateDownloads,dl,held:dl.hasLocal,allowed:()=>true,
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
  return {state,dl,opts,gate,phone,open,jobs,resolvers,users,owned};
}

test('a phone can prioritize an unresolved deep queue row by key without rewriting the queue or borrowing another library',async t=>{
  const {phone,open,opts,resolvers}=setup(t),a=phone(),b=phone(),service=open();
  const track={key:'deezer:218',title:'Test recording',artists:['One','Two','Three'],duration:308,provider:'deezer'};
  const rows=Array.from({length:217},(_,i)=>({track:{...track,key:'row:'+i,title:'Other '+i}}));
  rows.push({track});
  opts.songs=1;
  a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.equal(resolvers[0].input.resolveTracks[0].track.key,'row:0');
  service.focus(a.user,a.id,['not-in-queue',track.key,track.key]);
  await service.tick();
  assert.deepEqual(resolvers[1].input.resolveTracks.map(r=>r.track.key),[track.key]);
  resolvers[1].task.emit('message',{key:track.key,url:media(7)});
  resolvers[1].task.emit('message',{done:true});
  await service.tick();
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(7)]);
  assert.deepEqual(b.dl.starts,[]);
  a.library(s=>{
    assert.deepEqual(readQueue(s).result.items,rows);
    const reply=queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal);
    assert.deepEqual(reply.cachedSources,[[track.key,media(7)]]);
  });
});

test('a restored device repairs the current row and eleven actual gaps in order, without moving the server cursor',async t=>{
  const {phone,open,resolvers,opts}=setup(t),a=phone(),b=phone(),service=open();
  const rows=Array.from({length:300},(_,i)=>({track:{provider:'deezer',key:'deezer:'+i,title:'Title '+i,artist:'Artist',duration:255}}));
  const gaps=[0,1,2,3,4,5,6,7,8,9,15,19].map(i=>rows[225+i].track.key);
  a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  service.focus(a.user,a.id,gaps,true);
  assert.deepEqual([...service.focused(a.user,a.id)],gaps);
  assert.equal(service.focused(b.user,b.id),undefined);
  assert.equal(service.focused(a.user,b.id),undefined);
  await service.tick();
  assert.deepEqual(resolvers[0].input.resolveTracks.map(x=>x.track.key),gaps.slice(0,9));
  await service.tick();
  assert.deepEqual(resolvers[1].input.resolveTracks.map(x=>x.track.key),gaps.slice(9));
  a.library(s=>assert.deepEqual(readQueue(s).result.items,rows));
  opts.now+=31_000;
  assert.equal(service.focused(a.user,a.id),undefined);
});

test('idle repair hints never displace the current playing device',async t=>{
  const {phone,open,opts}=setup(t),a=phone(),service=open();
  opts.songs=1;
  a.library(s=>{
    write(s,{queue:from([song(1),song(2),song(3)]),preferences:{discover_while_listening:false}});
    s.db.prepare("INSERT OR REPLACE INTO meta VALUES('listening_handoff_v1',?)")
      .run(JSON.stringify({key:'test-2',playing:true,updatedAt:opts.now}));
  });
  service.control(a.user,a.id,enabled);
  service.focus(a.user,a.id,['test-3'],true);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(2)]);
  // Renewal after the playback lease expires can repair the other device.
  opts.now+=31_000;
  service.focus(a.user,a.id,['test-3'],true);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(2),media(3)]);
});

test('an explicit key can recover a delayed metadata lookup but never loops on a refusal',async t=>{
  const {phone,open,opts,resolvers}=setup(t),a=phone(),service=open();
  const track={key:'deezer:late',provider:'deezer',title:'Cold',artist:'Test',duration:123};
  a.library(s=>write(s,{queue:from([{track}]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  for(let i=0;i<2;i++){
    await service.tick();
    resolvers[i].task.emit('message',{key:track.key,url:null});
    resolvers[i].task.emit('message',{done:true});
    opts.now+=60_000;
  }
  await service.tick();
  assert.equal(resolvers.length,2);
  service.focus(a.user,a.id,[track.key]);
  await service.tick();
  assert.equal(resolvers.length,3);
  resolvers[2].task.emit('message',{done:true});
  service.focus(a.user,a.id,[track.key]);
  await service.tick();
  assert.equal(resolvers.length,3);
});

test('phone priorities expire and cannot bypass preload opt-out or introduce private rows',async t=>{
  const {phone,open,opts}=setup(t),a=phone(),service=open();
  opts.songs=1;
  a.library(s=>write(s,{queue:from([song(1),song(2),song(3)]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  service.focus(a.user,a.id,['test-2']);
  opts.now+=60_000;
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1)]);
  service.control(a.user,a.id,{automatic:true,preload:false});
  service.focus(a.user,a.id,['test-3']);
  service.control(a.user,a.id,enabled);
  service.focus(a.user,a.id,['imported:private','file:///private','https://example.invalid',null]);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1)]);
});

test('an exact cached watch page satisfies the linked queue without becoming a download candidate for any user',async t=>{
  const {phone,open,resolvers}=setup(t),owner=phone(),other=phone(),service=open();
  const url='https://www.youtube.com/watch?v=dH7sgGK9gdM';
  const first={track:{key:'other:1',title:'#FreePretti',artist:'prettifun',provider:'deezer'}};
  owner.dl.local.add(url);
  for(const session of [owner,other]){
    session.library(s=>write(s,{queue:from([first]),preferences:{discover_while_listening:false}}));
    service.control(session.user,session.id,enabled);
    const ready=session.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},session.dl.hasLocal).cachedSources);
    assert.deepEqual(ready,session===owner?[[first.track.key,url]]:[]);
    await service.tick();
    assert.deepEqual(session.dl.starts,[]);
    assert.equal(resolvers.length,session===owner?0:1);
  }
});

test('an owned full recording satisfies the first missing provider key before later rows in original order',async t=>{
  const {phone,open,resolvers}=setup(t),a=phone(),service=open();
  const saved={key:'local:1',title:'Example',artist:'Example artist',duration:186};
  const first={track:{...saved,key:'other:1',provider:'deezer'}};
  a.library(s=>write(s,{queue:from([first,song(2),song(3),song(4)]),list_tracks:{[saved.key]:saved},preferences:{discover_while_listening:false}}));
  a.dl.savedSources=()=>[[saved.key,media(1)]];
  a.dl.local.add(media(1));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.equal(resolvers.length,0);
  assert.deepEqual(a.dl.starts,[media(2),media(3),media(4)]);
  a.dl.local.delete(media(1));
  await service.tick();
  assert.equal(resolvers[0].input.resolveTracks[0].track.key,first.track.key);
});

test('a broken ISRC source does not hide a matching held copy indexed by name and exact local watch alias',async t=>{
  const {phone,open,resolvers}=setup(t),a=phone(),service=open();
  const songInfo={artist:'Artist',title:'Recording',duration:170,explicit:true};
  const row={track:{...songInfo,key:'catalog',provider:'deezer',isrc:'USABC2312345',url:media(1)}};
  const saved={...songInfo,key:'album',provider:'ytmusic',platform_id:'fixture0002',duration:171};
  const held=media(2).replace('music.','www.');
  a.dl.local.add(held);
  a.dl.cacheRetryAt=url=>url===media(1)?Date.now()+900000:0;
  a.library(s=>write(s,{queue:from([row,song(3)]),list_tracks:{album:saved},preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(3)]);
  assert.equal(resolvers.length,0);
  const sync=()=>a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal).cachedSources);
  assert.deepEqual(sync(),[['catalog',held],['test-3',media(3)]]);
  a.dl.local.delete(held);
  assert.deepEqual(sync(),[['test-3',media(3)]]);
  await service.tick();
  assert.deepEqual(resolvers[0].input.resolveTracks,[{track:{...row.track,artists:['Artist']},exclude:[media(1)]}]);
  assert.deepEqual(a.dl.starts,[media(3)],'read-only aliases must never be downloaded');
});

test('a failed source on another client uses its alternate before a later row without a wasted pass',async t=>{
  const {phone,open,opts,resolvers}=setup(t),a=phone(),service=open();
  const first=song(1),second=song(2),third=song(3);
  const alternate='https://soundcloud.com/fixture/alternate';
  first.track.links={soundcloud:{url:alternate}};
  second.track.links={soundcloud:{url:'https://soundcloud.com/fixture/held'}};
  a.dl.local.add(second.track.links.soundcloud.url);
  a.dl.cacheRetryAt=url=>url===media(1)||url===media(2)?opts.now+900000:0;
  a.library(s=>write(s,{queue:from([first,second,third]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[alternate,media(3)]);
  assert.equal(resolvers.length,0);
});

test('a failed head gets a separate repair while the tail is resolving, without a duplicate request',async t=>{
  const {phone,open,resolvers}=setup(t),a=phone(),service=open(),original=a.dl.handle;
  const tail={track:{key:'tail',provider:'catalog'}};
  a.dl.handle=p=>p.op==='start'&&p.url===media(1)?{job:{id:'failed'}}:original(p);
  a.library(s=>write(s,{queue:from([song(1),tail,song(2)]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(resolvers[0].input.resolveTracks,[{track:tail.track,exclude:[]}]);
  await service.tick();await service.tick();
  assert.equal(resolvers.length,2);
  assert.equal(resolvers[1].input.parallel,1);
  assert.deepEqual(resolvers[1].input.resolveTracks,[{track:song(1).track,exclude:[media(1)]}]);
  resolvers[1].task.emit('message',{key:'test-1',url:media(3)});
  resolvers[1].task.emit('message',{done:true});
  await service.tick();await service.tick();
  assert.deepEqual(a.dl.starts,[media(2),media(3)]);
  assert.equal(resolvers.length,2);
  assert.deepEqual(a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal).cachedSources),
    [['test-1',media(3)],['test-2',media(2)]]);
});

test('new direct failures supersede both stale lookup misses and stale worker replies',async t=>{
  const {phone,open,resolvers}=setup(t),a=phone(),service=open(),original=a.dl.handle;
  const queue=rows=>a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  a.dl.handle=p=>p.op==='start'&&[media(1),media(2)].includes(p.url)?{job:{id:p.url}}:original(p);
  queue([1,2].map(n=>({track:{key:'test-'+n,provider:'catalog'}})));
  service.control(a.user,a.id,enabled);
  await service.tick();
  resolvers[0].task.emit('message',{key:'test-1',url:null});
  queue([song(1),song(2)]);
  await service.tick();await service.tick();
  assert.deepEqual(resolvers[1].input.resolveTracks,[1,2].map(n=>({track:song(n).track,exclude:[media(n)]})));
  resolvers[1].task.emit('message',{key:'test-1',url:media(3)});
  resolvers[1].task.emit('message',{key:'test-2',url:media(4)});
  resolvers[1].task.emit('message',{done:true});
  resolvers[0].task.emit('message',{key:'test-2',url:media(5)});
  resolvers[0].task.emit('message',{done:true});
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(3),media(4)]);
});

test('replacing the queue frees a stalled resolver immediately and discards its late answer',async t=>{
  const {phone,open,resolvers}=setup(t),a=phone(),service=open();
  const queue=key=>a.library(s=>write(s,{queue:from([{track:{key,provider:'catalog'}}]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  queue('old');await service.tick();
  queue('new');await service.tick();
  assert.equal(resolvers[1].input.resolveTracks[0].track.key,'new');
  resolvers[0].task.emit('message',{key:'old',url:media(1)});
  resolvers[1].task.emit('message',{key:'new',url:media(2)});
  await service.tick();await service.tick();
  assert.deepEqual(a.dl.starts,[media(2)]);
  assert.deepEqual(a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal).cachedSources),[['new',media(2)]]);
});

test('a resolver cannot reintroduce a failed video through a different public watch host',async t=>{
  const {phone,open,opts,resolvers}=setup(t),a=phone(),service=open(),original=a.dl.handle;
  const failed=media(1).replace('music.','www.'),alias=media(1).replace('music.','');
  const first={track:{key:'legacy',provider:'catalog',title:'Track',artist:'Artist',url:failed}};
  a.dl.handle=p=>p.op==='start'&&p.url===failed?{job:{id:'failed'}}:original(p);
  a.library(s=>write(s,{queue:from([first,song(2)]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();await service.tick();
  assert.deepEqual(resolvers[0].input.resolveTracks[0].exclude,[media(1)]);
  resolvers[0].task.emit('message',{key:'legacy',url:alias});
  resolvers[0].task.emit('message',{done:true});
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(2)]);
  assert.equal(resolvers.length,1,'a duplicate source cannot trigger a tight repair loop');
  opts.now+=60001;
  await service.tick();
  resolvers[1].task.emit('message',{key:'legacy',url:media(3)});
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(2),media(3)]);
});

test('a verified direct repair survives a restart and a stale queue sync without rewriting the queue',async t=>{
  const {phone,open}=setup(t),a=phone(),service=open(),original=a.dl.handle;
  const first=song(1),alternate='https://soundcloud.com/fixture/recovery';
  first.track.links={soundcloud:{url:alternate}};
  const attempts=[];
  a.dl.handle=p=>{
    if(p.op==='start'&&p.url===media(1)){attempts.push(p.url);return {job:{id:p.url}}}
    return original(p);
  };
  const queue=from([first]);
  a.library(s=>write(s,{queue,preferences:{discover_while_listening:false}}));
  const repairs=()=>a.library(s=>JSON.parse(s.db.prepare("SELECT value FROM meta WHERE id='cachedSources'").get()?.value||'[]'));
  service.control(a.user,a.id,enabled);
  await service.tick();await service.tick();
  assert.deepEqual(repairs(),[],'no unverified repair may be shared');
  await service.tick();
  assert.deepEqual(repairs(),[['test-1',alternate]]);
  assert.deepEqual(a.library(readQueue),queue);
  service.stop();
  a.library(s=>write(s,{queue:from([song(1)])}));
  await open().tick();
  assert.deepEqual(a.dl.starts,[alternate]);
  assert.deepEqual(attempts,[media(1)]);
});

test('an active sequential queue sends the current song and its successors before prior rows, including replay',async t=>{
  const {state,dl,open,opts}=setup(t);
  const {secret}=state.pair(state.code(),'android','test',token());
  const queue=from([1,2,3,4,5].map(song));
  write(state,{queue,preferences:{discover_while_listening:false}});
  const order=queue.result.items.map(item=>item.track.key);
  playhead(state,secret,{action:'claim',client:'test-order',library:state.library,point:{
    key:'test-3',session:'test',playing:true,shuffle:false,positionMs:1000,durationMs:100000,order,heard:['test-4']}},opts.now);
  const expected=[3,4,5,1,2].map(media);
  let priority;
  dl.setQueueOrder=urls=>{priority=urls};
  const engine=open();
  await engine.tick();
  assert.deepEqual(dl.starts,expected.slice(0,3));
  assert.deepEqual(priority,expected);
  await engine.tick();
  assert.deepEqual(dl.starts,expected);
  const reply=queueSources(state,{wantSources:true},{conflicts:[]},dl.hasLocal);
  assert.deepEqual(reply.cachedSources.map(([_,url])=>url),expected);
});

test('paused and sleeping account players keep the current song plus fifty successors across restart and sync',async t=>{
  const {phone,open,opts}=setup(t),a=phone();
  const rows=Array.from({length:95},(_,i)=>({track:{key:'row-'+i,provider:'ytmusic',platform_id:String(i).padStart(11,'0')}}));
  const order=rows.map(r=>r.track.key);
  const head={key:'row-25',positionMs:5000,durationMs:100000,playing:false,shuffle:false,updatedAt:opts.now};
  const expected=order.slice(25,76);
  const setHead=()=>a.library(s=>s.db.prepare("INSERT OR REPLACE INTO meta VALUES('listening_handoff_v1',?)").run(JSON.stringify(head)));
  a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  setHead();
  const service=open();
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[25,26,27].map(i=>'https://music.youtube.com/watch?v='+String(i).padStart(11,'0')));
  service.stop();
  head.playing=true;
  head.updatedAt-=26000;
  setHead();
  const restart=open();
  let protectedWindow;
  a.dl.setQueueOrder=(urls,n)=>{protectedWindow=urls.slice(0,n)};
  // Three transfer slots per tick, including the first tick before restart.
  for(let i=0;i<16;i++)await restart.tick();
  assert.deepEqual(protectedWindow,expected.map(key=>'https://music.youtube.com/watch?v='+key.slice(4).padStart(11,'0')));
  a.library(s=>{
    const reply=queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal);
    assert.deepEqual(reply.cachedSources.slice(0,51).map(([key])=>key),expected);
    assert.equal(queuePlan(s.db,opts.now+3600000).ahead[0].key,order[0]);
  });
  head.positionMs=head.durationMs;
  head.repeat='off';
  head.playing=false;
  setHead();
  assert.equal(a.library(s=>queuePlan(s.db,opts.now).current),null);
});

test('a jump past ten rows immediately resolves the new successors even when a tail batch is stalled',async t=>{
  const {phone,open,opts,resolvers}=setup(t),a=phone(),service=open();
  const rows=Array.from({length:40},(_,i)=>({track:{key:'row-'+i,provider:'catalog'}}));
  rows[18]=song(5);
  rows[32]=song(6);
  a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.equal(resolvers.length,1);
  for(const [key,idx] of [['test-5',19],['test-6',33]]){
    const head={key,playing:true,updatedAt:opts.now};
    a.library(s=>s.db.prepare("INSERT OR REPLACE INTO meta VALUES('listening_handoff_v1',?)").run(JSON.stringify(head)));
    await service.tick();
    assert.deepEqual(resolvers.at(-1).input.resolveTracks.map(x=>x.track.key),[idx,idx+1,idx+2].map(i=>'row-'+i));
  }
  resolvers[1].task.emit('message',{key:'row-19',url:media(2)});
  await service.tick();
  assert.ok(!a.dl.starts.includes(media(2)));
});

test('a prefix on cooldown from another client does not consume this pass or its download slots',async t=>{
  const {phone,open,opts}=setup(t),a=phone();
  a.library(s=>write(s,{queue:from(Array.from({length:10},(_,i)=>song(i))),preferences:{discover_while_listening:false}}));
  const service=open(),run=a.dl.handle,blocked=new Set(Array.from({length:7},(_,i)=>media(i)));
  let denied=0;
  a.dl.handle=p=>{
    if(p.op==='start'&&blocked.has(p.url)){
      denied++;
      throw Object.assign(new Error('deferred'),{retryAt:opts.now+120000});
    }
    return run(p);
  };
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.equal(denied,7);
  assert.deepEqual(a.dl.starts,[media(7),media(8),media(9)]);
  opts.now+=90000;
  await service.tick();
  assert.equal(denied,7);
  blocked.clear();
  opts.now+=30000;
  await service.tick();
  assert.deepEqual(a.dl.starts.slice(3),[media(0),media(1),media(2)]);
});

test('a private full window backfills heard rows in committed order and leaves released copies alone',async t=>{
  const {phone,open,opts}=setup(t),a=phone(),service=open();
  opts.songs=6;
  const order=[5,3,1,2,4,6].map(n=>song(n).track.key);
  a.library(s=>{
    write(s,{queue:from([1,2,3,4,5,6].map(song)),preferences:{discover_while_listening:false}});
    const set=s.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)');
    set.run('queue_order_v1',JSON.stringify({keys:order,version:2}));
    set.run('listening_handoff_v1',JSON.stringify({key:'test-2',heard:order.slice(0,3),playing:true,updatedAt:opts.now}));
  });
  const held=[],released=[],original=a.dl.handle;
  a.dl.hold=url=>held.push(url);
  a.dl.handle=p=>{
    if(p.op==='evict'){assert.equal(p.ifNeeded,true);released.push(p.url)}
    return original(p);
  };
  service.control(a.user,a.id,enabled);
  await service.tick();await service.tick();await service.tick();
  const expected=[2,4,6,5,3,1].map(media);
  assert.deepEqual(a.dl.starts,expected);
  assert.deepEqual(released,[5,3,1].map(media));
  assert.deepEqual(a.library(s=>queueSources(s,{wantSources:true,wantAllSources:true},{conflicts:[]},a.dl.hasLocal))
    .cachedSources.map(row=>row[1]),expected);
  a.dl.local.delete(media(3));
  await service.tick();
  assert.deepEqual(a.dl.starts,expected,'the release must not cause a download/eviction loop');
  assert.deepEqual(held,[]);
});

test('a stalled metadata prefix shares one deadline for the same waiting playable song',async t=>{
  const {phone,open,opts,resolvers}=setup(t),a=phone(),service=open();
  const rows=[1,2,3].map(n=>({track:{key:'missing-'+n,artist:'Test',title:'Missing '+n,provider:'catalog'}}));
  a.library(s=>write(s,{queue:from([...rows,song(4)]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  opts.now+=3000;
  resolvers[0].task.emit('message',{key:'missing-1',url:null});
  await service.tick();
  assert.deepEqual(a.dl.starts,[]);
  opts.now+=1001;
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(4)]);
});

test('more than eight linked queues take turns without dropping jobs or bypassing network suspension',async t=>{
  const {phone,open,gate,state,opts}=setup(t),service=open();
  const listeners=Array.from({length:13},()=>phone());
  for(const a of listeners){
    a.library(s=>write(s,{queue:from([1,2,3,4].map(song)),preferences:{discover_while_listening:false}}));
    service.control(a.user,a.id,enabled);
  }
  gate[0]=1;await service.tick();
  assert.ok(listeners.every(a=>!a.dl.starts.length));
  gate[0]=0;await service.tick();
  const first=listeners.filter(a=>a.dl.starts.length);
  assert.equal(first.length,8);
  const busy=listeners.find(a=>!a.dl.starts.length);
  opts.busyAccount=busy.user.id;
  for(const a of first)state.db.prepare('UPDATE sessions SET seen=? WHERE id=?').run(opts.now+500,a.id);
  await service.tick();
  assert.deepEqual(busy.dl.starts,[]);
  assert.ok(listeners.every(a=>a===busy||a.dl.starts.length>=3));
  opts.busyAccount=null;
  await service.tick();await service.tick();await service.tick();await service.tick();
  for(const a of listeners)assert.deepEqual(a.dl.starts,[1,2,3,4].map(media));
});

test('a slow metadata library does not monopolize both resolver slots across clients',async t=>{
  const {phone,open,resolvers}=setup(t),service=open();
  const listeners=[phone(),phone(),phone()];
  for(const [i,a] of listeners.entries()){
    a.library(s=>write(s,{queue:from([{track:{key:'missing-'+i,provider:'catalog'}}]),preferences:{discover_while_listening:false}}));
    service.control(a.user,a.id,enabled);
  }
  await service.tick();
  assert.equal(resolvers.length,2);
  assert.equal(resolvers[1].input.parallel,1);
  resolvers[1].task.emit('message',{done:true});
  await service.tick();
  assert.equal(resolvers.length,3);
  assert.equal(new Set(resolvers.map(x=>x.input.resolveTracks[0].track.key)).size,3);
});

test('an unanswered batch leaves capacity to resolve later tracks, without repeating the blocked rows',async t=>{
  const {phone,open,resolvers,opts}=setup(t),a=phone(),service=open();
  const rows=Array.from({length:15},(_,i)=>({track:{key:'row-'+i,provider:'catalog'}}));
  a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.equal(resolvers[0].input.resolveTracks.length,9);
  opts.now+=20001;
  await service.tick();
  assert.equal(resolvers[1].input.parallel,1);
  assert.deepEqual(resolvers[1].input.resolveTracks.map(x=>x.track.key),['row-9','row-10','row-11']);
  resolvers[1].task.emit('message',{key:'row-10',url:media(2)});
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(2)]);
  assert.equal(resolvers.length,2);
});

test('a zero-byte share pauses source resolution and downloads until budget is available',async t=>{
  const {phone,open,resolvers}=setup(t),a=phone(),service=open();
  a.library(s=>write(s,{queue:from([song(1),{track:{key:'metadata',provider:'catalog'}}]),preferences:{discover_while_listening:false}}));
  const original=a.dl.handle;
  let limit=0;
  a.dl.handle=p=>p.op==='health'?{cache_bytes:0,cache_limit_bytes:limit}:original(p);
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.equal(resolvers.length,0);
  assert.deepEqual(a.dl.starts,[]);
  limit=256*1024**2;
  await service.tick();
  assert.equal(resolvers.length,1);
  assert.deepEqual(a.dl.starts,[media(1)]);
});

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

test('an Android-code browser can preload its private queue when the phone sleeps, with no access after revocation',async t=>{
  const {state,users,open,opts,owned,jobs}=setup(t);
  const code=token(),phone=users.privatePhone(code,'phone');
  const browser=users.pair(code,null,'web'),user=users.profile(browser.secret);
  const service=open();
  const update=i=>users.library(user,s=>write(s,{queue:from([song(i)])}));
  update(1);
  state.db.prepare('UPDATE sessions SET seen=? WHERE id=?').run(opts.now-3700000,hash(phone.secret));
  await service.tick();
  assert.equal(owned.size,0);
  service.control(user,hash(browser.secret),enabled);
  await service.tick();
  const dl=owned.get(user.id);
  assert.deepEqual(dl.starts,[media(1)]);
  assert.equal(jobs.length,0);
  update(2);
  service.control(user,hash(phone.secret),{...enabled,preload:false});
  await service.tick();
  assert.deepEqual(dl.starts,[media(1)]);
  state.revoke(browser.secret);
  service.control(user,hash(phone.secret),enabled);
  await service.tick();
  assert.deepEqual(dl.starts,[media(1)]);
});

test('a consenting private browser can prepare its queue while a phone sleeps, never after phone opt-out or session expiry',async t=>{
  const {state,users,open,opts,owned,jobs}=setup(t);
  const account=users.privateBrowser('browser'),user=users.profile(account.secret),id=hash(account.secret);
  const phone=users.pair(users.ticket(user.id),token(),'mobile');
  const update=i=>users.library(user,s=>write(s,{queue:from([song(i)])}));
  const first=open();
  update(1);
  await first.tick();
  assert.equal(owned.size,0);
  first.control(user,id,enabled);
  first.stop();
  const service=open();
  state.db.prepare('UPDATE sessions SET seen=? WHERE id=?').run(opts.now-3700000,hash(phone.secret));
  await service.tick();
  const dl=owned.get(user.id);
  assert.deepEqual(dl.starts,[media(1)]);
  assert.equal(jobs.length,0,'browser consent only covers preloading');
  service.control(user,hash(phone.secret),{...enabled,preload:false});
  update(2);
  await service.tick();
  assert.deepEqual(dl.starts,[media(1)]);
  state.revoke(phone.secret);
  await service.tick();
  assert.deepEqual(dl.starts,[media(1),media(2)]);
  update(3);
  service.control(user,id,{...enabled,automatic:false});
  await service.tick();
  assert.deepEqual(dl.starts,[media(1),media(2)]);
  service.control(user,id,enabled);
  opts.now=state.db.prepare('SELECT seen FROM sessions WHERE id=?').get(id).seen+3600001;
  await service.tick();
  assert.deepEqual(dl.starts,[media(1),media(2)]);
});

test('visible starting song gets first slot and immediate alternate on failure, even if absent from discovery results',async t=>{
  const {phone,open,opts,resolvers}=setup(t);
  const a=phone(),service=open(),alt='https://soundcloud.com/fixture/first';
  const first={...song(1).track,links:{soundcloud:{url:alt}}};
  const queue=from([song(2),song(3),song(4)],[first,song(3).track]);
  const handle=a.dl.handle;
  a.dl.handle=p=>{
    const reply=handle(p);
    if(p.op==='start'&&p.url===media(1))a.dl.local.delete(p.url);
    return reply;
  };
  a.library(s=>write(s,{queue,preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1),media(2),media(3)]);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1),media(2),media(3),alt,media(4)]);
  const sync=()=>a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal).cachedSources);
  assert.deepEqual(sync(),[['test-1',alt],['test-2',media(2)],['test-3',media(3)],['test-4',media(4)]]);
  service.stop();
  await open().tick();
  assert.equal(a.dl.starts.length,5,'an alternate on disk survives scheduler restart');
  assert.equal(resolvers.length,0);
  const picked=from([{...song(5),pickedFirst:true},{...song(6),queuedAfter:'test-5'},...queue.result.items],queue.seeds);
  a.library(s=>{
    write(s,{queue:picked});
    assert.deepEqual(queuePlan(s.db,opts.now).ahead.map(t=>t.key),[5,6,1,2,3,4].map(i=>'test-'+i));
    write(s,{queue:{...picked,playlist:'saved'}});
    assert.deepEqual(queuePlan(s.db,opts.now).ahead.map(t=>t.key),[5,6,1,3,2,4].map(i=>'test-'+i));
  });
});

test('a starting song with only metadata resolves and retries even before a discovery result exists',async t=>{
  const {phone,open,opts,resolvers,jobs}=setup(t);
  const a=phone(),service=open(),seed={key:'seed',provider:'catalog',title:'Synthetic'};
  a.library(s=>write(s,{queue:{seeds:[seed],result:null}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(resolvers[0].input.resolveTracks.map(r=>r.track),[seed]);
  resolvers[0].task.emit('message',{key:'seed',url:null});
  resolvers[0].task.emit('message',{done:true});
  await service.tick();
  assert.equal(resolvers.length,1);
  opts.now+=60001;
  await service.tick();
  resolvers[1].task.emit('message',{key:'seed',url:media(4)});
  resolvers[1].task.emit('message',{done:true});
  await service.tick();
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(4)]);
  assert.deepEqual(a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal).cachedSources),[['seed',media(4)]]);
  assert.equal(jobs.length,0);
});

test('an idle linked browser finishes the admitted revision across a restart without authorizing later edits',async t=>{
  const {state,users,open,opts,owned,jobs}=setup(t);
  const code=token();
  users.privatePhone(code,'phone');
  const web=users.pair(code,null,'browser'),user=users.profile(web.secret);
  const id=hash(web.secret);
  const update=rows=>users.library(user,s=>write(s,{queue:from(rows)}));
  update([1,2,3,4,5,6,7].map(song));
  const service=open();
  service.control(user,id,enabled);
  await service.tick();
  const dl=owned.get(user.id);
  assert.deepEqual(dl.starts,[1,2,3].map(media));
  service.stop();
  opts.now+=3700000;
  const resumed=open();
  await resumed.tick();
  await resumed.tick();
  assert.deepEqual(dl.starts,[1,2,3,4,5,6,7].map(media));
  assert.equal(jobs.length,0);
  update([song(8)]);
  await resumed.tick();
  assert.equal(dl.starts.length,7);
  assert.equal(state.db.prepare('SELECT count(*) n FROM queue_fills').get().n,0);
});

test('a sleeping client cannot continue work after unlink or a phone veto',async t=>{
  for(const unlink of [false,true]){
    const {state,users,open,opts,owned}=setup(t);
    const code=token(),phone=users.privatePhone(code,'phone');
    const web=users.pair(code,null,'browser'),user=users.profile(web.secret);
    users.library(user,s=>write(s,{queue:from([1,2,3,4,5].map(song))}));
    const service=open();
    service.control(user,hash(web.secret),enabled);
    await service.tick();
    opts.now+=3700000;
    if(unlink)state.revoke(web.secret);
    else service.control(user,hash(phone.secret),{automatic:true,preload:false});
    await service.tick();
    assert.deepEqual(owned.get(user.id).starts,[1,2,3].map(media));
  }
});

test('a completed shuffle restarts once to finish earlier rows and retires its idle grant after all copies arrive',async t=>{
  const {state,phone,open,opts}=setup(t),a=phone(),service=open();
  const order=[3,4,1,5,2].map(n=>song(n).track.key);
  a.library(s=>{
    write(s,{queue:from([1,2,3,4,5].map(song)),preferences:{discover_while_listening:false}});
    const set=s.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)');
    set.run('queue_order_v1',JSON.stringify({keys:order,version:1}));
    set.run('listening_handoff_v1',JSON.stringify({key:'test-2',heard:order,shuffle:true,playing:false,
      updatedAt:opts.now,positionMs:1000,durationMs:1000,repeat:'off'}));
  });
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[3,4,1].map(media));
  service.stop();
  opts.now+=3700000;
  const resumed=open();
  await resumed.tick();
  assert.deepEqual(a.dl.starts,[3,4,1,5,2].map(media));
  await resumed.tick();
  assert.equal(state.db.prepare('SELECT count(*) n FROM queue_fills').get().n,0);
});

test('an immediately rejected first URL triggers a lookup while the following row is available',async t=>{
  const {phone,open,resolvers}=setup(t);
  const a=phone(),service=open(),original=a.dl.handle;
  a.dl.handle=p=>{
    if(p.op==='start'&&p.url===media(1))throw Error('Source unavailable');
    return original(p);
  };
  a.library(s=>write(s,{queue:from([song(1),song(2)]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();await service.tick();
  assert.deepEqual(a.dl.starts,[media(2)]);
  assert.deepEqual(resolvers[0].input.resolveTracks,[{track:song(1).track,exclude:[media(1)]}]);
  resolvers[0].task.emit('message',{key:'test-1',url:media(3)});
  resolvers[0].task.emit('message',{done:true});
  await service.tick();await service.tick();
  assert.deepEqual(a.dl.starts,[media(2),media(3)]);
  const ready=a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal));
  assert.deepEqual(ready.cachedSources,[['test-1',media(3)],['test-2',media(2)]]);
});

test('starts an earlier catalog match before a direct URL but bounds the wait on a stalled lookup',async t=>{
  const {phone,open,resolvers,opts}=setup(t);
  const a=phone(),service=open();
  const row=key=>({track:{key,provider:'deezer',artist:'Artist',title:key}});
  a.library(s=>write(s,{queue:from([row('first'),song(2),row('third'),song(4)]),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[]);
  resolvers[0].task.emit('message',{key:'first',url:media(1)});
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1),media(2)]);
  opts.now+=4001;
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1),media(2),media(4)]);
});

test('reverse resolver completion and a phone already fetching the second row preserve the three-song window',async t=>{
  const {phone,open,resolvers,opts}=setup(t),a=phone(),service=open();
  const rows=[1,2,3,4].map(n=>({track:{key:'row-'+n,provider:'deezer',artist:'Artist',title:'Recording '+n}}));
  a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  const handle=a.dl.handle;
  a.dl.handle=p=>p.op==='local'&&p.url===media(2)&&!a.dl.local.has(p.url)?{running:true}:handle(p);
  await service.tick();
  for(const i of [4,3,2,1]){
    opts.now+=100;
    resolvers[0].task.emit('message',{key:'row-'+i,url:media(i)});
    await service.tick();
    assert.deepEqual(a.dl.starts,i===1?[media(1),media(3)]:[]);
  }
  a.dl.local.add(media(2));
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1),media(3),media(4)]);
});

test('an unanswered metadata-only first row gets a due retry while untouched rows keep advancing',async t=>{
  const {phone,open,resolvers,opts}=setup(t);
  const a=phone(),service=open();
  opts.songs=10000;
  const rows=Array.from({length:260},(_,n)=>n===1?song(2):{track:{key:'meta-'+n,provider:'catalog'}});
  a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(2)]);
  resolvers[0].task.emit('message',{done:true});
  opts.now+=61000;
  await service.tick();
  const next=resolvers[1].input.resolveTracks;
  assert.equal(next[0].track.key,'meta-0');
  assert.equal(next[1].track.key,'meta-10');
  resolvers[1].task.emit('message',{key:'meta-0',url:media(1)});
  resolvers[1].task.emit('message',{done:true});
  await service.tick();await service.tick();
  assert.deepEqual(a.dl.starts,[media(2),media(1)]);
});

test('playhead order, skips, taste, artists and mood drive append-only discovery without overwriting manual edits',async t=>{
  const {state,dl,open,jobs,opts}=setup(t);
  const link=state.pair(state.code(),'android','test',token());
  const settings={adventurous:0.7,popularity:0.2,queue_size:50};
  const queue=from([song(1),song(2),song(3),song(4),song(5),{track:{key:'imported:local',provider:'imported'}}],[song(1).track]);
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
    ['test-2','test-5','test-3','test-6'],'an expired heartbeat keeps the resumable position and skips');
  assert.equal(queuePlan(state.db,opts.now+3600001).ahead[0].key,'test-1','idle starts with the first visible song once the handoff expires');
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

test('a deep jump prepares 50 distinct unheard successors after a cross-device listen and queue edit', t=>{
  const {state,opts}=setup(t);
  const rows=Array.from({length:310},(_,i)=>({track:{...song(i).track,title:'Tune '+i,artist:'Fixture'}}));
  const prior={...rows[226].track,key:'other-client'};
  rows[228].track.title=rows[227].track.title;
  write(state,{},[{event_id:'elsewhere',kind:'complete',key:prior.key,track:prior,ts:opts.now/1000}]);
  write(state,{queue:from(rows)});
  state.db.prepare("INSERT OR REPLACE INTO meta VALUES('listening_handoff_v1',?)")
    .run(JSON.stringify({key:'test-225',playing:true,shuffle:false,updatedAt:opts.now}));
  const plan=queuePlan(state.db,opts.now);
  assert.deepEqual(plan.ahead.slice(0,51).map(t=>t.key),
    ['test-225','test-227',...rows.slice(229,278).map(r=>r.track.key)]);
  assert.equal(plan.ahead.length,310);
  assert.deepEqual(readQueue(state).result.items,rows);
});

test('sync probes the scheduler’s actual successors and excludes a missing file from the next version immediately',t=>{
  const {state,opts}=setup(t);
  const rows=Array.from({length:130},(_,i)=>({track:{key:'row-'+i,title:'Tune '+i,artist:'Fixture',
    url:'https://soundcloud.com/fixture/song-'+i,provider:'soundcloud'}}));
  const prior={...rows[41].track,key:'other-client'};
  rows[43].track.title=rows[42].track.title;
  write(state,{},[{event_id:'other-device',kind:'complete',key:prior.key,track:prior,ts:opts.now/1000}]);
  write(state,{queue:from(rows)});
  state.db.prepare("INSERT OR REPLACE INTO meta VALUES('listening_handoff_v1',?)")
    .run(JSON.stringify({key:'row-40',playing:false,shuffle:false,updatedAt:opts.now}));
  const expected=queuePlan(state.db,opts.now).ahead.slice(0,51);
  assert.deepEqual(expected.map(t=>t.key),['row-40','row-42',...rows.slice(44,93).map(r=>r.track.key)]);
  const files=new Set(rows.map(r=>r.track.url));
  const probe=require('./queue-sources.cjs').queueProbe(url=>files.has(url),()=>opts.now);
  const sync=version=>queueSources(state,{wantSources:version||true,wantAllSources:true},
    {conflicts:[]},probe.fresh,[],{tail:probe.recent});
  const initial=sync();
  const last=expected.at(-1);
  files.delete(last.url); // External truncation or mount change, no cache event.
  const next=sync(initial.sourceVersion);
  assert.notEqual(next.sourceVersion,undefined,'even the last real successor must bypass stale tail hits');
  assert.deepEqual(initial.cachedSources.slice(0,51).map(([key])=>key),expected.map(t=>t.key));
  assert.ok(!next.cachedSources.some(([key])=>key===last.key));
  files.add(last.url);
  assert.deepEqual(sync(next.sourceVersion).cachedSources,initial.cachedSources);
  // Reusing the same queue revision after a history edit must re-evaluate eligibility.
  const heard=rows[42].track;
  write(state,{},[{event_id:'new-listen',kind:'complete',key:heard.key,track:heard,ts:opts.now/1000}]);
  assert.deepEqual(sync().cachedSources.slice(0,51).map(([key])=>key),
    queuePlan(state.db,opts.now).ahead.slice(0,51).map(t=>t.key));
});

test('a shared window follows the active queue and explicit playlist, bounded by real rows and server capacity',t=>{
  const {state,opts}=setup(t);
  const rows=Array.from({length:73},(_,i)=>({track:{key:'s'+i,provider:'soundcloud',
    title:'Track '+i,artist:'Test',url:'https://soundcloud.com/fixture/song-'+i}}));
  const files=new Set(rows.filter((_,i)=>i!==6).map(r=>r.track.url));
  const get=(windowLimit=10000)=>queueSources(state,{wantSources:true},{conflicts:[]},u=>files.has(u),
    [],{windowLimit}).preloadWindow;
  write(state,{queue:from(rows)});
  assert.equal(get().target,50);
  const head={key:'s5',positionMs:15,durationMs:120000,updatedAt:opts.now,playing:true,heard:['s0','s1']};
  state.db.prepare("INSERT OR REPLACE INTO meta VALUES('listening_handoff_v1',?)").run(JSON.stringify(head));
  const running=get();
  assert.deepEqual(running.keys,rows.slice(6,56).map(r=>r.track.key));
  assert.equal(running.target,51);
  assert.equal(running.ready,50);
  assert.deepEqual(get(3),{...running,target:3,keys:['s6','s7'],ready:2});
  const playlist={...from([rows[5],rows[1],rows[6],rows[1],rows[2]]),playlist:'fixture'};
  write(state,{queue:playlist,preferences:{preload_target:'all'}},
    [{event_id:'other',key:'s6',kind:'complete',track:rows[6].track,ts:opts.now/1000}]);
  const explicit=get();
  assert.deepEqual(explicit.keys,['s1','s6','s2']);
  assert.equal(explicit.target,4);
  assert.equal(explicit.ready,3);
  assert.deepEqual(readQueue(state),playlist);
});

test('a ten-song cache keeps a separate reserve of distinct unheard songs after linked history sync',async t=>{
  const {state,open,jobs,opts,dl}=setup(t);
  const link=state.pair(state.code(),'android','test',token());
  opts.songs=10;
  const rows=Array.from({length:71},(_,i)=>({track:{...song(i).track,title:'Song '+i,artist:'Björk'}}));
  const duplicate={track:{...rows[0].track,key:'alternate',artist:'Bjork'}};
  const queue=from([...rows,duplicate,song(75)],[song(90).track]);
  write(state,{queue},[{event_id:'removed',kind:'hide',key:'test-75',track:song(75).track,ts:opts.now/1000}]);
  assert.equal(queueUnheard(state.db,queuePlan(state.db,opts.now)),71);
  const engine=open();
  engine.control(null,hash(link.secret),enabled);
  await engine.tick();
  assert.equal(jobs.length,0);
  // A different device heard this recording before a fresh sequential queue edit.
  const track={...rows[1].track,key:'other:1',artist:'Bjork'};
  write(state,{},[{event_id:'elsewhere',kind:'partial',key:track.key,track,ts:opts.now/1000}]);
  write(state,{queue});
  await engine.tick();
  assert.equal(jobs.length,1);
  assert.equal(queueUnheard(state.db,queuePlan(state.db,opts.now)),70);
  jobs[0].items=[song(71),{track},song(72)];
  await engine.tick();
  assert.deepEqual(readQueue(state).result.items,[...queue.result.items,song(71),song(72)]);
  opts.now+=70000;
  await engine.tick();
  assert.equal(jobs.length,1);
  assert.ok(dl.starts.length<=10);
});

test('dry shuffle keeps looking past a short car handoff, old plays and a scheduler restart',async t=>{
  const {state,open,jobs,opts,dl}=setup(t);
  const link=state.pair(state.code(),'android','test',token());
  const listen=(id,kind,track=song(id).track)=>({event_id:'e'+id,key:track.key,kind,track,ts:opts.now/1000});
  const old={...song(5).track,title:'Previously heard',artist:'Björk'};
  // Neither the 500-key playhead nor the latest 2500 taste events can tell
  // the worker about these listens. They still count after a queue edit.
  write(state,{},[listen(1,'partial'),listen(5,'complete',old),listen(7,'skip'),
    ...Array.from({length:2501},(_,i)=>listen(10+i,'like'))]);
  const queue=from([song(1),song(2),song(3)]);
  write(state,{queue});
  const claim=(client,key,heard)=>playhead(state,link.secret,{action:'claim',client,library:state.library,point:{
    key,session:'shuffled',playing:true,shuffle:true,repeat:'off',positionMs:12,durationMs:1000,order:[],heard}},opts.now);
  claim('phone-1234','test-2',['test-2']);
  claim('automobile','test-3',[]);
  opts.songs=1;
  const first=open();
  await first.tick();
  assert.deepEqual(dl.starts,[media(3)]);
  assert.equal(jobs.length,1,'the current song alone never prevents a top-up');
  assert.deepEqual(new Set(jobs[0].p.avoid),new Set(['test-1','test-2','test-3']));
  assert.equal(jobs[0].p.feedback.length,2500);
  jobs[0].items=[song(7),{track:{...song(4).track,title:'Previously Heard!',artists:['Bjork']}}];
  jobs[0].flow={cursor:2,dry:0};
  await first.tick();
  assert.deepEqual(readQueue(state),queue,'a dry result never loops into earlier listens or a renamed provider key');
  first.stop();
  const next=open();
  opts.now+=61000;
  await next.tick();
  assert.equal(jobs.length,2);
  assert.deepEqual(jobs[1].p.fields.queue_flow,{cursor:2,dry:1});
  write(state,{},[listen(8,'partial')]);
  jobs[1].items=[song(8),song(6),song(6),song(5)];
  await next.tick();
  assert.deepEqual(readQueue(state).result.items,[...queue.result.items,song(6)]);
  playhead(state,link.secret,{action:'update',client:'automobile',library:state.library,point:{
    key:'test-3',session:'shuffled',playing:false,positionMs:1000,durationMs:1000,heard:[]}},opts.now);
  assert.deepEqual(queuePlan(state.db,opts.now).ahead.map(t=>t.key),['test-6']);
  await next.tick();
  assert.deepEqual(dl.starts,[media(3),media(6)],'the next available slot goes to the unheard song');
  assert.deepEqual(queuePlan(state.db,opts.now+3600001).ahead.map(t=>t.key),['test-6'],'expiry cannot reopen the queue');
});

test('a linked edit and shuffle survive concurrent background additions without restoring removed rows',async t=>{
  const {state,open,jobs,opts}=setup(t);
  const link=state.pair(state.code(),'android','test',token());
  const initial=write(state,{queue:from([song(1),song(2)])});
  const engine=open();
  engine.control(null,hash(link.secret),enabled);
  await engine.tick();
  jobs[0].items=[song(3)];
  await engine.tick();
  opts.now+=70000;await engine.tick();
  jobs[1].items=[song(4),song(5)];
  await engine.tick();
  const edit=state.sync({library:state.library,since:initial.rev,events:[],queueCleared:false,
    queueOrder:{version:0,keys:['test-2','test-6']},changes:{queue:from([song(6),song(2),song(5)])}});
  assert.deepEqual(edit.conflicts,[]);
  assert.deepEqual(edit.records.queue.result.items,[song(6),song(2),song(5),song(3),song(4)]);
  assert.deepEqual(edit.queueOrder,{version:1,keys:['test-2','test-6']});
  assert.deepEqual(readQueue(state),edit.records.queue);
  const older=state.sync({library:state.library,since:initial.rev,events:[],queueCleared:false,
    changes:{queue:from([song(1),song(2)])}});
  assert.deepEqual(older.conflicts,['queue'],'a conflicting manual edit still needs resolution');
});

test('a reset stops the old discovery job and ignores an in-flight worker response only in that library',async t=>{
  const {phone,open,jobs}=setup(t),a=phone(),b=phone(),service=open();
  for(const link of [a,b]){
    link.library(s=>write(s,{queue:from([song(1)])}));
    service.control(link.user,link.id,enabled);
  }
  const cancelled=[];
  let held;
  for(const link of [a,b]){
    const handle=link.dl.handle;
    link.dl.handle=p=>{
      if(p.op==='cancel')cancelled.push(p.id);
      if(!held&&p.op==='start'){
        return new Promise(resolve=>{held={link,resolve}});
      }
      return handle(p);
    };
  }
  const active=service.tick();
  await new Promise(r=>setImmediate(r));
  assert.equal(jobs.length,1);
  held.link.library(s=>s.sync({library:s.library,since:0,events:[],changes:{queue:null},queueCleared:true}));
  service.reset(held.link.user);
  assert.equal(jobs[0].ended,'stop');
  held.resolve({job:{id:'old'}});
  await active;
  assert.deepEqual(cancelled,['old']);
  assert.equal(jobs.length,2);
  jobs[1].items=[song(3)];
  await service.tick();
  assert.equal(held.link.library(readQueue),null);
  assert.deepEqual((held.link===a?b:a).library(readQueue),from([song(1),song(3)]));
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

test('new phone links immediately fill 110 rows after a resolver outage at 51, without restarting cached transfers',async t=>{
  const {phone,open,opts,resolvers}=setup(t);
  const a=phone(),service=open();
  opts.songs=10000;
  const items=Array.from({length:110},(_,i)=>({track:{key:'row-'+i,provider:'deezer',url:'https://soundcloud.com/fixture/track-'+i}}));
  const first=items.map(({track},i)=>i<51?{track}:{track:{key:track.key,provider:track.provider}});
  const update=rows=>a.library(s=>write(s,{queue:from(rows),preferences:{discover_while_listening:false}}));
  update(first);
  for(const {track} of first.slice(0,51))a.dl.local.add(track.url);
  service.control(a.user,a.id,enabled);
  for(let n=0;n<7;n++){
    await service.tick();
    const {input,task}=resolvers[n];
    for(const {track} of input.resolveTracks)task.emit('message',{key:track.key,url:null});
    task.emit('message',{done:true});
  }
  assert.equal(a.dl.local.size,51);
  assert.equal(a.dl.starts.length,0);
  update(items);
  for(let n=0;n<22;n++)await service.tick();
  assert.equal(a.dl.local.size,110);
  assert.deepEqual(a.dl.starts,items.slice(51).map(row=>row.track.url));
  assert.equal(resolvers.length,7,'the new public links require no additional catalogue requests');
  const reply=a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal));
  assert.equal(reply.cachedSources.length,110);
});

test('only a queue conflict suppresses new verified cache hints',t=>{
  const a=setup(t).phone();
  a.library(s=>{
    const sync=(conflict,url)=>queueSources(s,{cachedSources:[['key',url]],wantSources:true},{conflicts:[conflict]},()=>true);
    assert.deepEqual(sync('preferences',media(1)).cachedSources,[['key',media(1)]]);
    assert.deepEqual(sync('queue',media(2)).cachedSources,[['key',media(1)]]);
  });
});

test('an existing alternate source satisfies both queue loading and the paired client, including after a stale hint',async t=>{
  const {phone,open,resolvers}=setup(t);
  const a=phone(),service=open();
  const stale=media(3),held='https://soundcloud.com/fixture/ready';
  const track={...song(2).track,links:{soundcloud:{url:held}}};
  a.library(s=>{
    write(s,{queue:from([{track}]),preferences:{discover_while_listening:false}});
    queueSources(s,{cachedSources:[[track.key,stale]]},{conflicts:[]},()=>true);
  });
  a.dl.local.add(held);
  service.control(a.user,a.id,enabled);
  await service.tick();
  assert.deepEqual(a.dl.starts,[]);
  assert.equal(resolvers.length,0);
  assert.deepEqual(a.library(s=>queueSources(s,{wantSources:true},{conflicts:[]},a.dl.hasLocal)).cachedSources,[[track.key,held]]);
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
  assert.deepEqual(await post(a.secret,'preload',{keys:['test-3'],urls:[]}),{count:0});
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

// Build web/dist first. The test server stubs every provider and writes only
// inert test bytes. Do not mock the browser bridge, the sync API or its database.
if(process.env.JPLAY_QUEUE_UI==='1')test('a paired browser preserves the phone order and offers the first verified file when the head fails',{timeout:40000},async t=>{
  const lifecycle={},base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'),lifecycle);
  const syncKey=token();
  const post=async (route,body,secret)=>{
    const res=await fetch(base+'/hub/'+route,{method:'POST',headers:{'X-jPlay':'1',...(secret?{authorization:'Bearer '+secret}:{})},body:JSON.stringify(body)});
    assert.equal(res.status,200,route);
    return res.json();
  };
  const phone=await post('pair',{code:'new-private-library',syncKey});
  const rows=[1,2,3].map(i=>({
    track:{key:'test-'+i,title:'Fixture '+i,artists:['Test'],tags:[],provider:'deezer',platform_id:String(i),
      ...(i===2?{links:{ytmusic:{id:'fixture0002'}}}:{})},
    rank:i,reasons:[],playback:{preview:null,embed:null,open:[]},characteristics:{}
  }));
  await post('sync',{library:phone.library,since:0,events:[],changes:{
    queue:from(rows),preferences:{discover_while_listening:false,queue_auto_clear:false}}},phone.secret);
  const {chromium}=require('playwright');
  const browser=await chromium.launch({executablePath:chromium.executablePath()});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const pair=await context.request.post(base+'/hub/pair',{headers:{Origin:base,'X-jPlay':'guest'},data:{code:syncKey}});
  assert.equal(pair.status(),200);
  const page=await context.newPage();
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
  const registered=page.waitForResponse(r=>r.url()===base+'/hub/queue-work',{timeout:10000});
  await page.goto(base);
  assert.equal((await registered).status(),200);
  const queue=page.locator('ol[aria-label="Now playing queue"]');
  await queue.getByText('Fixture 2',{exact:true}).first().waitFor({timeout:12000});
  await queue.locator('button[data-ready="true"][aria-label="Play Fixture 2"]').first().waitFor({timeout:12000});
  assert.match(await queue.innerText(),/Fixture 1[\s\S]*Fixture 2[\s\S]*Fixture 3/);
  // Measure the painted face. A square hit target with transparent vertical
  // borders used to draw a flattened oval even with a 50% radius.
  const originalViewport = page.viewportSize();
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({width,height:860});
    const preset=page.getByRole('combobox',{name:'Current algorithm'});
    assert.ok(await preset.isVisible());
    assert.ok(await preset.isEnabled());
    assert.ok(await preset.evaluate(el=>{
      const box=el.getBoundingClientRect();
      const bare=[el,el.parentElement].every(node=>{
        const style=getComputedStyle(node);
        return style.borderWidth==='0px' && style.boxShadow==='none' && style.backgroundColor==='rgba(0, 0, 0, 0)';
      });
      return bare && box.height>=44 && box.width>=100 && box.left>=0 && box.right<=innerWidth && !!el.selectedOptions[0]?.textContent;
    }));
    if(process.env.JPLAY_UI_CAPTURE)await preset.locator('xpath=ancestor::section[1]').screenshot({
      path:path.join(process.env.JPLAY_UI_CAPTURE,'sound-'+width+'.png')});
    const buttons = await queue.locator('.rec:first-child .rec__actions button.iconbtn').evaluateAll(nodes =>
      nodes.map(b => {
        const s = getComputedStyle(b);
        return [b.clientWidth, b.clientHeight, s.borderRadius, b.offsetWidth, b.offsetHeight];
      }));
    assert.ok(buttons.length >= 2);
    for (const [w,h,r,x,y] of buttons) {
      assert.equal(w,h);
      assert.equal(x,y);
      assert.equal(r,'50%');
      assert.ok(w >= (width === 390 ? 44 : 38));
    }
    const reset = page.getByRole('button',{name:'Reset discovery sliders'});
    await reset.click({timeout:5000});
    await page.waitForFunction(() => [...document.querySelectorAll('.dial input')].every(n => n.valueAsNumber === .5));
    const centers = await page.locator('.dial input').evaluateAll(nodes => nodes.map(n => {
      const box = n.getBoundingClientRect();
      return box.x + box.width / 2;
    }));
    assert.equal(centers.length,3);
    assert.ok(Math.max(...centers) - Math.min(...centers) < .5);
  }
  if (originalViewport) await page.setViewportSize(originalViewport);
  await queue.getByRole('button',{name:'Play Fixture 1',exact:true}).first().click({timeout:5000});
  const fallback=page.getByRole('button',{name:'Play first ready song',exact:true});
  await fallback.waitFor({timeout:12000});
  assert.equal(await fallback.isEnabled(),true);
  assert.match(await queue.locator('li').first().innerText(),/Fixture 1/);
  await fallback.click();
  await page.locator('.np__title').filter({hasText:'Fixture 2'}).first().waitFor({timeout:5000});
  assert.match(await queue.locator('li').nth(1).innerText(),/Fixture 2/);
  const sync=await post('sync',{library:phone.library,since:0,changes:{},events:[],wantSources:true},phone.secret);
  assert.equal(sync.records.queue.result.items[0].track.title,'Fixture 1','the original queue is preserved');
  assert.deepEqual(sync.cachedSources,[['test-2',media(2)]]);
  await page.getByRole('button',{name:'Settings',exact:true}).first().click({timeout:5000});
  // Live listening, influence and Spotify controls sit between history and YouTube.
  await page.locator('.listen-log ~ .ytm-entry + [aria-label="Listening history import"]').waitFor({state:'attached',timeout:5000});
  const historyNav = page.getByRole('button',{name:'Go to Listening history'});
  await historyNav.click();
  await page.getByRole('button',{name:'Import from YouTube Music',exact:true}).click({timeout:5000});
  const dialog=page.getByRole('dialog',{name:'Import from YouTube Music'});
  await dialog.getByRole('button',{name:'Close import'}).click({timeout:5000});
  await dialog.waitFor({state:'hidden',timeout:3000});
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({width,height:844});
    const nav=page.locator('.settings .snav');
    await page.evaluate(()=>window.scrollTo(0,850));
    await page.waitForFunction(()=>window.scrollY > 500,null,{timeout:2500});
    assert.ok(Math.abs((await nav.boundingBox()).y)<2, 'settings header stays pinned at '+width);
    const topics=page.locator('.settings-topic');
    assert.ok(await topics.evaluateAll(rows=>rows.length>5 && rows.every(row=>row.offsetHeight>0)),
      'scrolling can reach every panel without expanding a section');
    const logs=page.getByRole('button',{name:'Go to Live logs'});
    await logs.click({timeout:3000});
    const heading=page.locator('#logs-title');
    const bar=await nav.boundingBox(), box=await heading.boundingBox();
    assert.ok(box && box.y>=bar.y+bar.height-1 && box.y<650,'logs visible below the menu at '+width);
    await page.getByRole('button',{name:'Go to Playback',exact:true}).click({timeout:3000});
    assert.ok(await page.locator('.volset').evaluate(el=>el.getBoundingClientRect().top<300));
  }
});

test('queue repair uses only the active library catalogue, filters variants and drops late replies after unlink',async t=>{
  const {phone,open,opts,resolvers}=setup(t),account=phone();
  const requests=[],replies=[];
  let finish;
  const track={title:'Fixture song',channelTitle:'Fixture artist - Topic'};
  opts.youtube={
    publicEnabled:id=>id===account.user.id,
    search:(query,limit,background,authorized,profile)=>{
      requests.push({query,limit,background,authorized,profile});
      return new Promise(resolve=>{finish=resolve});
    }
  };
  const service=open();
  account.library(s=>write(s,{queue:from([{track:{key:'test',title:'Fixture song',artist:'Fixture artist',provider:'catalog'}}]),preferences:{discover_while_listening:false}}));
  service.control(account.user,account.id,enabled);
  await service.tick();
  const {input,task}=resolvers[0];
  assert.equal(input.publicCatalog,true);
  assert.ok(input.catalogWaitMs>0);
  assert.equal(JSON.stringify(input).includes(account.user.id),false);
  task.postMessage=message=>replies.push(message);
  const ask={catalogId:1,query:'Fixture song',limit:10,fallback:true};
  task.emit('message',ask);
  assert.equal(requests[0].profile,account.user.id);
  assert.equal(requests[0].background,true);
  finish([track,{...track,title:'Fixture song remix'}]);
  await Promise.resolve();
  assert.deepEqual(replies,[{catalogId:1,items:[track]}]);
  task.emit('message',{...ask,catalogId:2});
  service.control(account.user,account.id,{automatic:false,preload:false});
  assert.equal(requests[1].authorized(),false);
  finish([track]);
  await Promise.resolve();
  assert.equal(replies.length,1);
});

test('queue repair admits a matching official radio edition without dropping its version or trusting reuploads',async t=>{
  const {phone,open,opts,resolvers}=setup(t),account=phone();
  const replies=[];
  const original={title:'Last Night (Radio Edit)',channelTitle:'Diddy - Topic'};
  const candidates=[original,{...original,channelTitle:'Clean Radio Promo'},
    {...original,title:'Last Night (Remix) (Radio Edit)'},{...original,title:'Last Night (Fan Edit)'}];
  opts.youtube={publicEnabled:id=>id===account.user.id,search:async()=>candidates};
  const service=open();
  account.library(s=>write(s,{queue:from([{track:{key:'edition',artist:'Diddy',provider:'deezer',title:'Last Night (feat. Keyshia Cole) (Radio Edit)',duration:255}}]),preferences:{discover_while_listening:false}}));
  service.control(account.user,account.id,enabled);
  await service.tick();
  const {task}=resolvers[0];
  task.postMessage=m=>replies.push(m);
  task.emit('message',{catalogId:1,query:'Diddy Last Night',limit:10,fallback:true});
  await Promise.resolve();
  assert.deepEqual(replies,[{catalogId:1,items:[original]}]);
});

test('My Music mirrors only opted-in saved songs and playlist members without a browser, also after restart',async t=>{
  const {setLibrarySaving}=require('./library-saving.cjs');
  const {state,phone,open,opts,jobs}=setup(t);
  const a=phone(),b=phone(),saved=new Map();
  const one=song(1).track,two=song(2).track,orphan=song(3).track,disliked=song(4).track;
  const events=[one,disliked,disliked].map((track,i)=>({track,kind:['save','like','dislike'][i],event_id:'event'+i,ts:20+i,key:track.key}));
  for(const u of [a,b])u.library(s=>write(s,{
    'playlist:test':{name:'Trip',id:'test',entries:[{key:two.key},{key:one.key},{key:'imported:file'}]},
    list_tracks:{[one.key]:one,[two.key]:two,[orphan.key]:orphan,'imported:file':{key:'imported:file',provider:'imported'}},
    queue:from([song(6)])
  },events));
  Object.assign(a.dl,{savedSources:()=>[...saved],savedFile:url=>[...saved.values()].includes(url),
    retainSaved:pairs=>{for(const [k,url] of pairs){assert.ok(a.dl.local.has(url));saved.set(k,url)}return {saved:[...saved.keys()]}}});
  let service=open();
  await service.tick();
  assert.deepEqual(a.dl.starts,[]);
  setLibrarySaving(state.db,a.user.id,true);
  await service.tick();
  assert.deepEqual(a.dl.starts,[media(1)]);
  await service.tick();
  assert.equal(saved.get(one.key),media(1));
  service.stop();
  opts.now+=86400000;
  service=open();
  await service.tick();
  assert.deepEqual([...saved],[[one.key,media(1)],[two.key,media(2)]]);
  assert.deepEqual(a.dl.starts,[media(1),media(2)]);
  assert.deepEqual(b.dl.starts,[]);
  assert.equal(jobs.length,0);
  a.library(s=>write(s,{},[{...events[0],event_id:'next',key:orphan.key,track:orphan}]));
  a.dl.savedFull=()=>true;
  await service.tick();
  assert.equal(a.dl.starts.length,2);
  a.dl.savedFull=()=>false;
  setLibrarySaving(state.db,a.user.id,false);
  service.musicChanged(a.user.id);
  await service.tick();
  assert.equal(a.dl.starts.length,2);
  assert.equal(saved.size,2);
});

test('a saved music grant never authorizes a newer queue when its original browser has gone idle',async t=>{
  const {state,users,open,opts,owned}=setup(t);
  const code=token();
  users.privatePhone(code,'phone');
  const web=users.pair(code,null,'browser'),user=users.profile(web.secret);
  const service=open();
  users.library(user,s=>write(s,{queue:from([1,2,3,4].map(song))}));
  service.control(user,hash(web.secret),enabled);
  require('./library-saving.cjs').setLibrarySaving(state.db,user.id,true);
  await service.tick();
  opts.now+=3700000;
  users.library(user,s=>write(s,{queue:from([song(5)])}));
  await service.tick();
  assert.deepEqual(owned.get(user.id).starts,[1,2,3].map(media));
  assert.equal(state.db.prepare('SELECT count(*) n FROM queue_fills').get().n,0);
});
