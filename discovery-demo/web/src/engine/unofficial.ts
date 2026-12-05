/**
 * UNOFFICIAL-SONGS-001: the "Include unreleased songs, remixes and mashups" discovery source.
 *
 * When the listener turns the setting on, discovery also asks YouTube's *videos* listing for uploads
 * related to their starting songs — fan remixes, mashups and unreleased tracks that the songs
 * catalogue does not hold. The work is strictly bounded (a few seeds, two questions each, a small
 * page) and only happens when the setting is on; off adds no request at all.
 *
 * A candidate is kept only when it is recognisably one of the listener's songs: a different
 * recording (a remix, mashup, sped-up or live-free edit) that shares the starting song's artist or
 * its title words. The original recording itself is never kept — that is the starting song again —
 * and the recording identity keeps a remix separate from the original, so nothing is ever silently
 * swapped for the version the listener asked to hear.
 *
 * TypeScript port of server/airwave_discovery/unofficial.py; the Python file is the reference.
 */
import { matchRecordings, parseTitle, splitArtists } from './identity';

/** At most this many starting songs are asked about in one run. */
export const UNOFFICIAL_SEED_BUDGET = 6;
/** Rows requested from YouTube per question. */
export const UNOFFICIAL_PER_QUERY = 8;
/** Questions per starting song. */
export const UNOFFICIAL_QUERIES_PER_SEED = 2;

/**
 * Titles that name a container, a spoken word recording or a scam, not a song. A remix or a mashup
 * is wanted and is never listed here.
 */
const NOT_MUSIC =
  /\b(full album|full ep|playlist|mixtape|compilation|megamix|non[- ]?stop|dj set|live stream|livestream|concert|interview|reaction|podcast|behind the scenes|tutorial|type beat|sample pack|free download|ringtone)\b/i;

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
 * How a video relates to one starting song, or null when it does not. `seed` marks the original
 * recording again (drop it); `variant` a different rendition of the same song (a remix, mashup or
 * edit); `artist` other music by the same lead artist (an unreleased track).
 *
 * A fan upload is titled after the song and credited to the uploader's channel, not to the artist, so
 * the song is recognised by its words appearing anywhere in the upload's title or channel. A title of
 * nothing but common words ("Intro", "Song") is only accepted when the starting artist is named too,
 * so a stranger's "Intro (Remix)" cannot join the queue.
 */
export function unofficialRelation(track: UnofficialSeed, seed: UnofficialSeed): 'seed' | 'variant' | 'artist' | null {
  const verdict = matchRecordings(seed as never, track as never).verdict;
  // 'same' is the starting song itself (another catalogue's copy); 'uncertain' is too close to tell
  // apart from it, so neither is a find.
  if (verdict !== 'different') return null;
  const seedArtists = new Set([
    ...splitArtists(seed.artists ?? []),
    ...parseTitle(String(seed.title ?? ''), seed.version ?? '').featured,
  ]);
  const sharesArtist = splitArtists(track.artists ?? []).some((a) => seedArtists.has(a));
  if (sharesArtist) return 'artist';
  const wanted = titleWords(String(seed.title ?? ''), seed.version ?? '');
  if (!wanted.length) return null;
  const hay = words(track.title).concat(words((track.artists ?? []).join(' ')));
  const hayText = ` ${hay.join(' ')} `;
  // The artist's name is looked for as a phrase: "The Other Band" must not answer for "The Band".
  const namesArtist = [...seedArtists].some((a) => {
    const w = words(a);
    return w.length > 0 && hayText.includes(` ${w.join(' ')} `);
  });
  if (!wanted.every((w) => hay.includes(w))) return null;
  // Titled after the song: a remix, mashup or edit of it. Common-word titles need the artist as well.
  if (wanted.every((w) => GENERIC_TITLE_WORDS.has(w)) && !namesArtist) return null;
  return 'variant';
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
  // LIVE / PREVIEW-FALLBACK-001: a live or otherwise non-studio rendition is a different performance,
  // never the recording the listener asked for. parseTitle reuses the same version vocabulary.
  if (parseTitle(title, track.version ?? '').versions.has('live')) return false;
  const dur = track.duration;
  if (typeof dur === 'number' && dur > 0 && (dur < 45 || dur > 20 * 60)) return false;
  return seeds.some((seed) => unofficialRelation(track, seed) !== null);
}
