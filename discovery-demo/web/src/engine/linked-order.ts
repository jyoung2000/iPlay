import type { RecItem } from '../api';
import { restoreOrder } from './shuffle-order';

export type QueueOrder = { version: number; keys?: string[] };
type Snapshot = { version: number; keys: string[]; pending?: boolean };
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

export function editOrder(library:string, keys:string[],notify=true) {
  if (!library || !valid(keys)) return;
  save(library, {version:readOrder(library).version, keys, pending:true});
  if(notify)window.dispatchEvent(new Event('jplay-queue-edited'));
}

export function beginOrderSync(library:string) {
  const before = readOrder(library);
  const delta:QueueOrder = {version:before.version, ...(before.pending ? {keys:before.keys} : {})};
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
      save(library, {version:reply.version,keys:reply.keys ?? before.keys});
    }
  }};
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
