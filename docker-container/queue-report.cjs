'use strict';
// Read-only local operator report. Output contains counts, coarse statuses and timings only.
// Match queue cache files, not permanent playlist files. The full queue response is bounded at 10,000.
const {queueSources,queueTracks,directSources,PLAYBACK_WINDOW}=require('./queue-sources.cjs');
const {recordingUrls}=require('./recording-id.js');
const watch=process.argv[2]?.match(/^--watch=([\w-]{11})$/)?.[1];
const {DatabaseSync}=require('node:sqlite'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const open=base=>new DatabaseSync(base+'/jplay.db',{readOnly:true,timeout:3000});
const db=open('/data');
const get=(s,id)=>s.prepare('SELECT value FROM meta WHERE id=?').get(id)?.value;
const index=(scope)=>{
 const mount=db.prepare('SELECT location FROM cache_paths WHERE scope=?').get(scope)?.location||'/data';
 if(mount!=='/data' && !/^\/(storage|data\/QueueStorage)(\/[^.\/][^\/]*)*$/.test(mount))return new Set();
 const folder=mount==='/data'?path.join('/data',scope,'Cache'):path.join(mount,'.jplay-'+get(db,'cache_namespace'),crypto.createHash('sha256').update(scope).digest('hex'));
 const held=new Set();
 let bytes=0,missing=0;
 if(fs.existsSync(folder+'/index.json')){
  const idx=JSON.parse(fs.readFileSync(folder+'/index.json','utf8'));
  for(const [url,item] of Object.entries(idx)){
   if(!/^[a-f0-9-]{36}\.[a-z0-9]{2,5}$/.test(item.name))continue;
   const f=fs.lstatSync(path.join(folder,item.name),{throwIfNoEntry:false});
   if(f&&f.isFile()&&f.size>0){held.add(url);bytes+=f.size}else missing++;
  }
 }
 held.mib=Math.round(bytes/1048576);held.missing=missing;
 return held;
};
function audit(){
const now=Date.now(),limit=JSON.parse(get(db,'server_limits_v4')||get(db,'server_limits_v3')||'{}');
const result={at:new Date().toISOString(),limitGB:Number(limit.limitGb)||null,depth:Number(limit.songs)||null,autoAllocate:JSON.parse(get(db,'discovery_storage_v2')||'{}').autoAllocate!==false,automatic:get(db,'background')!=='off',libraries:[]};
const users=db.prepare("SELECT a.account AS id,c.directory as cache,MAX(s.seen) as seen FROM account_sessions a JOIN devices d ON a.device=d.id JOIN sessions s ON d.id=s.id LEFT JOIN account_cache c ON c.account=a.account GROUP BY a.account ORDER BY seen DESC LIMIT 10").all();
const pool=index('DiscoveryPool');
for(const row of [{},...users]){
 if(row.id && (!/^[\w-]+$/.test(row.id)||row.cache&&!/^[\w-]+$/.test(row.cache)))continue;
 const base=row.id?'/data/Accounts/'+row.id:'/data';
 if(!fs.existsSync(base+'/jplay.db'))continue;
 const s=row.id?open(base):db;
 try{
 const queue=JSON.parse(s.prepare("SELECT body FROM records WHERE id='queue'").get()?.body||'null');
 const tracks=queueTracks(queue);
 const cached=index(row.id?(row.cache?'Guests/'+row.cache:'Accounts/'+row.id+'/Audio'):'');
 const phone=db.prepare("SELECT max(s.seen) as seen,max(w.automatic) as automatic,max(w.preload) as preload FROM devices d JOIN sessions s ON d.id=s.id LEFT JOIN queue_work w ON w.device=d.id LEFT JOIN account_sessions a ON d.id=a.device WHERE (d.kind='phone' AND a.account=?) OR (d.kind='android' AND ?=1)").get(row.id||'',row.id?0:1);
 const r={conflicts:[]};
 queueSources({db:s},{wantSources:true,wantAllSources:true},r,url=>cached.has(url));
 const keys=new Set((r.cachedSources||[]).map(x=>x[0]));
 const flags=[...tracks.keys()].map(k=>keys.has(k));
 const browser=db.prepare("SELECT max(s.seen) AS seen FROM devices d JOIN sessions s ON s.id=d.id JOIN queue_work w ON w.device=d.id JOIN account_sessions a ON a.device=d.id WHERE d.kind IN ('account','viewer') AND a.account=? AND w.preload=1 AND w.automatic=1").get(row.id||'');
 const head=JSON.parse(get(s,'listening_handoff_v1')||'null');
 const hints=new Map(JSON.parse(get(s,'cachedSources')||'[]'));
 const urls=t=>[...new Set([hints.get(t.key),...directSources(t)].filter(Boolean))];
 const first=tracks.values().next().value;
 const probe={firstReadyRow:flags.indexOf(true)+1,knownSources:0,firstSources:0,events:[]};
 // Count only verified cache files in actual playback order. The operator
 // does not need track names, account identifiers or streaming links.
 const {queuePlan,queueUnheard}=require('./linked-queue.cjs');
 const scopeHistory={};
 const plan=queuePlan(s,now,scopeHistory);
 probe.unheard=plan.queue.playlist?null:queueUnheard(s,plan,scopeHistory);
 const next=plan.ahead.filter(t=>t.key!==plan.current).slice(0,PLAYBACK_WINDOW-1).map(t=>keys.has(t.key));
 probe.window={current:plan.current?keys.has(plan.current):null,upcoming:next.length,
   ready:next.filter(Boolean).length,firstGap:next.indexOf(false)+1};
 // Optional operator check for one recording in a linked queue. No user
 // names, titles, paths, URLs or audio bytes are printed or sent anywhere.
 if(watch && phone.seen){
   const aliases=recordingUrls({provider:'ytmusic',platform_id:watch});
   const matches=[...tracks.values()].filter(t=>recordingUrls(t).some(url=>aliases.includes(url)));
   if(matches.length){
     const dir=row.id?(row.cache?'Guests/'+row.cache:'Accounts/'+row.id+'/Audio'):'';
     const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
     const saved=aliases.some(url=>{
       const entry=row.id?db.prepare('SELECT ext FROM saved_audio WHERE scope=? AND url=?').get(hash(dir),url)
         :db.prepare('SELECT ext FROM media WHERE id=?').get(hash(url));
       if(!entry||!/^\w{2,5}$/.test(entry.ext))return false;
       const file=path.join('/data',dir,row.id?'Saved':'Inbox',hash(url)+'.'+entry.ext);
       const stat=fs.lstatSync(file,{throwIfNoEntry:false});
       return !!stat?.isFile()&&stat.size>0;
     });
     probe.recording={matched:matches.length,cache:aliases.some(url=>cached.has(url)),saved,
       playable:matches.some(t=>keys.has(t.key))||saved};
   }
 }
 if(first){
   const label=(value,n)=>crypto.createHmac('sha256',get(db,'preload_log_key')).update(value).digest('hex').slice(0,n);
   const scope=row.id?'Account '+label(row.id,6):'Shared';
   const history=db.prepare('SELECT action,reason,count(*) n,max(at) last FROM preload_events WHERE scope=? AND track=? AND at>? GROUP BY action,reason ORDER BY last DESC LIMIT 8');
   probe.firstSources=urls(first).length;
   probe.firstSeed=!!queue.seeds?.some?.(t=>t?.key===first.key);
   probe.firstPicked=!!queue.result?.items?.some?.(r=>r?.pickedFirst&&r.track?.key===first.key);
   probe.firstIsHead=head?.key===first.key;
   for(const t of tracks.values())if(urls(t).length)probe.knownSources++;
   for(const url of urls(first))for(const e of history.all(scope,label(scope+'\n'+url,8),now-86400000)){
     probe.events.push({action:e.action,reason:e.reason,n:e.n,ageSec:Math.floor((now-e.last)/1000)});
   }
   if(row.id)probe.devices=db.prepare("SELECT d.kind,round((?-max(s.seen))/1000) AS ageSec,w.automatic,w.preload,count(*) n FROM account_sessions a JOIN devices d ON a.device=d.id JOIN sessions s ON s.id=d.id LEFT JOIN queue_work w ON w.device=d.id WHERE a.account=? GROUP BY d.kind,w.automatic,w.preload LIMIT 12").all(now,row.id);
 }
 result.libraries.push({scope:row.id?'private':'main',queue:tracks.size,webGrant:!!browser.seen&&now-browser.seen<3600000,limited:keys.size===10000,cachedFiles:cached.size,cacheMiB:cached.mib,missing:cached.missing,readyMatches:flags.filter(Boolean).length,readyPast51:flags.slice(51).filter(Boolean).length,first:flags[0]??null,probe,phoneSeenSec:phone.seen?Math.round((now-phone.seen)/1000):null,autoSync:phone.automatic,preload:phone.preload,positionAgeSec:head?.updatedAt?Math.round((now-head.updatedAt)/1000):null,playing:!!head?.playing&&now-head.updatedAt<25000});
 } finally{if(row.id)s.close()}
}
result.pool=pool.size;
result.android=db.prepare("SELECT count(*) requests,coalesce(sum(bytes),0) bytes FROM preload_events WHERE action IN ('android-range','android-file') AND at>?").get(now-900000);
result.events=db.prepare("SELECT action,reason,count(*) n,count(distinct track) tracks FROM preload_events WHERE at>? GROUP BY action,reason ORDER BY n DESC LIMIT 20").all(now-900000);
result.recentScopes=db.prepare("SELECT CASE WHEN scope LIKE 'Account %' THEN 'account' WHEN scope LIKE 'Guest %' THEN 'guest' ELSE 'shared' END AS type,COUNT(DISTINCT CASE WHEN action='cached' THEN track END) completed, SUM(action='failed') failures, SUM(action='evicted') evictions FROM preload_events WHERE at>? GROUP BY scope ORDER BY max(at) DESC LIMIT 8").all(now-86400000);
console.log('JPLAY_READINESS '+JSON.stringify(result));
}
try{audit()}finally{db.close()}
