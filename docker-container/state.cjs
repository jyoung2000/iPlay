'use strict';
const {DatabaseSync}=require('node:sqlite');
const {createHash,randomBytes}=require('node:crypto');
const path=require('node:path');
const hash=s=>createHash('sha256').update(s).digest('hex');
const token=()=>randomBytes(32).toString('base64url');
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
  syncQueueOrder(input,conflicts){
    const current=JSON.parse(this.db.prepare("SELECT value FROM meta WHERE id='queue_order_v1'").get()?.value||'{"version":0,"keys":[]}');
    if(input.version===current.version && Array.isArray(input.keys) && !conflicts.includes('queue')){
      const keys=input.keys;
      if(keys.length>10000 || keys.some(k=>typeof k!=='string'||!k||k.length>512) || new Set(keys).size!==keys.length)
        throw Error('Invalid queue order');
      if(JSON.stringify(current.keys)!==JSON.stringify(keys)){
        current.version++;
        current.keys=keys;
        this.db.prepare("INSERT OR REPLACE INTO meta VALUES('queue_order_v1',?)").run(JSON.stringify(current));
      }
    }
    return input.version===current.version ? {version:current.version} : current;
  }
  sync({since,changes,events,removed=[],library,preferencesVersion,radio,queueOrder}){
    if(library!==this.library || !Number.isSafeInteger(since)||since<0||!changes||typeof changes!=='object'||!Array.isArray(events))throw Error('Invalid sync');
    const db=this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      let rev=Number(db.prepare("SELECT value FROM meta WHERE id='revision'").get()?.value||0);
      if(since>rev)throw Error('Restored server. Reconnect to review your library.');
      const conflicts=[];
      const read=db.prepare('SELECT rev,body FROM records WHERE id=?');
      const save=db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)');
      for(const [key,value] of Object.entries(changes)){
        if(!allowed.test(key))throw Error('Unknown field');
        const old=read.get(key);
        let record=value;
        // Older apps send only the original preference set on every edit.
        // Retain newer choices even if the phone hasn't upgraded yet.
        if(key==='preferences' && old && preferencesVersion!==2){
          const previous=JSON.parse(old.body);
          record={...value};
          for(const field of ['queue_auto_clear','eq','mix','local_mix','play_through','audio']){
            if(previous && Object.hasOwn(previous,field))record[field]=previous[field];
          }
        }
        const body=JSON.stringify(record);
        if(old?.body===body)continue;
        // An unseen edit wins over a stale device. The client keeps the losing copy for review.
        if(old && old.rev>since){
          if(['list_tracks','saved_dates','saved_tags'].includes(key)){
            const merged={...value,...JSON.parse(old.body)};
            save.run(key,++rev,JSON.stringify(merged));
          }else conflicts.push(key);
          continue;
        }
        save.run(key,++rev,body);
      }
      const append=db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?)');
      for(const event of events){
        if(!event || typeof event.event_id!=='string'||!event.event_id||typeof event.key!=='string'||typeof event.kind!=='string'|| !Number.isFinite(event.ts))throw Error('Invalid listening event');
        rev+=Number(append.run(event.event_id,rev+1,JSON.stringify(event)).changes);
      }
      for(const id of removed){
        if(typeof id!=='string')throw Error('Invalid event id');
        rev+=Number(db.prepare("UPDATE events SET rev=?,body='null' WHERE id=? AND rev<=? AND body!='null'").run(rev+1,id,since).changes);
      }
      db.prepare("INSERT OR REPLACE INTO meta VALUES('revision',?)").run(String(rev));
      const records=Object.fromEntries(db.prepare('SELECT id,body FROM records WHERE rev>? ORDER BY rev').all(since).map(x=>[x.id,JSON.parse(x.body)]));
      const rows=db.prepare('SELECT id,body FROM events WHERE rev>? ORDER BY rev').all(since);
      const feedback=rows.filter(x=>x.body!=='null').map(x=>JSON.parse(x.body));
      const deleted=rows.filter(x=>x.body==='null').map(x=>x.id);
      const result={rev,records,feedback,deleted,conflicts};
      if(queueOrder && Number.isSafeInteger(queueOrder.version))result.queueOrder=this.syncQueueOrder(queueOrder,conflicts);
      if(radio&&typeof radio==='object'&&!Array.isArray(radio))result.radio=this.syncRadio(radio);
      db.exec('COMMIT');
      return result;
    }catch(err){db.exec('ROLLBACK');throw err}
  }
}
module.exports={State,hash};
