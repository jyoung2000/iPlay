'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {State}=require('./state.cjs');
const token=()=>randomBytes(32).toString('base64url');
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'jplay-db-'));
  let state=new State(dir);
  t.after(()=>{state.db.close();rmSync(dir,{recursive:true,force:true})});
  return {get state(){return state},restart(){state.db.close();return state=new State(dir)}};
}
test('an idle shuffle syncs in full, survives restart and ignores stale devices',t=>{
  const db=fixture(t), other=fixture(t);
  const sync=(queueOrder,source=db)=>source.state.sync({library:source.state.library,since:0,changes:{},events:[],queueOrder}).queueOrder;
  const keys=Array.from({length:650},(_,i)=>'t'+(649-i));
  assert.deepEqual(sync({version:0,keys}),{version:1,keys});
  db.restart();
  assert.deepEqual(sync({version:0}),{version:1,keys});
  assert.deepEqual(sync({version:1}),{version:1});
  assert.deepEqual(sync({version:0,keys:['stale']}),{version:1,keys});
  assert.deepEqual(sync({version:0},other),{version:0});
  assert.equal(sync(undefined),undefined);
  assert.throws(()=>sync({version:1,keys:['a','a']}),/Invalid queue order/);
  assert.deepEqual(sync({version:1,keys:[]}),{version:2,keys:[]});
});

test('a queue reset retires only that library’s queue and survives stale discovery, restart and later replacement',t=>{
  const db=fixture(t), other=fixture(t);
  const send=(since,changes={},opts={},source=db)=>source.state.sync({
    library:source.state.library,since,changes,events:[],queueCleared:false,...opts
  });
  const queue={seeds:[],result:{items:[{track:{key:'start'}}]}};
  const preferences={queue_auto_clear:false};
  const playlist={name:'Keep'};
  const initial=send(0,{queue,preferences,'playlist:a':playlist},{queueOrder:{version:0,keys:['start']}});
  const fill=send(initial.rev,{queue:{...queue,result:{items:[...queue.result.items,{track:{key:'added'}}]}}});
  assert.throws(()=>send(initial.rev,{}, {queueCleared:true,events:[null]}));
  assert.equal(send(initial.rev).queueResetRev,undefined);
  const cleared=send(initial.rev,{}, {queueCleared:true,queueOrder:{version:1,keys:['start']}});
  assert.equal(cleared.rev,fill.rev+1);
  assert.equal(cleared.queueResetRev,cleared.rev);
  assert.deepEqual(cleared.records,{queue:null});
  assert.deepEqual(cleared.conflicts,[]);
  assert.deepEqual(cleared.queueOrder,{version:2,keys:[]});
  db.restart();
  const stale=send(initial.rev,{queue,mood_manual:['test']},{queueOrder:{version:1,keys:['start']}});
  assert.deepEqual(stale.conflicts,[]);
  assert.equal(stale.records.queue,null);
  assert.equal(stale.queueCleared,true);
  assert.equal(stale.queueResetRev,cleared.rev);
  assert.deepEqual(stale.queueOrder,{version:2,keys:[]});
  const replacement={seeds:[],result:{items:[{track:{key:'new'}}]}};
  const next=send(stale.rev,{queue:replacement});
  assert.equal(next.queueCleared,undefined);
  const rejoin=send(0,{queue});
  assert.equal(rejoin.queueCleared,true);
  assert.equal(rejoin.rev,next.rev);
  assert.deepEqual(rejoin.records,{queue:replacement,preferences,'playlist:a':playlist,mood_manual:['test']});
  assert.equal(send(0,{queue},{},other).queueResetRev,undefined);
  assert.throws(()=>send(next.rev,{queue:null},{queueCleared:'true'}));
});
test('older apps can edit discovery sliders without erasing v2 audio and queue settings',t=>{
  const {state}=fixture(t);
  const write=(since,preferences,preferencesVersion)=>state.sync({library:state.library,since,events:[],changes:{preferences},preferencesVersion});
  const set={queue_auto_clear:false,eq:[1,0],mix:3,dj_intensity:64,local_mix:false,play_through:100,audio:false};
  const first=write(0,{popularity:0.2,...set},2);
  const older=write(first.rev,{popularity:0.9});
  assert.deepEqual(older.records.preferences,{popularity:0.9,...set});
  assert.deepEqual(write(older.rev,{popularity:0.1},2).records.preferences,{popularity:0.1});
});

function linked(t){
  const db=fixture(t);
  const queue=(...keys)=>({seeds:[],result:{count:keys.length,items:keys.map(key=>({track:{key}}))}});
  const send=(since,queueBaseRev,changes={},extra={})=>db.state.sync({
    library:db.state.library,since,queueBaseRev,changes,events:[],queueCleared:false,...extra,
  });
  const keys=reply=>reply.records.queue.result.items.map(row=>row.track.key);
  return {db,queue,send,keys};
}

test('linked queue uses its own cursor through unrelated conflicts, first link and a .145 upgrade',t=>{
  const {queue,send,keys}=linked(t);
  assert.equal(send(0,0).queueRev,0);
  const phone=send(0,0,{queue:queue('a','b'),mood_manual:['Calm']},{queueOrder:{version:0,keys:['b','a']}});
  assert.equal(phone.queueRev,1);
  const web=send(0,0,{queue:queue('different'),mood_manual:['Focus']},{queueOrder:{version:1,keys:['different']}});
  assert.deepEqual(web.conflicts,['mood_manual']);
  assert.deepEqual(keys(web),['a','b']);
  assert.deepEqual(web.queueOrder,{version:1,keys:['b','a']});
  const add=send(0,web.queueRev,{queue:queue('a','b','c'),mood_manual:['Focus']});
  assert.deepEqual(add.conflicts,['mood_manual']);
  assert.deepEqual(keys(add),['a','b','c']);
  assert.equal(add.queueRev,add.rev);
  assert.equal(Object.hasOwn(send(0,add.queueRev).records,'queue'),false);
  assert.deepEqual(keys(send(add.rev,phone.queueRev)),['a','b','c']);
  const upgrade=send(add.rev,0,{queue:queue('b','c')});
  assert.deepEqual(keys(upgrade),['b','c']);
  assert.equal(upgrade.queueRev,add.rev+1);
  assert.throws(()=>send(0,-1),/Invalid queue revision/);
});

test('concurrent picks, removals and shuffle use the actual shared ancestor across restart',t=>{
  const {db,queue,send,keys}=linked(t);
  const initial=send(0,0,{queue:queue('a','b','c','d')});
  const remote=queue('a','b','d','x');
  remote.result.items[0].track.album='New metadata';
  const phone=send(initial.rev,initial.queueRev,{queue:remote});
  db.restart();
  const local=queue('y','d','a','c');
  local.result.items[0].pickedFirst=true;
  const web=send(initial.rev,initial.queueRev,{queue:local},{queueOrder:{version:0,keys:['y','d','a','c']}});
  assert.deepEqual(web.conflicts,[]);
  assert.deepEqual(keys(web),['y','d','x','a']);
  assert.equal(web.records.queue.result.items[3].track.album,'New metadata');
  assert.equal(web.records.queue.result.items[0].pickedFirst,true);
  assert.equal(web.records.queue.result.count,4);
  const received=send(phone.rev,phone.queueRev,{},{queueOrder:{version:0}});
  assert.deepEqual(received.queueOrder,{version:1,keys:['y','d','a']});
  assert.deepEqual(received.records.queue,web.records.queue);
  // A lost response and retry cannot duplicate the addition or remove x.
  const retry=send(initial.rev,initial.queueRev,{queue:local});
  assert.deepEqual(retry.records.queue,web.records.queue);
  assert.equal(retry.rev,web.rev);
});

test('a queued-next chain precedes new discoveries and a simultaneous server shuffle still wins',t=>{
  const {queue,send,keys}=linked(t);
  const start=send(0,0,{queue:queue('a','b')});
  const latest=send(start.rev,start.queueRev,{queue:queue('a','b','extra')},{queueOrder:{version:0,keys:['b','a']}});
  const edit=queue('a','b','p','q');
  edit.result.items[2].queuedAfter='b';
  edit.result.items[3].queuedAfter='p';
  const result=send(start.rev,start.queueRev,{queue:edit},{queueOrder:{version:0,keys:['a','b','p','q']}});
  assert.deepEqual(keys(result),['a','b','p','q','extra']);
  assert.deepEqual(result.queueOrder,latest.queueOrder);
});

test('an expired ancestor and an intervening playlist cannot authorize stale removals or reorders',t=>{
  const {queue,send,keys,db}=linked(t);
  const first=send(0,0,{queue:queue('a','b')});
  let latest=first;
  for(let i=0;i<10;i++)latest=send(latest.rev,latest.queueRev,{queue:queue('a','b','row'+i)});
  assert.equal(db.state.db.prepare('SELECT count(*) n FROM queue_ancestors').get().n,8);
  const old=send(first.rev,first.queueRev,{queue:queue('b')},{queueOrder:{version:0,keys:['b']}});
  assert.deepEqual(keys(old),['a','b','row9']);
  assert.deepEqual(old.queueOrder,{version:0,keys:[]});
  const playlist={...queue('a','saved'),playlist:{id:'test'}};
  const now=send(latest.rev,latest.queueRev,{queue:playlist});
  const stale=send(latest.rev,latest.queueRev,{queue:queue('a','b')});
  assert.equal(stale.rev,now.rev);
  assert.deepEqual(stale.records.queue,playlist);
});

test('stale queue snapshots cannot remove unseen picks, re-add removed songs or cross replacements',t=>{
  const {queue,send,keys}=linked(t);
  const first=send(0,0,{queue:queue('a','b','c')});
  const removed=send(first.rev,first.queueRev,{queue:queue('a','c','x')});
  const readded=send(removed.rev,removed.queueRev,{queue:queue('b','a','x')});
  const stale=send(first.rev,first.queueRev,{queue:queue('a','c')});
  assert.deepEqual(keys(stale),['b','a','x']);
  assert.equal(stale.rev,readded.rev);
  const next=send(stale.rev,stale.queueRev,{queue:queue('new')});
  const expired=send(first.rev,first.queueRev,{queue:queue('a','c','other')},{queueOrder:{version:0,keys:['a']}});
  assert.deepEqual(keys(expired),['new']);
  assert.equal(expired.queueRev,next.queueRev);
  assert.deepEqual(expired.queueOrder,{version:0,keys:[]});
  const ignored=send(first.rev,first.queueRev,{queue:null},{queueCleared:true});
  assert.equal(ignored.queueClearRejected,true);
  assert.deepEqual(keys(ignored),['new']);
});

test('independent clear watermark prevents stale reset replays from deleting a fresh queue',t=>{
  const {queue,send,keys}=linked(t);
  const initial=send(0,0,{queue:queue('a','b')});
  const clear=send(0,initial.queueRev,{},{queueCleared:true,queueOrder:{version:0}});
  assert.equal(clear.queueCleared,true);
  assert.equal(clear.records.queue,null);
  assert.equal(clear.queueResetRev,clear.queueRev);
  assert.deepEqual(clear.queueOrder,{version:1,keys:[]});
  const replacement=send(0,clear.queueRev,{queue:queue('a','c')});
  assert.equal(replacement.queueCleared,undefined);
  assert.deepEqual(keys(replacement),['a','c']);
  const retry=send(initial.rev,initial.queueRev,{},{queueCleared:true});
  assert.equal(retry.queueClearRejected,true);
  assert.equal(retry.queueCleared,true);
  assert.equal(retry.queueResetRev,clear.queueRev);
  assert.deepEqual(keys(retry),['a','c']);
  const stale=send(initial.rev,initial.queueRev,{queue:queue('a','b','d')});
  assert.deepEqual(keys(stale),['a','c']);
  assert.equal(stale.rev,replacement.rev);
});
test('a deliberate clear wins over refreshed recommendations for the same starting songs',t=>{
  const {queue,send}=linked(t);
  const seeded=key=>({...queue(key),seeds:[{key:'seed'}]});
  const initial=send(0,0,{queue:seeded('before')});
  const refreshed=send(initial.rev,initial.queueRev,{queue:seeded('unseen')});
  const clear=send(initial.rev,initial.queueRev,{},{queueCleared:true});
  assert.equal(clear.queueRev,refreshed.rev+1);
  assert.equal(clear.queueCleared,true);
  assert.equal(clear.records.queue,null);
  assert.equal(clear.queueClearRejected,undefined);
});
test('radio survives replacement, merges edits by id and never enters another library or a legacy queue reply',t=>{
  const db=fixture(t),other=fixture(t).state;
  const sync=radio=>db.state.sync({since:0,events:[],changes:{},library:db.state.library,radio});
  const row=id=>({id,name:id,url:'https://radio.example/'+id,tags:['rock'],call:'WVAZ',frequency:'102.7',token:'not synced'});
  const place={id:'US',label:'United States',kind:'country',countryCode:'US',lat:40,lon:-75,selected:true};
  const first=sync({stations:[row('a'),row('b'),{...row('c'),url:'http://127.0.0.1/private'}],places:[place],filters:{tag:'rock',secret:'hidden'}}).radio;
  assert.deepEqual(first.stations.map(x=>x.id),['a','b']);
  assert.equal(first.stations[0].frequency,'102.7');
  assert.equal(first.stations[0].call,'WVAZ');
  assert.doesNotMatch(JSON.stringify(first),/not synced|127\.0|secret|hidden/);
  assert.deepEqual(sync({version:first.version}).radio,{version:first.version});
  assert.deepEqual(sync().records,{});
  assert.equal(sync().radio,undefined);
  assert.deepEqual(other.radio(),{stations:[],places:[],filters:{}});
  db.restart();
  assert.deepEqual(sync({}).radio,first);
  sync({version:first.version,stations:[row('d')],removedStations:['a'],filters:{language:'english'}});
  const after=sync({version:first.version,stations:[row('e')],removedStations:['b'],removedPlaces:['US'],filters:{tag:''}}).radio;
  assert.deepEqual(after.stations.map(x=>x.id),['d','e']);
  assert.deepEqual(after.filters,{tag:'',language:'english'});
  assert.deepEqual(after.places,[]);
  const expected=db.state.radio();
  db.restart();
  assert.deepEqual(db.state.radio(),expected);
});
test('Tower applies fast settings once, preserves saved quota and distinguishes an unlinked queue',t=>{
  const {background}=require('./background.cjs');
  const db=fixture(t);
  const make=fastSetup=>{let adaptive;
    return background({state:db.state,fastSetup,network:{gate:new Int32Array(1),status:()=>({adaptive}),
      setAdaptive:value=>{adaptive=value},onResume:()=>()=>{}},allowed:()=>true,dl:{handle(){}}});
  };
  let service=make(false);
  assert.deepEqual(service.plan(),{parallel:10,songs:10000});
  assert.equal(service.status().enabled,true);
  assert.equal(service.status().linked,false);
  assert.equal(service.remember(Array.from({length:10001},(_,i)=>String(i))),10000);
  service.configure(false);
  service.setAdaptive(true);
  service.setLimits({limitGb:4,savedGb:25,parallel:1,songs:100});
  service.close();db.restart();
  service=make(true);
  const {enabled,adaptive,limitGb,savedGb,parallel,songs}=service.status();
  assert.deepEqual({enabled,adaptive,limitGb,savedGb,parallel,songs},
    {enabled:true,adaptive:false,limitGb:300,savedGb:25,parallel:10,songs:10000});
  service.configure(false);service.setAdaptive(true);service.setLimits({songs:50,parallel:4,limitGb:16});
  service.close();db.restart();
  service=make(true);
  assert.equal(service.status().enabled,false);
  assert.equal(service.status().adaptive,true);
  assert.equal(service.status().songs,50);
  assert.equal(service.status().parallel,4);
  assert.equal(service.cacheLimit(),16);
  service.close();
});
test('Tower upgrades only the queue quota once and leaves the previous settings intact for rollback',t=>{
  const {background}=require('./background.cjs');
  const db=fixture(t);
  const launch=fastSetup=>background({state:db.state,fastSetup,network:{
    gate:new Int32Array(1),status:()=>({}),setAdaptive(){},onResume:()=>()=>{},
  },allowed:()=>true,dl:{handle(){}}});
  const old={limitGb:20,savedGb:8,parallel:3,songs:200};
  const save=db.state.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)');
  save.run('server_limits',JSON.stringify(old));
  save.run('fast_setup_122','1');
  save.run('ten_slots_123','1');
  save.run('background','off');
  let service=launch(false);
  assert.equal(service.cacheLimit(),20,'a normal upgrade preserves a configured quota');
  service.close();db.restart();
  service=launch(true);
  assert.equal(service.cacheLimit(),300);
  assert.equal(service.status().enabled,false);
  assert.equal(service.status().savedGb,8);
  assert.deepEqual(service.plan(),{parallel:3,songs:10000});
  assert.throws(()=>service.setLimits({limitGb:300.25}),/Invalid cache setting/);
  assert.throws(()=>service.setLimits({songs:10001}),/Invalid cache setting/);
  service.setLimits({limitGb:40});
  service.close();db.restart();
  service=launch(true);
  assert.equal(service.cacheLimit(),40);
  assert.deepEqual(JSON.parse(db.state.db.prepare("SELECT value FROM meta WHERE id='server_limits'").get().value),old);
  service.close();
});
test('the 50 GB Tower upgrade prepares all songs once without changing unrelated settings or rollback limits',t=>{
  const {background}=require('./background.cjs');
  const db=fixture(t);
  const old={limitGb:50,parallel:5,songs:50,savedGb:7,compression:'compact'};
  const put=db.state.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)');
  for(const id of ['fast_setup_122','ten_slots_123','queue_cache_127'])put.run(id,'1');
  put.run('server_limits_v2',JSON.stringify(old));
  put.run('adaptive_network','on');
  const open=()=>background({state:db.state,fastSetup:true,network:{
    gate:new Int32Array(1),status:()=>({}),setAdaptive:on=>assert.equal(on,true),onResume:()=>()=>{}
  },allowed:()=>true,dl:{handle(){}}});
  let service=open();
  assert.equal(service.cacheLimit(),300);
  assert.deepEqual(service.plan(),{parallel:5,songs:10000});
  assert.equal(service.status().savedGb,7);
  assert.equal(service.compression(),'compact');
  service.setLimits({limitGb:25,songs:150});
  service.close();db.restart();
  service=open();
  assert.equal(service.cacheLimit(),25);
  assert.deepEqual(service.plan(),{parallel:5,songs:150});
  assert.deepEqual(JSON.parse(db.state.db.prepare("SELECT value FROM meta WHERE id='server_limits_v2'").get().value),old);
  service.close();
});
test('the old 100 GB ceiling migrates once and leaves custom limits and rollback settings intact',t=>{
  const {background}=require('./background.cjs');
  const db=fixture(t);
  const save=db.state.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)');
  const v3={limitGb:100,parallel:6,songs:500,savedGb:12};
  save.run('server_limits_v3',JSON.stringify(v3));
  for(const id of ['fast_setup_122','ten_slots_123','queue_cache_130'])save.run(id,'1');
  const open=()=>background({state:db.state,fastSetup:true,
    network:{gate:new Int32Array(1),status:()=>({}),setAdaptive(){},onResume:()=>()=>{}},
    allowed:()=>true,dl:{handle(){}}});
  let bg=open();
  assert.equal(bg.cacheLimit(),300);
  assert.deepEqual(bg.plan(),{parallel:6,songs:500});
  assert.equal(bg.status().savedGb,12);
  bg.setLimits({limitGb:100});
  bg.close();db.restart();bg=open();
  assert.equal(bg.cacheLimit(),100);
  assert.deepEqual(JSON.parse(db.state.db.prepare("SELECT value FROM meta WHERE id='server_limits_v3'").get().value),v3);
  bg.close();
});

test('shared cache uses all ten slots when idle and retains changed limits across restarts', async t=>{
  const {background}=require('./background.cjs');
  const db=fixture(t);
  db.state.pair(db.state.code(),'android','phone',token());
  const gate=new Int32Array(1), started=[],configs=[];
  let mode;
  const make=state=>background({state,network:{gate,status:()=>({adaptive:mode}),setAdaptive:value=>{mode=value},onResume:()=>()=>{}},
    allowed:()=>true, held:()=>false, dl:{handle(req){
      if(req.op==='cache-config')configs.push(req);
      if(req.op==='start'){started.push(req.url);return {job:{id:req.url}}}
      return {};
    }}});
  let scheduler=make(db.state);
  assert.equal(scheduler.status().adaptive,false);
  scheduler.setAdaptive(true);
  scheduler.close();
  scheduler=make(db.restart());
  assert.equal(scheduler.status().adaptive,true);
  scheduler.remember(Array.from({length:12},(_,i)=>'fixture-'+i));
  gate[0]=1;
  await scheduler.tick();
  assert.equal(started.length,0);
  gate[0]=0;
  await scheduler.tick();
  assert.equal(started.length,10);
  assert.deepEqual(configs.at(-1).wanted,Array.from({length:12},(_,i)=>'fixture-'+i));
  scheduler.prioritize({wanted:['first','fixture-0'],protected:['playing'],limitGb:2,parallel:1,manualOnly:true});
  assert.deepEqual(configs.at(-1),{
    op:'cache-config',limitGb:300,parallel:10,keepQueued:true,
    wanted:['first',...Array.from({length:12},(_,i)=>'fixture-'+i)],protected:['playing'],
  });
  assert.throws(()=>scheduler.prioritize({protected:['a','b','c','d']}));
  scheduler.setLimits({parallel:3,limitGb:8,songs:2,savedGb:0.25});
  assert.deepEqual(configs.at(-1).protected,['playing']);
  assert.throws(()=>scheduler.setLimits({savedGb:-1}));
  db.state.db.prepare('INSERT INTO media VALUES(?,?,?,?)').run('saved','wav',1024**2,null);
  assert.throws(()=>scheduler.setAdaptive('false'));
  assert.equal(scheduler.setAdaptive(false).adaptive,false);
  assert.throws(()=>scheduler.setLimits({parallel:11}));
  scheduler.close();
  scheduler=make(db.restart());
  assert.equal(scheduler.status().adaptive,false);
  assert.equal(scheduler.status().savedGb,0.25);
  assert.equal(scheduler.canStore(255*1024**2),true);
  assert.equal(scheduler.canStore(255*1024**2+1),false);
  scheduler.setLimits({savedGb:0});
  assert.equal(scheduler.canStore(1024**3),true);
  assert.equal(scheduler.setAdaptive(true).adaptive,true);
  assert.deepEqual(configs.at(-1),{op:'cache-config',parallel:3,limitGb:8,keepQueued:true,wanted:[],protected:[]});
  started.length=0;
  await scheduler.tick();
  assert.deepEqual(started,['fixture-0','fixture-1']);
  assert.deepEqual(configs.at(-1).wanted,['fixture-0','fixture-1']);
  scheduler.close();
});
test('one Android owner, persistent sign-in, isolated guests, rotation and revocation',t=>{
  const db=fixture(t);
  let s=db.state;
  const code=s.code(),key=token(),other=token();
  const phone=s.pair(code,'android','phone',key);
  assert.equal(s.pair(code,'android','reuse',other),undefined);
  const a=s.pair(key,'web'),b=s.pair(key,'web'),guest=s.pair(null,'guest');
  s=db.restart();
  assert.equal(s.device(phone.secret),'android');
  assert.equal(s.device(a.secret),'web');
  assert.equal(s.sessions().length,4);
  assert.ok(s.sessions().every(row=>row.id!==phone.secret));
  s.revoke(a.secret);
  assert.equal(s.device(a.secret),undefined);
  assert.equal(s.device(b.secret),'web');
  s.rotate(other);
  assert.equal(s.device(b.secret),undefined);
  assert.equal(s.pair(key,'web'),undefined);
  const c=s.pair(other,'web');
  const replacement=s.pair(s.code(),'android','new',token());
  assert.equal(s.device(phone.secret),undefined);
  assert.equal(s.device(c.secret),undefined);
  assert.equal(s.device(replacement.secret),'android');
  assert.equal(s.device(guest.secret),'guest');
});
test('revisions survive restart and stale changes cannot silently replace queue or restore removed feedback',t=>{
  const db=fixture(t);
  let s=db.state;
  const item={event_id:'like',kind:'like',key:'a',ts:1};
  const send=(since,changes={},events=[],removed=[])=>s.sync({since,library:s.library,changes,events,removed});
  const a=send(0,{queue:{seeds:[]},'playlist:1':{name:'A'}},[item]);
  assert.equal(send(0,{},[item]).rev,a.rev);
  const b=send(a.rev,{queue:null,'playlist:1':null},[],['like']);
  s=db.restart();
  const stale=send(a.rev,{queue:{seeds:['old']}},[item]);
  assert.equal(stale.rev,b.rev);
  assert.deepEqual(stale.conflicts,['queue']);
  assert.equal(stale.records.queue,null);
  assert.equal(stale.records['playlist:1'],null);
  assert.deepEqual(stale.deleted,['like']);
  assert.equal(stale.feedback.length,0);
  assert.throws(()=>send(b.rev,{mood_manual:['test'],token:'no'}));
  assert.equal(send(b.rev).rev,b.rev);
});

test('v3 keeps account transfer settings through a v2 edit and discards device volume', t=>{
  const {state}=fixture(t);
  const write=(since,preferences,preferencesVersion)=>state.sync({library:state.library,since,events:[],changes:{preferences},preferencesVersion});
  const first=write(0,{daily_mb:20,preload_count:15,volume:1,muted:true,apiKey:'private',mix:3},3);
  assert.deepEqual(first.records.preferences,{daily_mb:20,preload_count:15,mix:3});
  assert.deepEqual(write(first.rev,{mix:4},2).records.preferences,{daily_mb:20,preload_count:15,mix:4});
});

test('idle shuffle and repeat sync before discovery, survive restart and reject stale button presses',t=>{
  const db=fixture(t);
  const sync=queueOrder=>db.state.sync({library:db.state.library,since:0,changes:{},events:[],queueOrder}).queueOrder;
  const enabled={keys:[],shuffle:true,repeat:'one'};
  assert.deepEqual(sync({version:0,...enabled,volume:0.1}),{version:1,...enabled});
  db.restart();
  assert.deepEqual(sync({version:0}),{version:1,...enabled});
  assert.deepEqual(sync({version:1,keys:['b','a']}),{version:2,keys:['b','a'],repeat:'one'});
  const off={version:3,keys:[],repeat:'off'};
  assert.deepEqual(sync({version:2,keys:[],repeat:'off'}),off);
  assert.deepEqual(sync({version:1,...enabled}),off);
});
