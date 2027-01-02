import { readySources } from './ready-source';
import { publishWindow } from './shared-preload';
import { localLibrary, sourceUrlFor } from './local-audio';
import type { Track } from '../api';
import type { Store } from './store';

type Pair = [string, string];
const MAX_LINKED_SOURCES = 10_000;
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
  const links = readySources.snapshot();
  for (const [key,track] of tracks) {
    if (!key || key.length>512 || String(track?.provider)==='imported') continue;
    const direct = track?.provider === 'ytmusic' ? sourceUrlFor(track.platform_id) : track?.url;
    const url = [readySources.get(key,links),direct].find(candidate=>shareable(candidate) && localLibrary.verified(candidate));
    if (url && (!version || hints.get(key)!==url)) pairs.push([key, url]);
    if (pairs.length === MAX_LINKED_SOURCES) break;
  }
  return pairs;
}

// Only a hint for the current link. Never mark the phone's local cache ready.
let active = '', version = '', checkedAt = 0;
function linkedWeb() {
  return typeof window !== 'undefined' && window.AirwaveNative?.docker && window.AirwaveNative.linked;
}
// A suspended browser can miss an eviction or a new session. Ask the
// server for its complete verified mapping on wake, even at the same revision.
export function refreshLinkedSources() {
  if (linkedWeb() && active && active !== '@guest') version = '';
}
const hints = new Map<string, string>();
const listeners = new Set<(before:ReadonlyMap<string,string>)=>void>();
export function onHubSources(fn:(before:ReadonlyMap<string,string>)=>void) {
  listeners.add(fn);
  return ()=>{ listeners.delete(fn); };
}
export function activeSources(library:string) { return !!library && active === library; }
export function sourceSnapshot(library: string): SourceUpdate {
  return library && active===library ? {cachedSources:[...hints],sourceVersion:version} : {};
}
export function requestSources(library: string) {
  if (active !== library) {
    const before = new Map(hints);
    const previous = active;
    active = library;
    version = '';
    checkedAt = 0;
    publishWindow(library, null);
    hints.clear();
    if (previous && typeof window !== 'undefined' && window.AirwaveNative?.docker) localLibrary.resetServerFiles();
    if (before.size) for (const fn of listeners) fn(before);
  }
  if (checkedAt && (Date.now() < checkedAt || Date.now() - checkedAt >= 60_000)) refreshLinkedSources();
  return library ? { wantSources: version || true, wantAllSources: true } : {};
}
export function receiveSources(library: string, reply: SourceUpdate) {
  if (!library || active !== library || !Array.isArray(reply.cachedSources)) return;
  if (version && version === reply.sourceVersion && (reply.cachedSources.length || !hints.size)) return;
  if (linkedWeb() && window.AirwaveNative?.changingSession) return;
  const before = new Map(hints);
  hints.clear();
  for (const pair of reply.cachedSources.slice(0, MAX_LINKED_SOURCES)) {
    if (!Array.isArray(pair)) continue;
    const [key, url] = pair;
    if (typeof key === 'string' && key && key.length <= 512 && shareable(url)) hints.set(key, url);
  }
  version = typeof reply.sourceVersion==='string' ? reply.sourceVersion : '';
  // In the Docker client the linked account's range server is the
  // local player. A phone still has to verify its own device cache.
  if (version && typeof window !== 'undefined' && window.AirwaveNative?.docker &&
      library !== '@guest' && window.AirwaveNative.hubMode !== 'guest' && !window.AirwaveNative.changingSession) {
    checkedAt = Date.now();
    const held = new Set(hints.values());
    for (const [key,url] of before) if (hints.get(key) !== url) readySources.forget(key,url);
    localLibrary.acceptServerFiles(held);
    // Disappearing mappings may also mean a queue edit or the reply cap.
    // Verify the actual files before removing any readiness.
    const removed = [...new Set(before.values())].filter(url => !held.has(url));
    for (let i = 0; i < removed.length; i += 100) void localLibrary.checkHeld(removed.slice(i, i + 100));
  }
  if (before.size !== hints.size || [...hints].some(([key,url])=>before.get(key)!==url)) {
    for (const fn of listeners) fn(before);
  }
}
// Both Android bridges expose a constant capability. Crossing the synchronous
// WebView bridge per song blocks UI and service work on large queues. Cache
// only that capability, never connectivity, account state or a track URL.
const nativeHub = new WeakMap<NonNullable<Window['AirwaveNative']>, boolean>();
function supportsHub(bridge: Window['AirwaveNative']): boolean {
  if (!bridge) return false;
  const known = nativeHub.get(bridge);
  if (known !== undefined) return known;
  const supported = !!bridge.hubAvailable?.();
  nativeHub.set(bridge, supported);
  return supported;
}
// A current, server-confirmed source is playable via the native range proxy.
// It must never become a record of a file stored on the phone.
export function hubStream(key:string):string|undefined {
  const url = hints.get(key);
  if (!url || typeof window==='undefined' || window.AirwaveNative?.docker ||
      window.navigator.onLine===false || !supportsHub(window.AirwaveNative)) return;
  return url;
}
if (typeof window!=='undefined') window.addEventListener('offline',()=>{
  if(window.AirwaveNative?.hubAvailable?.()) requestSources('');
});
export function hubSource(key: string) {
  const url = hints.get(key);
  if (!url) return null;
  if (linkedWeb() && (window.AirwaveNative?.changingSession || !localLibrary.verified(url))) return null;
  return url;
}
