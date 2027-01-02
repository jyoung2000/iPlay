/**
 * PLAY-LIVE-001 / ALBUM-PLAY-STATE-001 (owner, 2026-11-21):
 * "The play button needs to live update to blue once the song is finished downloading ... the play button when blue
 *  should have a white arrow. Also if possible have a thicker blue outer outline around the undownloaded song play
 *  button that represents the songs download progress."
 * "The play album button should start in black and white and only become blue once all songs on the album are
 *  downloaded, have an outline around the play album button as well, ensure the artist discography play buttons
 *  behave the same way as well".
 *
 * A song's state comes from two places: the queue cache (the automatic loader) and the Download button's own job.
 * Native shells report finished saves directly. Docker checks the current file because jobs outlive cache
 * eviction and account changes. A running job's percent drives the ring. Progress is only ever a real reported number; an unknown percent reads 0.
 */
import type { CardCache } from './queue-controls';

/** What the Download button's job says about one song (the native download list). */
export interface SongJob { state: string; percent: number | null }

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** The song's card with the Download job's live progress folded in. */
export function withJob(card: CardCache | null, job: SongJob | null | undefined): CardCache | null {
  if (!job) return card;
  // ROW-DL-KEPT-001 (owner, 2026-11-22): "the download button should only be removed when the download button is
  // explictly pressed and the user permanaently saved and downloaded the song, not just that the song is currently
  // downloaded to the device". The listener's own finished download is what makes a song kept; a cached one is not.
  if (job.state === 'done') {
    if (typeof window !== 'undefined' && window.AirwaveNative?.docker) return card;
    if (card?.state === 'ready') return { ...card, keptText: 'Kept in Music folder', kept: true, saving: null };
    return { state: 'ready', prepared: false, glyph: '✓', text: 'Downloaded', keptText: 'Kept in Music folder', kept: true, progress: 100, indeterminate: false };
  }
  if (job.state === 'queued' || job.state === 'running') {
    const p = typeof job.percent === 'number' && Number.isFinite(job.percent) ? clamp(job.percent) : null;
    const saving = { progress: p ?? 0, indeterminate: p === null };
    // Already cached and now being saved for good: Play stays ready, the Download icon shows the saving.
    if (card?.state === 'ready') return { ...card, saving };
    // The queue cache may already be further along with the same file; show whichever has more.
    const cached = card?.state === 'downloading' ? card.progress : 0;
    const progress = Math.max(p ?? 0, cached);
    return { state: 'downloading', glyph: '↓', text: p === null ? 'Downloading' : `Downloading · ${progress}%`, keptText: card?.keptText ?? null, kept: card?.kept ?? false, progress, indeterminate: p === null && cached === 0, saving };
  }
  return card;
}

/** The ring on one song's Play button: null when the song is ready (a full blue disc, no ring). */
export function songRing(card: CardCache | null | undefined, local = false): { progress: number; moving: boolean } | null {
  if (local || card?.state === 'ready') return null;
  // No percent yet (or 0%): use the steady waiting outline instead of drawing an arc.
  if (card?.state === 'downloading') { const progress = clamp(card.progress); return { progress, moving: card.indeterminate || progress === 0 }; }
  return { progress: 0, moving: false };
}

/** A whole list's Play button: blue only when every song is ready; the ring is the share of the list on hand. */
export function listPlayState(keys: readonly string[], cacheOf: ((key: string) => CardCache | null) | null | undefined,
  isLocal: (key: string) => boolean = () => false): { ready: boolean; done: number; total: number; progress: number; moving: boolean } {
  const unique = [...new Set(keys)];
  let done = 0, sum = 0, moving = false;
  for (const k of unique) {
    const local = isLocal(k);
    const c = local ? null : cacheOf?.(k) ?? null;
    if (local || (c?.state === 'ready' && c.prepared !== false)) { done++; sum += 100; }
    else if (c?.state === 'downloading') {
      if (!c.indeterminate && Number.isFinite(c.progress)) sum += Math.max(0, Math.min(100, c.progress));
      moving = true;
    }
  }
  const total = unique.length;
  // `moving` says a song of the list is downloading right now; the ring still follows the measured share.
  const ready = total > 0 && done === total;
  // Preserve sub-percent changes for long queues. Only a verified file can complete the ring.
  const progress = ready ? 100 : total ? Math.min(99.99, Math.round(sum * 100 / total) / 100) : 0;
  return { ready, done, total, progress, moving: moving && !ready };
}

/**
 * LISTEN-NEXT-NATIVE-001: what the listener really heard of the song a Next press ends. On Android the engine plays
 * the song and this page can be asleep for most of it, so the page's meter is a FLOOR, not the truth: the engine's
 * own position (what it has sounded of this song) is what the listener heard. Capped by the song's length, so a seek
 * to the end is never a full listen, and a state for no song (position 0) changes nothing.
 */
export function heardForNext(
  meter: { listened: number; coverage: number },
  engine: { positionMs?: number | null; soundingMs?: number | null } | null | undefined,
  duration: number | null,
): { listened: number; coverage: number } {
  const ms = Math.max(Number(engine?.soundingMs ?? 0) || 0, Number(engine?.positionMs ?? 0) || 0);
  const heard = ms > 0 ? ms / 1000 : 0;
  if (!(heard > 0)) return { listened: meter.listened, coverage: meter.coverage };
  const cap = duration !== null && Number.isFinite(duration) && duration > 0 ? duration : heard;
  return {
    listened: Math.max(meter.listened, Math.min(heard, cap)),
    coverage: Math.max(meter.coverage, Math.min(heard, cap)),
  };
}
