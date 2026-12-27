/**
 * QUEUE-RUNWAY-001 (owner, 2026-12-17): "ensure the findings and recommendations load frequently and has a system or
 * math to ensure the user never reaches the end of queue ... before the user is close to the end of the queue so they
 * aren't waiting on anything to download".
 *
 * The runway is the number of unheard songs the queue must hold ahead of the listener so that a top-up asked for NOW
 * lands (found, ranked, downloaded) before the last of them has played, even if the listener skips every one.
 *
 * Measured on the Android emulator (0.20.102/0.20.103): a listening top-up takes 60-180 s to find and rank; a song
 * downloads in 10-20 s on a phone (DL-FAST-002); a skip burns a song in about 10 s of pressing. So the worst-case
 * runway in songs is (find + first download) / skip = (180 + 20) / 10 = 20 songs. A listener playing songs through
 * (about 210 s each) needs one; the skip-proof number is the one that holds for both.
 *
 * Three things had let the queue run dry or wait on downloads before this:
 * - the preload window was positional (the first N rows of the list in RESULT order, heard rows included), so rows a
 *   top-up appended past N were never downloaded while the app was open, and heard rows held window slots;
 * - the background fill judged "enough candidates" by counting every row, heard or not, so with the app hidden it
 *   never asked again once the queue had reached N rows in total;
 * - the low-water mark was five songs, a figure from when a run took 30-60 s, with no account of skipping.
 */
import { LISTENING_LOW_WATER } from './discovery';

export const RUNWAY = {
  /** A listening top-up: ask to first ranked rows, worst measured. */
  findSeconds: 180,
  /** First new song's download on a phone, worst measured. */
  downloadSeconds: 20,
  /** How fast a listener can burn a song by skipping. */
  skipSeconds: 10,
} as const;

/** The share of a queue's songs that, once in the player, tops it up (AA-TOPUP-60-002). */
export const TOPUP_SHARE = 0.6;

/**
 * The unheard songs that must still be ahead when a top-up is asked for: the skip-proof lead, bounded so that
 * - it is never below the old five;
 * - it never asks before the owner's 60% rule would (AA-TOPUP-60-002: 55% of a 20-song queue played is refused), so
 *   for a queue of `queueSize` rows it is at most the 40% that rule leaves unplayed;
 * - it is at most half the preload count, so a listener who set a small count still hears most of it first.
 * For the default queue (100 preloaded, 100+ rows) that is 20 songs; for a 50-row queue, 19; for 20 rows, 8.
 */
export function runwayLowWater(preloadCount: number, queueSize: number = Number.POSITIVE_INFINITY): number {
  const skipProof = Math.ceil((RUNWAY.findSeconds + RUNWAY.downloadSeconds) / RUNWAY.skipSeconds);
  const count = Number.isFinite(preloadCount) && preloadCount > 0 ? preloadCount : 100;
  const byCount = Math.floor(count / 2);
  const byShare = Number.isFinite(queueSize) && queueSize > 0 ? Math.floor(queueSize * (1 - TOPUP_SHARE) + 1e-9) : skipProof;
  return Math.max(LISTENING_LOW_WATER, Math.min(skipProof, byCount, byShare));
}

/** A row selection begins an ordered walk. Keep the actual listen history
 * intact for discovery, sync and shuffle. Only reopen the selected suffix. */
export function orderedHistory(heard: ReadonlySet<string>, walk: readonly string[], current: string | null) {
  const at = current ? walk.indexOf(current) : -1;
  if (at < 0 || at === walk.length - 1) return heard;
  const skipped = new Set(heard);
  for (let i = at + 1; i < walk.length; i++) skipped.delete(walk[i]!);
  return skipped;
}

/**
 * The order the preloader should want songs in: the song playing, then the unheard songs in PLAY order (the order the
 * player will actually step through), then the heard ones. The preloader takes the first `preload_count` of what it
 * is given, so this is what makes the window follow the listener instead of the list's top.
 */
export function preloadOrder<T>(rows: readonly T[], keyOf: (row: T) => string, o: { currentKey: string | null; heard: ReadonlySet<string>; visibleHead?: boolean; sequential?: boolean; skipHeard?: boolean }): T[] {
  // Sequential playback walks the suffix even when history says a later
  // song has played before. Only shuffle prioritizes unheard rows globally.
  if (o.sequential) {
    const byKey = new Map<string,T>();
    for (const row of rows) {
      const key = keyOf(row);
      if (!byKey.has(key)) byKey.set(key,row);
    }
    const order = [...byKey.values()];
    const at = o.currentKey === null ? -1 : order.findIndex(row => keyOf(row) === o.currentKey);
    const rotated = at > 0 ? [...order.slice(at), ...order.slice(0,at)] : order;
    if (!o.skipHeard) return rotated;
    const fresh = (row:T) => keyOf(row) === o.currentKey || !o.heard.has(keyOf(row));
    return [...rotated.filter(fresh), ...rotated.filter(row => !fresh(row))];
  }
  const current: T[] = [];
  const ahead: T[] = [];
  const behind: T[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const k = keyOf(row);
    if (seen.has(k)) continue;
    seen.add(k);
    if (k === o.currentKey) current.push(row);
    else if (o.heard.has(k)) behind.push(row);
    else ahead.push(row);
  }
  // Before Play, the first visible row is the default selection even if it
  // was heard on another device. Do not bury it under the unheard window.
  if (o.visibleHead && !current.length && rows.length && behind[0]===rows[0]) current.push(behind.shift()!);
  return [...current, ...ahead, ...behind];
}

/** How many unheard songs are left ahead, the number the runway is measured against. */
export function unheardCount<T>(rows: readonly T[], keyOf: (row: T) => string, heard: ReadonlySet<string>, currentKey: string | null = null): number {
  const seen = new Set<string>();
  let n = 0;
  for (const row of rows) {
    const k = keyOf(row);
    if (seen.has(k)) continue;
    seen.add(k);
    if (k !== currentKey && !heard.has(k)) n++;
  }
  return n;
}
