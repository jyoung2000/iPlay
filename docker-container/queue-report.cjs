'use strict';
// Read-only local operator report. Output contains counts, coarse statuses and timings only.
// Match queue cache files, not permanent playlist files. The hint response is bounded at 1,000.
const {queueSources,queueTracks}=require('./queue-sources.cjs');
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
const now=Date.now(),limit=JSON.parse(get(db,'server_limits_v3')||'{}');
const result={at:new Date().toISOString(),limitGB:Number(limit.limitGb)||null,depth:Number(limit.songs)||null,automatic:get(db,'background')!=='off',libraries:[]};
const users=db.prepare("SELECT a.account AS id,c.directory as cache,MAX(s.seen) as seen FROM account_sessions a JOIN devices d ON a.device=d.id JOIN sessions s ON d.id=s.id LEFT JOIN account_cache c ON c.account=a.account GROUP BY a.account ORDER BY seen DESC LIMIT 10").all();
const pool=index('DiscoveryPool');
for(const row of [{},...users]){
 if(row.id && (!/^[\w-]+$/.test(row.id)||row.cache&&!/^[\w-]+$/.test(row.cache)))continue;
 const base=row.id?'/data/Accounts/'+row.id:'/data';
 if(!fs.existsSync(base+'/jplay.db'))continue;
 const s=row.id?open(base):db;
 try{
 const tracks=queueTracks(JSON.parse(s.prepare("SELECT body FROM records WHERE id='queue'").get()?.body||'null'));
 const cached=index(row.id?(row.cache?'Guests/'+row.cache:'Accounts/'+row.id+'/Audio'):'');
 const phone=db.prepare("SELECT max(s.seen) as seen,max(w.automatic) as automatic,max(w.preload) as preload FROM devices d JOIN sessions s ON d.id=s.id LEFT JOIN queue_work w ON w.device=d.id LEFT JOIN account_sessions a ON d.id=a.device WHERE (d.kind='phone' AND a.account=?) OR (d.kind='android' AND ?=1)").get(row.id||'',row.id?0:1);
 const r={conflicts:[]};
 queueSources({db:s},{wantSources:true},r,url=>cached.has(url));
 const keys=new Set((r.cachedSources||[]).map(x=>x[0]));
 const flags=[...tracks.keys()].map(k=>keys.has(k));
 const browser=db.prepare("SELECT max(s.seen) AS seen FROM devices d JOIN sessions s ON s.id=d.id JOIN queue_work w ON w.device=d.id JOIN account_sessions a ON a.device=d.id WHERE d.kind IN ('account','viewer') AND a.account=? AND w.preload=1 AND w.automatic=1").get(row.id||'');
 const head=JSON.parse(get(s,'listening_handoff_v1')||'null');
 result.libraries.push({scope:row.id?'private':'main',queue:tracks.size,webGrant:!!browser.seen&&now-browser.seen<3600000,limited:keys.size===1000,cachedFiles:cached.size,cacheMiB:cached.mib,missing:cached.missing,readyMatches:flags.filter(Boolean).length,readyPast51:flags.slice(51).filter(Boolean).length,first:flags[0]??null,phoneSeenSec:phone.seen?Math.round((now-phone.seen)/1000):null,autoSync:phone.automatic,preload:phone.preload,positionAgeSec:head?.updatedAt?Math.round((now-head.updatedAt)/1000):null,playing:!!head?.playing&&now-head.updatedAt<25000});
 } finally{if(row.id)s.close()}
}
result.pool=pool.size;
result.android=db.prepare("SELECT count(*) requests,coalesce(sum(bytes),0) bytes FROM preload_events WHERE action IN ('android-range','android-file') AND at>?").get(now-900000);
result.events=db.prepare("SELECT action,reason,count(*) n,count(distinct track) tracks FROM preload_events WHERE at>? GROUP BY action,reason ORDER BY n DESC LIMIT 20").all(now-900000);
result.recentScopes=db.prepare("SELECT CASE WHEN scope LIKE 'Account %' THEN 'account' WHEN scope LIKE 'Guest %' THEN 'guest' ELSE 'shared' END AS type,COUNT(DISTINCT CASE WHEN action='cached' THEN track END) completed, SUM(action='failed') failures, SUM(action='evicted') evictions FROM preload_events WHERE at>? GROUP BY scope ORDER BY max(at) DESC LIMIT 8").all(now-86400000);
console.log('JPLAY_READINESS '+JSON.stringify(result));
}
try{audit()}finally{db.close()}
