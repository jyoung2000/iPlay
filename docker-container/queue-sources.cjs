'use strict';
// Cache metadata is kept out of the library revision stream. A finished download
// must never produce a queue edit or conflict with a listener rearranging songs.
const {publicSource:shareable}=require('./saved-audio.cjs');
const {recordingUrls}=require('./recording-id.js');
const MAX_HINTS=1000;
const MAX_STORED=10000;
const PLAYBACK_WINDOW=11; // current plus ten distinct queue keys
// A pooled disk can take seconds to stat an entire library. Share positive
// results only within one download worker. Playback and transfer decisions
// always open/check the file directly. Misses are never memoized.
function queueProbe(hasLocal,now=Date.now){
  const hits=new Map();
  let sequence=0;
  function fresh(url){
    hits.delete(url);
    if(!hasLocal(url))return false;
    if(hits.size>=MAX_STORED)hits.delete(hits.keys().next().value);
    // Stagger rechecks even when the initial queue arrived in one response.
    hits.set(url,now()+8000+(sequence++%32)*125);
    return true;
  }
  return {fresh,recent:url=>hits.get(url)>now()||fresh(url),
    invalidate(action,url){
      if(action==='cleared')hits.clear();
      else if(url)hits.delete(url);
    }};
}
const validKey=key=>typeof key==='string'&&key.length>0&&key.length<=512;
function parse(text,fallback){
  try{return JSON.parse(text)}catch{return fallback}
}
// Match the visible queue. Picked songs go first. A loaded playlist keeps
// its own order, otherwise only starting songs absent from results go next.
function queueTracks(queue){
  const rows=Array.isArray(queue?.result?.items)?queue.result.items.slice(0,MAX_STORED):[];
  const seeds=Array.isArray(queue?.seeds)?queue.seeds.slice(0,MAX_STORED):[];
  const listed=new Set(rows.map(row=>row?.track?.key));
  const tracks=new Map();
  function add(t){
    if(!validKey(t?.key)||tracks.size===MAX_STORED||tracks.has(t.key))return;
    tracks.set(t.key,t);
  }
  let head=0;
  while(rows[head]&&(rows[head].pickedFirst||
      (head>0&&rows[head].queuedAfter&&rows[head].queuedAfter===rows[head-1]?.track?.key))){
    add(rows[head++].track);
  }
  for(const seed of seeds)if(queue.playlist||!listed.has(seed?.key))add(seed);
  for(const row of rows.slice(head))add(row?.track);
  return tracks;
}
// The 25-second owner heartbeat is for playback arbitration. A device can
// still resume the last position after the app sleeps or another device opens.
function resumable(head,now){
  return !!head && now-head.updatedAt<3600000 &&
    !(head.repeat==='off'&&!head.playing&&head.durationMs>0&&head.positionMs>=head.durationMs);
}
// Both download dispatch and the bounded source reply must follow the same
// playhead. In sequential mode a jump to row 80 makes row 81 next, including
// a replay. In shuffle mode the unplayed deal keeps its original order.
function queueKeys(tracks,order,heard,{current,first,sequential,skip}={}){
  const visible=[...new Set([...order,...tracks.keys()])].filter(k=>tracks.has(k));
  const keys=new Set();
  if(tracks.has(first))keys.add(first);
  if(tracks.has(current))keys.add(current);
  if(sequential&&tracks.has(current)){
    for(let i=visible.indexOf(current)+1;i<visible.length;i++){
      if(!skip?.(visible[i]))keys.add(visible[i]);
    }
  }
  for(const key of visible)if(!heard.has(key))keys.add(key);
  return keys;
}
// Fill the active window first, then revisit earlier rows in the listener's
// committed order. A shuffled queue may differ from the catalog insertion
// order. Never introduce a stale key from a handoff or an old queue revision.
function completeOrder(tracks,order,ahead){
  const keys=new Set(ahead);
  for(const key of order)if(tracks.has(key))keys.add(key);
  for(const key of tracks.keys())keys.add(key);
  return keys;
}
function directSources(track){
  const yt=id=>typeof id==='string'&&/^[\w-]{11}$/.test(id)?'https://music.youtube.com/watch?v='+id:null;
  const watch=[yt(track?.links?.ytmusic?.id),track?.provider==='ytmusic'?yt(track.platform_id):null];
  const pages=[track?.links?.soundcloud?.url,track?.url];
  return (track?.provider==='soundcloud'||track?.provider==='spotify'?[...pages,...watch]:[...watch,...pages]).filter(shareable);
}
// A public watch page may be indexed under another host by a linked app.
// Probe this library only. Never generate a new download or broaden a signed
// URL, private link, or guest media grant.
function heldWatchAlias(url,held){
  if(!shareable(url)||!url.includes('youtube.com/watch?'))return;
  return recordingUrls({url}).find(other=>other!==url&&held(other));
}
// Match an existing copy from this library when a provider gives a recording
// a different key. A title alone is never sufficient to identify a song.
const fold=v=>typeof v==='string'?v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' '):'';
function recording(t){
  if(!t||t.provider==='imported'||t.kind==='radio-programme'||!validKey(t.key))return;
  const code=fold(t.isrc).replace(/[- ]/g,'');
  const artist=fold(t.artist)||fold(t.artists?.[0]);
  // Providers disagree about a leading hashtag. Keep numbered titles
  // (#1), internal punctuation, versions and artist checks intact.
  const title=fold(t.title).replace(/^#(?=\p{L})/u,'');
  const seconds=Number.isFinite(t.duration)&&t.duration>0?t.duration:0;
  const isrc=/^[a-z]{2}[a-z0-9]{3}\d{7}$/.test(code)?code:'';
  if(!isrc&&!(artist&&title&&seconds))return;
  const version=[fold(t.version),...(Array.isArray(t.versions)?t.versions.map(fold):[])].filter(Boolean).sort();
  return {isrc,name:artist&&title&&seconds?JSON.stringify([artist,title,version]):'',seconds,explicit:t.explicit};
}
function libraryAlternates(db,tracks,hints,saved,held){
  const list=parse(db.prepare("SELECT body FROM records WHERE id='list_tracks'").get()?.body||'{}',{});
  const byCode=new Map(),byName=new Map();
  const index=(map,key,row)=>{
    if(!key)return;
    if(!map.has(key))map.set(key,[]);
    if(map.get(key).length<8)map.get(key).push(row);
  };
  function add(t){
    const info=recording(t);
    if(!info)return;
    // Probe aliases only against this library. A saved watch link may use
    // a different host than the catalog, and must never trigger new work.
    const urls=[...new Set([saved.get(t.key),hints.get(t.key),...recordingUrls(t),...directSources(t)].filter(shareable))];
    if(!urls.length)return;
    const row={...info,key:t.key,urls};
    index(byCode,info.isrc,row);index(byName,info.name,row);
  }
  for(const t of Object.values(list||{}))add(t);
  for(const t of tracks.values())add(t);
  return (t,probe=held)=>{
    const info=recording(t);
    if(!info)return;
    // A dead direct link can put the target itself in the ISRC bucket.
    // Exhaust that bucket first, then try tightly matched copies without
    // an ISRC. Conflicting codes, edits or incompatible lengths never win.
    const exact=byCode.get(info.isrc)||[];
    const matches=byName.get(info.name)||[];
    for(const row of new Set([...exact,...matches])){
      if(row.key===t.key||info.isrc&&row.isrc&&row.isrc!==info.isrc)continue;
      if(info.explicit!=null&&row.explicit!=null&&info.explicit!==row.explicit)continue;
      if(row.seconds&&info.seconds&&Math.abs(row.seconds-info.seconds)>3)continue;
      const url=row.urls.find(probe);
      if(url)return url;
    }
  };
}

// Account databases are reopened on each request. Reuse the immutable track
// index across song changes, keyed by the authenticated library and its own
// record revisions. Never memoize a file probe, a response, or the playhead.
// The entry count and byte limits bound retention even with large libraries.
const plans=new Map();
function sourcePlan(state,cache,matches){
  const {db,library}=state;
  let stamp;
  if(library){
    const revisions=db.prepare("SELECT id,rev FROM records WHERE id IN ('queue','list_tracks') ORDER BY id").all();
    stamp=JSON.stringify([revisions,[...cache],[...matches]]);
    const prior=plans.get(library);
    if(prior&&prior.stamp===stamp)return prior;
    plans.delete(library);
  }
  const body=db.prepare("SELECT body FROM records WHERE id='queue'").get()?.body||'null';
  const plan={tracks:queueTracks(parse(body,null))};
  if(library&&body.length+stamp.length<=4*1024*1024){
    const list=db.prepare("SELECT length(CAST(body AS BLOB)) bytes FROM records WHERE id='list_tracks'").get();
    if(body.length+stamp.length+(list?.bytes||0)<=4*1024*1024){
      plan.stamp=stamp;
      if(plans.size>=4)plans.delete(plans.keys().next().value);
      plans.set(library,plan);
    }
  }
  return plan;
}

function queueSources(state,request,reply,held,matched=[],{visibleOnly=false,selection,tail}={}) {
  if(!request.wantSources&&!Array.isArray(request.cachedSources))return reply;
  // Old clients treat one bounded page as a complete replacement. Clients
  // opting in can reconcile the entire queue using the same version digest.
  const limit=request.wantAllSources===true?MAX_STORED:MAX_HINTS;
  const db=state.db;
  const previous=db.prepare("SELECT value FROM meta WHERE id='cachedSources'").get()?.value||'[]';
  const rows=parse(previous,[]);
  const cache=new Map(Array.isArray(rows)?rows.filter(row=>Array.isArray(row)&&validKey(row[0])&&shareable(row[1])):[]);
  // Check each unique URL once in the caller's own library. A missing mount
  // or a file evicted between probes must never break a settings/queue sync.
  const checks=new Map();
  let probe=held;
  function available(url){
    if(!shareable(url))return false;
    if(!checks.has(url)){
      try{checks.set(url,!!probe(url))}catch{checks.set(url,false)}
    }
    return checks.get(url);
  }
  if(!reply.conflicts.includes('queue')&&Array.isArray(request.cachedSources)){
    for(const entry of request.cachedSources.slice(0,limit)){
      if(!Array.isArray(entry))continue;
      const [key,url]=entry;
      if(!validKey(key)||cache.get(key)===url)continue;
      const source=available(url)?url:heldWatchAlias(url,available);
      if(!source||cache.get(key)===source)continue;
      cache.delete(key);
      cache.set(key,source);
    }
    while(cache.size>MAX_STORED)cache.delete(cache.keys().next().value);
    const next=JSON.stringify([...cache]);
    if(next!==previous){
      db.prepare("INSERT OR REPLACE INTO meta VALUES('cachedSources',?)").run(next);
      require('./queue-watch.cjs').refresh(state.library);
    }
  }
  if(request.wantSources){
    const {hash}=require('./state.cjs');
    // Keep the phone's bounded response focused on the active part of even a
    // very long queue. Saved-file and YouTube matches stay ephemeral.
    const head=parse(db.prepare("SELECT value FROM meta WHERE id='listening_handoff_v1'").get()?.value||'null',null);
    const ready=new Map(),matches=new Map();
    for(const [key,url] of matched)if(validKey(key)&&(!matches.has(key)||!available(matches.get(key))))matches.set(key,url);
    const plan=sourcePlan(state,cache,matches),tracks=plan.tracks;
    const heard=new Set(Array.isArray(head?.heard)?head.heard:[]);
    const shared=parse(db.prepare("SELECT value FROM meta WHERE id='queue_order_v1'").get()?.value||'null',null);
    const order=shared ? (shared.keys.length ? shared.keys.filter(k=>tracks.has(k)) : [...tracks.keys()]) :
      Array.isArray(head?.order)?head.order:[];
    const current=head?.updatedAt==null||resumable(head,Date.now())?head?.key:null;
    const ahead=completeOrder(tracks,order,queueKeys(tracks,order,heard,{current,sequential:!head?.shuffle}));
    // A CarPlay list displays the committed order. Unlike sync it must not
    // move the playhead to the top or append unrelated saved-file hints.
    const keys=selection?[...ahead].filter(key=>selection.has(key)):
      visibleOnly?new Set([...order,...tracks.keys()]):
      new Set([...ahead,head?.key,...cache.keys(),...matches.keys()]);
    for(const key of keys){
      // Never reuse a tail result for an upload, CarPlay selection, or
      // the first playable rows following a seek to a new position.
      if(tail&&!selection&&!visibleOnly&&ready.size>=PLAYBACK_WINDOW)probe=tail;
      if(ready.size===limit)break;
      const t=tracks.get(key);
      if(!validKey(key)||t?.provider==='imported'||t?.kind==='radio-programme'||key.startsWith('imported:'))continue;
      if(visibleOnly&&(!t||t.radio_station||/[\x00-\x1f]|^(?:file:|https?:|content:|[/\\]|[a-z]:[/\\])/i.test(key)))continue;
      // Alias checks are session-local. Never publish a URL merely because
      // a matching video ID exists in the catalogue.
      let candidate=[...recordingUrls(t),cache.get(key),...directSources(t),matches.get(key)].find(available);
      candidate??=heldWatchAlias(cache.get(key),available)||heldWatchAlias(matches.get(key),available);
      if(!candidate&&t){
        plan.alternate??=libraryAlternates(db,tracks,cache,matches);
        candidate=plan.alternate(t,available);
      }
      if(candidate)ready.set(key,candidate);
    }
    if(selection)return {tracks,ready,cache,ahead};
    if(visibleOnly){
      const text=value=>typeof value==='string'?value.trim().slice(0,250):'';
      const items=Array.from(ready,([key,source])=>{
        const track=tracks.get(key);
        const artists=Array.isArray(track.artists)?track.artists.slice(0,12).map(text).filter(Boolean):[];
        return {key,title:text(track.title)||'Untitled',artist:text(track.artist)||text(artists.join(', ')),
          url:'/local-audio?u='+encodeURIComponent(source)+'&apple=1'};
      });
      return {items,...(ready.has(head?.key)?{currentKey:head.key}:{})};
    }
    const version=hash(JSON.stringify([...ready]));
    if(request.wantSources!==version){
      reply.cachedSources=[...ready];
      reply.sourceVersion=version;
    }
  }
  return reply;
}
function carplayQueue(state,held,matched){
  return queueSources(state,{wantSources:true},{conflicts:[]},held,matched,{visibleOnly:true});
}
module.exports={queueSources,queueTracks,queueKeys,completeOrder,directSources,libraryAlternates,heldWatchAlias,carplayQueue,resumable,queueProbe,PLAYBACK_WINDOW};
