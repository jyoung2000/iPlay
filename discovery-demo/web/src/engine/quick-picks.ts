import { api, type FavArtist, type PlaylistSummary, type RecItem, type SavedItem, type Track } from '../api';
import { artistKey, recordingKey, splitArtists } from './identity';

const SIZE = 9;
const artists = (t: Track) => t.artists?.length ? t.artists : [t.artist ?? ''];
const identity = (t: Track) => recordingKey(t.title, artists(t), t.version);
const playable = (t: Track) => !!t.key && !!t.title && !t.radio_station && t.provider !== 'radio';

/** Alternate artists within each group of similarly ranked songs. Refresh tries
 * other recordings before reusing any currently on screen. */
export function selectPicks(pool: Track[], previous: Track[], rank: (t: Track) => number, artistLimit?: number): Track[] {
  const old = new Set(previous.map(identity));
  const seen = new Set<string>();
  const keys = new Set<string>();
  const candidates = pool.filter(playable).map(t => {
    const id = identity(t);
    return { t, id, artist: artistKey(splitArtists(artists(t))[0] ?? ''), repeat: Number(old.has(id)), score: rank(t) };
  }).sort((a, b) => a.repeat - b.repeat || b.score - a.score)
    .filter(({ t, id }) => {
      if (keys.has(t.key) || seen.has(id)) return false;
      keys.add(t.key); seen.add(id); return true;
    });
  const picked: Track[] = [];
  if (artistLimit) {
    // Take one release per artist before taking any artist's second track,
    // even when a whole album is newer than every other artist's single.
    const groups = new Map<string, Track[]>();
    for (const { artist, t } of candidates) {
      if (!groups.has(artist)) groups.set(artist, []);
      groups.get(artist)!.push(t);
    }
    for (let i = 0; i < artistLimit; i++) {
      for (const group of groups.values()) {
        if (group[i]) picked.push(group[i]!);
        if (picked.length === SIZE) return picked;
      }
    }
    return picked;
  }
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

export function discoveryPool(items: RecItem[], saved: SavedItem[] | null, heard: ReadonlySet<string>, blocked: ReadonlySet<string>) {
  const known = new Set(saved?.map(s => identity(s.track)));
  const exclude = (item: RecItem) => item.added || item.pickedFirst || heard.has(item.track.key) || blocked.has(item.track.key);
  for (const item of items) if (exclude(item)) known.add(identity(item.track));
  return items.filter(item => !exclude(item) && !known.has(identity(item.track)))
    .map(({ track, characteristics }) => ({ ...track, characteristics: characteristics ?? track.characteristics }));
}

export async function moodPicks(pool: Track[], previous: Track[], follow: boolean, round: number, discoveries: Track[] = []) {
  const library = new Set(pool.map(identity));
  const eligibleQueue = discoveries.filter(t => playable(t) && !library.has(identity(t)));
  const fresh = Array.from({ length: Math.min(100, eligibleQueue.length) },
    (_, i) => eligibleQueue[(round * 50 + i) % eligibleQueue.length]!);
  if (!pool.length && !fresh.length) return [];
  // Reserve scoring space for discoveries and rotate the saved-library window.
  const limit = 500 - fresh.length;
  const start = pool.length ? (round * (pool.length > limit ? 250 : 1)) % pool.length : 0;
  const sample = Array.from({ length: Math.min(limit, pool.length) }, (_, i) => pool[(start + i) % pool.length]!);
  const answer = follow ? await api.mood({
    upcoming: [], scoreOnly: true, score: [...sample, ...fresh].map(track => ({ track, characteristics: track.characteristics })),
  }) : null;
  const mood = (t: Track) => follow ? answer?.fit?.[t.key] : undefined;
  const taste = (t: Track) => answer?.tasteFit?.[t.key] ?? t.characteristics?.taste_fit;
  const rank = (t: Track) => {
    const m = mood(t), affinity = taste(t);
    return Math.round(100 * (m == null ? affinity ?? 0 : .7 * m + .3 * (affinity ?? .5)));
  };
  const matches = sample.filter(t => rank(t) > 0);
  const best = selectPicks(matches, previous, rank);
  const extras = best.length < SIZE ? selectPicks(sample.filter(t => !rank(t)), previous, rank) : [];
  const picks = selectPicks([...best, ...extras], [], rank);
  const activeMood = follow && (answer?.confidence ?? 0) > 0;
  const eligible = fresh.filter(t => {
    const m = mood(t), affinity = taste(t);
    if (affinity != null && affinity < .4) return false;
    if (activeMood || m != null) return (m ?? 0) >= .4;
    return affinity != null && affinity > .5;
  });
  const finds = selectPicks(eligible, previous, rank, 2).slice(0, 2);
  for (const [i, track] of finds.entries()) picks.splice(i ? 6 : 2, 0, track);
  return picks.slice(0, SIZE);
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
  const width = Math.min(SIZE, stars.length);
  const selected = Array.from({ length: width }, (_, i) => stars[(round * width + i) % stars.length]!);
  const pool: Track[] = [];
  const token = round ? crypto.randomUUID() : undefined;
  let successes = 0;
  async function readArtist(star: FavArtist) {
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
    const limit = width === 1 ? 4 : width <= 3 ? 2 : 1;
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
  }
  // Keep at most three artist requests in flight. One failed source shouldn't
  // hide later stars, and refresh can cancel outstanding work.
  await Promise.all(Array.from({ length: Math.min(width, 3) }, async () => {
    while (selected.length && !signal.aborted) {
      await readArtist(selected.shift()!).catch(() => {});
    }
  }));
  if (!successes && width && !signal.aborted) throw new Error('Could not check artist releases.');
  return pool;
}

export function latestPicks(pool: Track[], previous: Track[], heard: ReadonlySet<string>, starCount = 1) {
  const played = new Set(pool.filter(t => heard.has(t.key)).map(identity));
  const limit = Math.ceil(SIZE / Math.min(3, Math.max(1, starCount)));
  return selectPicks(pool.filter(t => !played.has(identity(t))), previous, t => releaseTime(t.release?.date), limit);
}
