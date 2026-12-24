'use strict';
const {Worker}=require('node:worker_threads');
const path=require('node:path');
const {hash}=require('./state.cjs');
const yt=id=>typeof id==='string'&&/^[\w-]{11}$/.test(id)?'https://music.youtube.com/watch?v='+id:null;
function source(track){
  return yt(track.links?.ytmusic?.id)||yt(track.provider==='ytmusic'?track.platform_id:null)
    ||track.links?.soundcloud?.url||(track.provider==='soundcloud'?track.url:null);
}

// Owner work is derived from the last committed queue. The database is the
// durable plan. Browser polling is not needed, even after a Docker restart.
function background({state,dl,held,allowed,network,searches,fastSetup=false,now=Date.now}){
  const db=state.db;
  const read=key=>db.prepare('SELECT value FROM meta WHERE id=?').get(key)?.value;
  const save=(key,value)=>db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key,String(value));
  const automatic=()=>read('background')!=='off';
  const linked=()=>!!read('sync');
  const enabled=()=>automatic() && linked();
  const record=key=>JSON.parse(db.prepare('SELECT body FROM records WHERE id=?').get(key)?.body||'null');
  const searchKey=hash('server-owned-search');
  let search=null,resolver=null,work=false,lastClient=0;
  const jobs=new Map(),retry=new Map(),resolved=new Map(),failed=new Map();
  // Only an explicit change from a linked client configures the shared cache.
  // Browser queue snapshots must never reset the server-wide limits.
  const defaults={limitGb:50,parallel:10,songs:500};
  // Leave the old settings readable by rollback images that refuse to start
  // with a queue cache larger than 20 GB.
  const limitsKey='server_limits_v2';
  let limits={...defaults,...JSON.parse(read(limitsKey)||read('server_limits')||'{}')};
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
  if(fastSetup && !read('queue_cache_127')){
    limits.limitGb=defaults.limitGb;
    save(limitsKey,JSON.stringify(limits));
    save('queue_cache_127',1);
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
  const status=()=>({...network.status(),compression:'balanced',savedGb:0,...limits,savedBytes:savedBytes(),enabled:automatic(),linked:linked(),searching:!!search,downloading:network.slots?.count()??jobs.size});
  function setAdaptive(value){
    if(typeof value!=='boolean')throw Error('Invalid adaptive network preference');
    save('adaptive_network',value?'on':'off');
    network.setAdaptive(value);
    return status();
  }
  function stop(){
    if(search)searches.handle(searchKey,{id:search.id,action:'stop'});
    search=null;
    if(resolver)void resolver.terminate();
    resolver=null;
    for(const id of jobs.values())dl.handle({op:'cancel',id});
    jobs.clear();
  }
  function setLimits(p){
    const next={...limits};
    if(Object.hasOwn(p,'compression')){
      if(!['original','lossless','balanced','compact'].includes(p.compression))throw Error('Invalid compression setting');
      next.compression=p.compression;
    }
    for(const [key,min,max,scale] of [['limitGb',0.25,defaults.limitGb,4],['savedGb',0,10000,4],['parallel',1,10,1],['songs',1,500,1]]){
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
    if(!on)stop();
    else {save('nextSearch',0);schedule()}
    return status();
  }
  function remember(urls){
    const list=Array.from(new Set(urls.filter(allowed))).slice(0,limits.songs);
    if(list.length)save('upcoming',JSON.stringify(list));
    return list.length;
  }
  function excluded(key){
    const row=failed.get(key);
    if(row && row.until>now())return row.urls;
    failed.delete(key);
    return [];
  }
  function resolve(tracks){
    if(resolver||!tracks.length)return;
    const task=new Worker(path.join(__dirname,'engine.dist.cjs'),{
      workerData:{gate:network.gate,seeds:[],feedback:[],fields:{settings:record('preferences')||{}},
        parallel:limits.parallel,resolveTracks:tracks.slice(0,limits.parallel*3).map(track=>({track,exclude:excluded(track.key)}))},
      resourceLimits:{maxOldGenerationSizeMb:192}
    });
    resolver=task;
    const finish=()=>{if(resolver===task)resolver=null;void task.terminate()};
    const timeout=setTimeout(finish,180000);timeout.unref();
    task.on('message',m=>{
      if(task!==resolver)return;
      if(m.done){finish();return}
      if(allowed(m.url)){resolved.set(m.key,m.url);schedule()}
      else retry.set(m.key,now()+900000);
    });
    task.on('exit',()=>{clearTimeout(timeout);if(resolver===task)resolver=null});
    task.on('error',finish);
  }
  function find(queue,items){
    if(search){
      const result=searches.handle(searchKey,{action:'status',id:search.id});
      if(!result.done&&!result.missing)return;
      if(result.result?.items?.length>items.length && search.base===JSON.stringify(queue) && enabled()){
        state.sync({library:state.library,since:search.rev,events:[],changes:{queue:{...queue,result:result.result}}});
      }
      searches.handle(searchKey,{id:search.id,action:'finish'});
      search=null;
      return;
    }
    if(!items.length||items.length>=Math.min(500,limits.songs)||now()<Number(read('nextSearch')||0)||now()-lastClient<45000)return;
    const rev=Number(read('revision')||0);
    const feedback=db.prepare("SELECT body FROM events WHERE body!='null' ORDER BY rev DESC LIMIT 2500").all().reverse().map(x=>JSON.parse(x.body));
    const {id}=searches.handle(searchKey,{action:'start',body:{trigger:'open',refresh:true},
      seeds:queue.seeds||[],avoid:[],feedback,fields:{last_result:queue.result,
        settings:record('preferences')||{},favourite_artists:record('favourite_artists')||[],
        mood_manual:record('mood_manual'),mood_log:record('mood_log')||[]}});
    if(id){search={id,rev,base:JSON.stringify(queue)};save('nextSearch',now()+15*60000)}
  }
  async function tick(){
    if(work)return;
    if(!enabled()){if(search||resolver||jobs.size)stop();return}
    if(network.gate[0])return;
    work=true;
    try{
      const queue=record('queue');
      const items=queue?.result?.items||[];
      find(queue,items);
      const candidates=new Map();
      for(const url of JSON.parse(read('upcoming')||'[]'))if(allowed(url))candidates.set(url,null);
      const missing=[];
      for(const {track} of items.slice(0,limits.songs)){
        if(!track?.key||track.provider==='imported'||retry.get(track.key)>now())continue;
        const url=resolved.get(track.key)||source(track);
        if(allowed(url)&&!excluded(track.key).includes(url))candidates.set(url,track.key);
        else missing.push(track);
      }
      resolve(missing);
      for(const [url,id] of jobs){
        const row=await dl.handle({op:'local',url});
        if(!row.running){
          jobs.delete(url);
          if(!held(url)){
            retry.set(url,now()+900000);
            const key=candidates.get(url);
            if(key){failed.set(key,{urls:[...excluded(key),url].slice(-8),until:now()+900000});resolved.delete(key)}
          }
        }
      }
      if(!enabled()||network.gate[0])return;
      const wanted=[...candidates.keys()].slice(0,limits.songs);
      if(wanted.length!==serverOrder.length||wanted.some((url,i)=>url!==serverOrder[i]))
        configureCache(limits,clientOrder,wanted);
      for(const url of wanted){
        if(jobs.size>=limits.parallel||!enabled()||network.gate[0])break;
        if(held(url)||jobs.has(url)||retry.get(url)>now())continue;
        const row=await dl.handle({op:'local',url});
        if(row.running)continue;
        const answer=await dl.handle({op:'start',url,cache:true,tool:'yt-dlp',background:true,format:'original'});
        if(answer.job?.id)jobs.set(url,answer.job.id);
      }
      for(const map of [failed,resolved,retry])while(map.size>500)map.delete(map.keys().next().value);
    }finally{work=false}
  }
  let queued,closed=false;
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
    client(){lastClient=now()},close(){closed=true;clearTimeout(queued);clearInterval(timer);off();stop()}};
}
module.exports={background,source};
