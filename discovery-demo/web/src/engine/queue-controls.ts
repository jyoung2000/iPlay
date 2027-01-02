import { UNHEARD_MINIMUM } from '../../../../docker-container/discovery-reserve.js';
import type { LocalStatus } from './local-audio';

/**
 * QUEUE-CTRL-001: what a song card says about its own audio.
 *
 * Two distinct things the owner conflated, and both design models refused to merge: the **queue
 * cache** is automatic, evictable and LRU (the GB limit governs it), while a **kept** copy is a
 * deliberate user action living in the Music folder that nothing here ever deletes. A kept copy
 * also makes the song playable, so it reports ready with its own wording.
 */
export type CacheState = 'ready' | 'downloading' | 'queued' | 'failed' | 'blocked';

export interface CardCache {
  state: CacheState;
  /** The paired server holds the file. This does not imply a local copy. */
  fromServer?: boolean;
  prepared?: boolean;
  /** Paired with text, never the only signal — colour alone may not carry state. */
  glyph: string;
  text: string;
  /** Non-null only for a permanently kept copy. */
  keptText: string | null;
  kept: boolean;
  /** Rail width, 0-100. Real job progress only; an unknown percent reads 0, never a guess. */
  progress: number;
  /** Downloading, but the job has not reported a percent: show motion, not a fake number. */
  indeterminate: boolean;
  /**
   * ROW-DL-KEPT-001: the listener's own Download of this song is running (saving it for good), as distinct from the
   * queue caching it for playback. Drives the ring on the song's Download icon.
   */
  saving?: { progress: number; indeterminate: boolean } | null;
}

export function streamingCard(card:CardCache, available:boolean):CardCache {
  if (!available || card.state==='ready') return card;
  return { ...card, state:'ready', fromServer:true, prepared:false, glyph:'✓', text:'Ready to stream from jPlay', progress:100, indeterminate:false };
}

export function cacheStateOf(o: {
  status: LocalStatus;
  kept: boolean;
  percent: number | null;
  blocked: boolean;
  /** False when the song sits beyond the preload target, so "Queued" does not look stalled. */
  inTarget: boolean;
  error: string | null;
  /**
   * The engine stopped trying this song. Needed because a song whose SOURCE could not be resolved
   * never gets a URL, so the library reports 'unknown' and the row would otherwise read "Queued"
   * forever while the list bar already counts it unavailable.
   */
  givenUp?: boolean;
}): CardCache {
  const keptText = o.kept ? 'Kept in Music folder' : null;
  const base = { keptText, kept: o.kept, indeterminate: false };
  if (o.status === 'ready') return { ...base, state: 'ready', glyph: '✓', text: 'Ready in queue cache', progress: 100 };
  if (o.kept) return { ...base, state: 'ready', glyph: '✓', text: 'Ready from kept copy', progress: 100 };
  if (o.status === 'running') {
    const p = typeof o.percent === 'number' && Number.isFinite(o.percent) ? Math.max(0, Math.min(100, Math.round(o.percent))) : null;
    return { ...base, state: 'downloading', glyph: '↓', text: p === null ? 'Caching' : `Caching · ${p}%`,
      progress: p ?? 0, indeterminate: p === null };
  }
  if (o.status === 'missing') {
    // The cache being full is not the song's fault, and it clears by raising the limit.
    if (o.blocked) return { ...base, state: 'blocked', glyph: '⊘', text: 'Cache full · Raise the cache limit', progress: 0 };
    return { ...base, state: 'failed', glyph: '!', text: o.error ? `Unavailable · ${o.error}` : 'Unavailable', progress: 0 };
  }
  if (o.givenUp) {
    if (o.blocked) return { ...base, state: 'blocked', glyph: '⊘', text: 'Cache full · Raise the cache limit', progress: 0 };
    return { ...base, state: 'failed', glyph: '!', text: o.error ? `Unavailable · ${o.error}` : 'Unavailable', progress: 0 };
  }
  return { ...base, state: 'queued', glyph: '◷', text: o.inTarget ? 'Queued' : 'Queued · Outside preload target', progress: 0 };
}

export interface PreloadSetting { target: 'all' | 'count'; count: number; shared?: boolean }
export const NEXT_TRACKS = UNHEARD_MINIMUM;
/** The GB cap always outranks this; the preloader itself stops when the cache cannot fit more. */
export function preloadPlan<T>(keys: readonly T[], o: PreloadSetting): T[] {
  return o.target === 'all' ? [...keys] : keys.slice(0, Math.max(1, Math.floor(o.count)));
}

/**
 * Each slot is a separate yt-dlp process, so a phone gets a lower ceiling than a desktop.
 *
 * MEASURED (2026-12-06, vc138): at the old defaults (2 slots on Windows, 1-2 on a phone) a fresh install
 * reached only 33 of 100 songs in 75 s on Windows and 6 of 100 in 63 s on a phone — the listener opens the
 * app to a queue with no blue play buttons and waits minutes for it to fill. The first fill is
 * bandwidth-bound (each song ~3 MB), so the default is the most slots the device is made for, and the
 * listener can still lower it: Settings states the cost (one yt-dlp process each) beside the slider.
 */
export function parallelRange(platform: 'android' | 'windows' | 'browser'): { min: number; max: number; def: number } {
  if (platform === 'android') return { min: 1, max: 3, def: 2 };
  if (platform === 'windows') return { min: 1, max: 6, def: 4 };
  return { min: 1, max: 1, def: 1 };
}
