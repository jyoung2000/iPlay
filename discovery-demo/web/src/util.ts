import { providerPlayer } from './engine/provider-player';
import { downloadsAvailable } from './engine/downloads';
import { rescueSource } from './engine/rescue';
import { rowArtist, runArtist } from './engine/artist-variety';
import { familyIdentity, genreIdentity, subIdentity, type GenreIdentity } from './engine/genre-identity';
import { styleCore } from './engine/genre-fill';
import { moodShufflePick, type ShuffleMood } from './engine/mood-shuffle';
import { isPinned } from './engine/mood-apply';
import type { Characteristics, Playback, ProviderId, RecItem, Release, TasteSummary, Track } from './api';

// SOURCE-LABEL-001: one table of platform names for the engine and every screen.
import { PROVIDER_LABEL, trackSource } from './engine/source-labels';
export { PROVIDER_LABEL, trackSource, trackSourceLabel, providerLabel, ledgerLabel } from './engine/source-labels';

/**
 * Whether the list can start this song here.
 *
 * Inside the Windows and Android apps the player does not stream: it looks the song up and
 * downloads the full track onto its own deck (Player.tsx mode 'local'), which needs nothing but the
 * track itself. So every song in the list can be played, and a missing streaming preview says
 * nothing about it — asking for one hid Play on whole queue rows and told the listener a song they
 * were being recommended "has no player here" (QUEUE-PLAY-001).
 *
 * A plain browser has no downloader, so there a preview or an embed really is the whole story and
 * offering Play would be offering a dead button.
 */
export function canPlayHere(p: Pick<Playback, 'preview' | 'embed'>): boolean {
  return downloadsAvailable() || Boolean(p.preview || p.embed);
}

/** How a song that is not a recommendation (a search hit or a starting song) plays: preview first, else the provider's own player. */
export function playbackOfTrack(t: Track): Playback {
  const open: Playback['open'] = [];
  const seen = new Set<string>();
  const add = (provider: string, url: string) => {
    // one link per service: the same service can appear more than once in also_on
    if (!url || seen.has(provider)) return;
    seen.add(provider);
    open.push({ provider: provider as ProviderId, label: `Open in ${PROVIDER_LABEL[provider] ?? provider}`, url });
  };
  // SOURCE-LABEL-001: a song found on youtube.com says YouTube, one from YouTube Music says YouTube Music.
  if (t.url) add(trackSource(t), t.url);
  for (const a of t.also_on ?? []) add(trackSource(a), a.url);
  if (t.preview) return { open, preview: t.preview, embed: null };
  if (t.provider === 'ytmusic') return { open, preview: null, embed: { provider: 'ytmusic', url: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(t.platform_id)}?autoplay=1&rel=0` } };
  return { open, preview: null, embed: providerPlayer(t.provider,t.url) };
}

/** The aqua-ui provider marks key YouTube Music under the YouTube mark. */
export function markKey(p: ProviderId | string): string {
  return p === 'ytmusic' ? 'youtube' : p;
}

export function artistOf(t: Pick<Track, 'artist' | 'artists'>): string {
  return t.artist || (t.artists ?? []).join(', ') || 'Unknown artist';
}

export function fmtDuration(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return '';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtBytes(n?: number | null): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} kB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

export function fmtRelease(r?: Release): string {
  if (!r) return '';
  const what = r.kind === 'upload' ? 'Uploaded' : 'Released';
  if (r.precision === 'year') return `${what} ${r.date.slice(0, 4)}`;
  const d = new Date(r.precision === 'day' ? `${r.date}T12:00:00` : `${r.date}-15T12:00:00`);
  if (Number.isNaN(d.getTime())) return `${what} ${r.date}`;
  const opts: Intl.DateTimeFormatOptions = r.precision === 'day' ? { day: 'numeric', month: 'short', year: 'numeric' } : { month: 'short', year: 'numeric' };
  return `${what} ${d.toLocaleDateString(undefined, opts)}`;
}

export function looksLikeUrl(q: string): boolean {
  const s = q.trim();
  return /^spotify:track:[a-z0-9]{22}$/i.test(s) || /^https?:\/\//i.test(s) || /^(www\.|open\.spotify\.com|spotify\.(app\.)?link|(?:(?:www|m|on)\.)?soundcloud\.com|youtu\.be|(m\.|music\.)?youtube\.com|deezer\.(com|page\.link)|link\.deezer\.com)\//i.test(s);
}

export const TIER_LABEL: Record<RecItem['tier'], string> = {
  strong: 'Close match',
  related: 'Related',
  emerging: 'Something new',
  experimental: 'Exploration',
};

/** Adds a seed unless the same recording is already there. There is no limit on how many. The newest goes first so it is visible at the top of the list. */
export function addSeed(seeds: Track[], t: Track): { seeds: Track[]; added: boolean; reason?: string } {
  if (seeds.some((s) => s.key === t.key)) return { seeds, added: false, reason: 'Already one of your starting songs.' };
  return { seeds: [{ ...t, emphasis: t.emphasis ?? 1 }, ...seeds], added: true };
}

/**
 * When a newer result arrives (metadata first, then audio refinement), keep the row the user was on.
 * Focus follows the recording, not the position; if it has gone, stay at the same position.
 */
export function keepFocus(prevKeys: string[], prevFocus: string | null, nextKeys: string[]): string | null {
  if (!nextKeys.length) return null;
  if (prevFocus == null) return null;
  if (nextKeys.includes(prevFocus)) return prevFocus;
  const at = prevKeys.indexOf(prevFocus);
  return nextKeys[Math.min(Math.max(at, 0), nextKeys.length - 1)] ?? null;
}

/** The next/previous playable row from the given one (skipping hidden and unplayable rows). */
export function stepPlayable(items: RecItem[], fromKey: string | null, dir: 1 | -1, hidden: Set<string>): RecItem | null {
  const ok = items.filter((x) => !hidden.has(x.track.key) && canPlayHere(x.playback));
  if (!ok.length) return null;
  const i = fromKey ? ok.findIndex((x) => x.track.key === fromKey) : -1;
  if (i === -1) return dir === 1 ? ok[0]! : ok[ok.length - 1]!;
  return ok[i + dir] ?? null;
}

export interface VolumeState {
  /** 0 to 1. */
  value: number;
  muted: boolean;
}
/** Sound is off when muted or the slider sits at 0. YouTube's player ignores setVolume(0), so 0 must mute. */
export const isSilent = (v: VolumeState): boolean => v.muted || v.value <= 0;
/**
 * The speaker button. Silent -> sound back on (from slider 0 it returns to the last level, or half);
 * playing -> muted, the level kept so unmuting returns to it.
 */
export function toggleMuteState(v: VolumeState, lastLevel: number): VolumeState {
  if (!isSilent(v)) return { value: v.value, muted: true };
  return { value: v.value > 0 ? v.value : lastLevel > 0 ? lastLevel : 0.5, muted: false };
}

/** 1 and 2 count EXTRA full plays of this song; 'one' is the legacy id for infinity. */
export type RepeatMode = 'off' | 'once' | 'twice' | 'one' | 'all'; // 'all' is read-only legacy
export const REPEAT_ORDER: readonly RepeatMode[] = ['off', 'once', 'twice', 'one'];
export const nextRepeat = (m: RepeatMode): RepeatMode => m === 'all' ? 'off' : REPEAT_ORDER[(REPEAT_ORDER.indexOf(m) + 1) % REPEAT_ORDER.length]!;
/** Called only once the decoder actually ended and the requested extra playback has begun. */
export const consumeRepeat = (m: RepeatMode): RepeatMode => m === 'twice' ? 'once' : m === 'once' ? 'off' : m;

export interface QueueStep {
  item: RecItem;
  /** The list ran out and started over (repeat all), so a shuffle begins a new round. */
  wrapped: boolean;
}

/**
 * The song after (dir 1) or before (dir -1) the current one. In order it walks the list and, with repeat
 * all, wraps round its ends. Shuffled it picks at random from the songs not yet heard this round, so no
 * song comes twice before every other has played; repeat all then starts a new round, otherwise the
 * round's end is the end of playback. Going back while shuffled uses the play history instead (historyStep).
 */
/**
 * The shuffle's committed next pick: from which song, to which. Once a next song has been announced
 * (cued, downloaded, blended into) the same one must come back until it plays (SHUFFLE-NEXT-001).
 */
let shuffleNext: { from: string | null; key: string; heard: ReadonlySet<string>; wrapped: boolean } | null = null;
export function forgetShuffleNext(): void {
  shuffleNext = null;
}
export const resetShuffleNextForTests = forgetShuffleNext;

export function cueWindow(pinned: RecItem[], others: RecItem[], tier: (row: RecItem) => number, limit: number): RecItem[] {
  // A cue is a small window, not the playlist. Keep lower-priority streams
  // only as fallbacks and stop when enough ready songs have been found.
  const held: RecItem[] = [];
  const streams: RecItem[] = [];
  for (const x of pinned) {
    if (held.length >= limit) return held;
    if (canPlayHere(x.playback)) held.push(x);
  }
  for (const x of others) {
    if (held.length >= limit) break;
    if (!canPlayHere(x.playback)) continue;
    const rank = tier(x);
    if (rank === 0) held.push(x);
    else if (rank === 1 && streams.length < limit) streams.push(x);
  }
  return held.concat(streams.slice(0, limit - held.length));
}

export function stepQueue(
  items: RecItem[],
  fromKey: string | null,
  dir: 1 | -1,
  hidden: Set<string>,
  o: {
    shuffle: boolean; repeat: RepeatMode; heard: ReadonlySet<string>; rand?: () => number; ready?: (track: Track) => boolean; prefer?: ReadonlyMap<string, number>; mood?: ShuffleMood | null; inOrder?: boolean;
    /**
     * QUEUE-PLAY-ALL-001: the looser readiness test used only once no song [ready] accepts is left unplayed — a song
     * that can start now from a platform link while its download runs ([inOrderReady]). Without it, a queue whose
     * downloads are behind reports itself dry with unplayed songs still in it.
     */
    readyLater?: (track: Track) => boolean;
    /** ARTIST-RUN-001: artist credits of the songs played, oldest first (the Discover queue's shuffle only). */
    recentArtists?: readonly string[];
    /** An explicit Next (button, swipe, car, lock screen), not automatic advance. It may open a new round or wrap, as Android's findNext(manual). */
    manual?: boolean;
    /** Discover consumes unheard songs even in sequential mode. Lists can replay. */
    discover?: boolean;
    /** Availability only (render-time check): compute the step without committing the remembered pick. */
    peek?: boolean;
  },
): QueueStep | null {
  // INPUT-FIRST-001: the usual Discover press needs one live file check, not
  // two full ready lists. Finish the suffix, walk missed rows, then try streams.
  if (o.discover && !o.shuffle && dir === 1) {
    const start = items.findIndex(x => x.track.key === fromKey) + 1;
    const first = (accept?: (track: Track) => boolean) => {
      for (let offset = 0; offset < items.length; offset++) {
        const row = items[(start + offset) % items.length]!;
        const key = row.track.key;
        if (key !== fromKey && !o.heard.has(key) && !hidden.has(key) &&
            canPlayHere(row.playback) && (!accept || accept(row.track))) return row;
      }
      return undefined;
    };
    const item = first(o.ready) ?? (o.readyLater && first(o.readyLater));
    return item ? { item, wrapped: false } : null;
  }
  // Previous normally stops at the first playable neighbour. Preserve the
  // original fallback for an absent/hidden anchor, wrap, and shuffled trails.
  if (!o.shuffle && dir === -1 && fromKey && !o.manual && o.repeat !== 'all') {
    const at = items.findIndex(x => x.track.key === fromKey && !hidden.has(fromKey) && canPlayHere(x.playback));
    if (at >= 0) {
      for (let i = at - 1; i >= 0; i--) {
        const item = items[i]!;
        if (!hidden.has(item.track.key) && canPlayHere(item.playback) && (!o.ready || o.ready(item.track))) {
          return { item, wrapped: false };
        }
      }
      return null;
    }
  }
  const playable = items.filter((x) => !hidden.has(x.track.key) && canPlayHere(x.playback));
  /**
   * SEAMLESS-NEXT-001. In the installed shells a queue entry is not a playable song: only a
   * finished local file is. So automatic movement considers ONLY songs the app already holds —
   * never one that is still preparing, still waiting, or that no source ever answered for. The
   * song now playing stays in the walk as the anchor even when its own file has gone, or stepping
   * would jump back to the top of the list instead of carrying on from where the listener is.
   */
  const choosable = o.ready ? playable.filter((x) => o.ready!(x.track)) : playable;
  const ok = o.ready ? playable.filter((x) => x.track.key === fromKey || o.ready!(x.track)) : playable;
  // A restored current song may be outside the page's snapshot. Still check unheard streams.
  if (!ok.length && !(dir === 1 && o.readyLater)) return null;
  const rand = o.rand ?? Math.random;
  // MOOD-SHUFFLE-001: with a listening mood, shuffle is weighted by how well each song fits it (every
  // song keeps a chance; the round rule below still plays each song once before any repeats).
  // `prefer` (the mood plan's order, top three) is the older rule, kept for callers without fits.
  const best = (from: RecItem[]) => (o.prefer ? [...from].sort((a, b) => (o.prefer!.get(a.track.key) ?? 1e9) - (o.prefer!.get(b.track.key) ?? 1e9)).slice(0, 3) : from);
  const pick = (all: RecItem[]) => {
    // SHUFFLE-ORDER-001: the queue already holds the shuffled order; play the first song it shows.
    if (o.inOrder) return all[0]!;
    if (o.mood && o.mood.confidence > 0) return moodShufflePick(all, (x) => x.track.key, o.mood.fit, { adventurous: o.mood.adventurous, confidence: o.mood.confidence, rand });
    const from = best(all);
    return from[Math.min(from.length - 1, Math.floor(rand() * from.length))]!;
  };
  // ARTIST-RUN-001: after MAX_ARTIST_RUN songs in a row by one artist, the shuffle's next song is by another one
  // whenever the list holds one to choose.
  const run = o.shuffle && o.recentArtists ? runArtist(o.recentArtists) : '';
  const breakRun = (xs: RecItem[]) => {
    if (!run) return xs;
    const others = xs.filter((x) => rowArtist(x.track) !== run);
    return others.length ? others : xs;
  };
  if (o.shuffle && dir === 1) {
    const fresh = breakRun(choosable.filter((x) => x.track.key !== fromKey && !o.heard.has(x.track.key)));
    if (fresh.length) {
      // SHUFFLE-ORDER-001: in queue order the list IS the decision; a pick remembered from before must not override it.
      const kept = !o.inOrder && shuffleNext && shuffleNext.from === fromKey && shuffleNext.heard === o.heard && !shuffleNext.wrapped ? fresh.find((x) => x.track.key === shuffleNext!.key) : undefined;
      const item = kept ?? pick(fresh);
      shuffleNext = { from: fromKey, key: item.track.key, heard: o.heard, wrapped: false };
      return { item, wrapped: false };
    }
    /**
     * QUEUE-PLAY-ALL-001 (owner, 2026-12-08): "all songs aren't being played in queue before running out songs and
     * needing to wait to find more songs". With every held song played, an unplayed song that can stream takes its
     * turn rather than the round being declared over: the queue is only out of songs when it really is. Songs already
     * held go first (above), so this costs nothing while the downloads keep up — it only replaces a stall.
     */
    const later = o.readyLater
      ? breakRun(playable.filter((x) => x.track.key !== fromKey && !o.heard.has(x.track.key) && o.readyLater!(x.track)))
      : [];
    if (later.length) {
      const item = pick(later);
      if (!o.peek) shuffleNext = { from: fromKey, key: item.track.key, heard: o.heard, wrapped: false };
      return { item, wrapped: false };
    }
    if (o.repeat !== 'all' && !o.manual) return null;
    const others = choosable.filter((x) => x.track.key !== fromKey);
    if (!others.length && !choosable.length) return null;
    const pool = breakRun(others.length ? others : choosable);
    const kept = !o.inOrder && shuffleNext && shuffleNext.from === fromKey && shuffleNext.heard === o.heard && shuffleNext.wrapped ? pool.find(x => x.track.key === shuffleNext!.key) : undefined;
    const item = kept ?? pick(pool);
    if (!o.peek) shuffleNext = { from: fromKey, key: item.track.key, heard: o.heard, wrapped: true };
    return { item, wrapped: true };
  }
  const i = fromKey ? ok.findIndex((x) => x.track.key === fromKey) : -1;
  // In a two-tier sequential queue, exhaust the held files ahead of the
  // playhead first, then consider a cold row before wrapping to the top.
  if (dir === 1 && o.readyLater && !ok[i + 1]) {
    const after = playable.findIndex(x => x.track.key === fromKey) + 1;
    const item = playable.slice(after).find(x => o.readyLater!(x.track));
    if (item) return { item, wrapped: false };
    if (!ok.length) return null;
  }
  if (i === -1) return { item: dir === 1 ? ok[0]! : ok[ok.length - 1]!, wrapped: false };
  const n = ok[i + dir];
  if (n) return { item: n, wrapped: false };
  if ((o.repeat === 'all' || o.manual) && choosable.length) return { item: dir === 1 ? choosable[0]! : choosable[choosable.length - 1]!, wrapped: true };
  return null;
}

/**
 * What the queue preloader can tell the UI about a song's local file (SEAMLESS-NEXT-001).
 *
 * The methods are optional on purpose: the UI must keep working against a preloader build that
 * cannot answer yet, and in a plain browser there are no local files to ask about at all.
 */
export interface ReadinessProbe {
  isReady?(track: Track): boolean;
  /** SHUFFLE-START-001: find out what is held of a list not examined yet. Downloads nothing. */
  look?(tracks: readonly Track[]): Promise<unknown>;
  readyUrl?(track: Track): string | null;
  expiredKeys?(): ReadonlySet<string>;
}

const NO_KEYS: ReadonlySet<string> = new Set<string>();

/**
 * PLAY-IN-ORDER-001 (owner, 2026-12-05: "let the song play in order while it downloads from the selected
 * platform"). Whether a row can start now without its file: it carries a link the shells' downloader
 * accepts, so the player streams it from that platform while the download runs (STREAM-DL-001,
 * SC-STREAM-001). A row with no such link still waits for its file, so the queue never stops on a song no
 * platform can give.
 */
export function streamableNow(track: Pick<Track, 'url'>, playback?: Pick<Playback, 'open'> | null): boolean {
  const links = [...(playback?.open ?? []), ...(track.url ? [{ url: track.url }] : [])];
  return rescueSource({ links, shell: true }) !== null;
}

/**
 * PLAY-IN-ORDER-001: the readiness test for playing a list IN ORDER. A song already held, or one that can
 * stream while it downloads, takes its turn; nothing in the list is skipped just because its download has
 * not finished. Shuffle keeps the held-files-only test (SHUFFLE-START-001, SHUFFLE-STAY-001).
 */
export function inOrderReady(
  ready: ((track: Track) => boolean) | undefined,
  rows: readonly RecItem[],
  /** The full-song link the queue preloader already found and verified for a song (a Deezer row's YouTube copy). */
  sourceHint?: (track: Track) => string | null | undefined,
): ((track: Track) => boolean) | undefined {
  if (!ready) return undefined;
  const byKey = new Map(rows.map((x) => [x.track.key, x] as const));
  return (track: Track) => {
    if ((String(track.provider) === 'imported' && track.url?.startsWith('imported:')) || ready(track) || streamableNow(track, byKey.get(track.key)?.playback)) return true;
    const hint = sourceHint?.(track);
    return Boolean(hint) && streamableNow({ url: hint ?? undefined }, null);
  };
}

/**
 * PLAY-IN-ORDER-001: the ONE readiness test for what follows the playing song — Next, the song ending, and the Up Next
 * rows whose first entry the player cues and blends into. Measured on the phone (0.20.63, 2026-12-05): with only Next
 * relaxed, Up Next still skipped the song still downloading, so the engine blended past it before Next was asked.
 */
export function followReady(
  shuffle: boolean,
  ready: ((track: Track) => boolean) | undefined,
  orderReady: ((track: Track) => boolean) | undefined,
): ((track: Track) => boolean) | undefined {
  return shuffle ? ready : orderReady ?? ready;
}

/** The readiness test automatic playback must obey, or undefined where every row is fair game. */
export function readyFilter(probe: ReadinessProbe | null | undefined, native: boolean,
  linked?: (key: string) => string | undefined): ((track: Track) => boolean) | undefined {
  if (!native || !probe || typeof probe.isReady !== 'function') return undefined;
  // Asked on every call, never captured: a pick made on a stale answer is the bug this prevents.
  return (track: Track) => probe.isReady!(track) || (String(track.provider) !== 'imported' && !!linked?.(track.key));
}

/**
 * SHUFFLE-START-001. The song a whole list starts on ("Play songs", "Play album", "Play as my queue").
 * In order, and wherever the app cannot say what it holds, that is the first song. Shuffled, it is one
 * of the songs already held in full, so the list never opens on a song still loading while a loaded one
 * waits. With nothing held yet it is the first song, which starts at once and loads as it plays.
 */
export function listStart(list: readonly Track[], o: { shuffle: boolean; ready?: ((track: Track) => boolean) | undefined; rand?: () => number }): Track | null {
  const first = list[0];
  if (!first) return null;
  if (!o.shuffle || !o.ready) return first;
  const held = list.filter((t) => o.ready!(t));
  if (!held.length) return first;
  return held[Math.min(held.length - 1, Math.floor((o.rand ?? Math.random)() * held.length))]!;
}

/**
 * SHUFFLE-START-001: the longest a whole-list Play waits to learn what is held. Asking is a few file
 * checks, so it is normally over in a blink; this only bounds a shell that does not answer.
 */
export const LIST_LOOK_MS = 1200;

/** Resolves when `work` settles either way, or after `ms`, whichever is first. Never rejects. */
export function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => { clearTimeout(timer); resolve(); };
    work.then(done, done);
  });
}

/** Songs the preloader has given up on. A preloader that cannot say reports nothing expired. */
export function expiredKeysOf(probe: ReadinessProbe | null | undefined): ReadonlySet<string> {
  if (!probe || typeof probe.expiredKeys !== 'function') return NO_KEYS;
  return probe.expiredKeys() ?? NO_KEYS;
}

/**
 * The discovery list without the songs no source ever answered for. They leave quietly — the list,
 * its count and the prefetch stop naming them — and NOTHING here touches a saved or kept song.
 */
export function dropExpired<T extends { track: Track }>(items: T[], expired: ReadonlySet<string>): T[] {
  if (!expired.size) return items;
  return items.filter((x) => !expired.has(x.track.key));
}

/**
 * FORWARD-HISTORY-001 (owner, 2026-12-06: "the forward button does not go back forward to the same song if the user
 * pressed the back button, ensure the forward button is consistent like the back button"): one step along the
 * listener's trail. Back (dir -1) and Forward (dir 1) walk the same recorded order, and `at` is the trail position
 * the step lands on — so Back leaves what it walked past in place and the next Forward press returns to it. `from` is
 * the position of the song playing; a song the queue can no longer play is passed over in both directions.
 */
export function historyStep(history: readonly string[], from: number, currentKey: string | null, items: RecItem[], hidden: Set<string>, dir: 1 | -1): { item: RecItem; at: number } | null {
  const playable = (key: string | undefined) => key === undefined || key === currentKey ? undefined
    : items.find((x) => x.track.key === key && !hidden.has(x.track.key) && canPlayHere(x.playback));
  const start = dir < 0 ? Math.min(from, history.length - 1) : Math.max(0, from + 1);
  for (let i = start; i >= 0 && i < history.length; i += dir) {
    const item = playable(history[i]);
    if (item) return { item, at: i };
  }
  return null;
}

/** A listen this long, ended by the song finishing, counts as a meaningful completion. */
export const COMPLETE_S = 20;
/** A Next press after at least this much (but under SKIP_MAX_S) real listening counts as a skip. */
export const SKIP_MIN_S = 2;
export const SKIP_MAX_S = 12;

/**
 * Listening accumulator for a preview. Counts time actually played (timeupdate deltas while not
 * seeking and under ~1.5 s per tick), never the seek position, so scrubbing to the end is not a listen.
 */
export class ListenMeter {
  listened = 0;
  private last: number | null = null;
  private ranges: [number, number][] = [];

  /** Unique seconds of content actually heard (rewinds never increase it twice). */
  get coverage(): number {
    return this.ranges.reduce((sum, [start, end]) => sum + end - start, 0);
  }

  tick(currentTime: number, playing: boolean): void {
    if (playing && this.last != null) {
      const d = currentTime - this.last;
      if (d > 0 && d < 1.5) {
        this.listened += d;
        // Merge only measured playback intervals. Seeking and waiting cannot create coverage.
        let start = this.last, end = currentTime;
        const keep: [number, number][] = [];
        for (const [a, b] of this.ranges) {
          if (b < start || a > end) keep.push([a, b]);
          else { start = Math.min(start, a); end = Math.max(end, b); }
        }
        keep.push([start, end]);
        keep.sort((x, y) => x[0] - y[0]);
        this.ranges = keep;
      }
    }
    this.last = currentTime;
  }

  seeked(currentTime: number): void {
    this.last = currentTime;
  }
}

export function qualifiesCompletion(medium: 'full' | 'preview', coverage: number, duration: number | null): boolean {
  if (duration !== null && Number.isFinite(duration) && duration > 0) {
    const share = medium === 'preview' ? 0.8 : 0.7;
    return coverage >= Math.min(duration, Math.max(20, duration * share));
  }
  // Unknown duration: at least 20 seconds were genuinely heard; do not infer a completion ratio.
  return coverage >= 20;
}

/**
 * WP3 (plan 2026-11-24, A3/M6): what a Next press means, from how much of the song was really heard.
 * - complete: at least COMPLETE_S heard and the completion share reached (a Next press near the end is a listen);
 * - skip: from SKIP_MIN_S up to the early-skip limit: 12 s for a preview, else a quarter of the song clamped to
 *   12..30 s, else 30 s when the length is unknown (the mood's own early-skip rule, never narrower than before);
 * - partial: anything else from SKIP_MIN_S up (counts as heard, teaches no taste);
 * - null: under SKIP_MIN_S.
 * This classifies a listen only; it never moves playback on early (the next song still waits for the real end).
 */
export function classifyNext(listened: number, coverage: number, duration: number | null, medium: 'full' | 'preview'): 'complete' | 'skip' | 'partial' | null {
  if (!(listened >= SKIP_MIN_S)) return null;
  if (listened >= COMPLETE_S && qualifiesCompletion(medium, coverage, duration)) return 'complete';
  const known = duration !== null && Number.isFinite(duration) && duration > 0;
  const limit = medium === 'preview' ? SKIP_MAX_S : known ? Math.min(30, Math.max(SKIP_MAX_S, 0.25 * duration!)) : 30;
  return listened < limit ? 'skip' : 'partial';
}

export function classNames(...xs: (string | false | null | undefined)[]): string {
  return xs.filter(Boolean).join(' ');
}

/** How many new songs one discovery run may add. Mirrors QUEUE_SIZE_MIN/MAX in engine/local-api.ts, which enforces it. */
export const QUEUE_SIZE_MIN = 5;
export const QUEUE_SIZE_MAX = 100;
/** START-QUEUE-100-001: the queue the app opens with. Mirrors START_QUEUE_TARGET in engine/local-api.ts. */
export const START_QUEUE_TARGET = 100;

/** The facts-line entry that names the song's family/subgenre; it carries the song's Taste Picker colour.
 *  A family alone is dropped when a genre label already says it ("Rock" next to "Rock"). */
export function toneLabel(c?: Characteristics | null): string | null {
  if (!c || !(c.subgenre || c.family)) return null;
  if (c.subgenre) return c.subgenre;
  const fam = (c.family as string).toLowerCase();
  if (genreNames(c).some((g) => g.toLowerCase() === fam)) return null;
  return c.family as string;
}

/** Each genre name on its own, split on the separators providers use ("Rap / Hip Hop"), blanks dropped. */
export function genreNames(c?: Characteristics | null): string[] {
  return (c?.genres ?? []).flatMap((g) => g.split(/\s*[\/·,]\s*/)).map((g) => g.trim()).filter(Boolean);
}


/** One genre bubble: its one name, and the Taste Picker's colour for that genre. */
export interface GenreBubble {
  label: string;
  color: string;
  sub: boolean;
  /** GENRE-ALL-001: an estimate of the engine's, drawn as one. */
  guess?: boolean;
  /** GENRE-ALL-001: where a filled-in genre came from. */
  why?: string;
}

/** The tone of a genre the Taste Picker has no place for: the row's own grey, never a picker colour. */
const OFF_PICKER = '#8a8f98';
/** The most bubbles one row shows; the main genre and one subgenre always fit. */
const MAX_BUBBLES = 5;

/**
 * The genre bubbles for a row, in reading order: main genres first (the provider's own, e.g. "Rap",
 * then a family the tags name), then subgenres (TAGS-CANON-001).
 *
 * Every word goes through genreIdentity, so a genre is one bubble however providers spell it ("rnb",
 * "R&B" and "r&b" are one "R&B"), every name is in one case, and each bubble carries the picker's
 * colour for ITS genre, never the song's. A family is shown by a genre the song was tagged with, not
 * split into words it was not ("R&B/Afro/Latin" is not also "Afro" and "Latin"). A word the picker has
 * no place for gets no bubble. "Rap" and "Hip Hop" are one genre, so a song keeps the first of them.
 */
export function genreBubbles(c?: Characteristics | null): GenreBubble[] {
  if (!c) return [];
  const list = c.families ?? [];
  const subs = (list.length ? list.map((f) => f.subgenre) : [c.subgenre]).filter((s): s is string => Boolean(s));
  const families = list.length ? list.map((f) => f.family) : c.family ? [c.family] : [];
  const ids: GenreIdentity[] = [
    ...genreNames(c).slice(0, 3).map(genreIdentity),
    ...subs.map(subIdentity),
    ...families.map(familyIdentity),
  ].filter((x): x is GenreIdentity => x !== null);
  const seen = new Set<string>();
  const unique = ids.filter((id) => !seen.has(id.key) && (seen.add(id.key), true));
  // The family is the main genre only when no genre the song was tagged with already says it:
  // "Rap" leads a Rage song, and "Hip-hop" leads it when the provider named no main genre.
  const fromFamily = new Set(families.map(familyIdentity).map((id) => id?.key));
  const kept = unique.filter((id) => !fromFamily.has(id.key) || !unique.some((o) => o !== id && !o.sub && o.family === id.family && !fromFamily.has(o.key)));
  const ordered = [...kept.filter((id) => !id.sub), ...kept.filter((id) => id.sub)];
  const mains: GenreBubble[] = ordered.filter((id) => !id.sub).map(({ label, color, sub }) => ({ label, color, sub }));
  const fine: GenreBubble[] = ordered.filter((id) => id.sub).map(({ label, color, sub }) => ({ label, color, sub }));
  // GENRE-ALL-001: what the engine adds so every row has a main genre and a subgenre. A genre the
  // picker has no place for is shown only when the song has no other main genre.
  if (!mains.length && c.main_off) mains.push({ label: c.main_off, color: OFF_PICKER, sub: false });
  for (const f of (c.fill ?? []).filter((x) => !x.sub)) {
    if (!mains.length) mains.push({ label: f.label, color: genreIdentity(f.label)?.color ?? OFF_PICKER, sub: false, ...(f.guess ? { guess: true } : {}), why: f.why });
  }
  const lead = mains[0]?.color ?? OFF_PICKER;
  const toneOf = (label: string): string => {
    const core = styleCore(label);
    return genreIdentity(label)?.color ?? (core ? genreIdentity(core)?.color : undefined) ?? lead;
  };
  for (const label of c.styles ?? []) fine.push({ label, color: toneOf(label), sub: true });
  for (const f of (c.fill ?? []).filter((x) => x.sub)) fine.push({ label: f.label, color: toneOf(f.label), sub: true, ...(f.guess ? { guess: true } : {}), why: f.why });
  const said = new Set<string>();
  const once = (b: GenreBubble): boolean => !said.has(b.label.toLowerCase()) && (said.add(b.label.toLowerCase()), true);
  const m = mains.filter(once);
  const s = fine.filter(once);
  // Room for a subgenre is kept whatever the number of main genres.
  const keepMain = m.slice(0, s.length ? MAX_BUBBLES - 1 : MAX_BUBBLES);
  return [...keepMain, ...s.slice(0, MAX_BUBBLES - keepMain.length)];
}

/** GENRE-ALL-001: what a filled-in bubble says about itself, for a pointer and for a screen reader. */
export function bubbleNote(b: GenreBubble): string | null {
  if (!b.why) return null;
  return b.guess ? `Estimated: ${b.why.charAt(0).toLowerCase()}${b.why.slice(1)}` : b.why;
}

/** The genre names on a row's bubbles, in order (see genreBubbles). */
export function genreTags(c?: Characteristics | null): string[] {
  return genreBubbles(c).map((b) => b.label);
}

/** The Taste Picker's colour for a genre, however it is spelt, or null when the picker has no place for it. */
export function pickerColorFor(name: string): string | null {
  return genreIdentity(name)?.color ?? null;
}


/** The facts shown on a row so the listener can see why a song was picked: tempo, genres, year, fit. */
export function describeCharacteristics(c?: Characteristics | null): string[] {
  if (!c) return [];
  const out: string[] = [];
  if (c.bpm && c.bpm > 0) out.push(`${c.bpm} BPM`);
  if (c.release_year) out.push(String(c.release_year));
  if (c.explicit) out.push('Explicit');
  if (c.taste_fit != null) out.push(`${Math.round(c.taste_fit * 100)}% fit to your listening`);
  return out;
}

/** One plain sentence on what listening has taught the engine; '' until there is something to say. */
export function describeTaste(t?: TasteSummary | null): string {
  if (!t || !t.events) return '';
  const names = (l: { label: string; name: string }[]) => l.map((g) => g.label || g.name).join(', ');
  const parts: string[] = [];
  if (t.likes.length) parts.push(`you keep ${names(t.likes.slice(0, 3))}`);
  if (t.avoids.length) parts.push(`you skip ${names(t.avoids.slice(0, 2))}`);
  if (t.bpm) parts.push(`you stay near ${t.bpm} BPM`);
  const base = `Learned from ${t.events} ${t.events === 1 ? 'song' : 'songs'} you played`;
  return parts.length ? `${base}: ${parts.join('; ')}.` : `${base}. Not enough yet to change the order.`;
}

/**
 * The queue after a live re-rank. WP1 (plan 2026-11-24, A1/A4/A8) and SHUFFLE-STAY-001 (owner, 2026-11-24): "the song
 * should stay in the queue but the song shouldnt be played again if other songs in the queue havent been played once".
 * A re-rank only REORDERS: the result holds exactly the keys of `prev`. Played rows, hand-added rows (QUEUE-ADD-001)
 * and rows the re-rank did not return keep their index; the re-ranked rows fill the remaining slots in the new order.
 * Returned rows that are not in `prev` are ignored (membership changes only by an explicit add/remove or a discovery batch).
 */
export function mergeRerank(prev: RecItem[], next: RecItem[], played: ReadonlySet<string>, opts: { keepPositions?: boolean } = {}): RecItem[] {
  const fixed = (x: RecItem) => played.has(x.track.key) || isPinned(x);
  if (opts.keepPositions) {
    // SHUFFLE-STABLE-001: the queue's order belongs to shuffle. A rerank only refreshes the scores and reasons of the
    // songs still to come, each in the slot it already holds.
    const fresh = new Map(next.map((x) => [x.track.key, x] as const));
    return prev
      .map((x) => {
        const r = fixed(x) ? undefined : fresh.get(x.track.key);
        return r ? { ...x, ...r, ...(x.found ? { found: x.found } : {}) } : x;
      })
      .map((x, i) => (x.rank === i + 1 ? x : { ...x, rank: i + 1 }));
  }
  const movable = new Map(prev.filter((x) => !fixed(x)).map((x) => [x.track.key, x] as const));
  const ranked: RecItem[] = [];
  const seen = new Set<string>();
  for (const x of next) {
    const was = movable.get(x.track.key);
    if (!was || seen.has(x.track.key)) continue;
    seen.add(x.track.key);
    // The engine's row brings the new score and reasons; the queue's own marks on the row stay.
    ranked.push({ ...was, ...x, ...(was.found ? { found: was.found } : {}) });
  }
  let n = 0;
  return prev
    .map((x) => (!fixed(x) && seen.has(x.track.key) ? ranked[n++]! : x))
    .map((x, i) => (x.rank === i + 1 ? x : { ...x, rank: i + 1 }));
}

const songsN = (n: number) => `${n} new song${n === 1 ? '' : 's'}`;
/**
 * SIMILAR-MIN-001: what Find similar added, said truthfully: how many reached the chosen sound match,
 * how many are the closest below it, and how many are related songs whose sound was not compared.
 */
export function similarSummary(out: { added: number; reached?: number; below?: number; unmeasured?: number; minimum: number; reason?: string }, title: string): string {
  const reached = out.reached ?? out.added, below = out.below ?? 0, unmeasured = out.unmeasured ?? 0;
  const parts: string[] = [];
  if (reached) parts.push(`${songsN(reached)} with at least ${out.minimum}% sound match`);
  if (below) parts.push(`${reached ? `${below} more` : songsN(below)} that ${below === 1 ? 'is' : 'are'} the closest below ${out.minimum}%`);
  if (unmeasured) parts.push(`${reached || below ? `${unmeasured} more` : songsN(unmeasured)} related by the services, sound not compared`);
  return `Added ${parts.join(', ')} to “${title}”.`;
}
