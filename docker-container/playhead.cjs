'use strict';
const {hash}=require('./state.cjs');
const queueWatch=require('./queue-watch.cjs');

const slot='listening_handoff_v1';
function identify(state,key){
  const field=name=>JSON.parse(state.db.prepare('SELECT body FROM records WHERE id=?').get(name)?.body||'null');
  const queue=field('queue');
  const track=queue?.result?.items?.find(row=>row?.track?.key===key)?.track ||
    queue?.seeds?.find(t=>t?.key===key) || field('list_tracks')?.[key];
  if(!track||track.key!==key||typeof track.title!=='string'||track.provider==='imported')return;
  const text=s=>typeof s==='string'?s.slice(0,250):'';
  return {key,title:text(track.title),artist:text(track.artist),
    artists:Array.isArray(track.artists)?track.artists.filter(s=>typeof s==='string').slice(0,20).map(text):[],
    duration:Number.isFinite(track.duration)?track.duration:null,
    provider:text(track.provider),platform_id:text(track.platform_id)};
}
const validKey=k=>typeof k==='string' && k.length>0 && k.length<=512 &&
  !/[\x00-\x1f]|^(?:imported:|file:|https?:|content:)/i.test(k);
function keys(value){
  if(!Array.isArray(value)||value.length>500)return [];
  return [...new Set(value.filter(validKey))];
}
function point(input,previous,now){
  if(!input || !validKey(input.key) || !Number.isSafeInteger(input.positionMs) || input.positionMs<0 ||
      !Number.isSafeInteger(input.durationMs)||input.durationMs<0||input.durationMs>86400000||
      input.positionMs>86400000 || typeof input.playing!=='boolean' ||
      typeof input.session!=='string'||!/^[\w-]{1,96}$/.test(input.session))return;
  const old=previous?.session===input.session ? previous : {};
  const {key,playing,session,durationMs}=input;
  const list=typeof input.list==='string'&&/^[\w-]{1,96}$/.test(input.list)?input.list:undefined;
  // Android Auto can report only the songs in its current window. A claim
  // or heartbeat with a shorter window must not reopen the rest of the round.
  // A saved list has its own round and can legitimately start over.
  let heard=keys(input.heard);
  if(!list&&!old.list&&old.key){
    const round=new Set(keys(old.heard));
    // Android can publish a final pause (even at position zero) before
    // the car takes over. Keep the started song through that transition.
    if(old.playing&&(!playing||old.key!==key)&&validKey(old.key))round.add(old.key);
    for(const id of heard)round.add(id);
    heard=[...round].slice(-500);
  }else if(list&&list===old.list&&input.heard==null)heard=keys(old.heard);
  return {key,playing,session,durationMs,updatedAt:now,
    positionMs:Math.min(input.positionMs,durationMs||86400000),
    shuffle:typeof input.shuffle==='boolean'?input.shuffle:!!old.shuffle,
    repeat:['off','one','once','twice','all'].includes(input.repeat)?input.repeat:old.repeat??'off',
    order:keys(input.order??old.order),heard,...(list?{list}:{})};
}

// The server clock and authenticated session arbitrate possession. Merely
// opening a page, restoring a paused deck or retrying a progress write cannot
// take a session away from a different player. No media URL is exchanged.
function playhead(state,secret,input,now=Date.now(),onPlaybackChange){
  if(!input||input.library!==state.library||typeof input.client!=='string'||
    !/^[\w-]{8,96}$/.test(input.client)||!['claim','update','poll','clear'].includes(input.action))return;
  const {db}=state;
  const player=hash(secret+'\n'+input.client);
  // Reuse the normal lightweight playback heartbeat to wake a linked app
  // promptly when another device cleared its queue.
  const {raw,reset,queueRev,version}=db.prepare(`SELECT (SELECT value FROM meta WHERE id=?) raw,
    (SELECT value FROM meta WHERE id='queueResetRev') reset,
    (SELECT rev FROM records WHERE id='queue') queueRev,
    COALESCE((SELECT value FROM meta WHERE id='queueOrderVersion'),
      (SELECT json_extract(value,'$.version') FROM meta WHERE id='queue_order_v1')) version`).get(slot);
  const queue={queueRev:queueRev||0,queueOrderVersion:Number(version||0),...(reset?{queueResetRev:Number(reset)}:{})};
  let last=raw?JSON.parse(raw):{};
  let revision=last.revision||0;
  // Linked account points survive queue rollover. An explicit clear retires them.
  let own=last.owner===player;
  const active=last.playing&&now-last.updatedAt<=25000;
  // A buffered Play may have started offline. Retry it only against the
  // exact idle point the listener saw. A handoff or clear wins the race.
  const recover=input.action==='update'&&input.recoverClaim===true&&input.point?.playing===true&&
    !active&&(input.since===revision||revision===0&&input.since===-1);
  // A pause can replace a pending Play before it reaches the server.
  const claim=input.action==='claim'&&(!active||input.point?.playing!==false);
  const accepted=input.action==='poll'||claim||own||recover;
  if(accepted && input.action!=='poll'){
    const next=input.action==='clear'?{}:point(input.point,last,now);
    if(!next)return;
    if(next.key){
      const track=(last.key===next.key && last.track)||identify(state,next.key);
      if(track)next.track=track;
    }
    const moved=input.action!=='update'||next.key!==last.key||next.playing!==last.playing||
      next.shuffle!==last.shuffle||next.list!==last.list||next.repeat!==last.repeat||
      next.order.length!==last.order?.length||next.order.some((key,i)=>key!==last.order[i]);
    own=input.action!=='clear';
    last={...next,owner:own?player:null,revision:++revision};
    db.prepare('INSERT OR REPLACE INTO meta(id,value) VALUES(?,?)').run(slot,JSON.stringify(last));
    queueWatch.changed(state.library);
    if(moved)onPlaybackChange?.();
  }
  // A player already knows the point it just wrote. Idle followers need no
  // copy of the order or metadata until the library revision advances.
  if(input.compact===true && (input.watchQueue || own && input.action!=='poll' ||
    input.action==='poll' && input.since===revision))
    return {ok:true,own,accepted,revision,serverTime:now,point:null,...queue};
  const {owner:_,revision:_rev,...safe}=last;
  if(safe.playing&&now-safe.updatedAt>25000)safe.playing=false;
  return {ok:true,own,accepted,revision,serverTime:now,point:safe.key?safe:null,...queue};
}
module.exports={playhead};
