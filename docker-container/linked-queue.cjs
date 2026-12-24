'use strict';
const {Worker}=require('node:worker_threads');
const path=require('node:path');
const {hash}=require('./state.cjs');
const {publicSource}=require('./saved-audio.cjs');
const {queueSources}=require('./queue-sources.cjs');

const array=value=>Array.isArray(value)?value:[];
const read=(db,id)=>db.prepare('SELECT value FROM meta WHERE id=?').get(id)?.value;
const save=(db,id,value)=>db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(id,String(value));
const record=(db,id)=>JSON.parse(db.prepare('SELECT body FROM records WHERE id=?').get(id)?.body||'null');
const clean=t=>typeof t?.key==='string'&&t.key.length>0&&t.key.length<=512&&t.provider!=='imported'&&
  !t.key.startsWith('imported:')&&t.kind!=='radio-programme';
const yt=id=>typeof id==='string'&&/^[\w-]{11}$/.test(id)?'https://music.youtube.com/watch?v='+id:null;
function source(track){
  return yt(track.links?.ytmusic?.id)||yt(track.provider==='ytmusic'?track.platform_id:null)
    ||track.links?.soundcloud?.url||(publicSource(track.url)?track.url:null);
}
function queuePlan(db,now){
  const row=db.prepare("SELECT rev,body FROM records WHERE id='queue'").get();
  const queue=JSON.parse(row?.body||'null')||{};
  const items=array(queue.result?.items).filter(r=>clean(r?.track));
  const tracks=new Map(items.map(r=>[r.track.key,r.track]));
  const head=JSON.parse(read(db,'listening_handoff_v1')||'null');
  const recent=head&&now-head.updatedAt<3600000&&tracks.has(head.key);
  const current=recent?head.key:null;
  const heard=new Set(recent?array(head.heard):[]);
  const first=recent&&head.playing&&now-head.updatedAt<=25000?current:items[0]?.track.key;
  // A queue replacement starts a new listening order. Old feedback still
  // informs discovery but must not prevent an intentional replay.
  const last=JSON.parse(read(db,'queueFillRevision')||'null');
  const baseline=row&&row.rev===last?.rev?last.baseline:row?.rev;
  if(row)for(const event of db.prepare("SELECT body FROM events WHERE rev>? AND body!='null' ORDER BY rev DESC LIMIT 1000").all(baseline)){
    const e=JSON.parse(event.body);
    if(e.kind==='skip'||e.kind==='complete')heard.add(e.key);
  }
  const order=new Set([first,current,...(recent?array(head.order):[]),...tracks.keys()]);
  const ahead=[...order].filter(k=>tracks.has(k)&&(k===first||k===current||!heard.has(k))).map(k=>tracks.get(k));
  return {queue,items,ahead,current,heard,baseline,rev:row?.rev,settings:record(db,'preferences')||{}};
}

// Only the authenticated phone can opt its own link in. The grant vanishes
// with that device, including on unlink, account suspension or re-pairing.
function linkedQueue({state,accounts,privateDownloads,dl,held,allowed,network,searches,now=Date.now,
  automatic,linked,limits,prioritize,schedule,resolveWorker=input=>new Worker(path.join(__dirname,'engine.dist.cjs'),{
    workerData:input,resourceLimits:{maxOldGenerationSizeMb:192}
  })}){
  const db=state.db;
  db.exec(`CREATE TABLE IF NOT EXISTS queue_work(device TEXT PRIMARY KEY,automatic INTEGER,preload INTEGER);
    CREATE TRIGGER IF NOT EXISTS drop_queue_work AFTER DELETE ON devices BEGIN DELETE FROM queue_work WHERE device=OLD.id; END;`);
  const policy=db.prepare('SELECT automatic,preload FROM queue_work WHERE device=?');
  const set=db.prepare('INSERT OR REPLACE INTO queue_work VALUES(?,?,?)');
  const owner=db.prepare("SELECT id FROM devices WHERE kind='android'");
  const users=accounts&&db.prepare(`SELECT a.id,c.directory AS cacheId,max(s.seen) AS seen
    FROM queue_work w JOIN devices d ON d.id=w.device JOIN sessions s ON s.id=d.id
    JOIN account_sessions l ON l.device=d.id JOIN accounts a ON a.id=l.account
    LEFT JOIN account_cache c ON c.account=a.id
    WHERE d.kind='phone' AND a.disabled=0 AND w.automatic=1 AND w.preload=1
    GROUP BY a.id ORDER BY seen DESC LIMIT 8`);
  function permitted(id){
    const row=policy.get(id);
    return automatic()&&(!row||!!(row.automatic&&row.preload));
  }
  const scopes=new Map(),clients=new Map();
  let search=null,resolver=null,turn=0;
  function stopSearch(){
    if(search)searches.handle(search.owner,{action:'stop',id:search.id});
    search=null;
  }
  function stop(scope){
    if(!scope||search?.scope===scope)stopSearch();
    if(resolver&&(!scope||resolver.scope===scope)){
      const {task}=resolver;resolver=null;void task.terminate();
    }
    for(const [id,r] of scopes)if(!scope||scope===r){
      for(const job of r.jobs.values())r.worker.handle({op:'cancel',id:job});
      scopes.delete(id);
    }
  }
  function control(user,device,input){
    if(typeof input?.automatic!=='boolean'||typeof input?.preload!=='boolean')
      throw Object.assign(Error('Invalid queue work controls'),{code:400});
    const previous=policy.get(device);
    if(previous?.automatic===Number(input.automatic)&&previous?.preload===Number(input.preload))return;
    set.run(device,Number(input.automatic),Number(input.preload));
    if(!input.automatic||!input.preload){
      const scope=scopes.get(user?.id||'');
      if(scope)stop(scope);
    }
    schedule();
  }
  // An idle sync poll is not a discovery job. Only actual foreground work
  // takes precedence over a background search for this library.
  function client(user,delay=45000,job){
    const id=user?.id||'';
    clients.set(id,{until:now()+delay,job:job??clients.get(id)?.job});
    if(search?.scope.id===id)stopSearch();
    for(const [key,entry] of clients)if(entry.until+1200000<=now())clients.delete(key);
  }
  function occupied(id){
    const active=clients.get(id);
    if(!active)return false;
    if(active.until>now())return true;
    // A suspended mobile browser can leave its server-side worker running.
    if(active.job){
      const status=searches.handle(active.job.owner,{id:active.job.id,action:'status'});
      if(!status.missing&&!status.done)return true;
    }
    clients.delete(id);
    return false;
  }
  function scopeFor(user){
    const id=user?.id||'';
    let r=scopes.get(id);
    const worker=user?privateDownloads(user):dl;
    if(!r){
      r={id,jobs:new Map(),retry:new Map(),resolved:new Map(),failed:new Map(),released:new Set(),
        library:fn=>user?accounts.library(user,fn):fn(state)};
      scopes.set(id,r);
    }
    r.worker=worker;
    r.held=user?url=>worker.hasLocal(url):held;
    return r;
  }
  function excluded(r,key){
    const row=r.failed.get(key);
    if(row&&row.until>now())return row.urls;
    r.failed.delete(key);return [];
  }
  function resolve(r,tracks,settings){
    if(resolver||!tracks.length)return;
    const parallel=limits().parallel;
    const batch=tracks.slice(0,parallel*3);
    const task=resolveWorker({gate:network.gate,seeds:[],feedback:[],fields:{settings},parallel,
      resolveTracks:batch.map(track=>({track,exclude:excluded(r,track.key)}))});
    resolver={scope:r,task};
    const finish=()=>{
      if(resolver?.task!==task)return;
      resolver=null;clearTimeout(timer);void task.terminate();
      for(const t of batch)if(!r.resolved.has(t.key))r.retry.set(t.key,now()+900000);
      schedule();
    };
    const timer=setTimeout(finish,180000);timer.unref();
    task.on('message',m=>{
      if(resolver?.task!==task)return;
      if(m.done){finish();return}
      if(publicSource(m.url)&&allowed(m.url)){r.resolved.set(m.key,m.url);schedule()}
      else r.retry.set(m.key,now()+900000);
    });
    task.on('exit',()=>{clearTimeout(timer);finish()});
    task.on('error',finish);
  }
  function find(r,s,plan){
    const {queue,items,ahead,current,settings,rev}=plan;
    const enabled=items.length&&items.length<10000&&!queue.playlist&&settings.discover_while_listening!==false&&
      !occupied(r.id);
    if(search){
      if(search.scope!==r)return;
      if(!enabled||search.rev!==rev){stopSearch();return}
      const result=searches.handle(search.owner,{action:'status',id:search.id});
      if(!result.done&&!result.missing)return;
      searches.handle(search.owner,{action:'finish',id:search.id});
      search=null;
      const original=queue.result.items,seen=new Set(original.map(x=>x?.track?.key));
      const fresh=[];
      for(const row of array(result.result?.items)){
        if(!clean(row?.track)||seen.has(row.track.key))continue;
        if(fresh.length>=100||original.length+fresh.length>=10000)break;
        seen.add(row.track.key);fresh.push(row);
      }
      // Preserve every existing row (including manual edits) and only append.
      // The revision check above and State.sync's conflict check reject stale work.
      if(fresh.length){
        const next=[...original,...fresh];
        const result=s.sync({library:s.library,since:Number(read(s.db,'revision')),events:[],changes:{queue:{...queue,
          result:{...queue.result,items:next,count:next.length}}}});
        save(s.db,'queueFillRevision',JSON.stringify({rev:result.rev,baseline:plan.baseline}));
        schedule();
      }
      save(s.db,'nextSearch',now()+(fresh.length?60000:300000));
      return;
    }
    if(!enabled||!searches||ahead.length>=Math.min(limits().songs,100)||
        now()<Number(read(s.db,'nextSearch')||0))return;
    const feedback=s.db.prepare("SELECT body FROM events WHERE body!='null' ORDER BY rev DESC LIMIT 2500")
      .all().reverse().map(x=>JSON.parse(x.body)).filter(e=>!e.track||clean(e.track));
    const owner=hash('server-owned-search:'+s.library);
    const {id}=searches.handle(owner,{action:'start',body:current?{current_key:current}:{trigger:'open',refresh:true},
      seeds:array(queue.seeds).filter(clean).slice(0,500),avoid:[],feedback,
      fields:{last_result:{items,count:items.length},settings,
        favourite_artists:record(s.db,'favourite_artists')||[],mood_manual:record(s.db,'mood_manual'),
        mood_log:record(s.db,'mood_log')||[]}});
    if(id)search={id,rev,scope:r,owner};
  }
  async function run(r){
    const {parallel,songs}=limits();
    const candidates=new Map(),missing=[],played=new Set(),behind=[];
    const settings=r.library(s=>{
      const plan=queuePlan(s.db,now());
      find(r,s,plan);
      const hints=new Map([...array(r.worker.savedSources?.()),...array(JSON.parse(read(s.db,'cachedSources')||'[]'))]);
      const ahead=new Set(plan.ahead.map(t=>t.key));
      for(const row of plan.items.slice(0,10000)){
        const track=row.track;
        if(!plan.heard.has(track.key))continue;
        const url=r.resolved.get(track.key)||hints.get(track.key)||source(track);
        if(publicSource(url)&&allowed(url))played.add(url);
        if(songs===10000&&!ahead.has(track.key))behind.push([track,url]);
      }
      for(const track of plan.ahead.slice(0,songs)){
        if(r.retry.get(track.key)>now())continue;
        const url=[r.resolved.get(track.key),hints.get(track.key),source(track)]
          .find(u=>publicSource(u)&&allowed(u)&&!excluded(r,track.key).includes(u));
        if(url)candidates.set(url,track.key);else missing.push(track);
      }
      if(!r.id){
        const upcoming=JSON.parse(read(s.db,'upcoming')||'[]');
        // Do not resurrect a removed or played song from an old URL-only hint.
        if(!plan.rev||Number(read(s.db,'upcomingRev'))===plan.rev)
          for(const url of upcoming)if(allowed(url)&&!played.has(url)&&!candidates.has(url))candidates.set(url,null);
      }
      return plan.settings;
    });
    for(const [url] of r.jobs){
      const row=await r.worker.handle({op:'local',url});
      if(row.running)continue;
      r.jobs.delete(url);
      if(!r.held(url)){
        r.retry.set(url,now()+900000);
        const key=candidates.get(url);
        if(key){r.failed.set(key,{urls:[...excluded(r,key),url].slice(-8),until:now()+900000});r.resolved.delete(key)}
      }
    }
    if(!automatic()||network.gate[0]||scopes.get(r.id)!==r)return;
    const wanted=[...candidates.keys()].slice(0,songs);
    if(!r.id)prioritize(wanted);
    for(const url of r.released)if(!played.has(url)||candidates.has(url)){
      if(candidates.has(url))r.worker.hold?.(url);
      r.released.delete(url);
    }
    for(const url of played)if(!candidates.has(url)&&!r.released.has(url)&&r.held(url)){
      await r.worker.handle({op:'evict',url,ifNeeded:true});
      r.released.add(url);
    }
    const ready=[];
    for(const [key,url] of r.resolved)if(r.held(url))ready.push([key,url]);
    if(ready.length)r.library(s=>queueSources(s,{cachedSources:ready},{conflicts:[]},r.held));
    for(const [key] of ready)r.resolved.delete(key);
    const health=r.id?await r.worker.handle({op:'health'}):r.worker.health?.();
    if(health?.cache_limit_bytes>0&&health.cache_bytes-(health.cache_reclaimable_bytes||0)>=health.cache_limit_bytes)return;
    // All songs also covers earlier rows, after upcoming songs. Never evict
    // a played song just to reload another one. Reserve the per-job size cap.
    const free=health?.cache_limit_bytes?health.cache_limit_bytes-health.cache_bytes:Infinity;
    const extra=Math.floor(free/(96*1024**2))-r.jobs.size;
    if(extra>0&&behind.length){
      const count=wanted.length;
      for(const [track,url] of behind){
        if(wanted.length>=songs||wanted.length-count>=extra)break;
        if(r.retry.get(track.key)>now())continue;
        if(!publicSource(url)||!allowed(url)){missing.push(track);continue}
        if(!candidates.has(url)&&!r.released.has(url)&&!r.held(url)){
          candidates.set(url,track.key);wanted.push(url);
        }
      }
    }
    resolve(r,missing,settings);
    let attempts=0;
    for(const url of wanted){
      if(r.jobs.size>=parallel||attempts>=parallel*2||network.gate[0]||scopes.get(r.id)!==r)break;
      if(r.held(url)||r.jobs.has(url)||r.retry.get(url)>now())continue;
      if(!automatic())break;
      try{
        const row=await r.worker.handle({op:'local',url});
        if(row.running||row.file)continue;
        attempts++;
        const answer=await r.worker.handle({op:'start',url,cache:true,tool:'yt-dlp',background:true,format:'original'});
        if(answer.job?.id)r.jobs.set(url,answer.job.id);
      }catch(error){
        if([429,507].includes(error.code)||/too many downloads/i.test(error.message))break;
        // A single rejected provider URL must not block every later queue row.
        r.retry.set(url,now()+60000);
      }
    }
    for(const map of [r.failed,r.resolved,r.retry])while(map.size>10000)map.delete(map.keys().next().value);
  }
  async function tick(){
    if(!automatic()){stop();return}
    const active=new Map();
    if(linked()&&permitted(owner.get()?.id||''))active.set('',null);
    // A linked phone has no automatic token expiry. Give the most recently
    // active links bounded worker slots, then sleep after an hour without any
    // request (sync and playback heartbeats both update sessions.seen).
    for(const user of users?.all()||[])if(now()-user.seen<3600000)active.set(user.id,user);
    for(const [id,r] of scopes)if(!active.has(id))stop(r);
    if(network.gate[0]||!active.size)return;
    const pending=[...active.values()];
    const at=turn++%pending.length;
    let firstError;
    for(const user of [...pending.slice(at),...pending.slice(0,at)]){
      // One unavailable account must not block all the other linked libraries.
      try{await run(scopeFor(user))}catch(err){firstError??=err}
    }
    if(firstError)throw firstError;
  }
  return {tick,control,client,permitted,stop,searching:()=>!!search,
    jobs:()=>[...scopes.values()].reduce((n,r)=>n+r.jobs.size,0)};
}
module.exports={linkedQueue,source,queuePlan};
