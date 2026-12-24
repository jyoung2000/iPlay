'use strict';
// Cache metadata is kept out of the library revision stream. A finished download
// must never produce a queue edit or conflict with a listener rearranging songs.
function shareable(url) {
  return typeof url==='string' && url.length<=500 &&
    (/^https:\/\/(music\.|www\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url) ||
     /^https:\/\/(www\.)?soundcloud\.com\/[\w-]+\/[\w-]+$/.test(url));
}
const MAX_HINTS=1000;
const MAX_STORED=10000;
const validKey=key=>typeof key==='string'&&key.length>0&&key.length<=512;
function parse(text,fallback){
  try{return JSON.parse(text)}catch{return fallback}
}
function queueSources(state,request,reply,held,matched=[]) {
  if(!request.wantSources&&!Array.isArray(request.cachedSources))return reply;
  const db=state.db;
  const previous=db.prepare("SELECT value FROM meta WHERE id='cachedSources'").get()?.value||'[]';
  const rows=parse(previous,[]);
  const cache=new Map(Array.isArray(rows)?rows.filter(row=>Array.isArray(row)&&validKey(row[0])&&shareable(row[1])):[]);
  // Check each unique URL once in the caller's own library. A missing mount
  // or a file evicted between probes must never break a settings/queue sync.
  const checks=new Map();
  function available(url){
    if(!shareable(url))return false;
    if(!checks.has(url)){
      try{checks.set(url,!!held(url))}catch{checks.set(url,false)}
    }
    return checks.get(url);
  }
  if(!reply.conflicts.length&&Array.isArray(request.cachedSources)){
    for(const entry of request.cachedSources.slice(0,MAX_HINTS)){
      if(!Array.isArray(entry))continue;
      const [key,url]=entry;
      if(!validKey(key)||cache.get(key)===url||!available(url))continue;
      cache.delete(key);
      cache.set(key,url);
    }
    while(cache.size>MAX_STORED)cache.delete(cache.keys().next().value);
    const next=JSON.stringify([...cache]);
    if(next!==previous)db.prepare("INSERT OR REPLACE INTO meta VALUES('cachedSources',?)").run(next);
  }
  if(request.wantSources){
    const {hash}=require('./state.cjs');
    // Keep the phone's bounded response focused on the active part of even a
    // very long queue. Saved-file and YouTube matches stay ephemeral.
    const queue=parse(db.prepare("SELECT body FROM records WHERE id='queue'").get()?.body||'null',null);
    const items=queue?.result?.items;
    const head=parse(db.prepare("SELECT value FROM meta WHERE id='listening_handoff_v1'").get()?.value||'null',null);
    const tracks=new Map(),ready=new Map(),matches=new Map();
    for(const [key,url] of matched)if(validKey(key)&&!matches.has(key))matches.set(key,url);
    if(Array.isArray(items))for(const row of items.slice(0,MAX_STORED)){
      if(validKey(row?.track?.key))tracks.set(row.track.key,row.track);
    }
    const heard=new Set(Array.isArray(head?.heard)?head.heard:[]);
    const order=Array.isArray(head?.order)?head.order:[];
    const keys=new Set([head?.key,...order.filter(k=>!heard.has(k)),...[...tracks.keys()].filter(k=>!heard.has(k)),
      ...tracks.keys(),...cache.keys(),...matches.keys()]);
    for(const key of keys){
      if(ready.size===MAX_HINTS)break;
      const t=tracks.get(key);
      if(!validKey(key)||t?.provider==='imported'||key.startsWith('imported:'))continue;
      const id=t?.links?.ytmusic?.id||(t?.provider==='ytmusic'?t.platform_id:null);
      const direct=typeof id==='string'&&/^[\w-]{11}$/.test(id)?'https://music.youtube.com/watch?v='+id:null;
      const candidate=[cache.get(key),direct,t?.links?.soundcloud?.url,t?.url,matches.get(key)].find(available);
      if(candidate)ready.set(key,candidate);
    }
    const version=hash(JSON.stringify([...ready]));
    if(request.wantSources!==version){
      reply.cachedSources=[...ready];
      reply.sourceVersion=version;
    }
  }
  return reply;
}
module.exports={queueSources};
