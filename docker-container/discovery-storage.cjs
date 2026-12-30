'use strict';
const {publicSource}=require('./saved-audio.cjs');

// The optional pool has its own downloader, cache index and directory. Only
// canonical public sources explicitly requested by a library can be served to it.
// No library can enumerate, cancel, or reorder another library's transfers.
function discoveryStorage(db,createPool,limit,fastSetup=false){
  db.exec(`CREATE TABLE IF NOT EXISTS discovery_limits(account TEXT PRIMARY KEY,gb REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS discovery_grants(scope TEXT,url TEXT,released INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(scope,url)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS discovery_url ON discovery_grants(url,released)`);
  const read=db.prepare("SELECT value FROM meta WHERE id=?");
  const write=db.prepare("INSERT OR REPLACE INTO meta VALUES('discovery_storage_v2',?)");
  const options={sharedDiscovery:false,guestGb:1,personalGb:null,autoAllocate:true,
    ...JSON.parse(read.get('discovery_storage_v2')?.value||read.get('discovery_storage')?.value||'{}')};
  if(fastSetup&&!read.get('private_queue_130')){
    // Follow the new queue default if the previous default was at its ceiling.
    // Preserve individual account overrides and the separate guest allowance.
    if(options.personalGb===50)options.personalGb=null;
    write.run(JSON.stringify(options));
    db.prepare("INSERT OR REPLACE INTO meta VALUES('private_queue_130','1')").run();
  }
  const quota=db.prepare('SELECT gb FROM discovery_limits WHERE account=?');
  const permission=db.prepare('SELECT released FROM discovery_grants WHERE scope=? AND url=?');
  const hasGrants=db.prepare('SELECT 1 FROM discovery_grants WHERE scope=? LIMIT 1');
  const entries=db.prepare('SELECT url,released FROM discovery_grants WHERE scope=?');
  const grant=db.prepare('INSERT OR REPLACE INTO discovery_grants VALUES(?,?,0)');
  // 0 = retained, 1 = played while still listed, 2 = subsequently absent.
  // Remember that transition across restarts so a routine queue refresh can't
  // re-pin every played song. An explicit start also restores the hold.
  const release=db.prepare('UPDATE discovery_grants SET released=1 WHERE scope=? AND url=? AND released=0');
  const absent=db.prepare('UPDATE discovery_grants SET released=2 WHERE scope=? AND url=? AND released=1');
  const released=db.prepare('SELECT url,released FROM discovery_grants WHERE scope=? AND released>0');
  const remove=db.prepare('DELETE FROM discovery_grants WHERE scope=? AND url=?');
  const held=db.prepare('SELECT 1 FROM discovery_grants WHERE url=? AND released=0 LIMIT 1');
  const inUse=db.prepare('SELECT 1 FROM discovery_grants WHERE url=? LIMIT 1');
  const forget=db.prepare('DELETE FROM discovery_grants WHERE url=?');
  let pool,applied;
  function current(){
    if(!pool)pool=createPool((action,{url})=>{
      if(url&&(action==='evicted'||action==='missing'))forget.run(url);
    });
    const gb=limit();
    if(applied!==gb){
      pool.handle({op:'cache-config',limitGb:gb,parallel:10,keepQueued:true});
      applied=gb;
    }
    return pool;
  }
  function valid(n){return Number.isFinite(n)&&n>=0.25&&n<=300&&Number.isInteger(n*4)}
  function configure(input){
    const next={...options};
    if(Object.hasOwn(input,'autoAllocate')){
      if(typeof input.autoAllocate!=='boolean')throw Error('Invalid queue allocation setting');
      next.autoAllocate=input.autoAllocate;
    }
    if(Object.hasOwn(input,'sharedDiscovery')){
      if(typeof input.sharedDiscovery!=='boolean')throw Error('Invalid sharing option');
      next.sharedDiscovery=input.sharedDiscovery;
    }
    for(const key of ['guestGb','personalGb']){
      if(!Object.hasOwn(input,key))continue;
      if(!valid(input[key])&&!(key==='personalGb'&&input[key]===null))throw Error('Invalid discovery storage limit');
      next[key]=input[key];
    }
    write.run(JSON.stringify(next));
    Object.assign(options,next);
  }
  function setQuota(id,gb){
    if(typeof id!=='string'||!db.prepare('SELECT 1 FROM accounts WHERE id=?').get(id))throw Error('Invalid user');
    if(gb===null)db.prepare('DELETE FROM discovery_limits WHERE account=?').run(id);
    else if(valid(gb))db.prepare('INSERT OR REPLACE INTO discovery_limits VALUES(?,?)').run(id,gb);
    else throw Error('Invalid discovery storage limit');
  }
  // Unlocking Admin in one tab must not change an automatically allocated
  // account's physical cache limit for its paired phone.
  const allowance=(id,admin)=>admin&&(!options.autoAllocate||!id)?limit():id?quota.get(id)?.gb??options.personalGb??limit():options.guestGb;
  function relinquish(scope,url,ifNeeded){
    if(!permission.get(scope,url))return;
    if(ifNeeded)release.run(scope,url);else remove.run(scope,url);
    if(!held.get(url))return current().handle({op:'evict',url,ifNeeded:ifNeeded||!!inUse.get(url)});
  }
  function clear(scope){
    for(const {url} of entries.all(scope))relinquish(scope,url,false);
  }
  function view(worker,scope,admin,limitGb){
    const shared=options.sharedDiscovery&&!admin;
    const mayRead=url=>publicSource(url)&&!!permission.get(scope,url);
    const localFile=url=>worker.localFile(url)||(mayRead(url)?current().localFile(url):null);
    // The private worker's probe cannot see grants. Check permission on every
    // lookup, even if the pool recently confirmed the same URL for a peer.
    const probe=mode=>url=>worker.queueProbe[mode](url)||
      (mayRead(url)&&current().queueProbe[mode](url));
    function setQueueOrder(urls,protect=0){
      worker.setQueueOrder?.(urls,protect);
      if(protect)updatePool([],urls.slice(0,protect));
    }
    function updatePool(drop,keep){
      if(!hasGrants.get(scope))return;
      const poolDrop=[],poolKeep=[];
      for(const url of drop){
        if(release.run(scope,url).changes&&!held.get(url))poolDrop.push(url);
      }
      for(const url of keep){
        if(!permission.get(scope,url)?.released)continue;
        grant.run(scope,url);
        poolKeep.push(url);
      }
      if(poolDrop.length||poolKeep.length)current().updateReleases(poolDrop,poolKeep);
    }
    function updateReleases(drop,keep){
      worker.updateReleases(drop,keep);
      updatePool(drop,keep);
    }
    async function handle(p){
      if(shared&&p.op==='health')return current().handle(p);
      if(p.op==='cache-config'){
        const reply=await worker.handle({...p,limitGb});
        if(Array.isArray(p.wanted)){
          const wanted=new Set(p.wanted);
          for(const row of released.all(scope)){
            if(row.released===1&&!wanted.has(row.url))absent.run(scope,row.url);
            if(row.released===2&&wanted.has(row.url)){
              grant.run(scope,row.url);
              current().hold?.(row.url);
            }
          }
        }
        if(shared){
          const health=current().health();
          return {...reply,bytes:health.cache_bytes,limitBytes:health.cache_limit_bytes};
        }
        return reply;
      }
      if(p.op==='evict'){
        const result=p.ifNeeded===true&&worker.inPlaybackWindow?.(p.url)?null:
          await relinquish(scope,p.url,p.ifNeeded===true);
        const own=await worker.handle(p);
        return result?.removed?result:own;
      }
      if(p.op==='cache-clear')clear(scope);
      if(p.op==='start'&&p.cache&&publicSource(p.url)){
        if(worker.importing?.(p.url))return {job:null,running:true};
        if(localFile(p.url)){
          worker.hold?.(p.url);
          if(mayRead(p.url)){grant.run(scope,p.url);current().hold?.(p.url)}
          return {job:null,cached:true};
        }
        if(shared&&p.background===true){
          const dl=current();
          if(!dl.localFile(p.url)){
            // Do not pass labels, file names or account data into the pool.
            const result=await dl.handle({op:'start',url:p.url,tool:'yt-dlp',format:'original',cache:true,background:true});
            grant.run(scope,p.url);
            return {job:result.job?{id:result.job.id,state:result.job.state}:null};
          }
          grant.run(scope,p.url);dl.hold?.(p.url);
          return {job:null,cached:true};
        }
      }
      const answer=await worker.handle(p);
      if(p.op==='local'&&!answer.file&&!answer.running&&mayRead(p.url))return current().handle(p);
      if(p.op==='local-batch')for(const [url,item] of Object.entries(answer.items)){
        if(!item.cached&&!item.kept&&mayRead(url)&&current().hasLocal(url))item.cached=true;
      }
      return answer;
    }
    return {...worker,localFile,handle,setQueueOrder,updateReleases,
      queueProbe:{fresh:probe('fresh'),recent:probe('recent')},
      busyUrl:url=>!!worker.busyUrl?.(url)||(mayRead(url)&&!!current().busyUrl?.(url)),
      cacheRetryAt:url=>shared&&publicSource(url)?current().cacheRetryAt?.(url):worker.cacheRetryAt?.(url),
      hasLocal:url=>worker.hasLocal(url)||(mayRead(url)&&current().hasLocal(url)),
      *knownUrls(){yield* worker.knownUrls();for(const {url} of entries.all(scope))if(current().hasLocal(url))yield url},
      retainSaved:(pairs,guest)=>worker.retainSaved(pairs,guest,localFile)};
  }
  return {view,clear,configure,allowance,setQuota,config:()=>({...options}),
    users:rows=>rows.map(row=>({...row,queueGb:quota.get(row.id)?.gb??null})),
    refresh:()=>{if(pool)current()},active:()=>pool};
}
module.exports={discoveryStorage};
