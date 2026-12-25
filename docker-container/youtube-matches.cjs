'use strict';
const source=/^https:\/\/(?:music\.|www\.)?youtube\.com\/watch\?v=([\w-]{11})$/;
const norm=s=>typeof s==='string'?s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,''):'';
function identity(artist,title){
  const a=norm(artist),t=norm(title);
  return a&&t?a+'\n'+t:'';
}
function video(row){
  const duration=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(row?.contentDetails?.duration);
  const artist=row?.snippet?.channelTitle?.replace(/ - Topic$/i,'');
  const title=row?.snippet?.title?.replace(/ \((?:official )?(?:audio|video|music video)\)$/i,'');
  if(!duration||!artist||!title)return;
  const parts=title.split(/ [–—-] /);
  const key=parts.length===2&&norm(parts[0])===norm(artist)?identity(artist,parts[1]):identity(artist,title);
  const seconds=(+duration[1]||0)*3600+(+duration[2]||0)*60+(+duration[3]||0);
  return key&&seconds?{key,seconds}:null;
}

// An optional metadata lookup never blocks sync. Limit requests per library,
// coalesce simultaneous syncs and discard stale results after sign-out.
function createMatching(load,now=Date.now){
  const libraries=new Map();
  let active=0;
  function find(id,state,worker,allowLookup=true){
    let memo=libraries.get(id);
    if(!memo){
      if(!allowLookup)return [];
      if(libraries.size>=12)libraries.delete(libraries.keys().next().value);
      memo={videos:new Map(),next:0};libraries.set(id,memo);
    }
    const rows=state.db.prepare("SELECT body FROM records WHERE id='queue'").get();
    const items=rows&&JSON.parse(rows.body)?.result?.items;
    if(!Array.isArray(items)||!items.length)return [];
    const urls=new Map();
    for(const url of worker.knownUrls()){
      const videoId=source.exec(url)?.[1];
      if(videoId&&!urls.has(videoId))urls.set(videoId,url);
    }
    const byName=new Map(),batch=[];
    for(const [key,entry] of memo.videos)if(!urls.has(key)||entry.until<=now())memo.videos.delete(key);
    for(const [key,url] of urls){
      const entry=memo.videos.get(key);
      if(!entry){
        if(allowLookup&&batch.length<50&&memo.next<=now()&&active<2&&worker.hasLocal(url))batch.push(key);
        continue;
      }
      if(!entry.info)continue;
      const index=entry.info.key;
      if(!byName.has(index))byName.set(index,[]);
      byName.get(index).push({url,seconds:entry.info.seconds});
    }
    if(batch.length){
      memo.next=Infinity;active++;
      Promise.resolve().then(()=>load(id,batch)).then(list=>{
        const results=new Map(list.map(v=>[v.id,video(v)]));
        for(const k of batch)memo.videos.set(k,{info:results.get(k),until:now()+6*3600000});
        memo.next=now()+3000;
      }).catch(()=>{memo.next=now()+300000}).finally(()=>{active--});
    }
    const hints=[];
    for(const item of items.slice(0,500)){
      const t=item?.track;
      if(typeof t?.key!=='string'||!t.key||t.key.length>200||!Number.isFinite(t.duration)||t.duration<1||
        t.provider==='ytmusic'||t.links?.ytmusic?.id||t.version||t.versions?.length)continue;
      const choices=byName.get(identity(t.artists?.[0]||t.artist,t.title));
      const fits=choices?.filter(c=>Math.abs(c.seconds-t.duration)<=3);
      if(fits?.length===1&&worker.hasLocal(fits[0].url))hints.push([t.key,fits[0].url]);
    }
    return hints;
  }
  return {find,clear:id=>id?libraries.delete(id):libraries.clear()};
}
module.exports={createMatching};
