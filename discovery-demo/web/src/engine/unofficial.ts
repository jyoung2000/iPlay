/**
 * UNOFFICIAL-SONGS-001: the "Include unreleased songs, remixes and mashups" discovery source.
 *
 * When the listener turns the setting on, discovery also asks YouTube's *videos* listing for uploads
 * related to their starting songs — fan remixes, mashups and unreleased tracks that the songs
 * catalogue does not hold. The work is strictly bounded (a few seeds, a few questions each, a small
 * page, one browse of a producer's channel) and only happens when the setting is on; off adds no
 * request at all.
 *
 * A candidate is kept only when it is recognisably one of the listener's songs: a different recording
 * (a remix, mashup, sped-up or live-free edit) that shares the starting song's artist or its title
 * words, or — added for the case the owner reported, where a leak is uploaded by a stranger — an
 * upload that names a starting artist and carries an unofficial marker (a leak, an "unreleased" tag,
 * a version tag, a mashup or an "A x B" blend). The original recording itself is never kept — that is
 * the starting song again — and the recording identity keeps a remix separate from the original, so
 * nothing is ever silently swapped for the version the listener asked to hear.
 *
 * TypeScript port of server/airwave_discovery/unofficial.py; the Python file is the reference for the
 * filter (the questions and the two rules A and B live in both; the mashup-channel source and the
 * reserved place are the web engine's own).
 */
import { artistKey, matchRecordings, parseTitle, splitArtists } from './identity';

/** At most this many starting songs are asked about in one run. */
export const UNOFFICIAL_SEED_BUDGET = 6;
/** Rows requested from YouTube per question. */
export const UNOFFICIAL_PER_QUERY = 8;
/** Questions per starting song. */
export const UNOFFICIAL_QUERIES_PER_SEED = 2;
/**
 * UNOFFICIAL-SONGS-001: at most this many distinct lead artists get their own questions. The
 * per-song questions never ask about an artist's other material — these are what find a leak, remix
 * or mashup whose title names the artist but none of the listener's songs — so they are asked once
 * per artist, and bounded: at most 4 artists x 4 terms = 16 small searches, only with the setting on.
 */
export const UNOFFICIAL_ARTIST_BUDGET = 4;
/** Owner, 2026-12-05: "also add remix, mashup, leak to the list of terms" (beside "unreleased"). */
export const UNOFFICIAL_ARTIST_TERMS = ['unreleased', 'remix', 'mashup', 'leak'] as const;

/**
 * Mashup producers whose own channels are read when the setting is on. A producer names the acts they
 * mix in the title ("Playboi Carti - Ur The Moon (Produced by blaccmass)"), so reading the channel
 * finds their cuts even when no starting song names them. Kept short — one browse each, once a run —
 * so extend this list rather than widening any one channel's read.
 */
export const MASHUP_CHANNELS: readonly { name: string; id: string }[] = [
  { name: 'Blaccmass', id: 'UCJcfXkbW4cd0BP5qiEeCQFg' },
];

/**
 * Titles that name a container, a spoken word recording or a scam, not a song. A remix or a mashup
 * is wanted and is never listed here.
 */
const NOT_MUSIC =
  /\b(full album|full ep|playlist|mixtape|compilation|megamix|non[- ]?stop|dj set|live stream|livestream|concert|interview|reaction|podcast|behind the scenes|tutorial|type beat|sample pack|free download|ringtone)\b/i;

/**
 * UNOFFICIAL-SONGS-001: the words that mark an upload as a leak, a remix or a blend rather than a
 * plain upload of some other song. Owner, 2026-12-05: remix joins the list, so "Kendrick Lamar - Not
 * Like Us (Remix)" is found for a listener who likes Kendrick even when Not Like Us is not one of
 * their songs. Matched against the upload's title and channel as words, so case and punctuation
 * cannot hide a marker.
 */
const MARKER_WORDS = /\b(unreleased|leak(?:ed|s)?|snippet|og version|mashup|remix(?:ed|es)?|rmx)\b/i;
const REMIX_WORDS = /\b(remix(?:ed|es)?|rmx)\b/i;
const LEAK_WORDS = /\b(unreleased|leak(?:ed|s)?|snippet|og version)\b/i;
/**
 * UNOFFICIAL-YT-001: youtube.com's search answers with the artists' own channels too, and the official
 * video or audio of a starting song is that song, not a find. Measured 2026-12-06: "Lil Uzi Vert - Just
 * Wanna Rock [Official Music Video]" joined a run seeded by that song, labelled unofficial. An upload that
 * says it is official and carries no marker is the catalogue recording and is never a candidate.
 */
const OFFICIAL_UPLOAD = /\bofficial\s+(music\s+)?(video|audio|visuali[sz]er|lyric\s+video|hd\s+video)\b|\(official\)|\[official\]/i;
/** A version tag such as V2, V3, V4 — how a leak producer labels the cut that follows the first. */
const VERSION_TAG = /\bv[2-9]\d*\b/i;
/** An "A x B" two-song blend: a lone x/× between two words, or a "vs". */
const BLEND = /(?:\s[x×]\s)|(?:\bvs\b)/i;

export interface UnofficialSeed {
  title?: string;
  artists?: string[];
  version?: string | null;
  duration?: number | null;
}

/** The seed's title without its decorations, so the question names the song, not its mix. */
function plainTitle(title: string): string {
  return String(title ?? '')
    .replace(/[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s*[-–—]\s.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The questions asked of YouTube's videos listing for one starting song. Bounded and free of the
 * seed's own decorations; the filter, not the question, decides what counts.
 */
export function unofficialQueries(seed: UnofficialSeed): string[] {
  const artists = (seed.artists ?? []).map((a) => String(a).trim()).filter(Boolean);
  const plain = plainTitle(String(seed.title ?? '')) || String(seed.title ?? '').trim();
  const base = [artists[0] ?? '', plain].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (!base) return [];
  const wanted = [`${base} remix`, `${base} mashup`, `${artists[0] ?? plain} unreleased`];
  return [...new Set(wanted)].slice(0, UNOFFICIAL_QUERIES_PER_SEED);
}

/**
 * UNOFFICIAL-SONGS-001: the extra questions asked of YouTube's videos listing — "<artist> unreleased",
 * "remix", "mashup" and "leak" per distinct lead artist across the run, for at most
 * UNOFFICIAL_ARTIST_BUDGET artists. Two
 * seeds by the same artist collapse to a single ask (the dedupe is by the artist's words, so "Playboi
 * Carti" and "playboi carti" do not ask twice), and the seed is carried so the pipeline can pin the
 * ask to a starting song for provenance.
 */
export function unofficialArtistQueries(seeds: UnofficialSeed[], catalogOnly = false): { artist: string; seed: UnofficialSeed; query: string }[] {
  const seen = new Set<string>();
  const out: { artist: string; seed: UnofficialSeed; query: string }[] = [];
  for (const seed of seeds) {
    // The artist as the run stores it, so the question reads like a person would type it ("Playboi
    // Carti unreleased"); the dedupe key is its words, so case cannot ask twice.
    const artist = String((seed.artists ?? [])[0] ?? '').trim();
    if (!artist) continue;
    const key = words(artist).join(' ');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const terms = catalogOnly ? ['preview', 'demo', 'remix', 'mashup'] : UNOFFICIAL_ARTIST_TERMS;
    for (const term of terms) out.push({ artist, seed, query: `${artist} ${term}` });
    if (seen.size >= UNOFFICIAL_ARTIST_BUDGET) break;
  }
  return out;
}

/** Words that carry no identity on their own, so a title made only of them needs its artist named. */
const GENERIC_TITLE_WORDS = new Set(['intro', 'outro', 'interlude', 'skit', 'untitled', 'pt', 'part', 'version', 'edit', 'mix', 'audio', 'video', 'full', 'album', 'ep', 'official']);

/** The letters and digits of a title, so punctuation and case cannot decide a match. */
function words(text: unknown): string[] {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * The words that name the song in an upload's title. Unlike `parseTitle`'s core this does not have to
 * be the whole title: a fan upload is titled "Kendrick Lamar - HUMBLE. (WELLS Remix) TikTok Edit
 * Remix", whose first " - " part is the artist's name, not the song. Measured 2026-12-05 on real
 * videos-search rows: the exact-core comparison kept 0 of 16 rows for a "HUMBLE." seed while these
 * words are present in 9 of them.
 */
function titleWords(title: string, version: string): string[] {
  const core = parseTitle(String(title ?? ''), version ?? '').core;
  return words(core).filter((w) => w.length > 1);
}

/**
 * How an upload relates to one starting song, or null when it does not. `seed` is reserved for the
 * original recording again (never returned — the original is simply dropped); `variant` a different
 * rendition of the same song (a remix, mashup or edit); `leak` an upload that names a starting artist and
 * carries a leak-style marker (unreleased, leak, a version tag); `mashup` the same but blended or
 * labelled as a mashup.
 */
export type UnofficialRelation = 'seed' | 'variant' | 'leak' | 'mashup' | 'remix' | null;

/** Every name that credits the seed: its artists and the featured artists its own title names. */
function seedArtistSet(seed: UnofficialSeed): Set<string> {
  return new Set([...splitArtists(seed.artists ?? []), ...parseTitle(String(seed.title ?? ''), seed.version ?? '').featured]);
}

type CatalogSeed = UnofficialSeed & {artist_ids?:Record<string,string>};
/** Docker reads only song catalog metadata. Require a linked artist page and an exact
 * credit. Release labels never trigger searches for leaked recordings or video uploads. */
export function catalogVariant(track: CatalogSeed & {provider?:string;kind?:string;video_type?:unknown}, seeds: CatalogSeed[]): boolean {
  if (track.provider !== 'ytmusic' || track.kind !== 'song' || !track.title) return false;
  if (track.video_type && track.video_type !== 'MUSIC_VIDEO_TYPE_ATV') return false;
  const page = track.artist_ids?.ytmusic;
  if (!page || !/^UC[\w-]{22}$/.test(page)) return false;
  const text = [track.title,track.version].join(' ');
  if (!/\b(?:remix(?:ed|es)?|rmx|mash[ -]?up|preview|unreleased|demo|leak(?:ed|s)?)\b/i.test(text) ||
    /\b(?:bootleg|unofficial|unauthori[sz]ed|pirated)\b/i.test(text) ||
    NOT_MUSIC.test(text) || parseTitle(track.title, track.version ?? '').versions.has('live')) return false;
  if (track.duration != null && (track.duration < 10 || track.duration > 20 * 60)) return false;
  const credits = new Set((track.artists ?? []).map(artistKey).filter(name => name && name !== 'unknown artist'));
  return seeds.some(seed => {
    if (seed.artist_ids?.ytmusic && seed.artist_ids.ytmusic !== page) return false;
    return seed.artists?.some(name => credits.has(artistKey(name))) &&
      (!seed.title || matchRecordings(seed,track).verdict === 'different');
  });
}

/**
 * An upload's title and channel as words, plus the same joined into a padded phrase string. A fan
 * upload is titled after the song and credited to the uploader's channel, so both are searched.
 */
function uploadHay(track: UnofficialSeed): { words: string[]; text: string } {
  const w = words(track.title).concat(words((track.artists ?? []).join(' ')));
  return { words: w, text: ` ${w.join(' ')} ` };
}

/**
 * Whether the upload's title or channel names one of the seed's artists as a phrase: "The Other
 * Band" must not answer for "The Band".
 */
function namesArtist(text: string, seedArtists: Set<string>): boolean {
  return [...seedArtists].some((a) => {
    const w = words(a);
    return w.length > 0 && text.includes(` ${w.join(' ')} `);
  });
}

/** The unofficial marker an upload carries, if any: "mashup" for a blend, "leak" for a leak or a version tag. */
function markerOf(text: string): 'leak' | 'mashup' | 'remix' | null {
  if (MARKER_WORDS.test(text)) return /\bmashup\b/.test(text) ? 'mashup' : REMIX_WORDS.test(text) && !LEAK_WORDS.test(text) ? 'remix' : 'leak';
  if (VERSION_TAG.test(text)) return 'leak';
  if (BLEND.test(text)) return 'mashup';
  return null;
}

/**
 * How a video relates to one starting song, or null when it does not.
 *
 * A fan upload is titled after the song and credited to the uploader's channel, not to the artist, so
 * the song is recognised by its words appearing anywhere in the upload's title or channel. A title of
 * nothing but common words ("Intro", "Song") is only accepted when the starting artist is named too,
 * so a stranger's "Intro (Remix)" cannot join the queue.
 *
 * Rule B ("leak"/"mashup"): an upload that names a starting artist as a phrase AND carries an
 * unofficial marker is kept even when no starting song's title appears in it. This is what makes a
 * starred-artist seed (which has no song title) and "Playboi Carti - One Day (unreleased)" uploaded
 * by a stranger findable. It is checked after the shared-artist and title-word paths so everything
 * already kept keeps the relation it had.
 */
export function unofficialRelation(track: UnofficialSeed, seed: UnofficialSeed): UnofficialRelation {
  if (matchRecordings(seed as never, track as never).verdict !== 'different') {
    // 'same' is the starting song itself (another catalogue's copy); 'uncertain' is too close to tell
    // apart from it, so neither is a find.
    return null;
  }
  const seedArtists = seedArtistSet(seed);
  // An upload credited to a starting artist is usually their own official release (YouTube's videos
  // listing credits the artist's channel): measured 2026-12-05, "I LUV IT" (Camila Cabello, Playboi
  // Carti) and Lil Yachty's "Hate Me" joined the queue labelled unreleased. Being credited counts as
  // naming the artist, so their upload needs a marker like anyone else's.
  const credited = splitArtists(track.artists ?? []).some((a) => seedArtists.has(a));
  const hay = uploadHay(track);
  const names = credited || namesArtist(hay.text, seedArtists);
  const wanted = titleWords(String(seed.title ?? ''), seed.version ?? '');
  if (wanted.length && wanted.every((w) => hay.words.includes(w))) {
    // Titled after the song: a remix, mashup or edit of it. Common-word titles need the artist as well.
    if (wanted.every((w) => GENERIC_TITLE_WORDS.has(w)) && !names) return null;
    return 'variant';
  }
  // Rule B: named after a starting artist and marked as a leak, an edit or a blend.
  if (names) {
    const marker = markerOf(hay.text);
    if (marker) return marker;
  }
  return null;
}

/**
 * Whether a YouTube video is a music upload related enough to one of the starting songs to join the
 * queue. Drops the original again, unrelated uploads, live recordings (a different performance),
 * and obvious non-music.
 */
export function isUnofficialCandidate(track: UnofficialSeed, seeds: UnofficialSeed[]): boolean {
  const title = String(track.title ?? '').trim();
  const artists = (track.artists ?? []).map((a) => String(a)).filter(Boolean);
  if (!title || !artists.length) return false;
  if (NOT_MUSIC.test(title)) return false;
  if (OFFICIAL_UPLOAD.test(title) && !markerOf(uploadHay(track).text)) return false;
  // LIVE / PREVIEW-FALLBACK-001: a live or otherwise non-studio rendition is a different performance,
  // never the recording the listener asked for. parseTitle reuses the same version vocabulary.
  if (parseTitle(title, track.version ?? '').versions.has('live')) return false;
  const dur = track.duration;
  if (typeof dur === 'number' && dur > 0 && (dur < 45 || dur > 20 * 60)) return false;
  return seeds.some((seed) => unofficialRelation(track, seed) !== null);
}

/**
 * UNOFFICIAL-SONGS-001: whether a mashup producer's own upload is one of the listener's songs by
 * name. The producer's channel is read whole and only when the setting is on, so the test is simply
 * that the upload's title or channel names a starting ARTIST as a phrase, or repeats a starting
 * song's title. No marker is needed here — the channel itself is the signal — which is what lets a
 * producer's "Lil Uzi Vert - Bankteller (produced by blaccmass)" join a run seeded by Uzi. The
 * original recording is still dropped, as are live and non-music uploads and implausible lengths.
 */
export function isUnofficialChannelUpload(track: UnofficialSeed, seeds: UnofficialSeed[]): boolean {
  const title = String(track.title ?? '').trim();
  const artists = (track.artists ?? []).map((a) => String(a)).filter(Boolean);
  if (!title || !artists.length) return false;
  if (NOT_MUSIC.test(title)) return false;
  if (parseTitle(title, track.version ?? '').versions.has('live')) return false;
  const dur = track.duration;
  if (typeof dur === 'number' && dur > 0 && (dur < 45 || dur > 20 * 60)) return false;
  const hay = uploadHay(track);
  return seeds.some((seed) => {
    if (matchRecordings(seed as never, track as never).verdict !== 'different') return false;
    if (namesArtist(hay.text, seedArtistSet(seed))) return true;
    const wanted = titleWords(String(seed.title ?? ''), seed.version ?? '');
    return wanted.length > 0 && wanted.every((w) => hay.words.includes(w));
  });
}

/** The little of a scored candidate the reserved place needs; structural so the helper stays pure. */
export interface ScoredLike {
  track: { key: string; unofficial?: boolean; added?: boolean; found?: unknown; custom?: boolean; sound_match?: unknown };
  final: number;
}

/** QUEUE-ADD-001: a row the listener added by hand is pinned and must never be displaced. */
function handAdded(track: ScoredLike['track']): boolean {
  return Boolean(track.added) && !track.found && !track.custom && !('sound_match' in track);
}

/**
 * UNOFFICIAL-SONGS-001: with the setting on, a run that surfaced unofficial candidates but chose none
 * of them reserves a place for the best one, so a leak or a mashup is not lost to a batch made
 * entirely of catalogue songs. One place per five songs of the batch (at least one), each taken from
 * the lowest-ranked chosen song that is neither unofficial nor one the listener added by hand. A key
 * the batch already holds is never added again.
 */
export function reserveUnofficial<T extends ScoredLike>(chosen: T[], scored: T[], batchSize: number): T[] {
  if (!chosen.length || batchSize <= 0) return chosen;
  const unofficial = (s: T): boolean => s.track.unofficial === true;
  if (chosen.some(unofficial)) return chosen;
  const places = Math.max(1, Math.floor(batchSize / 5));
  const held = new Set(chosen.map((s) => s.track.key));
  const adds = scored
    .filter((s) => unofficial(s) && !held.has(s.track.key))
    .sort((a, b) => b.final - a.final)
    .slice(0, places);
  if (!adds.length) return chosen;
  const victims = chosen
    .map((s, i) => ({ i, s }))
    .filter(({ s }) => !unofficial(s) && !handAdded(s.track))
    .sort((a, b) => a.s.final - b.s.final);
  const out = [...chosen];
  for (let n = 0; n < adds.length && n < victims.length; n++) out[victims[n]!.i] = adds[n]!;
  return out;
}
