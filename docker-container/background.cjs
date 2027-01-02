'use strict';
const {linkedQueue,source}=require('./linked-queue.cjs');
// Owner work is derived from the last committed queue. The database is the
// durable plan. Browser polling is not needed, even after a Docker restart.
function background({state,accounts,youtube,privateDownloads,dl,held,allowed,network,searches,resolveWorker,fastSetup=false,now=Date.now}){
  const db=state.db;
  const read=key=>db.prepare('SELECT value FROM meta WHERE id=?').get(key)?.value;
  const save=(key,value)=>db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key,String(value));
  const automatic=()=>read('background')!=='off';
  const linked=()=>!!read('sync');
  let work=false;
  // Only an explicit change from a linked client configures the shared cache.
  // Browser queue snapshots must never reset the server-wide limits.
  const defaults={limitGb:300,parallel:10,songs:10000};
  // Keep rollback images on their own supported limits (20 and 50 GB).
  const limitsKey='server_limits_v4';
  let limits={...defaults,...JSON.parse(read(limitsKey)||read('server_limits_v3')||read('server_limits_v2')||read('server_limits')||'{}')};
  // The Tower installer opts into a single migration. Future restarts must
  // never reset an administrator's changes or the saved music quota.
  if(fastSetup && !read('fast_setup_122')){
    limits={...limits,...defaults};
    db.exec('BEGIN IMMEDIATE');
    try{
      save(limitsKey,JSON.stringify(limits));
      save('background','on');
      save('adaptive_network','off');
      save('nextSearch',0);
      save('fast_setup_122',1);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  if(fastSetup && !read('ten_slots_123')){
    limits.parallel=10;
    save(limitsKey,JSON.stringify(limits));
    save('ten_slots_123',1);
  }
  if(fastSetup && !read('queue_cache_130')){
    limits={...limits,limitGb:defaults.limitGb,songs:defaults.songs};
    db.exec('BEGIN IMMEDIATE');
    try{
      save(limitsKey,JSON.stringify(limits));
      save('queue_cache_130',1);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  // Leave v3 readable by the previous container. Upgrade the former 100 GB
  // ceiling once. A smaller admin limit, saved quota and discovery depth stay.
  if(!read('queue_budget_154')){
    if(limits.limitGb===100)limits.limitGb=defaults.limitGb;
    save(limitsKey,JSON.stringify(limits));
    save('queue_budget_154',1);
  }
  // Keep the live decks and the head of the listening order when the cache
  // fills. A linked browser may supply priorities but never change the quota.
  let clientOrder=[],serverOrder=[],playing=[];
  function configureCache(value,client=clientOrder,server=serverOrder,decks=playing){
    const wanted=[...new Set([...client,...server])].slice(0,10000);
    const result=dl.handle({op:'cache-config',limitGb:value.limitGb,parallel:value.parallel,
      wanted,protected:decks,keepQueued:true});
    clientOrder=client;
    serverOrder=server;
    playing=decks;
    return result;
  }
  function prioritize({wanted=[],protected:decks=[]}){
    if(!Array.isArray(wanted)||wanted.length>10000||!Array.isArray(decks)||decks.length>3||
        !wanted.every(allowed)||!decks.every(allowed))throw Error('Invalid queue cache priorities');
    return configureCache(limits,wanted,serverOrder,decks);
  }
  function applyLimits(value){
    configureCache(value);
    network.slots?.resize(value.parallel);
  }
  applyLimits(limits);
  network.setAdaptive(read('adaptive_network')==='on');
  const savedBytes=()=>db.prepare('SELECT COALESCE(SUM(size),0) AS bytes FROM media').get().bytes;
  const canStore=bytes=>!limits.savedGb||savedBytes()+bytes<=limits.savedGb*1024**3;
  const status=()=>({...network.status(),compression:'balanced',savedGb:0,...limits,savedBytes:savedBytes(),enabled:automatic(),linked:linked(),searching:engine.searching(),downloading:network.slots?.count()??engine.jobs()});
  function setAdaptive(value){
    if(typeof value!=='boolean')throw Error('Invalid adaptive network preference');
    save('adaptive_network',value?'on':'off');
    network.setAdaptive(value);
    return status();
  }
  function setLimits(p){
    const next={...limits};
    if(Object.hasOwn(p,'compression')){
      if(!['original','lossless','balanced','compact'].includes(p.compression))throw Error('Invalid compression setting');
      next.compression=p.compression;
    }
    for(const [key,min,max,scale] of [['limitGb',0.25,defaults.limitGb,4],['savedGb',0,10000,4],['parallel',1,10,1],['songs',1,defaults.songs,1]]){
      if(!Object.hasOwn(p,key))continue;
      const n=p[key];
      if(!Number.isFinite(n)||!Number.isInteger(n*scale)||n<min||n>max)throw Error('Invalid cache setting');
      next[key]=n;
    }
    applyLimits(next);
    save(limitsKey,JSON.stringify(next));
    limits=next;
    schedule();
    return status();
  }
  function configure(on){
    save('background',on?'on':'off');
    if(!on)engine.stop();
    else {save('nextSearch',0);schedule()}
    return status();
  }
  function remember(urls){
    const list=Array.from(new Set(urls.filter(allowed))).slice(0,limits.songs);
    save('upcoming',JSON.stringify(list));
    save('upcomingRev',db.prepare("SELECT rev FROM records WHERE id='queue'").get()?.rev||0);
    return list.length;
  }
  const engine=linkedQueue({state,accounts,youtube,privateDownloads,dl,held,allowed,network,searches,resolveWorker,
    automatic,linked,limits:()=>limits,now,schedule,prioritize(wanted){
      if(wanted.length!==serverOrder.length||wanted.some((url,i)=>url!==serverOrder[i]))
        configureCache(limits,clientOrder,wanted);
    }});
  async function tick(){
    if(closed)return;
    if(work){rerun=true;return}
    work=true;
    try{await engine.tick()}finally{
      work=false;
      if(rerun){rerun=false;schedule()}
    }
  }
  let queued,closed=false,rerun=false;
  function wake(){if(!closed)void tick().catch(()=>{})}
  function schedule(){
    if(!closed&&!queued)queued=setTimeout(()=>{queued=null;wake()},75).unref();
  }
  const timer=setInterval(wake,4000);timer.unref();
  const off=network.onResume(wake);
  schedule();
  return {tick,status,canStore,configure,setAdaptive,setLimits,remember,schedule,prioritize,
    cacheLimit:()=>limits.limitGb,compression:()=>limits.compression||'balanced',
    plan:()=>({parallel:limits.parallel,songs:limits.songs}),
    musicChanged:engine.musicChanged,client:engine.client,focus:engine.focus,focused:engine.focused,
    control:engine.control,permitted:engine.permitted,preparing:engine.preparing,
    reset(user){
      engine.reset(user);
      if(!user)configureCache(limits,[],[],[]);
    },
    close(){closed=true;clearTimeout(queued);clearInterval(timer);off();engine.stop()}};
}
module.exports={background,source};
