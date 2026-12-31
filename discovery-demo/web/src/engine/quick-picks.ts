import { api, type FavArtist, type PlaylistSummary, type RecItem, type SavedItem, type Track } from '../api';
import { artistKey, recordingKey, splitArtists } from './identity';
import { releaseYear } from './era';
import { recommendationGuard } from './recommendation-guard';
import { MOOD_ROW_LIMIT } from './mood-request';

/** Catalog alternatives may only carry an album year or the queue's
 * release_year. Never show an inferred genre era as a release date. */
export function pickYear(track:Track, queueYear?:string|null) {
  const t=track as Track & {year?:unknown;release_year?:unknown;release_date?:unknown;release?:{year?:unknown}};
  for(const date of [t.release?.date,t.release?.year,t.release_date,t.release_year,t.year,t.characteristics?.release_year,queueYear]){
    const year=releaseYear({date});
    if(year!==null) return String(year);
  }
  return undefined;
}

import { listeningId } from './session';
const SIZE = 9;
const searches='jplay.search-choices.v1';
let choices:Track[]|undefined;
const watchers=new Set<()=>void>();
export const searchChoices={
  get():Track[]{
    if(!choices){
      try { const stored=JSON.parse(localStorage.getItem(searches)??'[]');choices=Array.isArray(stored)?stored.filter(playable).slice(0,32):[]; }
      catch {choices=[]}
    }
    return choices;
  },
  subscribe(fn:()=>void){watchers.add(fn);return ()=>{watchers.delete(fn)}},
  add(t:Track){
    if(!playable(t))return;
    choices=[t,...searchChoices.get().filter(x=>x.key!==t.key)].slice(0,32);
    try{localStorage.setItem(searches,JSON.stringify(choices))}catch{/* use this session */}
    watchers.forEach(fn=>fn());
  },
};
function draw(seed:string,key:string){
  let hash=2166136261;
  for(const c of seed+'|'+key)hash=Math.imul(hash^c.charCodeAt(0),16777619);
  hash=Math.imul(hash^(hash>>>16),0x7feb352d);
  return ((hash^(hash>>>15))>>>0)/4294967296;
}
function affinity(choices:Track[]){
  const names=new Set(choices.flatMap(t=>splitArtists(artists(t))).map(artistKey));
  return (t:Track)=>splitArtists(artists(t)).some(a=>names.has(artistKey(a)));
}
export function fillPicks(ranked:Track[],pool:Track[],fresh:Track[],previous:Track[],round:number,manual:Track[]=[]) {
  if(ranked.length>=SIZE)return ranked.slice(0,SIZE);
  const seed=listeningId()+'-'+round,liked=affinity(manual);
  const ids=new Set(ranked.map(identity)),keys=new Set(ranked.map(t=>t.key));
  const available=[...pool,...fresh].filter(t=>!keys.has(t.key)&&!ids.has(identity(t)));
  const extra=selectPicks(available,previous,t=>(liked(t)?1:0)+draw(seed,t.key));
  return [...ranked,...extra].slice(0,SIZE);
}
export function pickLibrary(lists:PlaylistSummary[],saved:SavedItem[]|null,manual:Track[],blocked:ReadonlySet<string>){
  const tracks=[...manual,...playlistPool(lists,saved),...(saved??[]).map(s=>s.track)];
  const excluded=new Set(tracks.filter(t=>blocked.has(t.key)).map(identity));
  return [...new Map(tracks.filter(t=>playable(t)&&!blocked.has(t.key)&&!excluded.has(identity(t))).map(t=>[t.key,t])).values()];
}
const artists = (t: Track) => t.artists?.length ? t.artists : [t.artist ?? ''];
const identity = (t: Track) => recordingKey(t.title, artists(t), t.version);
/** Compare actual recordings as well as provider keys across the two grids. */
export function outsideGrid(displayed: Track[]) {
  const ids = new Set(displayed.map(identity));
  const keys = new Set(displayed.map(t => t.key));
  return (t: Track) => !keys.has(t.key) && !ids.has(identity(t));
}
const playable = (t: Track) => !!t.key && !!t.title && !t.radio_station && t.provider !== 'radio';

/** Alternate artists within each group of similarly ranked songs. Refresh tries
 * other recordings before reusing any currently on screen. */
export function selectPicks(pool: Track[], previous: Track[], rank: (t: Track) => number, artistLimit?: number, held: Track[] = []): Track[] {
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
    const counts = new Map<string,number>();
    for (const t of held) {
      const key = artistKey(splitArtists(artists(t))[0] ?? '');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const { artist, t } of candidates) {
      if (!groups.has(artist)) groups.set(artist, []);
      groups.get(artist)!.push(t);
    }
    for (let i = 0; i < artistLimit; i++) {
      for (const [key,group] of groups) {
        const t = group[i - (counts.get(key) ?? 0)];
        if (t) picked.push(t);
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

export async function moodPicks(pool: Track[], previous: Track[], follow: boolean, round: number, discoveries: Track[] = [], manual:Track[] = []) {
  const library = new Set(pool.map(identity));
  const eligibleQueue = discoveries.filter(t => playable(t) && !library.has(identity(t)));
  const fresh = Array.from({ length: Math.min(100, eligibleQueue.length) },
    (_, i) => eligibleQueue[(round * 50 + i) % eligibleQueue.length]!);
  if (!pool.length && !fresh.length) return [];
  // Reserve scoring space for discoveries and rotate the saved-library window.
  const limit = MOOD_ROW_LIMIT - fresh.length;
  const start = pool.length ? (round * (pool.length > limit ? 250 : 1)) % pool.length : 0;
  const sample = Array.from({ length: Math.min(limit, pool.length) }, (_, i) => pool[(start + i) % pool.length]!);
  const answer = follow ? await api.mood({
    upcoming: [], scoreOnly: true, score: [...sample, ...fresh].map(track => ({ track, characteristics: track.characteristics })),
  }) : null;
  const mood = (t: Track) => follow ? answer?.fit?.[t.key] : undefined;
  const taste = (t: Track) => answer?.tasteFit?.[t.key] ?? t.characteristics?.taste_fit;
  const preferred=affinity(manual);
  const rank = (t: Track) => {
    const m = mood(t), affinity = taste(t);
    return (preferred(t)?12:0) + Math.round(100 * (m == null ? affinity ?? 0 : .7 * m + .3 * (affinity ?? .5)));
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
  const fallback=fresh.filter(t=>(taste(t)??1)>=.4 && (mood(t)??1)>=.4);
  const filled=fillPicks(picks,sample,fallback,previous,round,manual);
  return fillPicks(filled,[],fresh,previous,round,manual);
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

/** Keep the explicit favorites scoped to the active preset. A listener without
 * stars still has artist preferences, but suggestions never create stars. */
export function releaseArtists(stars: readonly FavArtist[], choices: Track[], queue: RecItem[],
  heard: ReadonlySet<string>, blocked: ReadonlySet<string>) {
  if (stars.length) return { artists: stars, source: 'favorites' as const };
  const names = new Map<string, { name: string; weight: number }>();
  const seen = new Set<string>();
  const add = (track: Track, weight: number) => {
    if (!playable(track) || blocked.has(track.key) || seen.has(track.key)) return;
    seen.add(track.key);
    for (const credit of artists(track)) {
      const name = credit.trim();
      const id = artistKey(name);
      if (!id || id === 'unknown artist' || id === 'various artists') continue;
      names.set(id, {name, weight:(names.get(id)?.weight ?? 0) + weight});
    }
  };
  for (const t of choices) add(t, 3);
  for (const row of queue) {
    if (row.added || row.pickedFirst) add(row.track, 3);
    else if (heard.has(row.track.key)) add(row.track, 1);
  }
  const source = names.size ? 'library' : 'queue';
  if (!names.size) for (const row of queue) add(row.track, 1);
  const selected: FavArtist[] = [...names.values()].sort((a,b) => b.weight - a.weight)
    .slice(0, 18).map(({name}) => ({name, pageId:null, deezerId:null, fans:null, picture:null, addedAt:0}));
  return { artists: selected, source };
}

/** Local release metadata can be shown before slow catalog requests finish. */
export function knownReleases(stars: readonly FavArtist[], queue: RecItem[]) {
  const eligible = recommendationGuard([], stars);
  const credits = new Set(stars.map(a => artistKey(a.name)));
  return queue.map(row => row.track).filter(track => eligible(track) && playable(track) && recent(track.release?.date)
    && artists(track).some(a => credits.has(artistKey(a)) || splitArtists(a).some(n => credits.has(artistKey(n)))));
}

/** Read a bounded slice of the actual artist pages and their newest releases.
 * Never expand entire discographies or turn a missing date into today's date. */
export async function artistReleases(stars: readonly FavArtist[], round: number, signal: AbortSignal,
  progress: (songs: Track[], alternatives: Track[]) => void, manual:Track[] = []) {
  const eligible = recommendationGuard(manual, stars);
  const width = Math.min(SIZE, stars.length);
  const seed=listeningId();
  const preferred=new Set(manual.flatMap(t=>splitArtists(artists(t))).map(artistKey));
  const score=(s:FavArtist)=>Number(preferred.has(artistKey(s.name)))+draw(seed,artistKey(s.name));
  const shuffled=stars.length<=SIZE?stars:[...stars].sort((a,b)=>score(b)-score(a));
  const batch = (offset:number) => Array.from({length:Math.min(width,stars.length-offset)},
    (_, i) => shuffled[(round * width + offset + i) % stars.length]!);
  const pool: Track[] = [];
  const alternatives = new Map<string,Track>();
  const token = round ? crypto.randomUUID() : undefined;
  let successes = 0;
  async function readArtist(star: FavArtist) {
    const id = star.pageId || (star.deezerId ? 'dz:' + star.deezerId : undefined);
    const target = { name: star.name, ...(token && { refresh: true, refreshToken: token }) };
    const { artist } = await api.artist({ ...target, id }, signal).catch(error => {
      if (!id || signal.aborted) throw error;
      return api.artist(target, signal);
    });
    if (signal.aborted) return;
    successes++;
    const names = new Set([artistKey(star.name)]);
    if (id && id === artist.id) names.add(artistKey(artist.name));
    let matched = 0;
    let retained = 0;
    const add = (rows: Track[], year?: string | null, cover?: string | null) => {
      for (const t of rows) {
        if (!eligible(t) || !playable(t) || !artists(t).some(a => names.has(artistKey(a)) || splitArtists(a).some(n => names.has(artistKey(n))))) continue;
        const date = t.release?.date || year;
        // Artist pages already contain playable catalog tracks. Keep a small
        // pool of these for short queues without calling undated songs new.
        if ((!date || releaseTime(date)) && retained < SIZE * 2 && !alternatives.has(t.key)) {
          alternatives.set(t.key, t.artwork || !cover ? t : {...t, artwork:cover});
          retained++;
        }
        if (!recent(date)) continue;
        matched++;
        pool.push({ ...t, artwork: t.artwork || cover || undefined, release: t.release?.date ? t.release :
          { date: date!, kind: 'release', precision: 'year', source: 'album' } });
      }
      if (pool.length || alternatives.size) progress([...pool], [...alternatives.values()]);
    };
    add(artist.songs ?? []);
    if (signal.aborted) return;
    if (artist.features?.length) add(artist.features);
    const pages = [...(artist.singles ?? []), ...(artist.albums ?? [])]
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
    if (!matched && !signal.aborted && artist.id) {
      const extra = await api.artistSources({ ...target, id: artist.id }, signal);
      if (!signal.aborted) add(extra.songs);
    }
  }
  // Start the artist batch together with a fixed concurrency ceiling. One failed source shouldn't
  // hide later stars, and refresh can cancel outstanding work.
  for (const offset of [0, width]) {
    // A handful of artists with no recent songs shouldn't exhaust a large
    // favorites list. Try at most one extra page within the same time budget.
    if (signal.aborted || offset >= stars.length) break;
    if (offset && latestPicks(pool,[],new Set(),stars.length).length===SIZE) break;
    const selected = batch(offset);
    await Promise.all(Array.from({ length: Math.min(selected.length, 6) }, async () => {
      while (selected.length && !signal.aborted) {
        await readArtist(selected.shift()!).catch(() => {});
      }
    }));
  }
  if (!successes && width && !signal.aborted) throw new Error('Could not check artist releases.');
  return pool;
}

export function latestPicks(pool: Track[], previous: Track[], heard: ReadonlySet<string>, starCount = 1, seed='',manual:Track[]=[], held:Track[]=[]) {
  const played = new Set(pool.filter(t => heard.has(t.key)).map(identity));
  // FAVORITE-ARTISTS-DIVERSE-001: never let one artist fill the whole nine-tile grid.
  const limit = Math.min(3, Math.ceil(SIZE / Math.min(3, Math.max(1, starCount))));
  const eligible=pool.filter(t=>!played.has(identity(t)));
  if(!seed)return selectPicks(eligible,previous,t=>releaseTime(t.release?.date),limit,held);
  const liked=affinity(manual);
  const newest=eligible.reduce<Track|undefined>((best,t)=>!best||releaseTime(t.release?.date)>releaseTime(best.release?.date)?t:best,undefined);
  const rank=(t:Track)=>t===newest?3:draw(seed,t.key)+(liked(t) ? 0.4 : 0);
  // Keep the per-artist ceiling here too; QuickPicks fills any remaining tiles from other
  // artists/discoveries instead of repeating one artist for the rest of the grid.
  return selectPicks(eligible,previous,rank,limit,held);
}

export type ArtistGrid = {rows: Track[]; suggestions: Set<string>};
export type ArtistInputs = {
  artists: readonly FavArtist[]; discoveries: RecItem[]; library: Track[]; manual: Track[];
  heard: ReadonlySet<string>; blocked: ReadonlySet<string>;
};

/** Shared fallback pool. Exclude alternate uploads of rejected recordings, too. */
export function gridAlternatives(input: ArtistInputs, alternatives: Track[]) {
  if (!alternatives.length) return [];
  const rejected = [...input.discoveries.map(row => row.track), ...input.library, ...alternatives]
    .filter(t => input.heard.has(t.key) || input.blocked.has(t.key));
  const allowed = recommendationGuard(input.manual, input.artists);
  return alternatives.filter(allowed).filter(outsideGrid(rejected));
}

/** Wait for the entire pair, even when the release grid would fill on its own. */
export function pairReady(input: ArtistInputs, quick: Track[], right: ArtistGrid, extras: Track[]) {
  if (right.rows.length < SIZE) return false;
  if (quick.length === SIZE && quick.every(t => !input.blocked.has(t.key))) return true;
  const free = outsideGrid(right.rows);
  const keys = new Set<string>(), ids = new Set<string>();
  for (const pool of [quick, input.library, input.discoveries.map(row=>row.track), extras]) {
    for (const t of pool) {
      if (!playable(t) || input.blocked.has(t.key) || !free(t) || keys.has(t.key)) continue;
      const id = identity(t);
      if (ids.has(id)) continue;
      keys.add(t.key);
      ids.add(id);
      if (keys.size === SIZE) return true;
    }
  }
  return false;
}

/** One allocation policy for Discover and Android Auto. The queue is shared by both
 * grids; artist-only catalog results never consume the other grid's share. Keep
 * published tiles in place while filling holes from later sync or discovery batches. */
export function artistGrid(input: ArtistInputs, quick: Track[], round: number, catalog: Track[],
  held?: ArtistGrid, previous: Track[] = [], alternatives: Track[] = []): ArtistGrid {
  const {artists, discoveries, library, manual, heard, blocked} = input;
  const other = outsideGrid(quick);
  const allowed = recommendationGuard(manual, artists);
  const keep = held?.rows.filter(t => allowed(t) && other(t) && !blocked.has(t.key)) ?? [];
  if (held && keep.length === SIZE) return held;
  const queue = discoveries.map(row => row.track);
  const rejected = [...queue, ...catalog, ...library].filter(t => heard.has(t.key) || blocked.has(t.key));
  const available = outsideGrid([...quick, ...keep, ...rejected]);
  // Keep the first nine library choices for Quick picks, even when scoring is slow.
  const reserved = selectPicks(library.filter(other), [], () => 0).slice(0, SIZE - quick.length);
  const free = outsideGrid(reserved);
  const eligible = (t:Track) => allowed(t) && playable(t) && available(t) && free(t);
  const omit = new Set([...heard, ...blocked]);
  const seed = listeningId()+round;
  const preferred = affinity(manual);
  const rank = (t:Track) => draw(seed,t.key) + (preferred(t) ? 1 : 0);
  const real = latestPicks(catalog.filter(eligible),previous,omit,artists.length,seed,manual,keep);
  const picks = [...keep, ...real].slice(0, SIZE);
  if (picks.length < SIZE) {
    const local = knownReleases(artists,discoveries).filter(eligible).filter(outsideGrid(picks));
    picks.push(...latestPicks(local,previous,omit,artists.length,seed,manual,picks).slice(0,SIZE-picks.length));
  }
  const releaseKeys = new Set(picks.map(t => t.key));
  if (picks.length < SIZE && alternatives.length) {
    const extra = alternatives.filter(eligible).filter(outsideGrid(picks));
    picks.push(...selectPicks(extra,previous,rank,3,picks).slice(0,SIZE-picks.length));
  }
  // Favor a spread of unheard queue picks before using spare library tracks.
  // A short catalog must never masquerade as a full set of new releases.
  const reserve = queue.filter(eligible).filter(outsideGrid(picks));
  const more = selectPicks(reserve, previous, rank, 3, picks);
  let rows = fillPicks([...picks, ...more], [], reserve, previous, round, manual);
  if (rows.length < SIZE) {
    const spare = library.filter(eligible).filter(outsideGrid(rows));
    rows.push(...selectPicks(spare,previous,rank,3,rows).slice(0,SIZE-rows.length));
  }
  // A failed refresh may retain a previous unheard pick instead of replacing
  // a usable tile with a hole. A hidden or played track is never reintroduced.
  if (rows.length < SIZE) {
    const fallback=previous.filter(eligible).filter(outsideGrid(rows));
    rows.push(...selectPicks(fallback,previous,()=>0,3,rows).slice(0,SIZE-rows.length));
  }
  if (quick.length < SIZE && rows.length > keep.length) {
    const left = selectPicks([...quick,...library,...queue,...alternatives].filter(t => !blocked.has(t.key)).filter(outsideGrid(rows)),[],()=>0);
    const catalogOnly = real.filter(outsideGrid([...library,...queue])).length;
    const share = Math.floor((rows.length + left.length) / 2);
    rows = rows.slice(0,Math.max(keep.length + catalogOnly,share));
  }
  const suggestions = new Set(rows.filter(t => !releaseKeys.has(t.key) || held?.suggestions.has(t.key)).map(t => t.key));
  return {rows,suggestions};
}
