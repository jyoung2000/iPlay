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
test('older apps can edit discovery sliders without erasing v2 audio and queue settings',t=>{
  const {state}=fixture(t);
  const write=(since,preferences,preferencesVersion)=>state.sync({library:state.library,since,events:[],changes:{preferences},preferencesVersion});
  const set={queue_auto_clear:false,eq:[1,0],mix:3,local_mix:false,play_through:100,audio:false};
  const first=write(0,{popularity:0.2,...set},2);
  const older=write(first.rev,{popularity:0.9});
  assert.deepEqual(older.records.preferences,{popularity:0.9,...set});
  assert.deepEqual(write(older.rev,{popularity:0.1},2).records.preferences,{popularity:0.1});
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
    {enabled:true,adaptive:false,limitGb:100,savedGb:25,parallel:10,songs:10000});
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
  assert.equal(service.cacheLimit(),100);
  assert.equal(service.status().enabled,false);
  assert.equal(service.status().savedGb,8);
  assert.deepEqual(service.plan(),{parallel:3,songs:10000});
  assert.throws(()=>service.setLimits({limitGb:100.25}),/Invalid cache setting/);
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
  assert.equal(service.cacheLimit(),100);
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
    op:'cache-config',limitGb:100,parallel:10,keepQueued:true,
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
