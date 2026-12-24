import { hubRequest } from './downloads';
import { parsePlaylists } from './playlists';
import type { FeedbackRow, Store } from './store';
import { cachedSources, receiveSources, requestSources, sourceSnapshot, type SourceUpdate } from './hub-sources';
import { validateAlgorithmList } from './algorithms';
import { clampPlayThrough, clampSlider } from './crossfade';
import { parseEq } from './eq';
import { phoneProfile, receiveProfile, type PhoneProfile } from './phone-profile';
import { isSimilarityPercent } from './similar-sound';
import { beginRadioSync, type RadioReply } from './radio-library';
import { beginOrderSync, type QueueOrder } from './linked-order';
import type { LinkedDiagnostics } from './hub-diagnostics';

type Fields = Record<string, unknown>;
type Cursor = { library: string; rev: number; hashes: Record<string,string>; ids: string[]; preferences?: Fields; queueResetRev?:number };
type Delta = { library:string; since:number; changes:Fields; events:FeedbackRow[]; removed:string[]; queueCleared:boolean };
type Reply = { rev:number; records:Fields; feedback:FeedbackRow[]; deleted:string[]; conflicts:string[]; queueCleared?:boolean; queueResetRev?:number };
type PhoneUpdate = {library:string; sources:SourceUpdate; profile?:PhoneProfile};
export type SyncStatus = { changed:boolean; rev:number; conflicts:string[]; phone?:PhoneUpdate; queueCleared?:boolean; queueResetRev?:number };
const cursorKey = 'hub_cursor_v1';
const keys = ['mood_manual','mood_log','favourite_artists','saved_dates','saved_tags','list_tracks'];
const switches = ['mood_queue','prefer_explicit','mood_lead','rank_v2','include_unofficial','discover_while_listening',
  'queue_auto_clear','audio','local_mix'];
const pending = new WeakMap<Store,Promise<SyncStatus>>();
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

// Store replaces a value on every write. Its read-only snapshots therefore
// keep the same identity until edited, including during an in-flight sync.
// Never hand a borrowed record to the transport or cache a mutable reply.
const digests = new WeakMap<object,string>();
const playlists = new WeakMap<object,ReturnType<typeof parsePlaylists>>();
const queues = new WeakMap<Store,{seeds:Fields[];result:Readonly<Fields>|null;playlist:unknown}>();

// Project both directions. A settings object may also contain device limits, account
// details or credentials. Do not forward extensions nested inside an EQ or a preset.
function preferences(value: unknown): Fields {
  const s = (value && typeof value === 'object' ? value : {}) as Fields;
  const out: Fields = {};
  for (const k of switches) if (typeof s[k] === 'boolean') out[k] = s[k];
  for (const k of ['adventurous','newness','popularity']) {
    const n = s[k];
    if (typeof n === 'number' && n >= 0 && n <= 1) out[k] = n;
  }
  if (typeof s.active_algorithm === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s.active_algorithm)) out.active_algorithm = s.active_algorithm;
  if (Array.isArray(s.algorithms)) {
    try { out.algorithms = validateAlgorithmList(s.algorithms); } catch { /* Leave the other client's valid presets intact. */ }
  }
  if (isSimilarityPercent(s.similar_percent)) out.similar_percent = s.similar_percent;
  if (typeof s.queue_size === 'number' && Number.isInteger(s.queue_size) && s.queue_size >= 5 && s.queue_size <= 100) out.queue_size = s.queue_size;
  if (s.mood_plan === 'v1' || s.mood_plan === 'v2') out.mood_plan = s.mood_plan;
  if (typeof s.genre_run_limit === 'number' && [0,3,5,8].includes(s.genre_run_limit)) out.genre_run_limit = s.genre_run_limit;
  if (s.eq && typeof s.eq === 'object' && !Array.isArray(s.eq)) out.eq = parseEq(s.eq);
  if (typeof s.mix === 'number' && Number.isFinite(s.mix)) out.mix = clampSlider(s.mix);
  if (typeof s.play_through === 'number') out.play_through = clampPlayThrough(s.play_through);
  return out;
}
function fields(store: Store) {
  const data: Fields = {};
  for (const key of keys) {
    const record=store.peek(key);
    if(record!=null)data[key]=record;
  }
  const shared = preferences(store.peek('settings'));
  if (Object.keys(shared).length) data.preferences=shared;
  const raw=store.peek('playlists');
  if(Array.isArray(raw)){
    const lists=playlists.get(raw)??parsePlaylists(raw);
    playlists.set(raw,lists);
    for(const list of lists)data['playlist:'+list.id]=list;
  }
  const seeds=store.seeds(), stored=store.peek<Fields>('last_result');
  const result=stored?.sample?null:stored??null;
  if (seeds.length || result) {
    const playlist=store.peek('queue_playlist')??null, previous=queues.get(store);
    // Seeds are defensive copies, so compare their contents. In particular,
    // a new emphasis can change the queue without touching last_result.
    const queue=previous && previous.result===result && previous.playlist===playlist && same(previous.seeds,seeds)
      ? previous : {seeds,result,playlist};
    queues.set(store,queue);
    data.queue=queue;
  } else queues.delete(store);
  return data;
}
async function hashes(values: Fields, remember=false) {
  const entries = await Promise.all(Object.entries(values).map(async ([k,v])=>{
    const snapshot=v && typeof v==='object'?v:undefined;
    const cached=snapshot && digests.get(snapshot);
    if(cached)return [k,cached] as const;
    const bytes = new TextEncoder().encode(JSON.stringify(v));
    // A LAN Docker page over HTTP can lack SubtleCrypto. Keep the same cursor
    // format when saving its first nonempty queue and on every later exchange.
    const digest = globalThis.crypto?.subtle
      ? new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
      : (await import('@noble/hashes/sha2.js')).sha256(bytes);
    const hash=Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
    if(remember&&snapshot)digests.set(snapshot,hash);
    return [k,hash] as const;
  }));
  return Object.fromEntries(entries);
}
export async function exchange(store: Store, library: string, send:(d:Delta)=>Promise<Reply>, resolve?:unknown,
    beforeReset?:()=>void):Promise<SyncStatus> {
  const old = store.peek<Cursor>(cursorKey);
  const cursor:Cursor = old?.library===library ? old : {library,rev:0,hashes:{},ids:[]};
  const known=new Set(cursor.ids);
  const {present,events}=store.feedbackDelta(known);
  const marker=store.peek<{library:string}>('hub_queue_clear');
  const queueCleared=!!marker && marker.library===library;
  const values=fields(store), prints=await hashes(values,true);
  const changes: Fields={};
  for(const key of new Set([...Object.keys(cursor.hashes),...Object.keys(prints)])){
    if(prints[key]!==cursor.hashes[key]) changes[key]=structuredClone(values[key]??null);
  }
  const removed=cursor.ids.filter(id=>!present.has(id));
  // A clear is a user action, even if the previously synced queue was empty
  // or a new song has been added locally while offline.
  if(queueCleared)changes.queue=structuredClone(values.queue??null);
  const delta={library,since:cursor.rev,changes,events,removed,queueCleared};
  const reply=await send(delta);
  if(!Number.isSafeInteger(reply.rev)||reply.rev<cursor.rev)throw Error('Invalid music server response');
  let reset=false,resetRevision=0;
  const acceptReset=async (answer:Reply,ownClear:boolean)=>{
    if(!answer.queueCleared||answer.conflicts.includes('queue'))return;
    const rev=answer.queueResetRev??answer.rev;
    if(!Number.isSafeInteger(rev)||rev<1||rev>answer.rev)throw Error('Invalid queue revision');
    if(store.peek('hub_queue_clear')!==marker){
      // A newer tap is still pending. Never replace it with the earlier response.
      delete answer.records.queue;
      return;
    }
    if(ownClear) {
      store.drop('hub_queue_clear');
      // The sender may have already begun a replacement queue. Keep that edit.
      delete answer.records.queue;
    } else if(rev>(cursor.queueResetRev??cursor.rev)) {
      const q=answer.records.queue as {seeds:Fields[];result:Fields|null;playlist:unknown}|null;
      if(q!==null&&(!q||!Array.isArray(q.seeds)||(q.result&&!Array.isArray(q.result.items))))throw Error('Invalid queue reset');
      beforeReset?.();
      store.drop('queue_saved');
      store.drop('last_pool');
      store.drop('discovery_events');
      await store.setSeeds(q?.seeds??[]);
      if(q?.result)await store.put('last_result',q.result);else store.drop('last_result');
      if(q?.playlist)await store.put('queue_playlist',q.playlist);else store.drop('queue_playlist');
      if(q) { values.queue=q;prints.queue=(await hashes({queue:q})).queue!;store.drop('hub_queue_empty'); }
      else { delete values.queue;delete prints.queue;await store.put('hub_queue_empty',library); }
      delete answer.records.queue;
      reset=true;
      resetRevision=rev;
    }
    // A playlist or preference conflict must not hold the queue hostage.
    const hashesAfter={...cursor.hashes};
    if(prints.queue)hashesAfter.queue=prints.queue;else delete hashesAfter.queue;
    await store.put(cursorKey,{...cursor,hashes:hashesAfter,queueResetRev:rev});
    await store.flush();
  };
  await acceptReset(reply,queueCleared);
  const blocked=(conflicts:string[]):SyncStatus=>({changed:reset,rev:cursor.rev,conflicts,
    ...(reset?{queueCleared:true,queueResetRev:store.peek<Cursor>(cursorKey)?.queueResetRev}:{})});
  const conflict = [...reply.conflicts];
  const overwrite: Fields = {};
  // Older hubs use one revision for the entire preference record. Compare each
  // key with the last acknowledged snapshot so a slider and an unrelated EQ
  // change made offline both survive. Keep a single bounded retry for races.
  if (conflict.includes('preferences') && values.preferences && reply.records.preferences) {
    const local = values.preferences as Fields;
    const remote = preferences(reply.records.preferences);
    const merged = { ...remote };
    const base = cursor.preferences;
    let collision = false;
    for (const [key, value] of Object.entries(local)) {
      if (same(value, remote[key])) continue;
      if (!Object.hasOwn(remote,key)) { merged[key] = value; continue; }
      // On initial link, an existing account wins overlapping defaults.
      if (!base) { if (resolve === 'local') merged[key] = value; continue; }
      if (same(value,base[key])) continue;
      if (same(remote[key],base[key]) || resolve === 'local') merged[key] = value;
      else if (resolve !== 'server') collision = true;
    }
    if (!collision) {
      conflict.splice(conflict.indexOf('preferences'),1);
      if (!same(remote,merged)) overwrite.preferences = preferences(merged);
    }
  }
  if(conflict.length && resolve!=='server' && resolve!=='local') return blocked(conflict);
  if(resolve==='local')for(const key of conflict)if(Object.hasOwn(changes,key))overwrite[key]=changes[key];
  if(Object.keys(overwrite).length){
    const next=await send({library,since:reply.rev,changes:overwrite,events:[],removed:[],queueCleared:false});
    if(!Number.isSafeInteger(next.rev)||next.rev<reply.rev)throw Error('Invalid music server response');
    await acceptReset(next,false);
    if(next.conflicts.length) return blocked(next.conflicts);
    Object.assign(reply.records,overwrite,next.records);
    reply.feedback.push(...next.feedback);reply.deleted.push(...next.deleted);reply.rev=next.rev;
  }
  if (reply.records.preferences != null) reply.records.preferences = preferences(reply.records.preferences);
  const updates=Object.entries(reply.records).filter(([k,v])=>!same(values[k]??null,v));
  // A queue edit made while the request was in flight must make the next delta.
  const latest=updates.some(([key])=>key!=='preferences') ? fields(store) : values;
  for(const [key] of updates)if(key!=='preferences'&&!same(latest[key],values[key])){
    return blocked([key]);
  }
  const lists=new Map((updates.some(([key])=>key.startsWith('playlist:'))
    ? parsePlaylists(store.peek('playlists')) : []).map(l=>[l.id,l]));
  let listChanged=false;
  for(const [key,value] of updates){
    if(key.startsWith('playlist:')){
      const id=key.slice(9),row=parsePlaylists([value])[0];
      if(value===null)lists.delete(id);
      else if(row?.id===id)lists.set(id,row);
      else throw Error('Invalid playlist');
      listChanged=true;
    }else if(key==='queue'){
      const q=value as {seeds:Fields[]; result:Fields|null;playlist:unknown}|null;
      if(q&&(!Array.isArray(q.seeds)||(q.result&&!Array.isArray(q.result.items))))throw Error('Invalid queue');
      await store.setSeeds(q?.seeds??[]);
      if(q?.result)await store.put('last_result',q.result);else store.drop('last_result');
      if(q?.playlist)await store.put('queue_playlist',q.playlist);else store.drop('queue_playlist');
    }else if(key==='preferences'){
      const before = (values.preferences ?? {}) as Fields;
      // Missing fields in an older client's record aren't deletions. Keep
      // any edits that happened in flight and send them on the next pass.
      await store.update<Fields>('settings', (current = {}) => {
        const now = preferences(current);
        for (const key of Object.keys(value ?? before)) {
          if (!same(now[key],before[key])) continue;
          if (value === null) delete current[key];
          else current[key] = (value as Fields)[key];
        }
        return current;
      });
    }else if(keys.includes(key)){
      if(value===null)store.drop(key);else await store.put(key,value);
    }
    if(value===null)delete values[key];else values[key]=value;
  }
  if(listChanged)await store.put('playlists',Array.from(lists.values()));
  let changed=reset||updates.length>0;
  const incoming:FeedbackRow[]=[];
  for(const e of reply.feedback){
    if(!present.has(e.event_id)&&!known.has(e.event_id)){
      incoming.push(e);
      present.add(e.event_id);changed=true;
    }
  }
  if(incoming.length)await store.addSyncedEvents(incoming);
  if(reply.deleted.length){
    store.dropSyncedEvents(new Set(reply.deleted));
    for(const id of reply.deleted)present.delete(id);
    changed=true;
  }
  if(reply.rev!==cursor.rev||!cursor.preferences||updates.length||events.length||removed.length){
    await store.put(cursorKey,{library,rev:reply.rev,hashes:updates.length?await hashes(values):prints,ids:[...present],preferences:values.preferences??{}});
    await store.flush();
  }
  return {changed,rev:reply.rev,conflicts:[],...(reset?{queueCleared:true,queueResetRev:resetRevision}:{})};
}
type LinkInfo = {library:string;connected:boolean;preload?:boolean;web?:boolean;viewer?:boolean;automatic?:boolean};

/** Android's foreground page and playback service have different JS heaps.
 * A cold foreground page needs a snapshot even when the service's hint
 * version hasn't changed. Check the native link again before accepting it. */
export async function applyPhoneUpdate(update:PhoneUpdate) {
  const link = await hubRequest<LinkInfo>('info');
  if (!link.connected || link.automatic===false || link.library !== update.library) {
    requestSources('');
    return;
  }
  requestSources(link.preload ? link.library : '');
  if (link.preload) receiveSources(link.library, update.sources);
  if (update.profile) receiveProfile(link.library, update.profile);
}

export function syncHub(store:Store,resolve?:unknown,discovering=false,diagnostics?:LinkedDiagnostics,beforeReset?:()=>void){
  const existing=pending.get(store);if(existing)return existing;
  const work=(async()=>{
    const info=await hubRequest<LinkInfo>('info');
    const automatic=info.automatic!==false && (()=>{
      try{return localStorage.getItem('jplay.auto-sync.'+info.library)!=='off'}catch{return true}
    })();
    const library=info.connected&&automatic&&(info.preload || info.web) ? info.library : '';
    const request=requestSources(library);
    if(!info.connected||!info.library)throw Error('Connect a music server first');
    const publish=typeof window!=='undefined'&&window.AirwaveNative?.docker ? cachedSources(store) : [];
    const phone=typeof window!=='undefined' && window.AirwaveNative?.hubAvailable?.();
    let radio=await beginRadioSync(info.library,!!phone);
    const order=beginOrderSync(info.library);
    // The foreground Android page and background sync service use separate
    // JS heaps. Send its batch only once, to the same still-linked library.
    let batch=automatic && diagnostics?.library===info.library && Array.isArray(diagnostics.events)
      ? diagnostics.events.slice(-50) : [];
    let orderReply:QueueOrder | undefined;
    const status=await exchange(store,info.library,async delta=>{
      const avatar=phone ? phoneProfile(info.library) : undefined;
      const events=batch;
      batch=[];
      const reply=await hubRequest<Reply & SourceUpdate & {profile?:PhoneProfile;radio?:RadioReply;queueOrder?:QueueOrder}>('sync',{
        queueOrder:order.delta,
        ...(events.length?{diagnostics:events,diagnosticsPlatform:phone?'android':'windows'}:{}),
        ...(radio?{radio:radio.delta}:{}),
        ...(phone?{profileIcon:avatar?.png?avatar.avatar:''}:{}),
        ...delta,preferencesVersion:2,
        queueWork:phone ? {automatic,preload:!!info.preload,discovering} :
          info.web && typeof info.viewer==='boolean' && typeof window!=='undefined' && window.AirwaveNative?.account ?
            {automatic,preload:automatic,discovering} : {discovering},
        ...request,...(publish.length?{cachedSources:publish}:{}),
      });
      orderReply=reply.queueOrder;
      if(phone && reply.profile)receiveProfile(info.library,reply.profile);
      receiveSources(library,reply);
      if(radio){
        await radio.receive(reply.radio);
        radio=undefined;
      }
      return reply;
    },resolve,beforeReset);
    if(!status.conflicts.length||status.queueCleared)order.receive(orderReply);
    if(phone && status.changed) {
      try {
        if(status.queueCleared)localStorage.setItem('jplay.library-reset.'+info.library,String(status.queueResetRev));
        else localStorage.setItem('jplay.library-revision.'+info.library,String(status.rev));
      } catch { /* foreground refresh still runs */ }
    }
    if (phone) status.phone={library:info.library,sources:sourceSnapshot(library),profile:phoneProfile(info.library)};
    return status;
  })().finally(()=>pending.delete(store));
  pending.set(store,work);
  return work;
}
