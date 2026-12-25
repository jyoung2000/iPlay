import { useEffect, useRef, useState } from 'react';
import type { Track } from './api';
import { dl, downloadsAvailable, targetFor } from './engine/downloads';
import { localLibrary } from './engine/local-audio';
import { queueAudio } from './engine/queue-audio';
import { songSources } from './engine/song-sources';
import { readySources } from './engine/ready-source';

/** How long new links are gathered before the shell is asked about them. */
export const KEPT_SETTLE_MS = 800;

/** The link a song's file is stored under: its own, the one the player found, or the one the loader matched. */
const linkOf = (t: Track): string | null => targetFor(t)?.url ?? songSources.get(t.key) ?? queueAudio.sourceHint(t);

/**
 * QUEUE-CTRL-001: which songs the user has permanently KEPT in the Music folder.
 *
 * Distinct from the queue cache, which is automatic and evictable, and distinct from a saved
 * playlist, which records intent rather than a file on disk. Only the shell's own library index
 * knows this, so it is asked rather than inferred.
 *
 * ROW-DL-KEPT-001 (owner, 2026-11-22): this is what removes a song's Download icon, so it has to be right for every
 * song: one matched from another service is asked about once its link is known, and `rev` (the count of the
 * listener's finished downloads) asks about every song again.
 */
export function useKeptKeys(tracks: Track[], rev: unknown = 0): ReadonlySet<string> {
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  const available = downloadsAvailable();
  const docker = typeof window !== 'undefined' && !!window.AirwaveNative?.docker;
  // The list by its songs, not by the array handed in: a caller that builds a new array each time it draws must not
  // set off a round of questions each time.
  const sig = tracks.map((t) => t.key).join('\n');
  const list = useRef(tracks);
  list.current = tracks;
  /** song key -> the link it was asked about, and the answer; for one list and one `rev`. */
  const asked = useRef<{ sig: string; rev: unknown; book: Map<string, { url: string; kept: boolean }> } | null>(null);
  const [links, setLinks] = useState(0);

  // Docker's batch reports both cached and kept files. Route it through the same
  // library that owns verification and eviction instead of launching a parallel
  // badge scan and another individual lookup per kept file.
  useEffect(() => {
    if (!available || !docker) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sources = new Map<string, string[]>();
    const publish = () => {
      const found = new Set<string>();
      for (const [key, urls] of sources) if (urls.some(url => localLibrary.isKept(url))) found.add(key);
      setKept(prev => prev.size === found.size && [...found].every(key => prev.has(key)) ? prev : found);
    };
    const observe = () => {
      timer = undefined;
      sources.clear();
      const all = new Set<string>();
      for (const t of list.current) {
        if (String(t.provider) === 'imported' || t.url?.startsWith('imported:')) continue;
        const urls = [queueAudio.readyUrl(t), queueAudio.sourceHint(t), targetFor(t)?.url, songSources.get(t.key), readySources.get(t.key)]
          .filter((url): url is string => !!url && !url.startsWith('imported:'));
        sources.set(t.key, urls);
        for (const url of urls) all.add(url);
      }
      localLibrary.observe([...all]);
      publish();
    };
    const later = () => { timer ??= setTimeout(observe, KEPT_SETTLE_MS); };
    const off = [localLibrary.subscribe(publish), songSources.subscribe(later), queueAudio.subscribe(later)];
    observe();
    return () => { off.forEach(fn => fn()); clearTimeout(timer); };
  }, [available, docker, sig, rev]);

  // New links arrive as songs are matched; gather them for a moment rather than asking on every one.
  useEffect(() => {
    if (!available || docker) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        const book = asked.current?.book;
        if (list.current.some((t) => { const u = linkOf(t); return u !== null && book?.get(t.key)?.url !== u; })) setLinks((n) => n + 1);
      }, KEPT_SETTLE_MS);
    };
    const offA = songSources.subscribe(later), offB = queueAudio.subscribe(later);
    return () => { offA(); offB(); if (timer) clearTimeout(timer); };
  }, [available, docker, sig]);

  useEffect(() => {
    if (!available || docker) return;
    // A different list, or a finished download: forget the answers.
    if (!asked.current || asked.current.sig !== sig || asked.current.rev !== rev) asked.current = { sig, rev, book: new Map() };
    const mine = asked.current, book = mine.book, songs = list.current;
    let live = true;
    (async () => {
      const publish = () => {
        if (!live || asked.current !== mine) return;
        const found = new Set<string>();
        for (const t of songs) if (book.get(t.key)?.kept) found.add(t.key);
        setKept((prev) => (prev.size === found.size && [...found].every((k) => prev.has(k)) ? prev : found));
      };
      const pending = songs.map((track) => ({ track, url: linkOf(track) }))
        .filter((row): row is { track: Track; url: string } => !!row.url && book.get(row.track.key)?.url !== row.url);
      // Android answers up to 100 at a time. A Windows/older shell that does not know local-batch
      // falls back to the old per-link lookup; a completed batch publishes badges immediately.
      let batchSupported = true;
      for (let i = 0; i < pending.length && live; i += 100) {
        const batch = pending.slice(i, i + 100);
        if (batchSupported) {
          try {
            const { items } = await dl.localBatch([...new Set(batch.map(({ url }) => url))]);
            if (!live || asked.current !== mine) return;
            for (const { track, url } of batch) {
              const answer = items[url];
              if (!answer) continue;
              book.set(track.key, { url, kept: Boolean(answer.kept) });
              if (answer.kept) void localLibrary.refresh(url).catch(() => undefined);
            }
            publish();
            continue;
          } catch { batchSupported = false; }
        }
        for (const { track, url } of batch) {
          try {
            const r = await dl.local(url);
            if (!live || asked.current !== mine) return;
            book.set(track.key, { url, kept: Boolean(r.kept) });
            if (r.kept) void localLibrary.refresh(url).catch(() => undefined);
          } catch { /* A shell that cannot answer is not evidence the song is kept. */ }
          publish();
        }
      }
    })();
    return () => { live = false; };
  }, [available, docker, sig, rev, links]);

  return kept;
}
