'use strict';
// Cache metadata is kept out of the library revision stream. A finished download
// must never produce a queue edit or conflict with a listener rearranging songs.
function shareable(url) {
  return typeof url==='string' && url.length<=500 &&
    (/^https:\/\/(music\.|www\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url) ||
     /^https:\/\/(www\.)?soundcloud\.com\/[\w-]+\/[\w-]+$/.test(url));
}
function queueSources(state,request,reply,held,matched=[]) {
  if(reply.conflicts.length||(!request.wantSources&&!Array.isArray(request.cachedSources)))return reply;
  const db=state.db;
  const previous=db.prepare("SELECT value FROM meta WHERE id='cachedSources'").get()?.value||'[]';
  const cache=new Map(JSON.parse(previous));
  if(Array.isArray(request.cachedSources)){
    for(const entry of request.cachedSources.slice(0,500)){
      if(!Array.isArray(entry))continue;
      const [key,url]=entry;
      if(typeof key!=='string'||!key||key.length>200||!shareable(url)||cache.get(key)===url||!held(url))continue;
      cache.delete(key);
      cache.set(key,url);
    }
    while(cache.size>500)cache.delete(cache.keys().next().value);
    const next=JSON.stringify([...cache]);
    if(next!==previous)db.prepare("INSERT OR REPLACE INTO meta VALUES('cachedSources',?)").run(next);
  }
  // Hints can outlive evictions. Native always verifies the actual file by
  // opening it. Avoid hundreds of filesystem probes on each unchanged sync.
  if(request.wantSources){
    const {hash}=require('./state.cjs');
    // A match from this library's YouTube connection is strictly ephemeral.
    // Never overwrite a ready source chosen by the listener's own Docker tab.
    for(const [key,url] of matched){
      if(shareable(url)&&(!cache.has(key)||!held(cache.get(key))))cache.set(key,url);
    }
    while(cache.size>500)cache.delete(cache.keys().next().value);
    const version=hash(JSON.stringify([...cache]));
    if(request.wantSources!==version){
      reply.cachedSources=[...cache];
      reply.sourceVersion=version;
    }
  }
  return reply;
}
module.exports={queueSources};
