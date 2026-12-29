'use strict';
const {DatabaseSync}=require('node:sqlite');
const {createHash,randomBytes}=require('node:crypto');
const path=require('node:path');
const queueWatch=require('./queue-watch.cjs');
const {rememberQueue,ancestors,reconcileQueue}=require('./queue-reconcile.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
const importedList=id=>/^playlist:ytm-[a-f0-9]{64}$/.test(id)?'youtube':
  /^playlist:sp-[a-f0-9]{64}$/.test(id)?'spotify':undefined;
const importedEvent=origin=>origin==='import:youtube-music'?'youtube':origin==='import:spotify'?'spotify':undefined;
const allowed=/^(queue|mood_manual|mood_log|favourite_artists|saved_dates|saved_tags|list_tracks|preferences|playlist:.{1,180})$/;
const text=(v,n=500)=>typeof v==='string'?v.slice(0,n):'';
function stationUrl(value){
  if(typeof value!=='string'||value.length>2048)return '';
  try{
    const url=new URL(value);
    if(!/^https?:$/.test(url.protocol)||url.username||url.password||
       /^(localhost|127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[|.*\.local$)/i.test(url.hostname))return '';
    return value;
  }catch{return ''}
}
function station(s){
  const row={id:text(s.id),name:text(s.name),url:stationUrl(s.url),image:stationUrl(s.image),homepage:stationUrl(s.homepage),
    tags:Array.isArray(s.tags)?s.tags.slice(0,10).map(t=>text(t,100)):[],bitrate:Number.isFinite(s.bitrate)?s.bitrate:0};
  if(!row.name||!row.url)return;
  for(const k of ['country','countryCode','region','language','codec','call','frequency','iheartId'])row[k]=text(s[k]);
  for(const k of ['latitude','longitude'])row[k]=Number.isFinite(s[k])?s[k]:null;
  return row;
}
function place(p){
  if(!['area','region','country'].includes(p.kind)||!text(p.label)||!Number.isFinite(p.lat)||!Number.isFinite(p.lon)||
      Math.abs(p.lat)>90||Math.abs(p.lon)>180)return;
  return {id:text(p.id),label:text(p.label),query:text(p.query),kind:p.kind,lat:p.lat,lon:p.lon,
    radiusKm:Number.isFinite(p.radiusKm)?Math.max(0,Math.min(1000,p.radiusKm)):0,countryCode:text(p.countryCode),
    region:text(p.region),city:text(p.city),selected:p.selected!==false};
}
// Radio has its own version so older clients can edit the library without
// accidentally overwriting presets. An offline edit only touches its own IDs.
function radioRows(rows,add,remove,max,parse,initial){
  const map=new Map(rows.map(r=>[r.id,r]));
  if(!initial&&Array.isArray(remove))for(const id of remove.slice(0,max))map.delete(id);
  if(Array.isArray(add))for(const value of add.slice(0,max)){
    if(!text(value?.id)||value.id.length>500||(initial&&map.has(value.id)))continue;
    const row=parse(value);
    if(row&&(map.has(row.id)||map.size<max))map.set(row.id,row);
  }
  return [...map.values()];
}
class State {
  constructor(dir) {
    this.db=new DatabaseSync(path.join(dir,'jplay.db'));
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,kind TEXT,created INTEGER);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, label TEXT, seen INTEGER);
      CREATE TABLE IF NOT EXISTS codes(id TEXT PRIMARY KEY,expires INTEGER);
      CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,rev INTEGER,body TEXT);
      CREATE TABLE IF NOT EXISTS queue_ancestors(rev INTEGER PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,rev INTEGER,body TEXT);
      CREATE TABLE IF NOT EXISTS meta(id TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY,ext TEXT,size INTEGER,digest TEXT);`);
    this.db.prepare('INSERT OR IGNORE INTO meta VALUES(?,?)').run('library',token());
    this.library=this.db.prepare('SELECT value FROM meta WHERE id=?').get('library').value;
  }
  code(){
    const code=randomBytes(10).toString('hex');
    this.db.prepare('DELETE FROM codes WHERE expires<=?').run(Date.now());
    this.db.prepare('INSERT INTO codes VALUES(?,?)').run(hash(code),Date.now()+300000);
    return code;
  }
  pair(code,kind,label='',syncKey=''){
    if(kind==='android'){
      if(!/^[\w-]{43}$/.test(syncKey)||!this.db.prepare('DELETE FROM codes WHERE id=? AND expires>?').run(hash(String(code)),Date.now()).changes)return;
      this.db.exec("DELETE FROM devices WHERE kind IN ('android','web'); DELETE FROM codes");
      this.rotate(syncKey);
    } else if(kind==='web'){
      if(!code||this.db.prepare("SELECT value FROM meta WHERE id='sync'").get()?.value!==hash(String(code)))return;
    } else if(kind!=='guest')return;
    const secret=token();
    this.db.prepare('INSERT INTO devices VALUES(?,?,?)').run(hash(secret),kind,Date.now());
    this.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(secret),String(label).slice(0,100),Date.now());
    return {secret,library:this.library};
  }
  rotate(syncKey){
    if(!/^[\w-]{43}$/.test(syncKey))throw Error('Invalid key');
    this.db.prepare("INSERT OR REPLACE INTO meta VALUES('sync',?)").run(hash(syncKey));
    this.db.exec("DELETE FROM devices WHERE kind='web'");
  }
  device(secret){
    if(!secret)return;
    const id=hash(secret);
    const d=this.db.prepare('SELECT kind,seen FROM devices JOIN sessions USING(id) WHERE id=?').get(id);
    if(!d)return;
    if(d.kind!=='android'&&d.kind!=='phone'&&Date.now()-d.seen>(d.kind==='guest'?86400000:90*86400000)){this.revoke(secret);return}
    if(Date.now()-d.seen>10000)this.db.prepare('UPDATE sessions SET seen=? WHERE id=?').run(Date.now(),id);
    return d.kind;
  }
  sessions(){
    this.db.prepare("DELETE FROM devices WHERE (kind='guest' AND id IN (SELECT id FROM sessions WHERE seen<?)) OR (kind IN ('web','account','viewer') AND id IN (SELECT id FROM sessions WHERE seen<?))").run(Date.now()-86400000,Date.now()-90*86400000);
    this.db.exec('DELETE FROM sessions WHERE id NOT IN (SELECT id FROM devices)');
    return this.db.prepare("SELECT id,kind,created,label,seen FROM devices JOIN sessions USING(id) WHERE kind IN ('web','guest','android') ORDER BY kind='guest',seen DESC LIMIT 200").all();
  }
  revoke(secret){
    if(this.db.prepare('SELECT kind FROM devices WHERE id=?').get(hash(secret))?.kind==='android'){
      this.db.exec("DELETE FROM meta WHERE id='sync'; DELETE FROM devices WHERE kind='web'");
    }
    this.db.prepare('DELETE FROM devices WHERE id=?').run(hash(secret));
  }
  radio(){
    const raw=this.db.prepare("SELECT value FROM meta WHERE id='radio_v1'").get()?.value;
    return raw?JSON.parse(raw):{stations:[],places:[],filters:{}};
  }
  syncRadio(input){
    const initial=!input.version;
    const {stations,places,filters}=this.radio();
    const before=JSON.stringify({stations,places,filters});
    for(const key of ['tag','country','language']){
      if(typeof input.filters?.[key]==='string'&&(!initial||!Object.hasOwn(filters,key)))filters[key]=text(input.filters[key],100);
    }
    const next={
      stations:radioRows(stations,input.stations,input.removedStations,500,station,initial),
      places:radioRows(places,input.places,input.removedPlaces,24,place,initial),
      filters,
    };
    if(next.places.some(p=>p.selected)&&filters.country){
      if(!initial&&input.places?.some?.(p=>p?.selected))filters.country='';
      else for(const p of next.places)p.selected=false;
    }
    const body=JSON.stringify(next),version=hash(body);
    if(body!==before)this.db.prepare("INSERT OR REPLACE INTO meta VALUES('radio_v1',?)").run(body);
    return input.version===version&&before===body?{version}:{version,...next};
  }
  // The playhead is a short-lived cursor and only holds 500 keys. Keep an
  // explicit shuffle separately so an idle queue can be shared in full.
  syncQueueOrder(input,conflicts,changed,force=false){
    const current=JSON.parse(this.db.prepare("SELECT value FROM meta WHERE id='queue_order_v1'").get()?.value||'{"version":0,"keys":[]}');
    if(input.version===current.version && Array.isArray(input.keys) && !conflicts.includes('queue')){
      const keys=input.keys;
      if(keys.length>10000 || keys.some(k=>typeof k!=='string'||!k||k.length>512) || new Set(keys).size!==keys.length)
        throw Error('Invalid queue order');
      const shuffle=keys.length===0 && input.shuffle===true ? true : undefined;
      const repeat=['off','one','once','twice'].includes(input.repeat) ? input.repeat : current.repeat;
      if(JSON.stringify(current.keys)!==JSON.stringify(keys)||current.shuffle!==shuffle||current.repeat!==repeat){
        current.version++;
        current.keys=keys;
        if(shuffle)current.shuffle=true;else delete current.shuffle;
        if(repeat)current.repeat=repeat;
        this.db.prepare("INSERT OR REPLACE INTO meta VALUES('queue_order_v1',?)").run(JSON.stringify(current));
        this.db.prepare("INSERT OR REPLACE INTO meta VALUES('queueOrderVersion',?)").run(String(current.version));
        changed();
      }
    }
    return !force&&input.version===current.version ? {version:current.version} : current;
  }
  resetQueue(rev){
    // Persist the clear even if a new queue is built before an offline peer
    // returns. Retire both cursors in the same transaction as the queue. A
    // version bump prevents a sleeping owner from restoring a stale order.
    const read=this.db.prepare('SELECT value FROM meta WHERE id=?');
    const save=this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)');
    const order=JSON.parse(read.get('queue_order_v1')?.value||'{}');
    const head=JSON.parse(read.get('listening_handoff_v1')?.value||'{}');
    save.run('queueResetRev',String(rev));
    save.run('queue_order_v1',JSON.stringify({version:(order.version||0)+1,keys:[]}));
    save.run('queueOrderVersion',String((order.version||0)+1));
    save.run('listening_handoff_v1',JSON.stringify({owner:null,revision:(head.revision||0)+1}));
    this.db.exec("DELETE FROM meta WHERE id IN ('queueFillRevision','upcoming','upcomingRev','nextSearch')");
  }
  // The only unseen writes we can safely merge into a manual edit are
  // appended rows from this library's background discovery. Never restore a
  // deleted row, cross a queue replacement, or splice into a saved playlist.
  mergeQueueAppend(old,since,edit){
    if(!Array.isArray(edit?.result?.items)||!edit.result.items.length||edit.playlist)return;
    const fill=JSON.parse(this.db.prepare("SELECT value FROM meta WHERE id='queueFillRevision'").get()?.value||'null');
    if(fill?.rev!==old.rev||fill.baseline>since)return;
    const first=fill.appends?.find(([revision])=>revision>since);
    if(!first)return;
    const rows=JSON.parse(old.body).result.items;
    const items=[...edit.result.items],seen=new Set(items.map(row=>row?.track?.key));
    if(!rows.slice(0,first[1]).some(row=>seen.has(row?.track?.key)))return;
    for(const row of rows.slice(first[1])){
      if(items.length>=10000)break;
      if(!seen.has(row.track.key)){
        items.push(row);
        seen.add(row.track.key);
      }
    }
    return {...edit,result:{...edit.result,items,count:items.length}};
  }
  sync({since,changes,events,removed=[],library,preferencesVersion,radio,queueOrder,queueCleared,queueBaseRev}){
    if(library!==this.library || !Number.isSafeInteger(since)||since<0||!changes||typeof changes!=='object'||!Array.isArray(events))throw Error('Invalid sync');
    if(queueCleared!==undefined&&typeof queueCleared!=='boolean')throw Error('Invalid queue clear');
    const independent=queueBaseRev!==undefined;
    if(independent&&(!Number.isSafeInteger(queueBaseRev)||queueBaseRev<0))throw Error('Invalid queue revision');
    const db=this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      let rev=Number(db.prepare("SELECT value FROM meta WHERE id='revision'").get()?.value||0);
      const initialRev=rev;
      if(since>rev)throw Error('Restored server. Reconnect to review your library.');
      let resetRev=Number(db.prepare("SELECT value FROM meta WHERE id='queueResetRev'").get()?.value||0);
      if(queueCleared&&!Object.hasOwn(changes,'queue'))changes={...changes,queue:null};
      let queueChanged=false;
      const conflicts=[];
      const read=db.prepare('SELECT rev,body FROM records WHERE id=?');
      const save=db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)');
      // The queue can advance while a playlist or setting conflict holds the
      // library cursor back. A .145 upgrade has only a library cursor, which
      // proves knowledge of the current row only if it covers that revision.
      const prior=independent ? db.prepare("SELECT rev FROM records WHERE id='queue'").get()?.rev??0 : 0;
      const base=independent ? queueBaseRev||(since>=prior?prior:0) : since;
      const stale=independent&&base!==prior;
      let rejectOrder=false,queueClearRejected=false;
      if(stale&&(Object.hasOwn(changes,'queue')||Array.isArray(queueOrder?.keys))){
        const history=base>=resetRev&&ancestors(db,base);
        rejectOrder=!history;
        if(Object.hasOwn(changes,'queue')){
          changes={...changes};
          // Only an explicit clear can supersede unseen edits in this session.
          // A replay from before a reset never clears its replacement.
          if(!(queueCleared&&history)){
            const merged=!queueCleared&&history&&reconcileQueue(history,JSON.parse(read.get('queue').body),changes.queue);
            if(merged)changes.queue=merged;
            else {
              delete changes.queue;
              rejectOrder=true;
              queueClearRejected=!!queueCleared;
            }
          }
        }
      }
      const newPauses={};
      for(const [key,value] of Object.entries(changes)){
        if(!allowed.test(key))throw Error('Unknown field');
        const old=read.get(key);
        let record=value;
        // Older apps send only the original preference set on every edit.
        // Retain newer choices even if the phone hasn't upgraded yet.
        if(key==='preferences' && value!=null){
          // Only approved settings cross devices. Keep speaker state and account secrets out.
          const shared=['adventurous','newness','popularity','mood_queue','prefer_explicit','mood_lead','rank_v2',
            'include_unofficial','discover_while_listening','queue_auto_clear','audio','local_mix','active_algorithm',
            'algorithms','similar_percent','queue_size','mood_plan','genre_run_limit','eq','mix','dj_intensity','play_through'];
          const limits=['windows_preload','sample_mode','preload_target','preload_count','daily_mb','request_mb','cache_gb','dl_parallel'];
          record=Object.fromEntries([...shared,...limits].filter(k=>Object.hasOwn(value,k)).map(k=>[k,value[k]]));
          const targets=value.listening_targets ?? (old && JSON.parse(old.body)?.listening_targets);
          // A client from before per-platform removal must not restart a paused import.
          const pauses=value.import_pauses ?? (old && JSON.parse(old.body)?.import_pauses);
          if(pauses && typeof pauses==='object'){
            record.import_pauses={};
            for(const source of ['youtube','spotify'])if(['history','all'].includes(pauses[source]))
              record.import_pauses[source]=pauses[source];
          }
          if(targets && typeof targets==='object'){
            record.listening_targets={};
            for(const source of ['youtube','spotify'])if(Array.isArray(targets[source]))
              record.listening_targets[source]=[...new Set(targets[source].filter(id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(id)))].slice(0,51);
          }
          if(old&&preferencesVersion!==3){
            const previous=JSON.parse(old.body);
            for(const field of limits)if(previous&&Object.hasOwn(previous,field))record[field]=previous[field];
          }
        }
        if(key==='preferences' && old && preferencesVersion!==2 && preferencesVersion!==3){
          const previous=JSON.parse(old.body);
          record={...record};
          for(const field of ['queue_auto_clear','eq','mix','dj_intensity','local_mix','play_through','audio']){
            if(previous && Object.hasOwn(previous,field))record[field]=previous[field];
          }
        }
        const body=JSON.stringify(record);
        // Explicit clears supersede unseen background appends. A returning
        // peer accepts the post-clear snapshot instead of merging old rows
        // or blocking all the other library fields on a queue conflict.
        const clear=key==='queue'&&queueCleared===true;
        const cursor=key==='queue'?base:since;
        if(key==='queue'&&queueCleared===false&&cursor<resetRev)continue;
        if(old?.body===body&&(!clear||cursor<resetRev))continue;
        // An unseen edit wins over a stale device. The client keeps the losing copy for review.
        if(old && old.rev>cursor&&!clear&&!(key==='queue'&&independent)){
          const edited=key==='queue'&&this.mergeQueueAppend(old,since,value);
          if(edited){
            rememberQueue(db,old,edited,false);
            save.run(key,++rev,JSON.stringify(edited));
            queueChanged=true;
          }else if(['list_tracks','saved_dates','saved_tags'].includes(key)){
            const merged={...value,...JSON.parse(old.body)};
            save.run(key,++rev,JSON.stringify(merged));
          }else conflicts.push(key);
          continue;
        }
        if(key==='queue')rememberQueue(db,old,value,clear);
        if(key==='preferences' && record?.import_pauses){
          const previous=old && JSON.parse(old.body)?.import_pauses;
          for(const [source,scope] of Object.entries(record.import_pauses)){
            if(!previous?.[source] || (scope==='all' && previous[source]!=='all'))newPauses[source]=scope;
          }
        }
        save.run(key,++rev,body);
        if(key==='queue')queueChanged=true;
        if(clear||(key==='queue'&&value===null)){
          resetRev=rev;
          this.resetQueue(rev);
        }
      }
      const append=db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?)');
      const checkLists=Object.values(newPauses).includes('all') || Object.keys(changes).some(id=>importedList(id) && changes[id]!=null);
      const paused=(events.length || checkLists) ? JSON.parse(read.get('preferences')?.body||'null')?.import_pauses : undefined;
      // The last read on the removing device may predate a background delivery.
      // Close that gap in the same transaction as the newly accepted preference.
      if(Object.keys(newPauses).length){
        for(const row of db.prepare("SELECT id,body FROM events WHERE rev>? AND body!='null'").all(since)){
          if(newPauses[importedEvent(JSON.parse(row.body).origin)])
            db.prepare("UPDATE events SET rev=?,body='null' WHERE id=?").run(++rev,row.id);
        }
      }
      if(checkLists && (paused?.youtube==='all'||paused?.spotify==='all')){
        const orphaned=new Set(), retained=new Set();
        for(const row of db.prepare("SELECT id,body FROM records WHERE id LIKE 'playlist:%' AND body!='null'").all()){
          const drop=paused[importedList(row.id)]==='all';
          if(drop)save.run(row.id,++rev,'null');
          const entries=JSON.parse(row.body)?.entries;
          if(Array.isArray(entries))for(const entry of entries)(drop?orphaned:retained).add(entry?.key);
        }
        if(orphaned.size){
          const tracks=JSON.parse(read.get('list_tracks')?.body||'null');
          if(tracks){
            for(const key of orphaned)if(!retained.has(key))delete tracks[key];
            save.run('list_tracks',++rev,JSON.stringify(tracks));
          }
        }
      }
      const rejected=[];
      for(const event of events){
        if(!event || typeof event.event_id!=='string'||!event.event_id||typeof event.key!=='string'||typeof event.kind!=='string'|| !Number.isFinite(event.ts))throw Error('Invalid listening event');
        if(paused?.[importedEvent(event.origin)]){
          rejected.push(event.event_id);
          continue;
        }
        rev+=Number(append.run(event.event_id,rev+1,JSON.stringify(event)).changes);
      }
      for(const id of removed){
        if(typeof id!=='string')throw Error('Invalid event id');
        rev+=Number(db.prepare("UPDATE events SET rev=?,body='null' WHERE id=? AND rev<=? AND body!='null'").run(rev+1,id,since).changes);
      }
      db.prepare("INSERT OR REPLACE INTO meta VALUES('revision',?)").run(String(rev));
      const records=Object.fromEntries(db.prepare("SELECT id,body FROM records WHERE rev>? AND (?=0 OR id!='queue') ORDER BY rev")
        .all(since,Number(independent)).map(x=>[x.id,JSON.parse(x.body)]));
      const rows=db.prepare('SELECT id,body FROM events WHERE rev>? ORDER BY rev').all(since);
      const feedback=rows.filter(x=>x.body!=='null').map(x=>JSON.parse(x.body));
      const deleted=[...new Set([...rows.filter(x=>x.body==='null').map(x=>x.id),...rejected])];
      const result={rev,records,feedback,deleted,conflicts};
      if(independent){
        const row=queueChanged||prior!==queueBaseRev ? read.get('queue') : undefined;
        result.queueRev=row?.rev??prior;
        if(result.queueRev!==queueBaseRev)records.queue=JSON.parse(row?.body||'null');
        if(queueClearRejected)result.queueClearRejected=true;
      }
      if(resetRev)result.queueResetRev=resetRev;
      if(base<resetRev)result.queueCleared=true;
      if(queueOrder && Number.isSafeInteger(queueOrder.version)){
        let order=base<resetRev||rejectOrder?{version:-1}:queueOrder;
        if(stale&&Array.isArray(order.keys)){
          const queue=records.queue;
          const present=new Set([...(queue?.seeds||[]).map(t=>t?.key),...(queue?.result?.items||[]).map(r=>r?.track?.key)]);
          order={...order,keys:order.keys.filter(k=>present.has(k))};
          // A shuffle from a different queue must not erase a newer order.
          if(order.keys.length===0&&queueOrder.keys.length)order={version:-1};
        }
        result.queueOrder=this.syncQueueOrder(order,conflicts,()=>{queueChanged=true},stale);
      }
      if(radio&&typeof radio==='object'&&!Array.isArray(radio))result.radio=this.syncRadio(radio);
      db.exec('COMMIT');
      if(queueChanged)queueWatch.changed(this.library);
      else if(rev!==initialRev)queueWatch.refresh(this.library);
      return result;
    }catch(err){db.exec('ROLLBACK');throw err}
  }
}
module.exports={State,hash};
