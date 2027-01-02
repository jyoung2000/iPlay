import { useEffect, useMemo, useRef } from 'react';
import { publishCards } from './card-cache-context';
import type { Track } from './api';
import { dl, downloadsAvailable, targetFor } from './engine/downloads';
import { browserAudio, localLibrary, sourceUrlFor } from './engine/local-audio';
import { queueAudio } from './engine/queue-audio';
import { ownVideoId } from './engine/explicit-pref';
import { songSources } from './engine/song-sources';
import { readySources } from './engine/ready-source';
import { cacheStateOf, type CardCache } from './engine/queue-controls';
import { engineAvailable, engineState, subscribeEngineState } from './engine/native-engine';

export const POLL_BUSY_MS = 300;
export const POLL_IDLE_MS = 4000;
/** RING-CLOSE-001: how long a finished job's ring waits, closed, for the file to be reported before letting go. */
export const FINISH_HOLD_MS = 6000;

/** One download attempt a row is following: its highest reported percent, and whether it stopped running. */
export interface RingJob { id?: string; percent: number | null; over: boolean; until: number }
type Rings = Record<string, RingJob>;
const sameRings = (a: Rings, b: Rings): boolean => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => { const x = a[k]!, y = b[k]; return !!y && x.id === y.id && x.percent === y.percent && x.over === y.over && x.until === y.until; });
};
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);

/**
 * RING-CLOSE-001 (owner, 2026-11-22): "the ring animation doesnt progress to close with the download, it quickly plays
 * then the outline resets the animation flashes to blue". The percent of a job only ever rises; a job that finishes
 * closes its ring at 100 and holds it until the file is reported (the old code dropped the number the moment the job
 * stopped, so the ring fell back to nothing just before turning blue); a failed one lets go at once.
 */
export function nextRings(prev: Rings, jobs: readonly { id?: string; url: string; state: string; percent: number | null }[], now: number): Rings {
  const next: Rings = {};
  // The shell returns history oldest-first. A retry supersedes every older completion for the same URL;
  // the old `some(done)` branch displayed 100% after the newest job failed.
  const newest = new Map<string, typeof jobs[number]>();
  for (const job of jobs) newest.set(job.url, job);
  for (const [url, job] of newest) {
    const was = prev[url];
    if (job.state === 'running' || job.state === 'queued') {
      const p = num(job.percent);
      const held = was && !was.over && was.id === job.id ? was.percent : null;
      next[url] = { id: job.id, percent: held === null ? p : p === null ? held : Math.max(held, p), over: false, until: 0 };
    } else if (job.state === 'done' && was && was.id === job.id) {
      if (was.over) { if (now < was.until) next[url] = was; }
      else next[url] = { id: job.id, percent: 100, over: true, until: now + FINISH_HOLD_MS };
    }
    // Failed and cancelled newest attempts must clear the ring, even when a historical job succeeded.
  }
  for (const [url, was] of Object.entries(prev)) {
    if (newest.has(url)) continue;
    if (was.over) { if (now < was.until) next[url] = was; continue; }
    // Gone from the list without a word: keep the place for a moment, the file is usually about to be reported.
    next[url] = { ...was, over: true, until: now + FINISH_HOLD_MS };
  }
  return next;
}

/**
 * QUEUE-CTRL-001: per-song cache state for the song cards.
 *
 * Progress comes from the shell's own job records, never interpolated — a smooth animation over an
 * unknown percent would be a fabricated number. Polling only runs while something is downloading,
 * so an idle list costs nothing.
 */
export function useCardCache(tracks: Track[], kept: ReadonlySet<string>): (key: string) => CardCache | null {
  const available = downloadsAvailable();
  const held = useRef<Rings>({});
  const docker = typeof window !== 'undefined' && !!window.AirwaveNative?.docker;
  const native = engineAvailable();
  const prepared = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!native) return;
    const update = (state: {preparedKeys?: string[]}) => {
      const keys = state.preparedKeys ?? [];
      const prev = prepared.current;
      if (keys.length === prev.size && keys.every(key => prev.has(key))) return;
      const next = new Set(keys);
      prepared.current = next;
      publishCards(key => prev.has(key) !== next.has(key));
    };
    update(engineState() ?? {});
    return subscribeEngineState(update);
  }, [native]);
  const source = useMemo(() => {
    const rows = new Map<string, { track: Track; direct: string | null }>();
    for (const track of tracks) {
      const id = ownVideoId(track);
      const direct = id ? sourceUrlFor(id) : docker && track.provider !== 'ytmusic' ? targetFor(track)?.url ?? null : null;
      rows.set(track.key, { track, direct });
    }
    return (key: string) => {
      const row = rows.get(key);
      if (key.startsWith('imported:browser:')) return key;
      if (row?.track.url?.startsWith('imported:')) return row.track.url;
      if (!docker) return queueAudio.readyUrl?.(row?.track ?? { key } as Track) ??
        row?.direct ?? songSources.get(key) ?? readySources.get(key) ?? queueAudio.sourceHint({ key } as Track);
      const track = row?.track;
      if (String(track?.provider) === 'imported' || track?.url?.startsWith('imported:')) return null;
      // The loader needs the complete track to find a verified recording alias.
      // A stale provider URL must never hide the alternate file that succeeded.
      const candidate = track ?? { key } as Track;
      const ready = queueAudio.readyUrl(candidate);
      if (ready && localLibrary.verified(ready)) return ready;
      const hint = queueAudio.sourceHint(candidate);
      if (hint && localLibrary.verified(hint)) return hint;
      const playing = songSources.get(key);
      if (playing && localLibrary.verified(playing)) return playing;
      if (row?.direct && localLibrary.verified(row.direct)) return row.direct;
      const remembered = readySources.get(key);
      if (remembered && localLibrary.verified(remembered)) return remembered;
      return playing ?? hint ?? row?.direct ?? remembered;
    };
  }, [tracks, docker]);
  const currentSource = useRef(source);
  currentSource.current = source;

  // PLAY-RING-004: asked often while a file is moving (the ring follows the real percent), rarely when nothing is; and
  // asked at once when the loader says something changed, so a short download is not over before the first look.
  const kick = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!available) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asking = false, again = false;
    const poll = async () => {
      if (asking) { again = true; return; }
      asking = true;
      if (timer) clearTimeout(timer);
      let wait = POLL_IDLE_MS;
      try {
        const { jobs } = await dl.jobs(true);
        if (!live) return;
        const before = held.current;
        const next = nextRings(before, jobs, Date.now());
        // A download just stopped: ask the shell whether it holds the file now. That answer, not the loader's list
        // (which was never asked about a song the player fetched itself), is what turns the button blue.
        for (const [url, ring] of Object.entries(next)) if (ring.over && !before[url]?.over) {
          // A Docker status request started while the job was running can
          // finish after it disappears. Follow it with a fresh file lookup.
          void (docker ? localLibrary.jobEnded(url) : localLibrary.refresh(url)).catch(() => undefined);
        }
        if (!sameRings(before, next)) {
          held.current = next;
          const changed = new Set([...Object.keys(before), ...Object.keys(next)].filter(url =>
            JSON.stringify(before[url]) !== JSON.stringify(next[url])));
          publishCards(key => changed.has(currentSource.current(key) ?? ''));
        }
        // Idle lists must not poll often: nothing is moving, so nothing can change the number.
        // While the player is fetching a pressed song its download is about to appear: keep looking for it.
        wait = Object.keys(next).length || songSources.anyFetching() ? POLL_BUSY_MS : POLL_IDLE_MS;
      } catch {
        wait = 8000;
      } finally {
        asking = false;
        if (live) { if (again) { again = false; void poll(); } else timer = setTimeout(poll, wait); }
      }
    };
    kick.current = () => void poll();
    void poll();
    return () => { live = false; kick.current = () => undefined; if (timer) clearTimeout(timer); };
  }, [available, docker]);
  useEffect(() => {
    if (!available) return localLibrary.subscribe(() => undefined);
    const update = () => { publishCards(); kick.current(); };
    const off = [localLibrary.subscribe(update), queueAudio.subscribe(update), songSources.subscribe(update)];
    if (docker) off.push(browserAudio.subscribe(() => publishCards()));
    return () => off.forEach(fn => fn());
  }, [available, docker]);

  return useMemo(() => {
    if (!available) return () => null;
    return (key: string) => {
      // Any song the loader has a link for, not only YouTube Music's own: most songs come from another service and
      // are matched to a link, and those showed no progress at all.
      const url = source(key);
      const ring = url ? held.current[url] : undefined;
      const verified = !!url && localLibrary.verified(url);
      let card = queueAudio.cardOf(key, { kept: kept.has(key) && verified, percent: ring ? ring.percent : null });
      if (url?.startsWith('imported:') && localLibrary.status(url) === 'ready') {
        return { ...card, state: 'ready', fromServer: false, glyph: '✓', text: 'Local file', progress: 100, indeterminate: false };
      }
      if (docker && verified) {
        const buffered = !!browserAudio.get(url);
        return { ...card, state: 'ready', fromServer: true, prepared: buffered, glyph: buffered ? '✓' : '↓',
          text: buffered ? 'Preloaded on this device' : 'Available on jPlay', progress: buffered ? 100 : 0, indeterminate: false };
      }
      if (native && prepared.current.has(key)) {
        return { ...card, state: 'ready', prepared: true, glyph: '✓', text: 'Prepared on this device', progress: 100, indeterminate: false };
      }
      if (card.fromServer && !verified) {
        return { ...card, prepared: false };
      }
      if (card.state === 'ready') {
        if (verified || (!docker && url && queueAudio.readyUrl?.({key} as Track) === url)) {
          return { ...card, fromServer: false, prepared: true };
        }
        card = cacheStateOf({ status: 'unknown', kept: false, percent: null, blocked: false, inTarget: true, error: null });
      }
      // RING-CLOSE-001: the shell holds this song's file (the player fetched it, or a download just finished). The
      // ring reached 100 and then fell back to an empty outline, because only the loader's list was consulted.
      if (verified) return { ...card, state: 'ready', glyph: '✓', text: 'Ready in queue cache', progress: 100, indeterminate: false };
      if (card.state === 'failed' && url && /^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url)) {
        return {...card, text:'Not cached · Streaming may still work'};
      }
      if (card.state === 'downloading') return card;
      // The listener pressed this song and the player is still finding or fetching it: started, no number yet.
      if (!ring) return songSources.isFetching(key) ? { ...card, state: 'downloading', glyph: '↓', text: 'Caching', progress: 0, indeterminate: true } : card;
      // RING-CLOSE-001: a job for this very song is running (the player is fetching it), whatever the loader's own
      // list says of it, so the row shows that download.
      const p = ring.percent;
      return { ...card, state: 'downloading', glyph: '↓', text: p === null ? 'Caching' : `Caching · ${p}%`, progress: p ?? 0, indeterminate: p === null };
    };
  }, [available, source, kept, docker, native]);
}
