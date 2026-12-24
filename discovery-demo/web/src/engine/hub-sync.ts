import { hubRequest } from './downloads';
import { parsePlaylists } from './playlists';
import type { FeedbackRow, Store } from './store';
import { cachedSources, receiveSources, requestSources, type SourceUpdate } from './hub-sources';

type Fields = Record<string, unknown>;
type Cursor = { library: string; rev: number; hashes: Record<string,string>; ids: string[] };
type Delta = { library:string; since:number; changes:Fields; events:FeedbackRow[]; removed:string[] };
type Reply = { rev:number; records:Fields; feedback:FeedbackRow[]; deleted:string[]; conflicts:string[] };
export type SyncStatus = { changed:boolean; rev:number; conflicts:string[] };
const cursorKey = 'hub_cursor_v1';
const keys = ['mood_manual','mood_log','favourite_artists','saved_dates','saved_tags','list_tracks'];
const prefs = ['adventurous','newness','popularity','mood_queue','active_algorithm','algorithms','prefer_explicit','similar_percent',
  'queue_size','mood_plan','mood_lead','genre_run_limit','rank_v2','include_unofficial','discover_while_listening'];
const pending = new WeakMap<Store,Promise<SyncStatus>>();
function fields(store: Store) {
  const data: Fields = {};
  for (const key of keys) if (store.peek(key) != null) data[key]=store.get(key);
  const settings = store.get<Fields>('settings') ?? {};
  const preferences = Object.fromEntries(prefs.filter(k=>k in settings).map(k=>[k,settings[k]]));
  if (Object.keys(preferences).length) data.preferences=preferences;
  for (const list of parsePlaylists(store.get('playlists'))) data['playlist:'+list.id]=list;
  const seeds = store.seeds(), result = store.get<Fields>('last_result');
  if (seeds.length || (result && !result.sample)) {
    data.queue={ seeds, result:result?.sample ? null : result??null, playlist:store.get('queue_playlist')??null };
  }
  return data;
}
async function hashes(values: Fields) {
  const entries = await Promise.all(Object.entries(values).map(async ([k,v])=>{
    const bytes = new TextEncoder().encode(JSON.stringify(v));
    const digest = await crypto.subtle.digest('SHA-256',bytes);
    return [k,Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')] as const;
  }));
  return Object.fromEntries(entries);
}
export async function exchange(store: Store, library: string, send:(d:Delta)=>Promise<Reply>, resolve?:unknown):Promise<SyncStatus> {
  const old = store.get<Cursor>(cursorKey);
  const cursor:Cursor = old?.library===library ? old : {library,rev:0,hashes:{},ids:[]};
  const values=fields(store), feedback=store.feedback(), prints=await hashes(values);
  const changes: Fields={};
  for(const key of new Set([...Object.keys(cursor.hashes),...Object.keys(prints)])){
    if(prints[key]!==cursor.hashes[key]) changes[key]=values[key]??null;
  }
  const known=new Set(cursor.ids), present=new Set(feedback.map(e=>e.event_id));
  const events=feedback.filter(e=>!known.has(e.event_id));
  const removed=cursor.ids.filter(id=>!present.has(id));
  const delta={library,since:cursor.rev,changes,events,removed};
  const reply=await send(delta);
  if(!Number.isSafeInteger(reply.rev)||reply.rev<cursor.rev)throw Error('Invalid music server response');
  const conflict = reply.conflicts;
  if(conflict.length && resolve!=='server' && resolve!=='local') return {changed:false,rev:cursor.rev,conflicts:conflict};
  if(conflict.length && resolve==='local'){
    const overwrite=Object.fromEntries(conflict.map(k=>[k,changes[k]]));
    const next=await send({library,since:reply.rev,changes:overwrite,events:[],removed:[]});
    if(next.conflicts.length) return {changed:false,rev:cursor.rev,conflicts:next.conflicts};
    Object.assign(reply.records,next.records);
    reply.feedback.push(...next.feedback);reply.deleted.push(...next.deleted);reply.rev=next.rev;
  }
  const updates=Object.entries(reply.records).filter(([k,v])=>JSON.stringify(values[k]??null)!==JSON.stringify(v));
  // A queue edit made while the request was in flight must make the next delta.
  const latest=fields(store);
  for(const [key] of updates)if(JSON.stringify(latest[key])!==JSON.stringify(values[key])){
    return {changed:false,rev:cursor.rev,conflicts:[key]};
  }
  const lists=new Map(parsePlaylists(latest.playlists??store.get('playlists')).map(l=>[l.id,l]));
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
      const settings=store.get<Fields>('settings')??{};
      const incoming=(value??{}) as Fields;
      for(const k of prefs)if(Object.hasOwn(incoming,k))settings[k]=incoming[k];else delete settings[k];
      await store.put('settings',settings);
    }else if(keys.includes(key)){
      if(value===null)store.drop(key);else await store.put(key,value);
    }
    if(value===null)delete values[key];else values[key]=value;
  }
  if(listChanged)await store.put('playlists',Array.from(lists.values()));
  let changed=updates.length>0;
  for(const e of reply.feedback){
    if(!present.has(e.event_id)&&!known.has(e.event_id)){
      const {duration,coverage,medium,session,origin,confidence}=e;
      await store.addFeedback(e.event_id,e.key,e.kind,e.artist,e.track,e.listened,e.ts,{duration,coverage,medium,session,origin,confidence});
      present.add(e.event_id);changed=true;
    }
  }
  if(reply.deleted.length){
    store.dropSyncedEvents(new Set(reply.deleted));
    for(const id of reply.deleted)present.delete(id);
    changed=true;
  }
  if(reply.rev!==cursor.rev||!old||updates.length||events.length||removed.length){
    await store.put(cursorKey,{library,rev:reply.rev,hashes:updates.length?await hashes(values):prints,ids:[...present]});
    await store.flush();
  }
  return {changed,rev:reply.rev,conflicts:[]};
}
export function syncHub(store:Store,resolve?:unknown){
  const existing=pending.get(store);if(existing)return existing;
  const work=(async()=>{
    const info=await hubRequest<{library:string;connected:boolean;preload?:boolean}>('info');
    const library=info.connected&&info.preload ? info.library : '';
    const request=requestSources(library);
    if(!info.connected||!info.library)throw Error('Connect a music server first');
    const publish=typeof window!=='undefined'&&window.AirwaveNative?.docker ? cachedSources(store) : [];
    return exchange(store,info.library,async delta=>{
      const reply=await hubRequest<Reply & SourceUpdate>('sync',{
        ...delta,...request,...(publish.length?{cachedSources:publish}:{}),
      });
      receiveSources(library,reply);
      return reply;
    },resolve);
  })().finally(()=>pending.delete(store));
  pending.set(store,work);
  return work;
}
