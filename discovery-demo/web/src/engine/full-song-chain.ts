/**
 * SOURCE-CHAIN-001 — finding a downloadable full song, by asking more than once.
 *
 * Owner: "The downloader & sources needs to download 100% of songs ... Ensure sources can download
 * needed data and actively trys different or retries sources."
 *
 * The old path asked YouTube Music one question — `"<first artist> <title>"` — and if no result
 * passed `matchRecordings` it recorded "no source" for six hours. That is a thin search for a
 * permanent verdict: the matcher rejects a candidate whose duration differs by more than 8s, so a
 * single long upload (or an upload credited to the label rather than the artist) made a song
 * undownloadable forever.
 *
 * This widens the search in order of confidence and stops at the first thing worth downloading:
 *
 *   1. YouTube Music, several phrasings of the question — a confident match is still a confident match.
 *   2. YouTube's videos, which the songs catalogue does not contain — game soundtracks and
 *      small-creator uploads live there. Only a confident match counts: a user upload is accepted
 *      solely when the matcher calls it the same recording, never as a near miss.
 *   3. SoundCloud, the same phrasings — both shells already allow yt-dlp to fetch soundcloud.com,
 *      so a match there is genuinely downloadable rather than merely identified.
 *   4. Bandcamp and Audius public tracks, creator-downloadable CC HearThis tracks, then licensed Internet Archive single-track uploads,
 *      all held to the same recording identity standard.
 *
 * A candidate must be confidently the same recording; a near miss never makes a full song ready.
 */
import type { Track } from '../api';
import { CancelToken } from './net';
import { sourceIdentity } from './source-failure';
import { artistKey, fold, isrcKey, matchRecordings } from './identity';
import { recordingCandidate, soundCloudCredit, verifiedSourceFor } from './verified-sources';

export interface SearchSource {
  search(q: string, limit: number, c?: unknown): Promise<Track[]>;
}

export interface ChainSources {
  ytm: SearchSource;
  /** Optional authorized catalog for a background music request cancelled by our own deadline. */
  timeoutCatalog?: SearchSource;
  /** Null when the shell cannot reach SoundCloud; the chain then simply has one fewer leg. */
  sc: SearchSource | null;
  /** YouTube's videos, outside the songs catalogue (SOURCE-VIDEO-001). Optional: an older shell has none. */
  videos?: SearchSource | null;
  bandcamp?: SearchSource | null;
  audius?: SearchSource | null;
  hearthis?: SearchSource | null;
  archive?: SearchSource | null;
  /** PREVIEW-FALLBACK-001: catalogue searches kept only for their public preview clip. */
  apple?: SearchSource | null;
  deezer?: SearchSource | null;
}

export interface FullSongResult {
  id: string | null;
  source: 'match' | 'video' | 'soundcloud' | 'bandcamp' | 'audius' | 'hearthis' | 'archive' | 'none';
  /** A direct link for a source that is not a YouTube video id (SoundCloud). */
  url?: string;
  /** Optional source diagnostic; never authorizes uncertain playback. */
  note?: string;
  /** A source deadline is a transient miss. Do not negative-cache it. */
  timedOut?: boolean;
  /**
   * PREVIEW-FALLBACK-001. Only ever set alongside `source: 'none'`: no platform holds the full
   * recording, so this public, unencrypted clip (Apple iTunes / Deezer, no account) is the best that
   * exists. It is never a full song and must never be treated as one — the caller plays it solely
   * because the alternative is silence, and only when it is the same recording.
   */
  preview?: { url: string; provider: 'apple' | 'deezer' };
}

export interface ChainOptions {
  /** Passed through to the provider clients (metering, cache refresh). */
  ctx?: unknown;
  /** Include any direct-link validation in this same attempt. */
  startedAt?: number;
  /** Upper bound on searches per provider, so one song cannot spend the whole beat. */
  maxQueries?: number;
  /** A user selection may overlap a slow first catalogue with the video search. */
  foreground?: boolean;
  /** Results to ask each provider for. */
  limit?: number;
  /**
   * Links already known not to work for this song (SOURCE-SWAP-001). A candidate resolving to one
   * of these is skipped at every stage, so a retry genuinely
   * tries something else instead of re-offering the upload that just failed.
   */
  exclude?: readonly string[];
  /** A public YouTube refusal: do not spend the remaining recovery budget on more YouTube IDs. */
  avoidYouTube?: boolean;
  /** A temporary search refusal leaves cached matches and catalog fallback available. */
  musicSearchPaused?: boolean;
  /**
   * EXPLICIT-PREFER-001: the listener prefers the explicit version. Among recordings the matcher calls the same, an
   * explicit one wins; a found clean one is used only after a short search for the explicit version comes up empty.
   */
  preferExplicit?: boolean;
  /** With `preferExplicit`: the caller already holds a clean version, so answer only with an explicit one (else none). */
  explicitOnly?: boolean;
}

/**
 * EXPLICIT-PREFER-001: true for an explicit recording, false for a clean (edited) one, null when unknown. The
 * catalogue's own flag decides when it has one (YouTube Music's E badge, Deezer, Apple); otherwise the title's words.
 */
const EXPLICIT_WORDS = /[([]\s*(?:explicit(?: version)?|dirty(?: version)?|uncensored|uncut)\s*[)\]]|\s[-–—]\s(?:explicit|dirty)(?: version)?\s*$/i;
const CLEAN_WORDS = /[([]\s*(?:clean(?: version| edit)?|censored|edited(?: version)?|radio edit)\s*[)\]]|\s[-–—]\s(?:clean|censored)(?: version)?\s*$/i;
export function explicitness(t: Pick<Track, 'title'> & { explicit?: boolean | null }): boolean | null {
  if (typeof t.explicit === 'boolean') return t.explicit;
  const title = String(t.title ?? '');
  if (EXPLICIT_WORDS.test(title)) return true;
  if (CLEAN_WORDS.test(title)) return false;
  return null;
}
/** Explicit first, then unknown, then known clean. */
const explicitRank = (t: Track): number => ({ true: 0, null: 1, false: 2 } as const)[String(explicitness(t)) as 'true' | 'null' | 'false'];

const DEFAULT_MAX_QUERIES = 4;
const DEFAULT_LIMIT = 8;

/** Drop a trailing "(feat. …)" / "[feat. …]" credit, and bare "feat. …" after the title. */
const withoutFeature = (title: string): string =>
  title.replace(/\s*[([]\s*(?:feat|ft|featuring|with)\.?\s[^)\]]*[)\]]/gi, '')
    .replace(/\s+(?:feat|ft|featuring)\.?\s+.*$/i, '')
    .trim();

/**
 * The questions to ask about one song, most specific first. A different phrasing finds uploads the
 * first one missed; the matcher still decides what counts, so widening the question cannot widen
 * what is accepted.
 */
export function searchVariants(t: Pick<Track, 'title' | 'artists'>): string[] {
  const title = String(t.title ?? '').trim();
  const artists = (t.artists ?? []).map(a => String(a).trim()).filter(Boolean);
  const first = artists[0] ?? '';
  // Apple supplies one display credit for a whole collaboration. Search
  // for the lead first and retain the full credit for identity checks.
  const lead = artists.length === 1 && first.includes(', ') && /, .*?(?:, | & )/.test(first)
    ? first.split(', ')[0]!.trim() : first;
  const plain = withoutFeature(title);
  // Some catalogs store the radio edition separately or use "Radio Version".
  // Change only the queries, keeping the original track for identity checks.
  const base = plain.replace(/\s*(?:[([]\s*radio (?:edit|version)\s*[)\]]|[-–—]\s*radio (?:edit|version))$/i, '').trim();
  const radio = base && base !== plain ? [
    [artists.join(' '), base].join(' '),
    [lead, base, /radio edit/i.test(plain) ? 'Radio Version' : 'Radio Edit'].join(' '),
  ] : [];
  const out = [
    `${lead} ${title}`,
    ...radio,
    ...(lead !== first ? [`${lead} ${plain}`] : []),
    `${first} ${title}`,
    `${first} ${plain}`,
    title,
    `${artists.join(' ')} ${plain}`,
    plain,
  ].map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return [...new Set(out)];
}

/** Turn a verified whole-track candidate into the downloader's link or video id. */

const SITE_PROVIDERS = ['soundcloud', 'bandcamp', 'audius', 'hearthis', 'archive'];

/**
 * SC-NOLINK-001: a site upload is only fetched by its link. One without a link (a preview-only
 * SoundCloud track, SC-SNIP-001) is a correct match that nothing can download; never return it.
 */
const downloadable = (t: Track): boolean => !SITE_PROVIDERS.includes(t.provider) || !!t.url;

const resultFor = (t: Track, source: 'match' | 'video' | 'soundcloud' | 'bandcamp' | 'audius' | 'hearthis' | 'archive'): FullSongResult => {
  // Site uploads use their validated track links; YouTube Music uses the video id.
  const url = SITE_PROVIDERS.includes(t.provider) && t.url ? String(t.url) : undefined;
  return { id: url ? null : (t.platform_id ?? null), source, ...(url ? { url } : {}) };
};

// The Android service has a 60s reply deadline. Bound a whole provider's
// variants together so a stalled provider leaves time for the other sources.
class SourceTimeout extends Error {}
async function boundedSearch(src: SearchSource, q: string, limit: number, ctx: unknown, ms: number) {
  if (ms <= 0) throw new SourceTimeout();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const token = ctx && typeof ctx === 'object' && !('token' in ctx) ? new CancelToken() : null;
  const scope = token ? { ...ctx as object, token } : ctx;
  try {
    return await Promise.race([src.search(q, limit, scope), new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new SourceTimeout());
        token?.cancel('Source deadline');
      }, ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// Runtime metadata can differ across catalogs. Allow at most four seconds
// and 1.5% for official album tracks with full credits. The normal identity
// check still rules out version conflicts before this fallback is considered.
function sameAlbumCut(t: Track, r: Track & {video_type?: string}): boolean {
  if (t.provider !== 'deezer' || r.provider !== 'ytmusic' || r.kind !== 'song' ||
      r.video_type !== 'MUSIC_VIDEO_TYPE_ATV' || !r.album?.trim()) return false;
  if (!t.duration || !r.duration) return false;
  const gap = Math.abs(t.duration - r.duration);
  if (gap > 4 || gap > 0.015 * Math.min(t.duration, r.duration)) return false;
  if (!fold(t.title) || fold(t.title) !== fold(r.title) ||
      typeof t.explicit !== 'boolean' || t.explicit !== r.explicit) return false;
  if (t.isrc && r.isrc && isrcKey(t.isrc) !== isrcKey(r.isrc)) return false;
  const target = (t.artists ?? []).map(artistKey);
  const actual = (r.artists ?? []).map(artistKey);
  return target.length >= 2 && target.length === actual.length && target[0] === actual[0] &&
    new Set(target).size === target.length && target.every(name => !!name && actual.includes(name));
}

/**
 * Ask one provider every phrasing until something confident turns up. A provider that throws
 * ends its own leg only — the next source still gets its turn.
 */
async function askSource(
  src: SearchSource, t: Track, variants: string[], limit: number, ctx: unknown,
  dead: (c: Track) => boolean, preferExplicit = false, onTimeout?: (deadline: boolean) => void, budget = 4500,
): Promise<Track | null> {
  const deadline = Date.now() + budget;
  for (const q of variants) {
    let results: Track[];
    try {
      results = await boundedSearch(src, q, limit, ctx, deadline - Date.now());
    } catch (error) {
      if (error instanceof SourceTimeout) onTimeout?.(true);
      else if (error instanceof Error && /\b(?:429|50[234])\b|timed? ?out|catalog is busy/i.test(error.message)) onTimeout?.(false);
      return null; // this provider is not answering; the chain moves on
    }
    const same: Track[] = [];
    let albumCut: Track | undefined;
    for (const r of results) {
      if (dead(r) || !downloadable(r)) continue; // already failed, or no link the downloader can fetch
      const v = matchRecordings(t as never, recordingCandidate(t, r) as never);
      if (v.verdict === 'uncertain' && sameAlbumCut(t, r)) {
        albumCut ??= r;
        continue;
      }
      if (v.verdict !== 'same') {
        // Some uploads repeat the credited lead in the title. Strip only a
        // redundant prefix, then require the same strict recording match.
        const parts = /^(.+?)\s+[-–—]\s+(.+)$/.exec(r.title);
        const lead = artistKey(t.artists?.[0] || t.artist || '');
        if (!parts || !lead || !t.duration || !r.duration) continue;
        // Catalogs can put the entire ordered credit before the title, while
        // the channel is credited to the lead alone. Never accept a guest
        // match or change a version just to recover a missing queue source.
        const prefix = artistKey(parts[1]!);
        const channel = artistKey(r.artists?.[0] || r.artist || '');
        const artists = t.artists ?? [];
        const group = artists.length > 1 && prefix === artistKey(artists.join(', '));
        if (group) {
          const edition = explicitness(r);
          if (t.explicit != null && edition != null && t.explicit !== edition) continue;
          if (t.isrc && r.isrc && t.isrc.toUpperCase() !== r.isrc.toUpperCase()) continue;
        }
        if ((prefix !== lead && !group) || (channel !== lead && !(group && channel === prefix)) ||
            matchRecordings(t as never, { ...r, title: parts[2]! } as never).verdict !== 'same') continue;
      }
      if (!preferExplicit) return r;
      same.push(r);
    }
    // EXPLICIT-PREFER-001: the same recording in its explicit version beats one listed above it.
    if (same.length) return [...same].sort((a, b) => explicitRank(a) - explicitRank(b))[0]!;
    if (albumCut) return albumCut;
  }
  return null;
}

/**
 * EXPLICIT-PREFER-001: one question to YouTube Music and one to YouTube's videos, both naming the explicit version and
 * asked AT THE SAME TIME (owner, 2026-12-05: "ensure the explict prefer doesnt take anymore time"). Only a recording the
 * matcher calls the same AND that is explicit counts; the songs catalogue wins over a video.
 */
function askExplicit(s: ChainSources, t: Track, variants: string[], limit: number, ctx: unknown,
  dead: (c: Track) => boolean, avoidYouTube: boolean): Promise<FullSongResult | null> {
  if (avoidYouTube || !variants[0]) return Promise.resolve(null);
  const q = [`${variants[0]} explicit`];
  const notExplicit = (c: Track) => dead(c) || explicitness(c) !== true;
  const song = askSource(s.ytm, t, q, limit, ctx, notExplicit, true);
  const video = s.videos ? askSource(s.videos, t, q, limit, ctx, notExplicit, true) : Promise.resolve(null);
  return Promise.all([song, video]).then(([sg, vd]) => (sg ? resultFor(sg, 'match') : vd ? resultFor(vd, 'video') : null), () => null);
}

/**
 * The best downloadable source for one song, or `{id: null, source: 'none'}` when nobody has it.
 * `none` is a report that every source was asked — it is not a reason to stop retrying later, since
 * uploads appear over time.
 */
export async function findFullSong(t: Track, s: ChainSources, o: ChainOptions = {}): Promise<FullSongResult> {
  let timedOut = false;
  const onTimeout = () => { timedOut = true; };
  const limit = o.limit ?? DEFAULT_LIMIT;
  const variants = searchVariants(t).slice(0, Math.max(1, o.maxQueries ?? DEFAULT_MAX_QUERIES));
  // Compare on the link the downloader would actually be given, which is what failed.
  const excluded = new Set((o.exclude ?? []).map(sourceIdentity));
  const dead = (c: Track): boolean => {
    if (!excluded.size) return false;
    const r = resultFor(c, 'match');
    return (!!r.url && excluded.has(sourceIdentity(r.url))) || (!!r.id && [...excluded].some(x => x.includes(r.id!)));
  };

  // The queue releases a lookup at 20 seconds. Budget the whole chain,
  // reserving time for later providers even if several never answer.
  const deadline = (o.startedAt ?? Date.now()) + 16_000;
  let remaining = [!o.avoidYouTube && s.ytm, !o.avoidYouTube && s.videos, s.sc,
    s.bandcamp, s.audius, s.hearthis, s.archive].filter(Boolean).length;
  let musicExpired = false;
  const ask = (src: SearchSource, preferExplicit = false, queries = variants, count = limit) => {
    const left = deadline - Date.now();
    // Give the most likely catalogues up to 4.5 seconds. Unspent time
    // rolls forward. Never issue another search after exhausting the budget.
    const budget = Math.min(4500, Math.ceil(left * 2 / (remaining + 1)));
    remaining = Math.max(0, remaining - 1);
    return askSource(src, t, queries, count, o.ctx, dead, preferExplicit, expired => {
      if (expired && src === s.ytm) musicExpired = true;
      onTimeout();
    }, budget);
  };

  // SOURCE-VERIFIED-001: an exact recording the owner has confirmed by hand overrides search and
  // identity for that one song (e.g. a track that only exists under a re-uploader's name). The URL
  // is a public source the app already downloads from; it is skipped only if that very link already
  // failed this run, so a retry still falls through to the normal chain.
  const verified = verifiedSourceFor(t);
  if (verified && !excluded.has(sourceIdentity(verified.url))) {
    return { id: null, source: verified.source, url: verified.url, note: verified.note };
  }

  // A refused YouTube URL should reach another platform before paying for more YouTube mirrors.
  // This only changes search order: the same identity/version/duration checks still apply.
  const scFirst = !o.explicitOnly && (soundCloudCredit(t) || o.musicSearchPaused || t.provider === 'spotify' || t.provider === 'soundcloud' ||
    (Array.isArray(t.also_on) && t.also_on.some(link => link?.provider === 'spotify' || link?.provider === 'soundcloud')) ||
    [...excluded].some(url => {
    try { const host = new URL(url).hostname; return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com'); }
    catch { return false; }
  }));
  let preferredSc: Track | null = null;
  if (scFirst && s.sc) {
    preferredSc = await ask(s.sc, o.preferExplicit);
    if (preferredSc && (!o.preferExplicit || explicitness(preferredSc) === true)) return resultFor(preferredSc, 'soundcloud');
  }
  // A terminal age refusal is a provider-level circuit breaker for this recovery pass, not just
  // the one URL. Every YouTube ID here is subject to the same gate; try the remaining public
  // platforms under the same strict recording matcher instead of serially spending a retry per ID.
  const avoidYouTube = o.avoidYouTube === true;
  const prefer = o.preferExplicit === true;
  // EXPLICIT-PREFER-001 (owner, 2026-12-05): "prefer explicit version of song ... its okay to fallback to non
  // explicit but only when an explict doesnt exist". A clean match found here is held back while one more question
  // looks for the explicit version; it is returned only when that finds nothing.
  // The explicit question starts with the plain one, so waiting on it never adds a round trip.
  const probe = prefer ? askExplicit(s, t, variants, limit, o.ctx, dead, avoidYouTube) : null;
  if (prefer && o.explicitOnly) {
    const firstQ = avoidYouTube ? Promise.resolve(null) : ask(s.ytm, true, variants.slice(0, 1));
    const [first, extra] = await Promise.all([firstQ, probe]);
    if (first && explicitness(first) === true) return resultFor(first, 'match');
    return extra ?? { id: null, source: 'none' };
  }
  const settle = async (found: Track, source: Parameters<typeof resultFor>[1]): Promise<FullSongResult> => {
    if (!prefer || explicitness(found) === true) return resultFor(found, source);
    return (await probe) ?? resultFor(found, source);
  };
  if (preferredSc) return settle(preferredSc, 'soundcloud');
  const music = avoidYouTube ? Promise.resolve(null) : ask(s.ytm, prefer);
  let video: Promise<Track | null> | undefined;
  if (o.foreground && !avoidYouTube && s.videos && !prefer) {
    // Keep fast hits single-request. Once the music query stalls, accept
    // the first verified recording. A fast miss cannot cancel a slower hit.
    let timer: ReturnType<typeof setTimeout> | number | undefined;
    const slow = new Promise<undefined>(resolve => { timer = setTimeout(resolve, 350); });
    const early = await Promise.race([music, slow]);
    clearTimeout(timer);
    if (early === undefined) {
      video = ask(s.videos);
      const winner = await Promise.race([
        music.then(track => ({ track, source: 'match' as const })),
        video.then(track => ({ track, source: 'video' as const })),
      ]);
      if (winner.track) return resultFor(winner.track, winner.source);
    }
  }
  const exact = await music;
  if (exact) return settle(exact, 'match');
  // A slow refusal can arrive after our own cancellation. In that case
  // YouTubeMusic never sees the HTTP response that normally starts recovery.
  // Use a fresh token and one query within the original overall deadline.
  if (musicExpired && s.timeoutCatalog && !o.foreground && !avoidYouTube) {
    const budget = Math.min(2200, deadline - Date.now());
    const recovered = await askSource(s.timeoutCatalog, t, variants.slice(0, 1), limit, o.ctx, dead, prefer, onTimeout, budget);
    if (recovered) return settle(recovered, 'match');
  }

  // A user upload is held to the strict bar: confident matches only, never a near miss. The
  // matcher's own version tokens (slowed, reverb, remix, cover) reject the re-uploads that make up
  // most of what a video search returns.
  if (s.videos && !avoidYouTube) {
    const onVideo = await (video ?? ask(s.videos, prefer));
    if (onVideo) return settle(onVideo, 'video');
  }

  if (s.sc && !scFirst) {
    const onSc = await ask(s.sc);
    if (onSc) return resultFor(onSc, 'soundcloud');
  }

  // Community uploads are not offered as uncertain near misses: same recording or no match.
  if (s.bandcamp) {
    const onBandcamp = await ask(s.bandcamp);
    if (onBandcamp) return resultFor(onBandcamp, 'bandcamp');
  }
  if (s.audius) {
    const onAudius = await ask(s.audius);
    if (onAudius) return resultFor(onAudius, 'audius');
  }
  if (s.hearthis) {
    const onHearThis = await ask(s.hearthis);
    if (onHearThis) return resultFor(onHearThis, 'hearthis');
  }
  if (s.archive) {
    // Last resort: at most two distinct queries, so unavailable songs do not keep the spinner
    // alive through a long sequence of licensed Archive item-detail requests.
    const archiveQueries = [...new Set([variants[0], t.title].filter((v): v is string => !!v))].slice(0, 2);
    const onArchive = await ask(s.archive, false, archiveQueries, Math.min(4, limit));
    if (onArchive) return resultFor(onArchive, 'archive');
  }

  // PREVIEW-FALLBACK-001: nobody holds the full recording. Before reporting silence, take the public
  // preview clip the catalogue search offers for this very recording (Apple iTunes, then Deezer) —
  // no account, no token — so the listener hears something rather than nothing. One query each: a
  // preview is a courtesy, not worth spending the download budget on.
  const preview = await findPreview(s, t, variants[0], limit, o.ctx, onTimeout, deadline + 2000);
  return { id: null, source: 'none', ...(preview ? { preview } : {}), ...(timedOut ? { timedOut: true } : {}) };
}

/**
 * The first public preview clip that is confidently the same recording, or null. Strict identity
 * applies exactly as for a full download: a near miss never becomes a preview either.
 */
async function findPreview(
  s: ChainSources, t: Track, q: string | undefined, limit: number, ctx: unknown, onTimeout: () => void, deadline: number,
): Promise<{ url: string; provider: 'apple' | 'deezer' } | null> {
  if (!q) return null;
  const legs: [SearchSource | null | undefined, 'apple' | 'deezer'][] = [[s.apple, 'apple'], [s.deezer, 'deezer']];
  for (const [src, provider] of legs) {
    if (!src) continue;
    let results: Track[];
    try {
      results = await boundedSearch(src, q, limit, ctx, Math.min(2500, deadline - Date.now()));
    } catch (error) {
      if (error instanceof SourceTimeout) onTimeout();
      continue; // this catalogue is not answering; the next one still gets its turn
    }
    const hit = results.find(r => r.preview && matchRecordings(t as never, r as never).verdict === 'same');
    if (hit?.preview) return { url: String(hit.preview), provider };
  }
  return null;
}
