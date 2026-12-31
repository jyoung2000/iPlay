'use strict';
const {Worker}=require('node:worker_threads');
const path=require('node:path');
const {hash}=require('./state.cjs');
const {musicTracks}=require('./library-saving.cjs');
const {publicSource}=require('./saved-audio.cjs');
const {retrySource}=require('./preload-log.cjs');
const {catalogWaitMs}=require('./youtube-library.cjs');
const {officialCandidate}=require('./discovery.cjs');
const {queueSources,queueTracks,queueKeys,completeOrder,directSources,libraryAlternates,heldWatchAlias,resumable,PLAYBACK_WINDOW}=require('./queue-sources.cjs');
const {recordingUrls}=require('./recording-id.js');
const {recording,countUnheard,REFILL_AT}=require('./discovery-reserve.js');

const array=value=>Array.isArray(value)?value:[];
const read=(db,id)=>db.prepare('SELECT value FROM meta WHERE id=?').get(id)?.value;
const save=(db,id,value)=>db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(id,String(value));
const record=(db,id)=>JSON.parse(db.prepare('SELECT body FROM records WHERE id=?').get(id)?.body||'null');
const clean=t=>typeof t?.key==='string'&&t.key.length>0&&t.key.length<=512&&t.provider!=='imported'&&
  !t.key.startsWith('imported:')&&t.kind!=='radio-programme'&&!t.radio_station;
const source=track=>directSources(track)[0]??null;
// The handoff window and the worker's taste sample are both bounded. Neither
// is a complete play history. Cache only song identities for this library
// and invalidate on sync (including deleted events), not every preload tick.
function listeningHistory(db,scope){
  const revision=read(db,'revision'),library=read(db,'library');
  if(scope.history&&scope.history.revision===revision&&scope.history.library===library)return scope.history;
  const keys=new Map(),names=new Set(),skipped=new Set(),flags=new Map(),hidden=new Set();
  for(const row of db.prepare("SELECT rev,body FROM events WHERE body!='null'").iterate()){
    const event=JSON.parse(row.body);
    if(['hide','dislike','like','save','unhide','undislike'].includes(event.kind)){
      const last=flags.get(event.key);
      if(!last||event.ts>last.ts||event.ts===last.ts&&row.rev>last.rev){
        flags.set(event.key,{ts:event.ts,rev:row.rev});
        if(event.kind==='hide'||event.kind==='dislike')hidden.add(event.key);
        else hidden.delete(event.key);
      }
    }
    if(!['skip','complete','partial','replay'].includes(event.kind))continue;
    if(row.rev>=(keys.get(event.key)||0)){
      keys.set(event.key,row.rev);
      if(event.kind==='skip')skipped.add(event.key);else skipped.delete(event.key);
    }
    const name=recording(event.track);
    if(name)names.add(name);
  }
  return scope.history={revision,library,keys,names,skipped,hidden};
}
// Sequential playback may revisit old listens. Inspect all Discover rows,
// including played keys needed to identify aliases. Don't count seed-only rows.
function queueUnheard(db,plan,scope={}){
  const history=listeningHistory(db,scope);
  return countUnheard(plan.items,t=>t.key===plan.current||plan.heard.has(t.key)||
    history.keys.has(t.key)||history.names.has(recording(t)),t=>!history.hidden.has(t.key),row=>row.track);
}
function queuePlan(db,now,scope={}){
  const row=db.prepare("SELECT rev,body FROM records WHERE id='queue'").get();
  const queue=JSON.parse(row?.body||'null')||{};
  const items=array(queue.result?.items).filter(r=>clean(r?.track));
  const tracks=queueTracks(queue);
  for(const [key,track] of tracks)if(!clean(track))tracks.delete(key);
  const head=JSON.parse(read(db,'listening_handoff_v1')||'null');
  const recent=head&&now-head.updatedAt<3600000&&tracks.has(head.key);
  const shuffle=head?.shuffle&&!head.list&&!queue.playlist;
  const current=recent&&resumable(head,now)?head.key:null;
  const heard=new Set(recent||shuffle?array(head.heard):[]);
  if(shuffle&&head.key&&(head.playing||head.positionMs>0))heard.add(head.key);
  const shared=JSON.parse(read(db,'queue_order_v1')||'null');
  const ordered=shared ? array(shared.keys).filter(k=>tracks.has(k)) : [];
  const preferred=items[0]?.pickedFirst ? items[0].track.key : ordered[0];
  const first=current??preferred??tracks.keys().next().value;
  // Manual non-shuffle orders may deliberately begin again. Discovery
  // shuffle keeps the listening history even across edits and appends.
  const last=JSON.parse(read(db,'queueFillRevision')||'null');
  const continuous=row&&row.rev===last?.rev;
  const baseline=continuous?last.baseline:row?.rev;
  const appends=continuous?array(last.appends):[];
  const history=row&&listeningHistory(db,scope);
  if(history){
    for(const [key,t] of tracks){
      if(shuffle ? history.keys.has(key)||history.names.has(recording(t)) : history.keys.get(key)>baseline)heard.add(key);
    }
  }
  const order=shared?ordered:recent?array(head.order):[];
  const keys=queueKeys(tracks,order,heard,{current,first:shuffle&&heard.has(first)?null:first,
    sequential:!!current&&!shuffle,skip:k=>history?.skipped.has(k)&&history.keys.get(k)>baseline});
  const ahead=[...keys].map(k=>tracks.get(k));
  const earlier=[...completeOrder(tracks,order,keys)].slice(ahead.length).map(k=>tracks.get(k));
  return {queue,items,tracks,ahead,earlier,current,heard,baseline,appends,rev:row?.rev,settings:record(db,'preferences')||{}};
}

// Each authenticated device grants queue work for its own session. The
// grant vanishes with the device on unlink, suspension or re-pairing.
function linkedQueue({state,accounts,youtube,privateDownloads,dl,held,allowed,network,searches,now=Date.now,
  automatic,linked,limits,prioritize,schedule,resolveWorker=input=>new Worker(path.join(__dirname,'engine.dist.cjs'),{
    workerData:{...input,musicHold:require('./catalog-health.cjs').serverMusicSearch.shared},resourceLimits:{maxOldGenerationSizeMb:192}
  })}){
  const db=state.db;
  db.exec(`CREATE TABLE IF NOT EXISTS queue_work(device TEXT PRIMARY KEY,automatic INTEGER,preload INTEGER);
    CREATE TABLE IF NOT EXISTS queue_fills(device TEXT PRIMARY KEY,rev INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS drop_queue_fill AFTER DELETE ON devices BEGIN DELETE FROM queue_fills WHERE device=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS drop_queue_work AFTER DELETE ON devices BEGIN DELETE FROM queue_work WHERE device=OLD.id; END;`);
  const policy=db.prepare('SELECT automatic,preload FROM queue_work WHERE device=?');
  const set=db.prepare('INSERT OR REPLACE INTO queue_work VALUES(?,?,?)');
  const owner=db.prepare("SELECT id FROM devices WHERE kind='android'");
  // Only a recently active, consenting client can admit a new revision.
  // A long queue can finish after the browser sleeps, even across a restart.
  // The device grant, account checks and phone veto still apply on every tick.
  const admit=db.prepare('INSERT OR REPLACE INTO queue_fills(device,rev) VALUES(?,?)');
  const forget=db.prepare('DELETE FROM queue_fills WHERE device=?');
  const finishFill=accounts&&db.prepare('DELETE FROM queue_fills WHERE device IN (SELECT device FROM account_sessions WHERE account=?)');
  const users=accounts&&db.prepare(`SELECT a.id,c.directory AS cacheId,max(s.seen) AS seen,
    max(d.kind='phone' AND s.seen>$cutoff) AS phoneActive,
    max(CASE WHEN s.seen>$cutoff THEN d.id END) AS activeDevice,max(f.rev) AS admittedRev
    FROM queue_work w JOIN devices d ON d.id=w.device JOIN sessions s ON s.id=d.id
    JOIN account_sessions l ON l.device=d.id JOIN accounts a ON a.id=l.account
    LEFT JOIN account_cache c ON c.account=a.id LEFT JOIN queue_fills f ON f.device=d.id
    WHERE d.kind IN ('phone','account','viewer') AND a.disabled=0 AND w.automatic=1 AND w.preload=1
      AND (s.seen>$cutoff OR f.rev IS NOT NULL)
      AND (d.kind='phone' OR NOT EXISTS (
        SELECT 1 FROM account_sessions p JOIN devices pd ON pd.id=p.device JOIN queue_work pw ON pw.device=pd.id
        WHERE p.account=a.id AND pd.kind='phone' AND (pw.automatic=0 OR pw.preload=0)))
    GROUP BY a.id ORDER BY phoneActive DESC,seen DESC,a.id`);
  const activeUsers=()=>users?.all({$cutoff:now()-3600000})??[];
  // This grant is independent of queue sync and does not authorize Discover.
  // At least one paired session must still own the private library.
  const mirrors=accounts&&db.prepare(`SELECT a.id,c.directory AS cacheId FROM accounts a
    JOIN meta m ON m.id='allow_saved.library.'||a.id AND m.value='on'
    LEFT JOIN account_cache c ON c.account=a.id
    WHERE a.disabled=0 AND EXISTS(SELECT 1 FROM account_sessions l JOIN devices d ON d.id=l.device
      WHERE l.account=a.id AND d.kind IN ('phone','account','viewer'))`);
  function permitted(id){
    const row=policy.get(id);
    return automatic()&&(!row||!!(row.automatic&&row.preload));
  }
  const scopes=new Map(),clients=new Map(),lastServed=new Map();
  // Transient scheduling only. Never trust a client to supply a track,
  // change the queue or grant access to a file through a preload request.
  const priorities=new Map();
  function focus(user,device,input){
    if(!Array.isArray(input)||!permitted(device))return;
    const id=user?.id||'';
    const keys=new Set(input.slice(0,PLAYBACK_WINDOW).filter(k=>typeof k==='string'&&k.trim()&&k.length<=512&&
      !/[\x00-\x1f]|^(?:imported:|file:|https?:|content:|[/\\]|[a-z]:[/\\])/i.test(k)));
    if(!keys.size)return;
    for(const [key,row] of priorities)if(row.until<=now())priorities.delete(key);
    priorities.set(id,{device,keys,until:now()+30_000});
    schedule();
  }
  const resolvers=new Map();
  let search=null,turn=0,lookupTurn=0,rotation=0;
  function stopSearch(){
    if(search)searches.handle(search.owner,{action:'stop',id:search.id});
    search=null;
  }
  function stop(scope){
    if(scope)priorities.delete(scope.id);else priorities.clear();
    if(!scope||search?.scope===scope)stopSearch();
    for(const [slot,worker] of resolvers)if(!scope||worker.scope===scope){
      resolvers.delete(slot);clearTimeout(worker.timer);void worker.task.terminate();
    }
    for(const [id,r] of scopes)if(!scope||scope===r){
      r.worker.setQueueOrder?.([]);
      for(const job of r.jobs.values())r.worker.handle({op:'cancel',id:job.id});
      scopes.delete(id);
    }
  }
  function reset(user){
    const id=user?.id||'',scope=scopes.get(id);
    priorities.delete(id);
    // Never call stop(undefined) here. That would cancel other libraries.
    if(scope)stop(scope);
    if(id)finishFill.run(id);
    clients.delete(id);
    schedule();
  }
  function control(user,device,input){
    if(typeof input?.automatic!=='boolean'||typeof input?.preload!=='boolean')
      throw Object.assign(Error('Invalid queue work controls'),{code:400});
    const previous=policy.get(device);
    if(previous?.automatic===Number(input.automatic)&&previous?.preload===Number(input.preload))return;
    set.run(device,Number(input.automatic),Number(input.preload));
    if(!input.automatic||!input.preload){
      forget.run(device);
      if(priorities.get(user?.id||'')?.device===device)priorities.delete(user?.id||'');
      const scope=scopes.get(user?.id||'');
      if(scope&&(!user||!activeUsers().some(u=>u.id===user.id)))stop(scope);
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
      r={id,jobs:new Map(),retry:new Map(),lookup:new Map(),resolved:new Map(),failed:new Map(),released:new Set(),
        library:fn=>user?accounts.library(user,fn):fn(state)};
      scopes.set(id,r);
    }
    r.worker=worker;
    r.mirror=!!user?.mirror;
    r.musicOnly=!!user?.musicOnly;
    r.discover=!user||!!user.phoneActive;
    r.activeDevice=user?.activeDevice;
    r.admittedRev=user?.admittedRev;
    r.held=user?url=>worker.hasLocal(url):held;
    return r;
  }
  function excluded(r,key){
    const urls=r.failed.get(key)?.filter(url=>r.retry.get(url)>now());
    if(urls?.length)return urls;
    r.failed.delete(key);return [];
  }
  function defer(r,key,url,until){
    const source=retrySource(url);
    r.retry.set(source,until);
    // A full cache can end the pass before dispatch. Keep the preflight
    // history bounded even while new queues arrive under storage pressure.
    if(r.retry.size>10000)r.retry.delete(r.retry.keys().next().value);
    if(!key)return;
    r.failed.set(key,[...new Set([...excluded(r,key),source])].slice(-8));
    if(r.failed.size>10000)r.failed.delete(r.failed.keys().next().value);
    if(r.resolved.has(key)&&retrySource(r.resolved.get(key))===source)r.resolved.delete(key);
    // A new failure changes what the resolver must exclude. Neither a
    // previous catalogue miss nor its late reply should delay this repair.
    r.lookup.delete(key);
    for(const worker of resolvers.values())if(worker.scope===r)worker.pending.delete(key);
  }
  function resolve(r,tracks,settings){
    if(!tracks.length||resolvers.size===2)return;
    // A lookup for an unrelated tail can take minutes. Share the existing
    // single-request repair worker with another library's waiting head.
    const slot=resolvers.has('main')?'repair':'main';
    const main=resolvers.get('main');
    if(main?.scope===r){
      // A newly selected song or source repair has priority. If a whole
      // catalog request deadline passes without progress, let the spare
      // worker try untouched rows rather than idle for the 3-minute batch.
      const urgent=tracks.filter(t=>r.window.has(t.key)||excluded(r,t.key).length);
      if(urgent.length||now()-main.progress<20000)tracks=urgent;
    }
    if(!tracks.length)return;
    const parallel=slot==='repair'?1:limits().parallel;
    // Do not let a batch of bad links repeatedly take every resolver slot.
    // A due head retry cannot wait behind hundreds of untouched metadata
    // rows. Reserve one slot, then sweep the remaining queue before retries.
    const batch=[tracks[0]];
    while(batch.length<parallel*3&&batch.length<tracks.length&&r.window.has(tracks[batch.length].key))batch.push(tracks[batch.length]);
    const rest=tracks.slice(batch.length);
    if(batch.length<parallel*3)batch.push(...rest.filter(t=>!r.lookup.has(t.key)).slice(0,parallel*3-batch.length));
    if(batch.length<parallel*3)batch.push(...rest.filter(t=>r.lookup.has(t.key)).slice(0,parallel*3-batch.length));
    const pending=new Set(batch.map(t=>t.key));
    function retry(key){
      const attempt=Math.min(2,(r.lookup.get(key)?.attempt??-1)+1);
      const at=now();
      r.lookup.set(key,{attempt,at,after:at+[60000,240000,900000][attempt]});
    }
    const resolveTracks=batch.map(track=>{
      // Older clients supplied only a singular credit. Full-song searches
      // and their cache keys use the artists array, so keep the credit.
      const artist=typeof track.artist==='string'&&track.artist.trim();
      if(artist&&!array(track.artists).length)track={...track,artists:[artist]};
      return {track,exclude:excluded(r,track.key)};
    });
    // As in interactive search, only the parent sees the authorized profile.
    // The resolver can request metadata after a refusal, never credentials.
    const profile=r.id||undefined;
    const publicCatalog=!!youtube?.publicEnabled(profile);
    const task=resolveWorker({gate:network.gate,seeds:[],feedback:[],fields:{settings},parallel,resolveTracks,
      publicCatalog,catalogWaitMs});
    r.lastLookup=++lookupTurn;
    const batchState={scope:r,task,pending,progress:now()};
    resolvers.set(slot,batchState);
    const finish=()=>{
      if(resolvers.get(slot)?.task!==task)return;
      resolvers.delete(slot);clearTimeout(timer);void task.terminate();
      // Successfully matched rows may already have left r.resolved after
      // reaching disk. Only unanswered requests need another attempt.
      for(const key of pending)retry(key);
      schedule();
    };
    const timer=setTimeout(finish,180000);timer.unref();
    batchState.timer=timer;
    task.on('message',m=>{
      if(resolvers.get(slot)?.task!==task)return;
      if(m.catalogId){
        const active=()=>resolvers.get(slot)?.task===task&&scopes.get(r.id)===r;
        const authorized=()=>active()&&automatic()&&!network.gate[0]&&
          (profile?activeUsers().some(user=>user.id===profile)||r.mirror&&mirrors.all().some(u=>u.id===profile):linked()&&permitted(owner.get()?.id||''))&&
          youtube.publicEnabled(profile);
        const reply=items=>{if(active())task.postMessage({catalogId:m.catalogId,items})};
        if(!publicCatalog||m.fallback!==true||!authorized()){reply([]);return}
        void youtube.search(m.query,m.limit,true,authorized,profile)
          .then(items=>reply(authorized()?items.filter(officialCandidate):[]),()=>reply([]));
        return;
      }
      if(m.done){finish();return}
      if(!pending.delete(m.key))return;
      batchState.progress=now();
      if(publicSource(m.url)&&allowed(m.url)&&!excluded(r,m.key).includes(retrySource(m.url))){
        r.lookup.delete(m.key);r.resolved.set(m.key,m.url);
      }else retry(m.key);
      schedule();
    });
    task.on('exit',()=>{clearTimeout(timer);finish()});
    task.on('error',finish);
  }
  function find(r,s,plan){
    const {queue,items,current,settings,rev}=plan;
    const enabled=r.discover&&items.length&&items.length<10000&&!queue.playlist&&settings.discover_while_listening!==false&&
      !occupied(r.id);
    if(search){
      if(search.scope!==r)return;
      if(!enabled||search.rev!==rev){stopSearch();return}
      const result=searches.handle(search.owner,{action:'status',id:search.id});
      if(!result.done&&!result.missing)return;
      searches.handle(search.owner,{action:'finish',id:search.id});
      search=null;
      const original=queue.result.items,seen=new Set(plan.tracks.keys());
      const history=listeningHistory(s.db,r),names=new Set();
      for(const t of plan.tracks.values()){
        const name=recording(t);
        if(name)names.add(name);
      }
      const fresh=[];
      for(const row of array(result.result?.items)){
        if(!clean(row?.track)||seen.has(row.track.key))continue;
        const name=recording(row.track);
        if(plan.heard.has(row.track.key)||history.keys.has(row.track.key)||history.hidden.has(row.track.key)||
            history.names.has(name)||names.has(name))continue;
        if(fresh.length>=100||original.length+fresh.length>=10000)break;
        if(name)names.add(name);
        seen.add(row.track.key);fresh.push(row);
      }
      // Preserve every existing row (including manual edits) and only append.
      // The revision check above and State.sync's conflict check reject stale work.
      if(fresh.length){
        const next=[...original,...fresh];
        const result=s.sync({library:s.library,since:Number(read(s.db,'revision')),events:[],changes:{queue:{...queue,
          result:{...queue.result,items:next,count:next.length}}}});
        const appends=[...plan.appends,[result.rev,original.length]];
        save(s.db,'queueFillRevision',JSON.stringify({rev:result.rev,baseline:plan.baseline,appends}));
        schedule();
      }
      const flow=result.queue_flow;
      if(Number.isSafeInteger(flow?.cursor)&&flow.cursor>=0&&Number.isSafeInteger(flow.dry)&&flow.dry>=0){
        save(s.db,'queue_flow',JSON.stringify({cursor:flow.cursor,dry:fresh.length?0:Math.max(1,flow.dry)}));
      }
      save(s.db,'nextSearch',now()+(fresh.length||!queueUnheard(s.db,plan,r)?60000:300000));
      return;
    }
    if(!enabled||!searches||now()<Number(read(s.db,'nextSearch')||0)||
        queueUnheard(s.db,plan,r)>=Math.max(REFILL_AT+1,Math.min(limits().songs,100)))return;
    const feedback=s.db.prepare("SELECT body FROM events WHERE body!='null' ORDER BY rev DESC LIMIT 2500")
      .all().reverse().map(x=>JSON.parse(x.body)).filter(e=>!e.track||clean(e.track));
    const owner=hash('server-owned-search:'+s.library);
    const active=current&&items.some(row=>row.track.key===current);
    const {id}=searches.handle(owner,{action:'start',body:active?{current_key:current}:{trigger:'open',refresh:true},
      seeds:array(queue.seeds).filter(clean).slice(0,500),avoid:[...plan.heard],feedback,
      fields:{last_result:{items,count:items.length},settings,queue_flow:JSON.parse(read(s.db,'queue_flow')||'null'),
        favourite_artists:record(s.db,'favourite_artists')||[],mood_manual:record(s.db,'mood_manual'),
        mood_log:record(s.db,'mood_log')||[]}});
    if(id)search={id,rev,scope:r,owner};
  }
  async function run(r,batches){
    const {parallel,songs}=limits();
    const candidates=new Map(),missing=[],played=new Set(),behind=[],musicJobs=new Map();
    // Complete the previous pass before choosing this one. An unavailable
    // first upload can then hand its slot to a different link immediately.
    let landed=false;
    const finished=new Map();
    for(const [url,{key}] of r.jobs){
      const row=await r.worker.handle({op:'local',url});
      if(row.running)continue;
      r.jobs.delete(url);
      if(r.held(url)){landed=true;finished.set(url,key)}
      else {
        defer(r,key,url,r.worker.cacheRetryAt?.(url)||now()+900000);
      }
    }
    if(!automatic()||network.gate[0]||scopes.get(r.id)!==r)return;
    let unresolved=false;
    function needLookup(track){
      unresolved=true;
      for(const worker of resolvers.values())if(worker.scope===r&&worker.pending.has(track.key))return;
      const prior=r.lookup.get(track.key);
      // A phone selection needn't wait for the 15-minute archive sweep.
      // Keep a one-minute lookup floor and every failed URL's own backoff.
      if(!prior||prior.after<=now()||track.key===r.focusedHead&&now()-prior.at>=60_000)missing.push(track);
    }
    const localOnly=new Set();
    let barrier;
    const settings=r.library(s=>{
      if(landed)require('./queue-watch.cjs').refresh(s.library);
      // A saved-library grant cannot renew a stale queue lease. Once that
      // revision changes, the only eligible rows are in My Music.
      if(r.id&&!r.musicOnly&&!r.activeDevice){
        const rev=s.db.prepare("SELECT rev FROM records WHERE id='queue'").get()?.rev;
        if(!rev||r.admittedRev!==rev){
          finishFill.run(r.id);
          if(!r.mirror)return null;
          r.musicOnly=true;
        }
      }
      const plan=r.musicOnly?{tracks:new Map(),ahead:[],earlier:[],settings:record(s.db,'preferences')||{}}:queuePlan(s.db,now(),r);
      const music=r.mirror?musicTracks(s.db,r):null;
      const hint=priorities.get(r.id);
      const focused=new Map();
      if(hint && hint.until>now() && policy.get(hint.device)?.preload && permitted(hint.device)){
        for(const key of hint.keys){
          const t=plan.tracks.get(key);
          if(t&&t.provider!=='imported'&&!t.radio_station&&t.kind!=='radio-programme')focused.set(key,t);
          if(focused.size>=songs)break;
        }
      }
      // The player may still be waiting for its first byte and have no
      // published playhead. Prioritize its rows without changing that state.
      const ahead=focused.size?[...focused.values(),...plan.ahead.filter(t=>!focused.has(t.key))]:plan.ahead;
      r.focusedHead=focused.keys().next().value;
      const current=r.focusedHead??plan.current;
      const moved=current&&r.current!==current;
      r.current=current;
      // The active playback window always precedes archive work. The queue
      // plan already deduplicates keys and follows the committed play order.
      const near=new Set(ahead.slice(0,PLAYBACK_WINDOW).map(track=>track.key));
      r.window=plan.current?near:new Set(focused.keys());
      const wantedKey=key=>plan.tracks.has(key)||music?.tracks.has(key);
      for(const key of r.resolved.keys())if(!wantedKey(key))r.resolved.delete(key);
      for(const [slot,worker] of resolvers)if(worker.scope===r){
        for(const key of worker.pending)if(!wantedKey(key))worker.pending.delete(key);
        // A skip can strand the single repair slot on the previous window.
        // Keep useful in-flight work and never interrupt another account.
        if(!worker.pending.size||moved&&slot==='repair'&&![...worker.pending].some(k=>r.window.has(k))){
          resolvers.delete(slot);clearTimeout(worker.timer);void worker.task.terminate();
        }
      }
      if(r.activeDevice&&plan.rev&&r.admittedRev!==plan.rev)admit.run(r.activeDevice,plan.rev);
      if(!r.musicOnly)find(r,s,plan);
      const saved=new Map(array(r.worker.savedSources?.()));
      const hints=new Map(array(JSON.parse(read(s.db,'cachedSources')||'[]')));
      let alternate;
      function choose(track){
        const key=track.key;
        const probe=r.worker.queueProbe;
        const check=probe?(near.has(key)?probe.fresh:probe.recent):r.held;
        // The phone is supplying these bytes to this library. Keep the
        // row in position without scheduling a competing source lookup.
        const incoming=r.worker.incomingSource?.(key);
        if(incoming){localOnly.add(incoming);return incoming}
        // Different watch hosts name the same recording. Match already held
        // files only, even if the file disappears before dispatch.
        const aliases=recordingUrls(track),local=aliases.find(check);
        if(local){localOnly.add(local);return local}
        const links=[...new Set([r.resolved.get(key),hints.get(key),saved.get(key),...directSources(track)])]
          .filter(u=>publicSource(u)&&allowed(u));
        // A failed catalogue lookup only delays the next lookup. A newly
        // synced direct link or a file already on disk can be used now.
        const ready=links.find(check);
        if(ready)localOnly.add(ready);
        if(!ready)for(const link of links){
          if(aliases.includes(link))continue;
          const alias=heldWatchAlias(link,check);
          if(alias){localOnly.add(alias);return alias}
        }
        if(!ready)alternate??=libraryAlternates(s.db,plan.tracks,hints,saved,r.held);
        const other=ready?null:alternate(track,check);
        if(other)localOnly.add(other);
        const choice=ready||other||links.find(u=>{
          // Another tab, phone, or pre-restart job can already have proved
          // the preferred link unavailable. Try the next link on this row
          // immediately, before reserving a slot for the row after it.
          const source=retrySource(u),retry=r.retry.get(source);
          const until=retry>now()?retry:r.worker.cacheRetryAt?.(u);
          if(!until)return true;
          if(!excluded(r,key).includes(source))defer(r,key,u,until);
          return false;
        });
        // Commit a direct fallback through the same held-file check as a
        // catalogue match. Inferred aliases and saved copies stay read-only.
        if(choice&&choice!==hints.get(key)&&(excluded(r,key).length||
            ready&&ready!==links[0]&&r.worker.cacheRetryAt?.(links[0]))&&directSources(track).includes(choice))
          r.resolved.set(key,choice);
        return choice;
      }
      // Earlier rows are eligible when the configured window covers the
      // queue. Do not expand a deliberately short rolling window, re-pin
      // played copies, or resurrect a released file after eviction.
      const complete=songs===10000||!!r.id&&songs>=plan.tracks.size;
      for(const track of plan.earlier){
        if(focused.has(track.key))continue;
        const url=choose(track);
        if(url)played.add(url);
        if(complete&&(!url||!localOnly.has(url)&&!r.released.has(url)&&!r.held(url)))behind.push([track,url]);
      }
      for(const track of ahead){
        if(candidates.size>=songs)break;
        const url=choose(track);
        if(url){if(!candidates.has(url))candidates.set(url,track.key)}
        else {
          needLookup(track);
          if(!barrier && recording(track) && !excluded(r,track.key).length && !(r.lookup.get(track.key)?.after>now()))
            barrier={key:track.key,index:candidates.size};
        }
      }
      if(!r.id){
        const upcoming=JSON.parse(read(s.db,'upcoming')||'[]');
        // Do not resurrect a removed or played song from an old URL-only hint.
        if(!plan.rev||Number(read(s.db,'upcomingRev'))===plan.rev)
          for(const url of upcoming)if(allowed(url)&&!played.has(url)&&!candidates.has(url)&&!heldWatchAlias(url,r.held))candidates.set(url,null);
      }
      // Scan a small rotating window and pin completed copies before queue
      // eviction. Never use another library's cache or change playback order.
      if(music?.rows.length&&!(r.fullUntil>now())&&!r.worker.savedFull?.()){
        const pairs=[];
        const pin=(key,url)=>{
          if(publicSource(url)&&r.held(url)&&saved.get(key)!==url)pairs.push([key,url]);
        };
        for(const [url,key] of finished)if(music.tracks.has(key))pin(key,url);
        const n=music.rows.length;
        for(let i=0;i<Math.min(32,n);i++){
          const t=music.rows[((r.cursor||0)+i)%n],key=t.key;
          if(saved.has(key)&&r.worker.savedFile(saved.get(key)))continue;
          const url=choose(t);
          if(!url){
            if(!plan.tracks.has(key)&&missing.length<parallel*3)needLookup(t);
          }else if(r.held(url)){
            if(publicSource(url))pairs.push([key,url]);
          }else if(!localOnly.has(url)&&!candidates.has(url))musicJobs.set(url,key);
        }
        r.cursor=((r.cursor||0)+32)%n;
        if(pairs.length){
          const result=r.worker.retainSaved([...new Map(pairs)],false);
          if(result.saved.length)require('./queue-watch.cjs').refresh(s.library);
          if(result.full){r.fullUntil=now()+60000;musicJobs.clear()}
        }
      }
      return plan.settings;
    });
    if(!settings){stop(r);return}
    const wanted=[...candidates.keys()].slice(0,songs);
    r.worker.setQueueOrder?.(wanted,r.current?PLAYBACK_WINDOW:PLAYBACK_WINDOW-1);
    if(!r.id)prioritize(wanted);
    const retain=[],release=[];
    for(const url of r.released)if(candidates.has(url))retain.push(url);
    for(const url of played)if(!candidates.has(url)&&!r.released.has(url)&&r.held(url))release.push(url);
    if(release.length||retain.length)r.worker.updateReleases(release,retain);
    for(const url of r.released)if(!played.has(url)||candidates.has(url))r.released.delete(url);
    for(const url of release)r.released.add(url);
    const ready=[];
    for(const [key,url] of r.resolved)if(r.held(url))ready.push([key,url]);
    if(ready.length)r.library(s=>queueSources(s,{cachedSources:ready},{conflicts:[]},r.held));
    for(const [key] of ready)r.resolved.delete(key);
    if(r.id&&!r.musicOnly&&!r.activeDevice&&!unresolved&&!r.jobs.size&&!behind.length&&wanted.every(r.held)){
      finishFill.run(r.id);
      if(!r.mirror){stop(r);return}
    }
    const health=r.id?await r.worker.handle({op:'health'}):r.worker.health?.();
    if(scopes.get(r.id)!==r)return;
    if(health?.cache_limit_bytes===0||
        health?.cache_limit_bytes>0&&health.cache_bytes-(health.cache_reclaimable_bytes||0)>=health.cache_limit_bytes)return;
    // All songs also covers earlier rows, after upcoming songs. Never evict
    // a played song just to reload another one. Reserve the per-job size cap.
    const free=health?.cache_limit_bytes?health.cache_limit_bytes-health.cache_bytes:Infinity;
    const extra=Math.floor(free/(96*1024**2))-r.jobs.size;
    if(extra>0&&behind.length){
      const count=wanted.length;
      for(const [track,url] of behind){
        if(wanted.length>=songs||wanted.length-count>=extra)break;
        if(!url){needLookup(track);continue}
        if(!candidates.has(url)&&!r.released.has(url)&&!r.held(url)){
          candidates.set(url,track.key);wanted.push(url);
        }
      }
    }
    // Queue head and explicit requests win over archiving. Allow at most
    // one new archive job per account per pass.
    for(const [url,key] of musicJobs)if(!candidates.has(url)&&!r.jobs.has(url)){
      candidates.set(url,key);wanted.push(url);break;
    }
    if(missing.length)batches.push({r,missing,settings});
    // A later direct link can resolve before the visible head. Give the
    // earlier lookup one bounded turn without blocking on a dead provider.
    // Bound the wait by the first playable candidate being delayed. A long
    // series of missing metadata rows must not keep resetting this deadline.
    const blocked=barrier&&wanted[barrier.index];
    if(!blocked)r.waiting=null;
    else if(r.waiting?.url!==blocked)r.waiting={url:blocked,until:now()+4000};
    const admitCount=blocked && now()<r.waiting.until ? barrier.index : wanted.length;
    let attempts=0,runningElsewhere=0;
    for(const url of wanted.slice(0,admitCount)){
      if(r.jobs.size+runningElsewhere>=parallel||attempts>=parallel*2||network.gate[0]||scopes.get(r.id)!==r)break;
      if(localOnly.has(url)||r.held(url)||r.jobs.has(url)||r.retry.get(retrySource(url))>now())continue;
      if(!automatic())break;
      try{
        const row=await r.worker.handle({op:'local',url});
        if(scopes.get(r.id)!==r)return;
        if(r.worker.incomingSource?.(candidates.get(url)))continue;
        if(row.running){runningElsewhere++;continue}
        if(row.file)continue;
        attempts++;
        const answer=await r.worker.handle({op:'start',url,cache:true,tool:'yt-dlp',background:true,format:'original'});
        if(scopes.get(r.id)!==r){
          if(answer.job?.id)await r.worker.handle({op:'cancel',id:answer.job.id});
          return;
        }
        if(answer.job?.id)r.jobs.set(url,{id:answer.job.id,key:candidates.get(url)});
      }catch(error){
        if([429,507].includes(error.code)||/too many downloads/i.test(error.message))break;
        // A different client already tried this source. No slot was used.
        if(error.retryAt)attempts--;
        // A single rejected provider URL must not block every later queue row.
        defer(r,candidates.get(url),url,error.retryAt||now()+60000);
        schedule();
      }
    }
    for(const map of [r.resolved,r.lookup])while(map.size>10000)map.delete(map.keys().next().value);
  }
  async function tick(){
    if(!automatic()){stop();lastServed.clear();return}
    const active=new Map();
    if(linked()&&permitted(owner.get()?.id||''))active.set('',null);
    // Consenting account pages can finish preparing their own queue even
    // without a phone. Only active phones authorize background discovery.
    // A sync-code browser can prepare its linked queue. Phone opt-out still
    // wins, and a guest cannot grant background work to any account.
    for(const user of activeUsers())active.set(user.id,user);
    for(const user of mirrors?.all()||[]){
      const queued=active.get(user.id);
      if(queued)queued.mirror=true;
      else active.set(user.id,{...user,mirror:true,musicOnly:true});
    }
    for(const [id,r] of scopes)if(!active.has(id))stop(r);
    for(const id of lastServed.keys())if(!active.has(id))lastServed.delete(id);
    if(network.gate[0]||!active.size)return;
    // Keep the same per-tick work bound while giving every eligible library
    // a turn, even if eight busier phones continually refresh their leases.
    // An unselected library keeps its in-flight jobs and resolver.
    const pending=[...active.keys()].filter(Boolean).sort((a,b)=>(lastServed.get(a)||0)-(lastServed.get(b)||0)).slice(0,8);
    if(active.has(''))pending.unshift('');
    pending.push(...pending.splice(0,rotation++%pending.length));
    const batches=[];
    let firstError;
    for(const id of pending){
      lastServed.set(id,++turn);
      // One unavailable account must not block all the other linked libraries.
      try{
        await run(scopeFor(active.get(id)),batches);
      }catch(err){if(err.code!==429)firstError??=err}
    }
    // A fast-failing library should never immediately retake a freed slot
    // while another library has not had a chance to resolve its first song.
    for(const {r,missing,settings} of batches.sort((a,b)=>(a.r.lastLookup||0)-(b.r.lastLookup||0))){
      if(network.gate[0]||!automatic()||resolvers.size===2)break;
      if(scopes.get(r.id)!==r)continue;
      try{resolve(r,missing,settings)}catch(err){firstError??=err}
    }
    if(firstError)throw firstError;
  }
  // A resolved replacement may already be running under a different URL
  // that has not reached the cachedSources table yet.
  function preparing(account,key){
    const scope=scopes.get(account);
    if(!scope)return false;
    for(const [url,job] of scope.jobs)
      if(job.key===key&&!scope.worker.importing?.(url)&&scope.worker.busyUrl?.(url))return true;
    return false;
  }
  function musicChanged(id){
    const r=scopes.get(id);
    if(r?.mirror)stop(r);
    schedule();
  }
  return {tick,control,client,focus,musicChanged,permitted,preparing,stop,reset,searching:()=>!!search,
    jobs:()=>[...scopes.values()].reduce((n,r)=>n+r.jobs.size,0)};
}
module.exports={linkedQueue,source,queuePlan,queueUnheard};
