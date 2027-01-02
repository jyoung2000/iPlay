'use strict';
// Download dispatch, sync and phone upload offers must agree on the exact
// playback rows. Cache only history by library revision, never the head.
const {recording,discoverOrder,UNHEARD_MINIMUM}=require('./discovery-reserve.js');
const array=value=>Array.isArray(value)?value:[];
const read=(db,id)=>db.prepare('SELECT value FROM meta WHERE id=?').get(id)?.value;
function meta(db,key){
  const raw=read(db,key);
  try{return JSON.parse(raw||'null')}catch{return null}
}
const clean=t=>typeof t?.key==='string'&&t.key.length>0&&t.key.length<=512&&t.provider!=='imported'&&
  !t.key.startsWith('imported:')&&t.kind!=='radio-programme'&&!t.radio_station;

// The handoff window and the worker's taste sample are both bounded. Neither
// is a complete play history. Cache only song identities for this library
// and invalidate on sync (including deleted events), not every preload tick.
function listeningHistory(db,scope){
  const revision=read(db,'revision'),library=read(db,'library');
  if(scope.history&&scope.history.revision===revision&&scope.history.library===library)return scope.history;
  const keys=new Map(),names=new Set(),skipped=new Set(),flags=new Map(),hidden=new Set();
  for(const row of db.prepare("SELECT rev,body FROM events WHERE body!='null'").iterate()){
    const event=JSON.parse(row.body);
    if(['hide','dislike','like','save','unhide','undislike'].includes(event.kind)){
      const last=flags.get(event.key);
      if(!last||event.ts>last.ts||event.ts===last.ts&&row.rev>last.rev){
        flags.set(event.key,{ts:event.ts,rev:row.rev});
        if(event.kind==='hide'||event.kind==='dislike')hidden.add(event.key);
        else hidden.delete(event.key);
      }
    }
    if(!['skip','complete','partial','replay'].includes(event.kind))continue;
    if(row.rev>=(keys.get(event.key)||0)){
      keys.set(event.key,row.rev);
      if(event.kind==='skip')skipped.add(event.key);else skipped.delete(event.key);
    }
    const name=recording(event.track);
    if(name)names.add(name);
  }
  return scope.history={revision,library,keys,names,skipped,hidden};
}

// The 25-second owner heartbeat is for playback arbitration. A device can
// still resume the last position after the app sleeps or another device opens.
function resumable(head,now){
  return !!head && (head.updatedAt==null||now-head.updatedAt<3600000) &&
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

// A shuffle may predate a manual Play Next or a new picked row. Apply
// the same parent/child placements as linkedRows in the web player.
function placements(items){
  return items.filter(r=>r?.pickedFirst||r?.queuedAfter)
    .map(r=>({key:r.track?.key,first:!!r.pickedFirst,parent:r.queuedAfter}));
}
function placed(tracks,ordered,picks){
  if(!ordered.length||!picks.length)return ordered;
  const children=new Map(),hasParent=new Set(),seen=new Set();
  for(const {key,parent} of picks)if(tracks.has(key)&&tracks.has(parent)){
    if(!children.has(parent))children.set(parent,[]);
    children.get(parent).push(key);
    hasParent.add(key);
  }
  function add(key){
    const todo=[key];
    while(todo.length){
      const next=todo.pop();
      if(seen.has(next)||!tracks.has(next))continue;
      seen.add(next);
      const run=children.get(next);
      if(run)for(let i=run.length-1;i>=0;i--)todo.push(run[i]);
    }
  }
  for(const pick of picks)if(pick.first)add(pick.key);
  const sorted=new Set([...ordered,...tracks.keys()]);
  for(const key of sorted)if(!hasParent.has(key))add(key);
  for(const key of sorted)add(key);
  return [...seen];
}
function playbackOrder(db,now,scope,{tracks,rev,pickedFirst,playlist,picks=[]}){
  const head=meta(db,'listening_handoff_v1');
  const recent=head&&(head.updatedAt==null||now-head.updatedAt<3600000)&&tracks.has(head.key);
  const shuffle=head?.shuffle&&!head.list&&!playlist;
  const current=recent&&resumable(head,now)?head.key:null;
  const heard=new Set(recent||shuffle?array(head.heard):[]);
  if(shuffle&&head.key&&(head.playing||head.positionMs>0))heard.add(head.key);
  const shared=meta(db,'queue_order_v1');
  const ordered=shared ? placed(tracks,array(shared.keys).filter(k=>tracks.has(k)),picks) : [];
  const preferred=pickedFirst??ordered[0];
  const first=current??preferred??tracks.keys().next().value;
  // Manual non-shuffle orders may deliberately begin again. Discovery
  // shuffle keeps the listening history even across edits and appends.
  const last=meta(db,'queueFillRevision');
  const continuous=rev!=null&&rev===last?.rev;
  const baseline=continuous?last.baseline:rev;
  const appends=continuous?array(last.appends):[];
  const history=rev!=null&&read(db,'revision')!=null?listeningHistory(db,scope):null;
  if(history){
    for(const [key,t] of tracks){
      if(shuffle ? history.keys.has(key)||history.names.has(recording(t)) : history.keys.get(key)>baseline)heard.add(key);
    }
  }
  const order=shared?ordered:recent?array(head.order):[];
  const keys=queueKeys(tracks,order,heard,{current,first:shuffle&&heard.has(first)?null:first,
    sequential:!!current&&!shuffle,skip:k=>history?.skipped.has(k)&&history.keys.get(k)>baseline});
  const rows=[...keys].map(k=>tracks.get(k));
  // A new queue revision resets the sequential cursor, not the user's
  // listening history. Keep explicit requests and playlist replays intact.
  let ahead=rows,eligible=rows.length;
  if(!playlist&&!head?.list&&history){
    const playedNames=new Set();
    // A sequential walk can deliberately reopen its suffix. A shuffle
    // must also suppress alternate keys for rows played in this round.
    if(shuffle)for(const key of heard){
      const name=recording(tracks.get(key));
      if(name)playedNames.add(name);
    }
    const discovery=discoverOrder(rows,current??pickedFirst,t=>{
      if(history.keys.has(t.key)||history.hidden.has(t.key))return true;
      const name=recording(t);
      return history.names.has(name)||playedNames.has(name);
    });
    ahead=discovery.ordered;
    eligible=discovery.eligible;
  }
  const earlier=[...completeOrder(tracks,order,keys)].slice(ahead.length).map(k=>tracks.get(k));
  return {head,order,ahead,earlier,current,eligible,orderVersion:shared?.version??0,
    active:!!current&&!!head.playing&&now-head.updatedAt<30_000,
    heard,baseline,appends};
}

// A client storage grant and a client decoder are independent from this
// account-wide target. Never substitute a later cache hit for a missing key.
function preloadWindow(cursor,queueRev,settings,cap){
  const {current,eligible,ahead,orderVersion}=cursor;
  const count=settings?.preload_count;
  const minimum=UNHEARD_MINIMUM+(current?1:0);
  const requested=settings?.preload_target==='all'?cap:
    Math.max(minimum,Number.isSafeInteger(count)&&count<=500?count:0);
  const target=Math.min(cap,eligible,requested);
  const keys=ahead.slice(current?1:0,target).map(t=>t.key);
  return {current,keys,target,ready:0,queueRev:queueRev??0,orderVersion};
}
module.exports={clean,listeningHistory,placements,playbackOrder,preloadWindow,queueKeys,completeOrder,resumable};
