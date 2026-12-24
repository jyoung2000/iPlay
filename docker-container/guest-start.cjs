'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {publicSource}=require('./saved-audio.cjs');
const {directSources}=require('./queue-sources.cjs');

const groups={queue:1000,quick:9,artists:9};
const empty=()=>({queue:[],quick:[],artists:[],sources:[]});
const text=(s,n=256)=>typeof s==='string'&&!/[\x00-\x1f\x7f]/.test(s)?s.trim().slice(0,n):'';
const providers=new Set(['ytmusic','youtube','deezer','soundcloud','spotify','apple','bandcamp','audius','hearthis','archive']);
function artwork(value){
  try{
    const u=new URL(value);
    if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
      /(^|\.)(dzcdn\.net|scdn\.co|ytimg\.com|sndcdn\.com|mzstatic\.com|bcbits\.com|googleusercontent\.com|ggpht\.com)$/.test(u.hostname)){
      return u.origin+u.pathname;
    }
  }catch{}
}
// Only public song labels are published. Queue reasons, listener activity,
// local paths, provider tokens, arbitrary artwork hosts and uploads stay private.
function project(t){
  const key=text(t?.key,512),title=text(t?.title);
  if(!key||key!==t.key||!title||key.startsWith('imported:')||!providers.has(t.provider)||t.kind==='radio-programme')return;
  const track={key,title,provider:t.provider,id:text(t.id)||key,platform_id:text(t.platform_id),
    artist:text(t.artist),album:text(t.album),artwork:artwork(t.artwork)};
  if(Array.isArray(t.artists))track.artists=t.artists.slice(0,16).map(a=>text(a)).filter(Boolean);
  if(Number.isFinite(t.duration)&&t.duration>0)track.duration=t.duration;
  if(typeof t.explicit==='boolean')track.explicit=t.explicit;
  const date=[t.release?.date,t.release?.year,t.release_year,t.year]
    .map(v=>Number.isInteger(v)?String(v):text(v)).find(d=>/^(?:1[0-9]{3}|20[0-9]{2})(-\d\d){0,2}$/.test(d));
  if(date){
    track.release={date,precision:date.length===4?'year':date.length===7?'month':'day',kind:'track',source:t.provider};
  }
  if(publicSource(t.url))track.url=t.url;
  return track;
}

// An offer is a read-only snapshot of finished files. Switching libraries,
// replacing a file at the same URL, or withdrawing the offer gives an old
// guest no access to the replacement. No paths are accepted from the browser.
function fileInfo(worker,url){
  // Snapshot probes must not rewrite the owner's cache index or change the
  // eviction order on every guest visit. Only a pooled file needs the
  // additional per-library authorization in the worker's localFile view.
  const file=worker.savedFile?.(url)||worker.exportFile?.(url)||worker.localFile(url);
  if(!file||!/^\.(mp3|opus|m4a|webm|ogg|flac|wav|aac)$/i.test(path.extname(file)))return;
  try{
    const s=fs.lstatSync(file);
    if(s.isFile()&&s.size>0)return {file,size:s.size,stamp:s.mtimeMs};
  }catch{}
}
function guestStart(db,workerFor){
  db.exec(`CREATE TABLE IF NOT EXISTS guest_starts(device TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS revoke_guest_start AFTER DELETE ON devices
      BEGIN DELETE FROM guest_starts WHERE device=OLD.id; END;`);
  const granted=db.prepare('SELECT 1 FROM guest_starts WHERE device=?');
  const grant=db.prepare("INSERT OR IGNORE INTO guest_starts SELECT id FROM devices WHERE kind='guest' AND id=?");
  const account=db.prepare(`SELECT id,directory AS cacheId FROM accounts LEFT JOIN account_cache
    ON account_cache.account=accounts.id WHERE id=? AND disabled=0`);
  const read=db.prepare("SELECT value FROM meta WHERE id='guest_start_v1'");
  let snapshot=JSON.parse(read.get()?.value||'null');
  let index=new Map(snapshot?.files);
  // The local operator may seed the first selection during an upgrade.
  // Check only at entry, never on every audio range request.
  const status=()=>{
    if(!snapshot){
      snapshot=JSON.parse(read.get()?.value||'null');
      if(snapshot)index=new Map(snapshot.files);
    }
    return {guestStart:!!snapshot,guestCount:index.size};
  };
  function save(next){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare("INSERT OR REPLACE INTO meta VALUES('guest_start_v1',?)").run(JSON.stringify(next));
      db.exec('DELETE FROM guest_starts; COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    snapshot=next;index=new Map(snapshot?.files);
    return status();
  }
  function publish(owner,input,worker,matches){
    const rows=empty(), files=new Map(), sources=new Map(), hints=new Map();
    if(Array.isArray(input.sources))for(const pair of input.sources.slice(0,1018)){
      if(Array.isArray(pair)&&publicSource(pair[1]))hints.set(pair[0],pair[1]);
    }
    for(const [name,limit] of Object.entries(groups)){
      if(!Array.isArray(input[name]))continue;
      const seen=new Set();
      for(const t of input[name].slice(0,limit)){
        const track=project(t);
        if(!track||seen.has(track.key))continue;
        const key=track.key;
        for(const url of [sources.get(key),hints.get(key),matches.get(key),...directSources(t)]){
          if(!publicSource(url))continue;
          if(!files.has(url)){
            const info=fileInfo(worker,url);
            if(!info)continue;
            files.set(url,{size:info.size,stamp:info.stamp});
          }
          sources.set(key,url);seen.add(key);rows[name].push(track);break;
        }
      }
    }
    if(!files.size)return null;
    rows.sources=[...sources];
    return save({owner,rows,files:[...files]});
  }
  function access(device,initial=false){
    if(initial && !snapshot)status();
    if(!snapshot||(!initial&&!granted.get(device)))return;
    const owner=snapshot.owner?account.get(snapshot.owner):null;
    if(snapshot.owner&&!owner)return;
    const offer=snapshot;
    let worker;
    const lookup=url=>{
      if(offer!==snapshot||!index.has(url))return;
      worker??=workerFor(owner);
      const row=index.get(url),info=fileInfo(worker,url);
      if(info&&row.size===info.size&&row.stamp===info.stamp)return info;
    };
    if(!initial)return lookup;
    const rows=empty(),ready=new Set();
    for(const [key,url] of offer.rows.sources){
      if(!lookup(url))continue;
      ready.add(key);rows.sources.push([key,url]);
    }
    if(!ready.size)return;
    for(const name of Object.keys(groups))rows[name]=offer.rows[name].filter(t=>ready.has(t.key));
    grant.run(device);
    return granted.get(device)?rows:undefined;
  }
  return {status,publish,disable:()=>save(null),start:device=>access(device,true)||empty(),
    lookup:device=>access(device)||(()=>undefined)};
}
module.exports={guestStart};
