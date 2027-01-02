import { importPauses, listeningTargets } from './listening-targets';
import { accountScope } from './account-storage';
import type { Track } from '../api';
import { phoneQueueAudio, preferLocal, type PreloadNetwork, type QueueAudioPlan } from './phone-queue-audio';
import { hubRequest } from './downloads';
import { parsePlaylists } from './playlists';
import type { FeedbackRow, Store } from './store';
import { activeSources, cachedSources, receiveSources, requestSources, sourceSnapshot, type SourceUpdate } from './hub-sources';
import { validateAlgorithmList } from './algorithms';
import { clampPlayThrough, clampSlider } from './crossfade';
import { parseEq } from './eq';
import { phoneProfile, receiveProfile, type PhoneProfile } from './phone-profile';
import { isSimilarityPercent } from './similar-sound';
import { beginRadioSync, type RadioReply } from './radio-library';
import { beginOrderSync, queueFingerprint, readOrder, type QueueOrder } from './linked-order';
import { plannedTracks, publishWindow, validWindow, type PreloadWindow } from './shared-preload';
import type { LinkedDiagnostics } from './hub-diagnostics';

type Fields = Record<string, unknown>;
type Cursor = { library: string; rev: number; hashes: Record<string,string>; ids: string[]; preferences?: Fields; queueResetRev?:number; queueRev?:number };
type Delta = { library:string; since:number; changes:Fields; events:FeedbackRow[]; removed:string[]; queueCleared:boolean; queueBaseRev:number };
type Reply = { rev:number; records:Fields; feedback:FeedbackRow[]; deleted:string[]; conflicts:string[]; queueCleared?:boolean; queueResetRev?:number; queueRev?:number; queueClearRejected?:boolean };
type PhoneUpdate = {library:string; sources:SourceUpdate; profile?:PhoneProfile; preloadWindow?:PreloadWindow|null};
export type SyncStatus = { changed:boolean; rev:number; conflicts:string[]; phone?:PhoneUpdate; queueCleared?:boolean; queueResetRev?:number; queueRev?:number; queueChanged?:boolean; queuePending?:boolean; committedQueue?:{count:number;order:string} };
const cursorKey = 'hub_cursor_v1';
const keys = ['mood_manual','mood_log','favourite_artists','saved_dates','saved_tags','list_tracks'];
const switches = ['mood_queue','prefer_explicit','mood_lead','rank_v2','include_unofficial','discover_while_listening',
  'queue_auto_clear','audio','local_mix','windows_preload','sample_mode'];
const pending = new WeakMap<Store,Promise<SyncStatus>>();
const unsent = new WeakMap<Store,LinkedDiagnostics>();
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
  for (const [key,min,max] of [['daily_mb',5,2000],['request_mb',2,200],['preload_count',1,500],['cache_gb',0.25,20],['dl_parallel',0,6]] as const) {
    const n = s[key];
    if (typeof n === 'number' && n >= min && n <= max &&
        (!['preload_count','dl_parallel'].includes(key) || Number.isInteger(n))) out[key] = n;
  }
  if (s.preload_target === 'all' || s.preload_target === 'count') out.preload_target=s.preload_target;
  if (s.listening_targets) out.listening_targets = listeningTargets(s.listening_targets);
  if (s.import_pauses) out.import_pauses = importPauses(s.import_pauses);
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
  if (typeof s.dj_intensity === 'number' && Number.isFinite(s.dj_intensity) && s.dj_intensity > 0) out.dj_intensity = Math.max(1, clampSlider(s.dj_intensity));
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
  let marker=store.peek<{library:string}>('hub_queue_clear');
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
  const delta={library,since:cursor.rev,changes,events,removed,queueCleared,queueBaseRev:cursor.queueRev??0};
  const reply=await send(delta);
  if(!Number.isSafeInteger(reply.rev)||reply.rev<cursor.rev)throw Error('Invalid music server response');
  let queueRev=cursor.queueRev, resetRevision=cursor.queueResetRev;
  let reset=false,queueChanged=false,queuePending=false;
  // A queue has its own acknowledged base. Never advance the library cursor
  // past an unresolved playlist, or hold the queue back because of one.
  const acceptQueue=async (answer:Reply,ownClear:boolean)=>{
    const revision=answer.queueRev;
    if(answer.conflicts.includes('queue')||(!answer.queueCleared&&revision===undefined))return;
    if(revision!==undefined&&(!Number.isSafeInteger(revision)||revision<(queueRev??0)||revision>answer.rev))
      throw Error('Invalid queue revision');
    const resetRev=answer.queueCleared ? answer.queueResetRev??answer.rev : 0;
    if(answer.queueCleared&&(!Number.isSafeInteger(resetRev)||resetRev<1||resetRev>(revision??answer.rev)))
      throw Error('Invalid queue reset');
    const foreignReset=!!answer.queueCleared&&(!ownClear||answer.queueClearRejected)&&resetRev>(resetRevision??cursor.rev);
    const incoming=Object.hasOwn(answer.records,'queue');
    const q=answer.records.queue as {seeds:Fields[];result:Fields|null;playlist:unknown}|null;
    // Work on a private map. Replies can share records with a caller's delta.
    answer.records={...answer.records};
    delete answer.records.queue;
    if(incoming && q!==null && (!q||!Array.isArray(q.seeds)||(q.result&&!Array.isArray(q.result.items))))
      throw Error('Invalid queue');
    if(!incoming&&(foreignReset||answer.queueClearRejected))throw Error('Missing queue snapshot');
    const replace=foreignReset || (incoming&&!same(values.queue??null,q));
    if(replace){
      const applied=await store.applyLinkedQueue(q,library,()=>{
        // A later clear or a tap made during the exchange belongs to a new
        // delta against the original base, not to the remote snapshot.
        if(store.peek('hub_queue_clear')!==marker || (!foreignReset&&!same(fields(store).queue,values.queue)))return false;
        if(foreignReset){
          beforeReset?.();
          store.drop('queue_saved');
          store.drop('last_pool');
          store.drop('discovery_events');
        }
        return true;
      });
      if(!applied){queuePending=true;return}
      if(foreignReset)reset=true;
      queueChanged=true;
      const actual=applied.seeds.length || applied.result ? applied : null;
      if(actual){values.queue=actual;prints.queue=(await hashes({queue:actual},true)).queue!}
      else {delete values.queue;delete prints.queue}
    }
    // Acknowledging the old snapshot must never consume a newer clear or
    // mark a new local edit as already sent.
    if(ownClear && (answer.queueCleared||answer.queueClearRejected) && store.peek('hub_queue_clear')===marker){
      store.drop('hub_queue_clear');
      marker=undefined;
    }
    if(answer.queueCleared)resetRevision=resetRev;
    queueRev=revision;
  };
  await acceptQueue(reply,queueCleared);
  const queueStatus=()=>({
    ...(queueRev!==undefined?{queueRev}:{}),...(queueChanged?{queueChanged:true}:{}),
    ...(queuePending?{queuePending:true}:{}),...(reset?{queueCleared:true,queueResetRev:resetRevision}:{}),
  });
  const blocked=async (conflicts:string[]):Promise<SyncStatus>=>{
    if(queueRev!==cursor.queueRev||resetRevision!==cursor.queueResetRev||queueChanged){
      const hashesAfter={...cursor.hashes};
      if(prints.queue)hashesAfter.queue=prints.queue;else delete hashesAfter.queue;
      await store.put(cursorKey,{...cursor,hashes:hashesAfter,queueRev,queueResetRev:resetRevision});
      await store.flush();
    }
    return {changed:queueChanged,rev:cursor.rev,conflicts,...queueStatus()};
  };
  if(queuePending)return blocked(reply.conflicts);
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
    const next=await send({library,since:reply.rev,changes:overwrite,events:[],removed:[],queueCleared:false,queueBaseRev:queueRev??0});
    if(!Number.isSafeInteger(next.rev)||next.rev<reply.rev)throw Error('Invalid music server response');
    await acceptQueue(next,false);
    if(next.conflicts.length||queuePending) return blocked(next.conflicts);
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
  let changed=queueChanged||updates.length>0;
  const incoming:FeedbackRow[]=[];
  for(const e of reply.feedback){
    if(!present.has(e.event_id)&&!known.has(e.event_id)){
      incoming.push(e);
      present.add(e.event_id);changed=true;
    }
  }
  if(incoming.length)await store.addSyncedEvents(incoming);
  if(reply.deleted.length){
    const orphaned=store.dropSyncedEvents(new Set(reply.deleted));
    if(orphaned.size && store.peek('import_meta')){
      for(const list of parsePlaylists(store.peek('playlists')))for(const entry of list.entries)orphaned.delete(entry.key);
      const meta=store.get<Fields>('import_meta')!;
      for(const key of orphaned)delete meta[key];
      await store.put('import_meta',meta);
    }
    for(const id of reply.deleted)present.delete(id);
    changed=true;
  }
  if(reply.rev!==cursor.rev||!cursor.preferences||updates.length||events.length||removed.length||queueChanged||queueRev!==cursor.queueRev||resetRevision!==cursor.queueResetRev){
    await store.put(cursorKey,{library,rev:reply.rev,hashes:updates.length?await hashes(values):prints,ids:[...present],preferences:values.preferences??{},queueRev,queueResetRev:resetRevision});
    await store.flush();
  }
  return {changed,rev:reply.rev,conflicts:[],...queueStatus()};
}
type LinkInfo = {linkMbps?:number;library:string;connected:boolean;preload?:boolean;web?:boolean;viewer?:boolean;automatic?:boolean};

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
  const order = readOrder(link.library);
  const plan = update.preloadWindow;
  if (link.preload && !order.pending && plan && validWindow(plan, plan.queueRev, order.version)) {
    publishWindow(link.library, plan);
  } else if (plan === null || !link.preload) publishWindow(link.library, null);
  if (update.profile) receiveProfile(link.library, update.profile);
}

export function syncHub(store:Store,resolve?:unknown,discovering=false,diagnostics?:LinkedDiagnostics,beforeReset?:()=>void,
    queueProbe?:{count:number;order:string},queueTracks?:(library:string)=>readonly Track[]){
  if(diagnostics?.library && Array.isArray(diagnostics.events)){
    const old=unsent.get(store);
    const previous=old?.library===diagnostics.library ? old.events : [];
    unsent.set(store,{library:diagnostics.library,events:[...previous,...diagnostics.events].slice(-50)});
  }
  const existing=pending.get(store);if(existing)return existing;
  const work=(async()=>{
    const info=await hubRequest<LinkInfo>('info');
    if (accountScope && info.library!==accountScope) throw Error('Music server link changed');
    if (typeof window!=='undefined' && window.AirwaveNative?.libraryScope && window.AirwaveNative.libraryScope()!==accountScope)
      throw Error('Music server link changed');
    const automatic=info.automatic!==false && (()=>{
      try{return localStorage.getItem('jplay.auto-sync.'+info.library)!=='off'}catch{return true}
    })();
    const library=info.connected&&automatic&&(info.preload || info.web) ? info.library : '';
    requestSources(library);
    if(!info.connected||!automatic||unsent.get(store)?.library!==info.library)unsent.delete(store);
    if(!info.connected||!info.library)throw Error('Connect a music server first');
    const publish=typeof window!=='undefined'&&window.AirwaveNative?.docker ? cachedSources(store) : [];
    const phone=typeof window!=='undefined' && window.AirwaveNative?.hubAvailable?.();
    const desktop=typeof window!=='undefined' && window.AirwaveNative?.desktopHub;
    let plan: QueueAudioPlan | undefined;
    let windowReply: PreloadWindow | undefined;
    let radio=await beginRadioSync(info.library,!!phone);
    const send=async (delta:Delta)=>{
      if (library && !activeSources(library)) throw Error('Music server link changed');
      const order=beginOrderSync(info.library);
      const nativeProfile=phone || (typeof window!=='undefined' && window.AirwaveNative?.desktopHub);
      const avatar=nativeProfile ? phoneProfile(info.library) : undefined;
      // Keep a failed batch for the next call, scoped to the same pairing.
      // Any diagnostics arriving while sending belong to the next exchange.
      const batch=unsent.get(store);
      const events=automatic&&batch?.library===info.library?batch.events:[];
      const reply=await hubRequest<Reply & SourceUpdate & {preloadWindow?:PreloadWindow;preloadNetwork?:PreloadNetwork;queueAudio?:QueueAudioPlan;profile?:PhoneProfile;radio?:RadioReply;queueOrder?:QueueOrder}>('sync',{
        queueOrder:order.delta,
        ...(queueProbe?{queueProbe}:{}),
        ...(events.length?{diagnostics:events,diagnosticsPlatform:phone?'android':'windows'}:{}),
        ...(radio?{radio:radio.delta}:{}),
        ...(nativeProfile?{profileIcon:avatar?.png||avatar?.jpeg?avatar.avatar:''}:{}),
        ...delta,preferencesVersion:3,
        queueWork:phone ? {automatic,preload:!!info.preload,discovering} :
          info.web && typeof info.viewer==='boolean' && typeof window!=='undefined' && (window.AirwaveNative?.account || window.AirwaveNative?.desktopHub) ?
            {automatic,preload:automatic,discovering} : {discovering},
        ...(library ? requestSources(library) : {}),...(publish.length?{cachedSources:publish}:{}),
      });
      if (library && !activeSources(library)) throw Error('Music server link changed');
      if(events.length){
        const current=unsent.get(store);
        if(current===batch)unsent.delete(store);
        else if(current?.library===info.library)current.events=current.events.filter(line=>!events.includes(line));
      }
      // Order has its own server version. An unrelated playlist conflict
      // must not suppress a shuffle, even on a preferences retry.
      if(!reply.conflicts.includes('queue')||reply.queueCleared)order.receive(reply.queueOrder);
      if(nativeProfile && reply.profile)receiveProfile(info.library,reply.profile);
      receiveSources(library,reply);
      windowReply = reply.preloadWindow;
      const network=reply.preloadNetwork;
      const localFirst=preferLocal(info.linkMbps,network);
      plan=desktop&&network ? {enabled:true,songs:network.songs,desktop:true,localFirst} :
        reply.queueAudio && {...reply.queueAudio,localFirst};
      if(radio){
        await radio.receive(reply.radio);
        radio=undefined;
      }
      return reply;
    };
    let status=await exchange(store,info.library,send,resolve,beforeReset);
    if(status.queuePending){
      // One immediate retry reconciles the new tap with the original base.
      // Keep the first refresh if the retry only acknowledged an edit.
      const next=await exchange(store,info.library,send,resolve,beforeReset);
      if(status.changed)next.changed=true;
      if(status.queueChanged)next.queueChanged=true;
      if(status.queueCleared && !next.queueCleared){next.queueCleared=true;next.queueResetRev=status.queueResetRev}
      status=next;
    }
    if(phone && status.changed) {
      try {
        if(status.queueCleared)localStorage.setItem('jplay.library-reset.'+info.library,String(status.queueResetRev));
        else localStorage.setItem('jplay.library-revision.'+info.library,String(Math.max(status.rev,status.queueRev??0)));
      } catch { /* foreground refresh still runs */ }
    }
    // Commit the window only after the queue transaction, including a
    // possible second exchange. A conflict or newer local edit takes priority.
    const settled = automatic && !status.queuePending && !status.conflicts.includes('queue');
    const order = readOrder(library);
    const shared = library && settled && !order.pending &&
      validWindow(windowReply, status.queueRev, order.version) ? windowReply! : null;
    if (library && !activeSources(library)) throw Error('Music server link changed');
    if (library) publishWindow(library, shared);
    if (queueTracks) {
      // A phone view can share this request with a service which already
      // consumed the change. Describe the committed queue even on a no-op.
      try {
        const tracks=settled && (queueProbe || phone || (desktop && plan)) ? queueTracks(info.library) : undefined;
        if (tracks) status.committedQueue = queueFingerprint(tracks.map(t=>t.key).join('\n'));
        if (phone || desktop) {
          const priority = shared ? plannedTracks(shared, tracks ?? []) : tracks;
          const policy = plan && shared ? {...plan, songs:shared.target} : plan;
          phoneQueueAudio.update(settled && (info.preload || desktop) ? library : '', policy, () => priority ?? []);
        }
      } catch { if (phone || desktop) phoneQueueAudio.reset(); } // Optional work must not fail a completed sync.
    }
    if (phone) status.phone={library:info.library,sources:sourceSnapshot(library),profile:phoneProfile(info.library),preloadWindow:shared};
    return status;
  })().finally(()=>pending.delete(store));
  pending.set(store,work);
  return work;
}
