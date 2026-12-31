/** The share of a queue's songs that, once in the player, tops it up (AA-TOPUP-60-002). */
export const TOPUP_SHARE = 0.6;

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
