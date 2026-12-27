import type { RepeatMode } from '../util';
import type { RecItem, Track } from '../api';
import { matchRecordings } from './identity';
import { pickedCount, playbackRows } from './queue-context';
import { restoreOrder } from './shuffle-order';

export function queueFingerprint(queueIdentity: string) {
  // Inexpensive comparison only. Never use this value for identity, access
  // control or conflict resolution. No titles or track keys enter the logs.
  let hash=2166136261, count=queueIdentity?1:0;
  for(let i=0;i<queueIdentity.length;i++){
    const c=queueIdentity.charCodeAt(i);
    if(c===10)count++;
    hash=Math.imul(hash^c,16777619);
  }
  return {count,order:(hash>>>0).toString(16).padStart(8,'0')};
}

type Controls = { shuffle?: boolean; repeat?: RepeatMode };
export type QueueOrder = Controls & { version: number; keys?: string[] };
function controls(value:Controls):Controls {
  const result:Controls={};
  if (typeof value.shuffle === 'boolean') result.shuffle=value.shuffle;
  if (value.repeat && ['off','one','once','twice'].includes(value.repeat)) result.repeat=value.repeat;
  return result;
}
type Snapshot = Controls & { version: number; keys: string[]; pending?: boolean };
const signal = 'jplay-queue-order';
const storageKey = (library:string) => 'jplay.queue-order.' + library;
const empty: Snapshot = { version: 0, keys: [] };
let last: { library: string; raw: string | null; value: Snapshot } | undefined;

function valid(keys: unknown): keys is string[] {
  return Array.isArray(keys) && keys.length <= 10000 &&
    keys.every(k => typeof k === 'string' && k.length > 0 && k.length <= 512) &&
    new Set(keys).size === keys.length;
}

// Android's playback service and foreground page share origin storage.
// The Docker shell isolates this storage per signed-in tab.
export function readOrder(library: string): Snapshot {
  if (!library) return empty;
  try {
    const raw = localStorage.getItem(storageKey(library));
    if (last && last.library === library && last.raw === raw) return last.value;
    const data = raw && JSON.parse(raw);
    const value = data && Number.isSafeInteger(data.version) && data.version >= 0 && valid(data.keys) ? data : empty;
    last = { library, raw, value };
    return value;
  } catch { return empty; }
}

export function subscribeOrder(fn: () => void) {
  const storage = (e:StorageEvent) => { if (e.key?.startsWith('jplay.queue-order.')) fn(); };
  window.addEventListener(signal, fn);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(signal, fn); window.removeEventListener('storage', storage); };
}

function save(library:string, value:Snapshot) {
  try { localStorage.setItem(storageKey(library), JSON.stringify(value)); }
  catch { return; }
  window.dispatchEvent(new Event(signal));
}

export function editRepeat(library:string, repeat:RepeatMode) {
  if (!library || repeat==='all') return;
  const current=readOrder(library);
  if (current.repeat===repeat) return;
  save(library, {...current, repeat, pending:true});
  window.dispatchEvent(new Event('jplay-queue-edited'));
}

export function editOrder(library:string, keys:string[],notify=true, shuffle=keys.length>0) {
  if (!library || !valid(keys)) return;
  const {version,repeat}=readOrder(library);
  save(library, {version, keys, pending:true, ...(shuffle && !keys.length ? {shuffle:true} : {}), ...(repeat ? {repeat} : {})});
  if(notify)window.dispatchEvent(new Event('jplay-queue-edited'));
}

export function beginOrderSync(library:string) {
  const before = readOrder(library);
  const delta:QueueOrder = {version:before.version, ...(before.pending ? {keys:before.keys,...controls(before)} : {})};
  return {delta, receive(reply?:QueueOrder) {
    if (!reply || !Number.isSafeInteger(reply.version) || reply.version < before.version ||
        (reply.version === before.version && !before.pending)) return;
    const current = readOrder(library);
    if (current.version !== before.version) return;
    // A second tap in flight belongs to the next exchange, even if the first
    // one was accepted. Only advance its base version.
    if (current.pending && JSON.stringify(current) !== JSON.stringify(before)) {
      save(library, {...current,version:reply.version});
    } else if (valid(reply.keys) || reply.version === before.version) {
      save(library, {version:reply.version,keys:reply.keys ?? before.keys,
        ...controls(reply.keys ? reply : before)});
    }
  }};
}

function missingSeeds(rows:RecItem[],seeds:Track[]){
  if(!seeds.length)return [];
  // A whole saved playlist can already be present. Resolve identical keys
  // in one pass before comparing recording metadata across providers.
  const keys=new Set(rows.map(row=>row.track.key));
  return seeds.filter(t=>!keys.has(t.key)&&!rows.some(row=>matchRecordings(row.track as never,t as never).verdict==='same'));
}

/** The phone, browser and background car player must build the same list
 * before applying the saved shuffle. Include playlist seeds and manual picks. */
export function linkedPlaylistRows(rows:RecItem[],seeds:Track[],playlist:boolean):RecItem[] {
  if(!playlist)return rows;
  const own=new Set(seeds.map(t=>t.key));
  const head=rows.slice(0,pickedCount(rows));
  const remaining=missingSeeds(head,seeds);
  return [...head,...playbackRows(remaining),...rows.slice(head.length).filter(row=>!own.has(row.track.key))];
}

export function linkedQueueBase(rows:RecItem[],seeds:Track[]):RecItem[] {
  const missing=missingSeeds(rows,seeds);
  const head=pickedCount(rows);
  return [...rows.slice(0,head),...playbackRows(missing),...rows.slice(head)];
}

/** Use the persisted pick relationships, even if one device is paused on a
 * different song. Removed keys vanish and new discoveries append in order. */
export function linkedRows(base:RecItem[], keys:readonly string[]) {
  if (!keys.length) return base;
  const fixed = new Set(keys);
  if (!base.some(r => fixed.has(r.track.key))) return base;
  const sorted = restoreOrder(base,keys);
  const children = new Map<string,RecItem[]>();
  const present = new Set(base.map(r=>r.track.key));
  for (const row of base) {
    const parent = row.queuedAfter;
    if (!parent || !present.has(parent)) continue;
    const run = children.get(parent) ?? [];
    run.push(row);
    children.set(parent,run);
  }
  const seen = new Set<string>(), out:RecItem[] = [];
  function add(row:RecItem) {
    const stack=[row];
    while (stack.length) {
      const next=stack.pop()!;
      if (seen.has(next.track.key)) continue;
      seen.add(next.track.key);
      out.push(next);
      const run=children.get(next.track.key);
      if (run) for(let i=run.length-1;i>=0;i--) stack.push(run[i]!);
    }
  }
  for (const row of base) if (row.pickedFirst) add(row);
  for (const row of sorted) if (!row.queuedAfter || !present.has(row.queuedAfter)) add(row);
  for (const row of sorted) add(row); // tolerate a malformed cycle
  return out.map((row,i)=>row.rank===i+1 ? row : {...row,rank:i+1});
}
