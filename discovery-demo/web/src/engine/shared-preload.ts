import type { Track } from '../api';

/** The committed queue and the playback cursor are independent of cache
 * ownership. This projection never contains URLs, bytes or device state. */
export type PreloadWindow = {
  current: string | null;
  keys: string[];
  target: number;
  ready: number;
  queueRev: number;
  orderVersion: number;
};
const key = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512;
const revision = (v: number) => Number.isSafeInteger(v) && v >= 0;

export function windowKeys(plan: PreloadWindow): string[] {
  return plan.current ? [plan.current, ...plan.keys] : plan.keys;
}
export function validWindow(plan: PreloadWindow | undefined, rev: number | undefined, version: number) {
  if (!plan || plan.queueRev !== rev || !revision(plan.queueRev) ||
      !revision(plan.orderVersion) || plan.orderVersion !== version ||
      !(plan.current === null || key(plan.current)) || !Array.isArray(plan.keys) ||
      plan.keys.length > 10000 || !plan.keys.every(key) ||
      !revision(plan.ready) || plan.ready > plan.target) return false;
  const keys = windowKeys(plan);
  return keys.length === plan.target && new Set(keys).size === keys.length;
}

/** Match by key inside the committed library. Never borrow a later song to
 * complete a partial response, or let an old sync undo a new selection. */
export function plannedTracks<T extends Pick<Track,'key'>>(plan: PreloadWindow | null,
    tracks: readonly T[], selection?: string | null): T[] | null {
  if (!plan || (selection && plan.current !== selection)) return null;
  const byKey = new Map(tracks.map(t => [t.key,t]));
  const out:T[] = [];
  for (const k of windowKeys(plan)) {
    const t = byKey.get(k);
    if (!t) return null;
    out.push(t);
  }
  return out;
}

/** Only the delivery projection changes. Keep the full history for sync and
 * recommendations, and keep explicit play/Back actions in the current round. */
export function playbackHistory(history: ReadonlySet<string>, keys: readonly string[],
    round?: ReadonlySet<string>): ReadonlySet<string> {
  if (!keys.length || !history.size) return history;
  const filtered = new Set(history);
  for (const key of keys) if (!round?.has(key)) filtered.delete(key);
  return filtered;
}

/** Move the committed cursor in front of prior plays without editing the
 * visible queue. Use a projection only after every nominated key has landed. */
export function committedRows<T extends {track: Pick<Track,'key'>}>(rows: T[], keys: readonly string[]) {
  if (!keys.length) return rows;
  const byKey = new Map(rows.map(r => [r.track.key, r]));
  const result:T[] = [];
  for (const key of keys) {
    const row = byKey.get(key);
    if (!row) return rows;
    result.push(row);
    byKey.delete(key);
  }
  return result.concat([...byKey.values()]);
}

let active = '';
let snapshot: PreloadWindow | null = null;
const listeners = new Set<() => void>();
export function subscribeWindow(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function sharedWindow(library: string) {
  return active && library === active ? snapshot : null;
}
/** The service has one active library per JS context and no React account menu. */
export function serviceWindow() { return snapshot; }
export function publishWindow(library: string, next: PreloadWindow | null) {
  const previous = sharedWindow(library);
  if (previous && next && (next.queueRev < previous.queueRev || next.orderVersion < previous.orderVersion)) return;
  if (active === library && JSON.stringify(previous) === JSON.stringify(next)) return;
  active = library;
  snapshot = next;
  for (const fn of listeners) fn();
}
