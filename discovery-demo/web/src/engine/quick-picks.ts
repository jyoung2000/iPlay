import { api, type FavArtist, type PlaylistSummary, type SavedItem, type Track } from '../api';
import { artistKey, recordingKey, splitArtists } from './identity';

const SIZE = 9;
const artists = (t: Track) => t.artists?.length ? t.artists : [t.artist ?? ''];
const identity = (t: Track) => recordingKey(t.title, artists(t), t.version);
const playable = (t: Track) => !!t.key && !!t.title && !t.radio_station && t.provider !== 'radio';

/** Alternate artists within each group of similarly ranked songs. Refresh tries
 * other recordings before reusing any currently on screen. */
export function selectPicks(pool: Track[], previous: Track[], rank: (t: Track) => number): Track[] {
  const old = new Set(previous.map(identity));
  const seen = new Set<string>();
  const keys = new Set<string>();
  const candidates = pool.filter(playable).map(t => {
    const id = identity(t);
    return { t, id, artist: artistKey(artists(t)[0]!), repeat: Number(old.has(id)), score: rank(t) };
  }).sort((a, b) => a.repeat - b.repeat || b.score - a.score)
    .filter(({ t, id }) => {
      if (keys.has(t.key) || seen.has(id)) return false;
      keys.add(t.key); seen.add(id); return true;
    });
  const picked: Track[] = [];
  while (candidates.length && picked.length < SIZE) {
    const best = candidates[0]!;
    const last = picked.at(-1);
    const i = last && best.artist === artistKey(artists(last)[0]!)
      ? candidates.findIndex(c => c.repeat === best.repeat && c.score === best.score && c.artist !== best.artist) : 0;
    picked.push(candidates.splice(Math.max(i, 0), 1)[0]!.t);
  }
  return picked;
}

export function playlistPool(lists: PlaylistSummary[], saved: SavedItem[] | null): Track[] {
  const byKey = new Map(saved?.map(s => [s.track.key, s.track]));
  const tracks = new Map<string, Track>();
  for (const list of lists) for (const item of list.items) {
    const t = item.track ?? byKey.get(item.key);
    if (t && playable(t) && !tracks.has(t.key)) tracks.set(t.key, { ...t, characteristics: item.characteristics ?? t.characteristics });
  }
  return [...tracks.values()];
}

export async function moodPicks(pool: Track[], previous: Track[], follow: boolean, round: number) {
  if (!pool.length) return [];
  // The mood endpoint accepts 500 scores. Rotate the window for large libraries.
  const start = (round * (pool.length > 500 ? 250 : 1)) % pool.length;
  const sample = Array.from({ length: Math.min(500, pool.length) }, (_, i) => pool[(start + i) % pool.length]!);
  const answer = follow ? await api.mood({
    upcoming: [], scoreOnly: true, score: sample.map(track => ({ track, characteristics: track.characteristics })),
  }) : null;
  const rank = (t: Track) => Math.round((answer?.fit?.[t.key] ?? 0) * 100);
  // Keep strong matches ahead of unrelated tracks even when a playlist has few matches.
  const matches = sample.filter(t => rank(t) > 0);
  if (!matches.length) return selectPicks(sample, previous, rank);
  const best = selectPicks(matches, previous, rank);
  if (best.length === SIZE) return best;
  const extras = selectPicks(sample.filter(t => !rank(t)), previous, rank);
  return selectPicks([...best, ...extras], [], rank);
}

function releaseTime(date: string | null | undefined) {
  if (!date || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(date)) return 0;
  const time = Date.parse(date);
  return Number.isFinite(time) && time <= Date.now() ? time : 0;
}

function recent(date: string | null | undefined) {
  const time = releaseTime(date);
  if (!time) return false;
  // Year-only album metadata cannot establish a day. Allow the preceding release year.
  if (date?.length === 4) return Number(date) >= new Date().getUTCFullYear() - 1;
  return Date.now() - time <= 366 * 86400000;
}

/** Read a bounded slice of the actual artist pages and their newest releases.
 * Never expand entire discographies or turn a missing date into today's date. */
export async function artistReleases(stars: readonly FavArtist[], round: number, signal: AbortSignal,
  progress: (songs: Track[]) => void) {
  const width = Math.min(3, stars.length);
  const selected = Array.from({ length: width }, (_, i) => stars[(round * width + i) % stars.length]!);
  const pool: Track[] = [];
  const token = round ? crypto.randomUUID() : undefined;
  let successes = 0;
  await Promise.allSettled(selected.map(async star => {
    const id = star.pageId || (star.deezerId ? 'dz:' + star.deezerId : undefined);
    const { artist } = await api.artist({ name: star.name, id, ...(token && { refresh: true, refreshToken: token }) }, signal);
    if (signal.aborted) return;
    successes++;
    const names = new Set([artistKey(star.name)]);
    if (id && id === artist.id) names.add(artistKey(artist.name));
    const add = (rows: Track[], year?: string | null, cover?: string | null) => {
      for (const t of rows) {
        if (!playable(t) || !artists(t).some(a => names.has(artistKey(a)) || splitArtists(a).some(n => names.has(artistKey(n))))) continue;
        const date = t.release?.date || year;
        if (!recent(date)) continue;
        pool.push({ ...t, artwork: t.artwork || cover || undefined, release: t.release ??
          { date: date!, kind: 'release', precision: 'year', source: 'album' } });
      }
      if (pool.length) progress([...pool]);
    };
    add(artist.songs);
    const pages = [...artist.singles, ...artist.albums]
      .filter(a => a.official !== false && a.kind !== 'compilation' && (!a.year || recent(a.year)))
      .sort((a, b) => releaseTime(b.year) - releaseTime(a.year));
    const limit = width === 1 ? 4 : 2;
    const latest = pages.slice(0, limit);
    const album = pages.find(a => a.kind !== 'single');
    if (album && !latest.includes(album) && album.year === latest[0]?.year) latest[limit - 1] = album;
    for (const page of latest) {
      if (signal.aborted) return;
      try {
        const { album } = await api.album({ id: page.id }, signal);
        if (!signal.aborted) add(album.tracks, album.year ?? page.year, album.artwork ?? page.artwork);
      } catch { /* Other releases can still supply playable songs. */ }
    }
  }));
  if (!successes && width && !signal.aborted) throw new Error('Could not check artist releases.');
  return pool;
}

export function latestPicks(pool: Track[], previous: Track[], heard: ReadonlySet<string>) {
  const played = new Set(pool.filter(t => heard.has(t.key)).map(identity));
  return selectPicks(pool.filter(t => !played.has(identity(t))), previous, t => releaseTime(t.release?.date));
}
