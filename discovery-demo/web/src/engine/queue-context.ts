import type { PlaylistSummary, RecItem, SavedItem, Track } from '../api';
import { NEXT_TRACKS } from './queue-controls';
import { playbackOfTrack } from '../util';

/** Only the cache order changes. Protect the next transitions and give
 * each visible grid a turn even with a single download slot. */
export function withGridPreloads(queue: Track[], quick: Track[], artists: Track[], preserveOrder=false): Track[] {
  if (!quick.length && !artists.length) return queue;
  const picks: Track[] = [];
  for (let i=0; i<Math.max(quick.length,artists.length); i++) {
    const a=quick[i], b=artists[i];
    if (a) picks.push(a);
    if (b) picks.push(b);
  }
  const queued=preserveOrder ? new Set(queue.map(t=>t.key)) : null;
  return preparationTracks(null, [], queue.slice(0,NEXT_TRACKS), queued?picks.filter(t=>!queued.has(t.key)):picks, queue);
}

export function savedTracks(saved: SavedItem[] | null, lists: PlaylistSummary[], id: string): Track[] {
  if (id === 'all') return (saved ?? []).map(s => s.track);
  const byKey = new Map((saved ?? []).map(s => [s.track.key, s.track]));
  return (lists.find(l => l.id === id)?.items ?? [])
    .map(i => String(i.track?.provider) === 'imported' ? i.track : byKey.get(i.key) ?? i.track).filter((t): t is Track => !!t);
}
/** Navigation-only rows. Saved songs do not acquire fabricated recommendation scores in the UI. */
export function playbackRows(tracks: Track[]): RecItem[] {
  return tracks.map((track, i) => ({ track, playback: playbackOfTrack(track), rank: i + 1,
    score: 0, coverage: 0, tier: 'related', evidence: 'thin', best_seed: null, reasons: [], uncertainty: [],
    new_release: false, factors: {}, weights: {}, sources: [] }));
}
/**
 * The first list is the visible queue. Other views and transport hints can
 * contribute missing rows, never change the cache rank of an existing row.
 */
export function preparationTracks(current: Track | null, upcoming: Track[], ...lists: Track[][]): Track[] {
  const byKey = new Map<string, Track>();
  for (const list of [...lists, ...(current ? [[current]] : []), upcoming]) {
    for (const track of list) if (!byKey.has(track.key)) byKey.set(track.key, track);
  }
  return [...byKey.values()];
}

/** SEARCH-QUEUE-001: the playing context of a song started from the search list. */
export const SEARCH_CONTEXT = '@search';

/**
 * The rows the player's skip buttons walk: the now playing queue (no context), a saved list in its own
 * order, or the search results in theirs, so a song played from search steps on to the next result.
 */
export function contextRows(
  ctx: string | null,
  src: { queueRows: RecItem[]; search: Track[]; saved: SavedItem[] | null; lists: PlaylistSummary[] },
): RecItem[] {
  if (ctx === null) return src.queueRows;
  if (ctx === SEARCH_CONTEXT) return playbackRows(src.search);
  return playbackRows(savedTracks(src.saved, src.lists, ctx));
}

/** Where the search row's add button puts a song (QUEUE-ADD-001). */
export type AddTarget = { kind: 'queue' } | { kind: 'list'; id: string; name: string; seed: boolean };

/**
 * The saved list being played from; else the saved list in the now playing queue, whose songs are all
 * starting songs (PLAYLIST-QUEUE-001), so an added song becomes one too; else the now playing queue.
 * "All saved" is not one list, and a list deleted while it played is gone: both fall back to the queue.
 */
export function addTargetOf(ctx: string | null, queueList: { id: string; name: string } | null, lists: PlaylistSummary[]): AddTarget {
  // ALBUM-SAVE-001: a saved album keeps the album's songs only, so a song added while it plays goes to the queue.
  const playingList = ctx && ctx !== SEARCH_CONTEXT && ctx !== 'all' ? lists.find((l) => l.id === ctx && !l.album) : undefined;
  if (playingList) return { kind: 'list', id: playingList.id, name: playingList.name, seed: false };
  if (queueList && !lists.find((l) => l.id === queueList.id)?.album) return { kind: 'list', id: queueList.id, name: queueList.name, seed: true };
  return { kind: 'queue' };
}

/** A now playing queue row for a song the listener added themselves. */
export function addedRow(track: Track): RecItem {
  return {
    ...playbackRows([track])[0]!,
    reasons: [{ factor: 'added', text: 'You added it to the queue.', weight: 0 }],
    sources: ['added'],
    added: true,
  };
}

/** The queue with `row` right after `afterKey` (the song playing), or at the top; never twice. */
export function insertAfter(items: RecItem[], row: RecItem, afterKey: string | null): RecItem[] {
  const rest = items.filter((x) => x.track.key !== row.track.key);
  const i = afterKey ? rest.findIndex((x) => x.track.key === afterKey) : -1;
  const out = [...rest.slice(0, i + 1), row, ...rest.slice(i + 1)];
  return out.map((x, n) => ({ ...x, rank: n + 1 }));
}

/** A picked song can also be a seed. Keep just one row and leave the other seeds in order. */
export function pickedCount(items: RecItem[]): number {
  let count = 0;
  while (items[count] && (items[count]!.pickedFirst ||
    (count > 0 && items[count]!.queuedAfter === items[count - 1]!.track.key))) count++;
  return count;
}

/** Borrow just one cached row for the start. Never rewrite the synced queue
 * or move a queued-after request ahead of the song it belongs to. */
export function cachedStart(rows: RecItem[], ready: (track: Track) => boolean): string | null {
  if (rows[0]?.pickedFirst) return null;
  return rows.find(row => !row.queuedAfter && ready(row.track))?.track.key ?? null;
}

export function withQueueStart(rows: RecItem[], key: string | null): RecItem[] {
  if (!key || rows[0]?.pickedFirst) return rows;
  const index = rows.findIndex(row => row.track.key === key);
  if (index <= 0) return rows;
  const lead = rows[index]!;
  const run = requestedRun(rows, key);
  const moved = new Set([lead, ...run]);
  return [lead, ...run, ...rows.filter(row => !moved.has(row))];
}

/** A tap sequence can span a track transition, including one while a write is pending. */
export function requestedRun(items: RecItem[], anchor: string | null, consumed?: ReadonlySet<string>): RecItem[] {
  if (!anchor) return [];
  const byParent = new Map(items.filter(x => x.queuedAfter).map(x => [x.queuedAfter!, x]));
  const seen = new Set([anchor]);
  const run: RecItem[] = [];
  let next = byParent.get(anchor);
  while (next && !seen.has(next.track.key) && !consumed?.has(next.track.key)) {
    run.push(next);
    seen.add(next.track.key);
    next = byParent.get(next.track.key);
  }
  return run;
}

export function withRequestedNext(rows: RecItem[], anchor: string | null, run: RecItem[]): RecItem[] {
  if (!run.length || !rows.some(r => r.track.key === anchor)) return rows;
  const keys = new Set(run.map(r => r.track.key));
  const rest = rows.filter(r => !keys.has(r.track.key));
  const at = rest.findIndex(r => r.track.key === anchor);
  return [...rest.slice(0, at + 1), ...run, ...rest.slice(at + 1)]
    .map((row, i) => row.rank === i + 1 ? row : { ...row, rank: i + 1 });
}
