import { readySources } from './ready-source';
import { localLibrary, sourceUrlFor } from './local-audio';
import type { Track } from '../api';
import type { Store } from './store';

type Pair = [string, string];
export type SourceUpdate = { cachedSources?: Pair[]; sourceVersion?: string };
// Only public track identifiers can travel with a sync. Never share signed
// streaming URLs, local file paths, private SoundCloud links or credentials.
export function shareable(url: unknown): url is string {
  return typeof url === 'string' && url.length <= 500 &&
    (/^https:\/\/(music\.|www\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url) ||
     /^https:\/\/(www\.)?soundcloud\.com\/[\w-]+\/[\w-]+$/.test(url));
}

export function cachedSources(store: Store): Pair[] {
  const queue = store.peek<{items?: {track?: Track}[]}>('last_result');
  const tracks = new Map<string, Track>();
  // A visible starting song may have a resolved local URL without a result row.
  for (const seed of store.seeds()) {
    if (typeof seed.key === 'string') tracks.set(seed.key,seed as unknown as Track);
  }
  for (const {track} of queue?.items ?? []) if (track?.key) tracks.set(track.key,track);
  for (const [key,track] of Object.entries(store.peek<Record<string,Track>>('list_tracks') ?? {})) if (!tracks.has(key)) tracks.set(key,track);
  const pairs: Pair[] = [];
  for (const [key,track] of tracks) {
    if (!key || key.length>512 || String(track?.provider)==='imported') continue;
    const direct = track?.provider === 'ytmusic' ? sourceUrlFor(track.platform_id) : track?.url;
    const url = [readySources.get(key),direct].find(candidate=>shareable(candidate) && localLibrary.status(candidate)==='ready');
    if (url) pairs.push([key, url]);
    if (pairs.length === 1000) break;
  }
  return pairs;
}

// Only a hint for the current link. Never mark the phone's local cache ready.
let active = '', version = '';
const hints = new Map<string, string>();
const listeners = new Set<(before:ReadonlyMap<string,string>)=>void>();
export function onHubSources(fn:(before:ReadonlyMap<string,string>)=>void) {
  listeners.add(fn);
  return ()=>{ listeners.delete(fn); };
}
export function sourceSnapshot(library: string): SourceUpdate {
  return library && active===library ? {cachedSources:[...hints],sourceVersion:version} : {};
}
export function requestSources(library: string) {
  if (active !== library) {
    const before = new Map(hints);
    active = library;
    version = '';
    hints.clear();
    if (before.size) for (const fn of listeners) fn(before);
  }
  return library ? { wantSources: version || true } : {};
}
export function receiveSources(library: string, reply: SourceUpdate) {
  if (!library || active !== library || !Array.isArray(reply.cachedSources)) return;
  if (version && version === reply.sourceVersion) return;
  const before = new Map(hints);
  hints.clear();
  for (const pair of reply.cachedSources.slice(0, 1000)) {
    if (!Array.isArray(pair)) continue;
    const [key, url] = pair;
    if (typeof key === 'string' && key && key.length <= 512 && shareable(url)) hints.set(key, url);
  }
  version = typeof reply.sourceVersion==='string' ? reply.sourceVersion : '';
  if (before.size !== hints.size || [...hints].some(([key,url])=>before.get(key)!==url)) {
    for (const fn of listeners) fn(before);
  }
}
// A current, server-confirmed source is playable via the native range proxy.
// It must never become a record of a file stored on the phone.
export function hubStream(key:string):string|undefined {
  if (typeof window==='undefined' || window.AirwaveNative?.docker ||
      !window.AirwaveNative?.hubAvailable?.() || window.navigator.onLine===false) return;
  return hints.get(key);
}
if (typeof window!=='undefined') window.addEventListener('offline',()=>{
  if(window.AirwaveNative?.hubAvailable?.()) requestSources('');
});
export function hubSource(key: string) { return hints.get(key) ?? null; }
