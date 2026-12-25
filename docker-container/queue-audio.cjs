'use strict';
const {hash}=require('./state.cjs');
const {publicSource}=require('./saved-audio.cjs');
const {queueSources,directSources,heldWatchAlias}=require('./queue-sources.cjs');
const {retrySource}=require('./preload-log.cjs');
const {inspect}=require('./cache-compression.cjs');
const formats={mp3:'mp3',m4a:'mov',aac:'aac',ogg:'ogg',opus:'ogg',flac:'flac',webm:'webm',wav:'wav'};
const fail=code=>{throw Object.assign(Error('Queue audio unavailable'),{code})};
const text=value=>typeof value==='string'&&!!value.trim();
const valid=(key,url)=>text(key)&&key.length<=512&&
  !/[\x00-\x1f\x7f]|^(?:imported:|file:|content:|https?:|[/\\]|[a-z]:[/\\])/i.test(key)&&publicSource(url);

// Consent is device-specific and must be explicit. A manifest is a short
// invitation for the authenticated phone, never a URL-only upload grant.
function queueAudio(db,background,now=Date.now){
  const optedIn=db.prepare('SELECT 1 FROM queue_work WHERE device=? AND automatic=1 AND preload=1');
  const offers=new Map();
  const policy=device=>({enabled:!!optedIn.get(device)&&background.permitted(device),
    songs:Math.min(10000,background.plan().songs)});
  function allowed(ctx){
    if(!ctx.current())fail(401);
    const grant=policy(ctx.device);
    if(!grant.enabled)fail(403);
    return grant.songs;
  }
  function publish(ctx,rows){
    if(rows.length)ctx.library(s=>queueSources(s,{cachedSources:rows},{conflicts:[]},ctx.worker.hasLocal));
  }
  // Reuse the exact queue cursor, source selection and held-file checks used
  // by the other clients. Only inspect the bounded set offered by this phone.
  function candidates(ctx,library,pairs,committing=false){
    const limit=allowed(ctx),worker=ctx.worker;
    return ctx.library(s=>{
      if(s.library!==library)fail(403);
      const {tracks,ready,cache,ahead}=queueSources(s,{wantSources:true},{conflicts:[]},
        worker.hasLocal,worker.savedSources(),{selection:pairs});
      // A clear invalidates outstanding phone offers, even when a new
      // queue immediately reuses the same track key, metadata and source.
      const reset=s.db.prepare("SELECT value FROM meta WHERE id='queueResetRev'").get()?.value;
      const rows=[];
      let n=0;
      for(const key of ahead){
        if(++n>limit)break;
        const url=pairs.get(key),track=tracks.get(key);
        if(!url||!track||track.provider==='imported'||track.kind==='radio-programme'||track.radio_station)continue;
        const known=[cache.get(key),...directSources(track)].filter(publicSource);
        const exact=known.some(u=>retrySource(u)===retrySource(url));
        // Metadata-only rows may have been resolved on the linked phone.
        // Never substitute a different working direct source. Recovery needs
        // identifying metadata and a measured, matching recording length.
        const duration=Number.isFinite(track.duration)&&track.duration>0?track.duration:0;
        if(!exact&&(!duration||!text(track.title)||!(text(track.artist)||text(track.artists?.[0]))||
          known.some(u=>!worker.cacheRetryAt(u))))continue;
        const present=ready.get(key)||(worker.hasLocal(url)?url:heldWatchAlias(url,worker.hasLocal));
        if(!present&&(background.preparing(ctx.account,key)||
          [...known,url].some(u=>!(committing&&worker.importing(u))&&worker.busyUrl(u))))continue;
        const identity=hash(JSON.stringify([reset,key,track.title,track.artist,track.artists,track.isrc,
          track.provider,track.platform_id,track.version,track.versions,duration,directSources(track)]));
        rows.push({key,url,present,identity,duration});
      }
      return rows;
    });
  }
  function manifest(ctx,{library,pairs}){
    if(!Array.isArray(pairs)||pairs.length>100||pairs.some(p=>!Array.isArray(p)||p.length!==2||!valid(...p)))fail(400);
    const rows=candidates(ctx,library,new Map(pairs));
    const held=rows.filter(row=>row.present&&retrySource(row.url)===retrySource(row.present));
    publish(ctx,held.map(row=>[row.key,row.present]));
    const missing=[],seen=new Set();
    for(const row of rows){
      const id=retrySource(row.url);
      if(row.present||seen.has(id))continue;
      missing.push(row);seen.add(id);
      if(missing.length===10)break;
    }
    for(const [device,offer] of offers)if(offer.until<=now())offers.delete(device);
    offers.delete(ctx.device);
    if(missing.length){
      if(offers.size>=128)offers.delete(offers.keys().next().value);
      offers.set(ctx.device,{library,until:now()+600000,rows:missing});
    }
    return {missing:missing.map(row=>[row.key,row.url])};
  }
  async function receive(ctx,{library,key,url,ext,bytes},write){
    allowed(ctx);
    if(!valid(key,url)||!Object.hasOwn(formats,ext))fail(400);
    const offer=offers.get(ctx.device);
    const entry=offer?.rows.find(row=>row.key===key&&row.url===url);
    if(!entry||offer.library!==library||offer.until<=now())fail(409);
    const current=committing=>{
      const row=candidates(ctx,library,new Map([[key,url]]),committing)[0];
      if(!row||row.identity!==entry.identity||committing&&row.present)fail(409);
      return row;
    };
    const {present}=current(false);
    if(present){
      if(retrySource(present)!==retrySource(url))fail(409);
      publish(ctx,[[key,present]]);
      return {ok:true,cached:true};
    }
    const stage=ctx.worker.stageCache(key,url,ext,bytes);
    try{
      await write(stage.file);
      // Inspect only the server-created temporary file, using the same
      // restricted demuxers and local-only protocols as the cache encoder.
      const info=await inspect(stage.file).catch(()=>null);
      if(!info?.container?.split(',').includes(formats[ext])||
         entry.duration&&Math.abs(info.duration-entry.duration)>Math.max(1,Math.min(8,entry.duration*0.05)))fail(415);
      await stage.publish(()=>current(true));
      publish(ctx,[[key,url]]);
      return {ok:true,cached:true};
    }finally{await stage.close()}
  }
  return {policy,manifest,receive};
}
module.exports={queueAudio};
