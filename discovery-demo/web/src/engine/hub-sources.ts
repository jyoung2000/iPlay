import { readySources } from './ready-source';
import { localLibrary } from './local-audio';
import type { Store } from './store';

type Pair = [string, string];
export type SourceUpdate = { cachedSources?: Pair[]; sourceVersion?: string };
// Only public track identifiers can travel with a sync. Never share signed
// streaming URLs, local file paths, private SoundCloud links or credentials.
function shareable(url: unknown): url is string {
  return typeof url === 'string' && url.length <= 500 &&
    (/^https:\/\/(music\.|www\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url) ||
     /^https:\/\/(www\.)?soundcloud\.com\/[\w-]+\/[\w-]+$/.test(url));
}

export function cachedSources(store: Store): Pair[] {
  const queue = store.peek<{items?: {track?: {key?: string}}[]}>('last_result');
  const keys = new Set(queue?.items?.map(row => row.track?.key) ?? []);
  for (const key of Object.keys(store.peek('list_tracks') ?? {})) keys.add(key);
  const pairs: Pair[] = [];
  for (const key of keys) {
    if (!key) continue;
    const url = readySources.get(key);
    if (shareable(url) && localLibrary.status(url) === 'ready') pairs.push([key, url]);
    if (pairs.length === 500) break;
  }
  return pairs;
}

// Only a hint for the current link. Never mark the phone's local cache ready.
let active = '', version = '';
const hints = new Map<string, string>();
export function requestSources(library: string) {
  if (active !== library) {
    active = library;
    version = '';
    hints.clear();
  }
  return library ? { wantSources: version || true } : {};
}
export function receiveSources(library: string, reply: SourceUpdate) {
  if (!library || active !== library || !Array.isArray(reply.cachedSources)) return;
  hints.clear();
  for (const pair of reply.cachedSources.slice(0, 500)) {
    if (!Array.isArray(pair)) continue;
    const [key, url] = pair;
    if (typeof key === 'string' && key && key.length <= 200 && shareable(url)) hints.set(key, url);
  }
  version = reply.sourceVersion ?? '';
}
export function hubSource(key: string) { return hints.get(key) ?? null; }
