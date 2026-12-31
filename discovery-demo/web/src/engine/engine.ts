/**
 * The one scoring implementation. TypeScript port of server/airwave_discovery/engine.py. Pure and
 * deterministic: same seeds, candidates, feedback, vectors, settings and `now` give the same queue.
 * Dates are passed as ISO strings (YYYY-MM-DD) and `now` as a Date at UTC midnight, matching Python's date.
 */
import { applyRankingFormula, rankingInputs } from './ranking-formula';
import * as G from './genres';
import { AFFINITY_FACTORS, CHOSEN_BOOST, CHOSEN_ORIGINS, DEFAULT_ENGINE, FEEDBACK_WEIGHTS, FRESH_WEIGHT_MULTIPLIER,
  POP_FLOOR,
  AGE_FLOOR,
  leanFloor,
  unknownLeanFit,
  AGE_OLDEST, MODE_MULTIPLIERS, type EngineConfig, type Weights, type Factor } from './config';
import { splitArtists } from './identity';
import { recommendationGuard, searchCredit } from './recommendation-guard';
import { releaseYear, trackEraFit, type EraBand } from './era';
import { TASTE_WEIGHT, tasteFit, type TasteProfile } from './taste';
import type { ListenerFit, Preference } from './listener-preferences';
import { tasteFit2, type TasteBlend } from './taste2';
import { SEED_GUESS_SOURCE, SOUND_GUESS_SOURCE } from './infer';
import { albumKeyOf, cleanAlbumTitle, type AlbumOf } from './album-key';
import { tooClose } from './artist-variety';

export const SEED_FACTORS = ['audio', 'genre', 'artist', 'provider', 'tempo'] as const;
export const GLOBAL_FACTORS = ['feedback', 'freshness', 'novelty'] as const;

// relation: [strength, human label, counts as provider evidence]
export const RELATION: Record<string, [number, string, boolean]> = {
  related_song: [1.0, 'YouTube Music lists it under “You might also like” for', true],
  radio: [0.85, "It plays on YouTube Music's radio for", true],
  sc_recommended: [0.85, 'SoundCloud recommends it next to', true],
  artist_radio: [0.7, "It is on Deezer's artist radio for", true],
  related_artist_top: [0.55, 'A top song by an artist Deezer relates to', true],
  ytm_related_artist: [0.55, 'A song by an artist YouTube Music lists as similar to', true],
  seed_artist_top: [0.6, 'Another song by the artist of', true],
  recent: [0.45, 'A recent release connected to', true],
  genre_chart: [0.0, 'From the Deezer genre chart matching', false], // exploration pool, not relatedness
  // Apple's search for the seed's own title and artist: the same catalogue, not a platform's view of relatedness.
  search_match: [0.5, 'Apple Music’s catalogue turns it up for', false],
  // ALBUM-TASTE-001: the rest of an album the listener keeps playing, fetched for a starting song on it.
  same_album: [0.6, 'From the album you keep playing, like', true],
  // COLOR-DISCOVERY-001: the listener's own colours asked the services for this, so discovery keeps
  // finding new music after the starting songs' own sources are spent. Exploration, not relatedness.
  taste_colour: [0.0, 'Your sound leans this way, so the services were asked for more of', false],
  // DISCOVER-BREADTH-001: a song by an artist who shares a verified Deezer credit with the starting artist,
  // and the same one or two steps further out. Each step out weighs less.
  collab_1: [0.6, 'A song by an artist who has shared a credit with', true],
  collab_2: [0.45, 'A song by a collaborator of a collaborator of', true],
  collab_3: [0.3, 'A song by someone three collaborations out from', true],
  // DISCOVER-LEAN-001: the dials' own lanes. Related acts chosen for having few followers, and albums opened at the
  // asked end of a connected artist's catalogue. Relatedness is real but one step out, like a related act's top song.
  underground_artist_top: [0.5, 'A top song by a less-followed artist Deezer relates to', true],
  era_album: [0.5, 'From an album of the period you asked for, by an artist connected to', true],
  deep_cut: [0.6, 'A lesser-played song by the artist of', true],
};
export const EXPLORATION_RELATIONS = new Set(['genre_chart', 'taste_colour']);

export interface Settings {
  adventurous: number; // 0 familiar .. 1 adventurous; 0.5 is neutral scoring
  /** AGE-SLIDER-001: 0 older .. 1 newer; 0.5 neutral. Replaces `fresh`; absent falls back through it. */
  newness?: number;
  /** POP-SLIDER-001: 0 underground .. 1 mainstream; 0.5 neutral. */
  popularity?: number;
  /** @deprecated the old “prefer new releases” checkbox; read only when `newness` is absent. */
  fresh?: boolean;
  vocals: 'any';
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
/** AGE-SLIDER-001: the Newer↔Older position, however old the stored settings are. */
export const newnessOf = (s: Settings): number => (typeof s.newness === 'number' ? clamp01(s.newness) : s.fresh ? 1.0 : 0.5);
/** POP-SLIDER-001: the Underground↔Mainstream position; absent means neutral. */
export const popularityOf = (s: Settings): number => (typeof s.popularity === 'number' ? clamp01(s.popularity) : 0.5);

export function normaliseSettings(s: Partial<Settings>): Settings {
  const a = Number(s.adventurous ?? 0.5);
  const n = typeof s.newness === 'number' && Number.isFinite(s.newness) ? clamp01(s.newness) : s.fresh ? 1.0 : 0.5;
  const p = typeof s.popularity === 'number' && Number.isFinite(s.popularity) ? clamp01(s.popularity) : 0.5;
  return { adventurous: Number.isFinite(a) ? clamp01(a) : 0.5, newness: n, popularity: p, fresh: n > 0.5, vocals: 'any' };
}

export interface Release {
  date: string;
  precision: 'day' | 'month' | 'year';
  kind?: string;
  source?: string;
}

export interface Provenance {
  seed: string;
  relation: string;
  rank?: number;
  via?: string;
  /** Gathering source id (e.g. "deezer-artist-radio"); its first segment names the provider family. */
  source?: string;
}

export interface Track {
  key: string;
  title: string;
  artists: string[];
  tags: G.Tag[];
  provenance: Provenance[];
  release: Release | null;
  bpm: number | null;
  unavailable?: boolean;
  artist_from_url?: boolean;
  emphasis?: number;
  album?: string | null;
}

export interface Reason {
  factor: string;
  text: string;
  weight: number;
}

export interface Scored {
  track: Track;
  final: number;
  affinity: number;
  coverage: number;
  bestSeed: string | null;
  perSeed: Record<string, number>;
  factors: Record<string, number | null>;
  weightsUsed: Record<string, number>;
  tier: string;
  exposurePenalty: number;
  /** REMOVE-FOREVER-001: pushed down for being like a song the listener removed. */
  removedNear?: boolean;
  reasons: Reason[];
  preference?: Preference;
  uncertainty: string[];
  formulaError?: string;
  newRelease: boolean;
}

// ---------------------------------------------------------------------------------------------
// factor helpers
// ---------------------------------------------------------------------------------------------
export function calibrateAudio(cos: number): number {
  return Math.min(1, Math.max(0, (cos - 0.3) / 0.55));
}

export function tempoFit(a: number | null | undefined, b: number | null | undefined): number | null {
  if (!a || !b || a <= 0 || b <= 0) return null;
  let r = Math.abs(Math.log2(a / b));
  r = Math.min(r, Math.abs(r - 1.0)); // half/double time
  return Math.max(0, 1.0 - r / 0.25);
}

/** Days from `now` to the date; null unless the precision is day or month. */
export function ageDays(rel: Release | null | undefined, now: Date): number | null {
  if (!rel || (rel.precision !== 'day' && rel.precision !== 'month')) return null;
  const s = rel.date;
  const iso = rel.precision === 'day' ? s : s + '-15';
  const d = parseIsoDate(iso);
  if (!d) return null;
  return Math.round((utcMidnight(now) - d) / 86400000);
}

function parseIsoDate(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // reject impossible dates such as 2026-02-30 (Python's fromisoformat raises for them)
  const back = new Date(t);
  if (back.getUTCMonth() !== Number(m[2]) - 1 || back.getUTCDate() !== Number(m[3])) return null;
  return t;
}

function utcMidnight(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** Day/month-precision dates only; a year alone does not say how fresh something is. */
export function freshness(rel: Release | null | undefined, now: Date): number | null {
  const age = ageDays(rel, now);
  if (age === null || age < -7) return null;
  let score = Math.max(0, 1.0 - Math.max(0, age) / 365.0);
  if (rel!.kind === 'upload') score *= 0.5; // an upload date is not a release date
  if (rel!.precision === 'month') score *= 0.8;
  return score;
}

export function isNewRelease(rel: Release | null | undefined, now: Date, window: number): boolean {
  if (!rel || rel.precision !== 'day' || rel.kind !== 'release') return false;
  const age = ageDays(rel, now);
  return age !== null && age >= -7 && age <= window;
}

export function primaryArtist(t: Pick<Track, 'artists'>): string {
  const names = splitArtists(t.artists ?? []);
  return names[0] ?? '';
}

export function artistSet(t: Pick<Track, 'artists'>): Set<string> {
  return new Set(splitArtists(t.artists ?? []));
}

// ---------------------------------------------------------------------------------------------
// feedback
// ---------------------------------------------------------------------------------------------
export interface FeedbackEvent {
  event_id: string;
  key: string;
  kind: string;
  artist?: string;
  ts: number; // unix seconds
  /** v2 schema (all optional; stored v1 rows simply lack them) */
  listened?: number | null; // seconds actually heard (seek/pause-corrected by the player)
  duration?: number | null; // known total length of what played, seconds; null = unknown
  coverage?: number | null; // unique content heard, seconds; rewinds excluded
  medium?: string | null; // 'preview' | 'full' | 'embed'
  session?: string | null; // player session id
  origin?: string | null; // 'queue' | 'manual' | 'import:<source>'
  confidence?: number | null; // telemetry confidence 0..1 (imports < live playback)
  /** The stored track (album, title, artists); album taste reads it. Absent on old and bare events. */
  track?: AlbumOf | null;
}

export interface FeedbackView {
  track: Record<string, number>;
  artist: Record<string, number>;
  excluded: Set<string>;
  hidden: Set<string>;
  /** REMOVE-FOREVER-001: songs the listener removed (and has not liked since), for the similarity check. */
  removed?: RemovedSong[];
  likedArtists: Set<string>;
  events: number;
  /** ALBUM-TASTE-001 (v2 only): album key -> affinity, and the album's name for the reasons. */
  album?: Record<string, number>;
  albumNames?: Record<string, string>;
}

/** An album this liked is worth fetching whole for a starting song on it (about two finished songs). */
export const ALBUM_DEEP_MIN = 1.0;
/** ALBUM-SAVE-001: saving an album says as much as finishing about two of its songs. */
export const ALBUM_SAVED = 1.0;

/**
 * ALBUM-SAVE-001 / ALBUM-TASTE-001: albums the listener saved count as liked, on top of what their
 * listening says. v2 only (the v1 view has no album part), so the v1 ranker never moves.
 */
export function withSavedAlbums(fb: FeedbackView, saved: readonly { key: string; name: string }[]): FeedbackView {
  if (!fb.album || !saved.length) return fb;
  const album = { ...fb.album };
  const albumNames = { ...(fb.albumNames ?? {}) };
  for (const s of saved) {
    album[s.key] = (album[s.key] ?? 0) + ALBUM_SAVED;
    albumNames[s.key] ??= s.name;
  }
  return { ...fb, album, albumNames };
}

export interface RemovedSong { key: string; artist: string; tags: G.Tag[] }

function removalsOf(hides: Map<string, FeedbackEvent>): { hidden: Set<string>; removed: RemovedSong[] } {
  const removed = [...hides.values()].map((e) => {
    const tags = (e.track as { tags?: unknown } | null | undefined)?.tags;
    return { key: e.key, artist: (e.artist ?? '').toLowerCase(), tags: Array.isArray(tags) ? (tags as G.Tag[]).filter((g) => g && typeof g.name === 'string') : [] };
  });
  return { hidden: new Set(hides.keys()), removed };
}

/** A song this close to one the listener removed (0..1) is pushed all the way down by REMOVED_PENALTY. */
export const REMOVED_NEAR = 0.5;
export const REMOVED_PENALTY = 0.6;
/** The same artist as a removed song counts as this close. */
export const REMOVED_SAME_ARTIST = 0.9;

/**
 * REMOVE-FOREVER-001: how much of its score a candidate keeps (0.4..1) given the songs the listener removed. Closeness
 * is the measured sound when both songs have it, else the genres; the same artist counts as REMOVED_SAME_ARTIST.
 */
export function removedPenalty(c: Pick<Track, 'key' | 'artists' | 'tags'>, removed: readonly RemovedSong[], vectors: Map<string, Float64Array>): number {
  if (!removed.length) return 1;
  const artists = new Set((c.artists ?? []).map((a) => a.toLowerCase()));
  const vc = vectors.get(c.key);
  let near = 0;
  for (const r of removed) {
    if (r.key === c.key) return 1 - REMOVED_PENALTY;
    let s = r.artist && artists.has(r.artist) ? REMOVED_SAME_ARTIST : 0;
    const vr = vectors.get(r.key);
    if (vc && vr) s = Math.max(s, Math.max(0, dot(vc, vr)));
    else if (r.tags.length && c.tags?.length) s = Math.max(s, G.similarity(r.tags, c.tags) ?? 0);
    near = Math.max(near, s);
  }
  const k = Math.max(0, Math.min(1, (near - REMOVED_NEAR) / (1 - REMOVED_NEAR)));
  return 1 - REMOVED_PENALTY * k;
}

export function decay(ts: number, nowTs: number, halfLifeDays: number): number {
  const age = Math.max(0, (nowTs - ts) / 86400.0);
  return Math.pow(0.5, age / halfLifeDays);
}

/** Deduplicated by event_id upstream (UNIQUE) and again here. Seed selections are never events. */
export function buildFeedback(events: FeedbackEvent[], nowTs: number, cfg: EngineConfig = DEFAULT_ENGINE): FeedbackView {
  const seen = new Set<string>();
  const track: Record<string, number> = {};
  const artist: Record<string, number> = {};
  const skippedByArtist = new Map<string, Set<string>>();
  const latest = new Map<string, [number, string]>();
  const hides = new Map<string, FeedbackEvent>();
  const sorted = [...events].sort((x, y) => x.ts - y.ts || (x.event_id < y.event_id ? -1 : x.event_id > y.event_id ? 1 : 0));
  for (const e of sorted) {
    if ((e.track as (typeof e.track & { kind?: string }))?.kind === 'radio-programme') continue;
    if (seen.has(e.event_id) || !(e.kind in FEEDBACK_WEIGHTS) || e.kind === 'seed') continue;
    seen.add(e.event_id);
    const w = FEEDBACK_WEIGHTS[e.kind]! * decay(e.ts, nowTs, cfg.feedbackHalfLifeDays);
    track[e.key] = (track[e.key] ?? 0) + w;
    const a = e.artist ?? '';
    if (e.kind === 'like' || e.kind === 'dislike' || e.kind === 'hide') latest.set(e.key, [e.ts, e.kind]);
    // REMOVE-FOREVER-001: a removal (or a dislike, the Discover X) lasts until the listener likes or stars the song.
    if (e.kind === 'hide' || e.kind === 'dislike') hides.set(e.key, e);
    else if (e.kind === 'like' || e.kind === 'save') hides.delete(e.key);
    if (!a) continue;
    if (e.kind === 'skip') {
      if (!skippedByArtist.has(a)) skippedByArtist.set(a, new Set());
      skippedByArtist.get(a)!.add(e.key);
    } else {
      artist[a] = (artist[a] ?? 0) + w * 0.5;
    }
  }
  // One skipped song never colours an artist; three distinct ones propagate weakly.
  for (const [a, keys] of skippedByArtist) {
    if (keys.size >= cfg.artistSkipThreshold) artist[a] = (artist[a] ?? 0) - 0.5 * keys.size;
  }
  const excluded = new Set<string>();
  for (const [k, [, kind]] of latest) if (kind === 'dislike') excluded.add(k);
  const liked = new Set(Object.keys(artist).filter((a) => artist[a]! > 1.0));
  const { hidden, removed } = removalsOf(hides);
  return { track, artist, excluded, hidden, removed, likedArtists: liked, events: seen.size };
}

/**
 * v2 feedback: one listening session is one endorsement, not four.
 *
 *  - complete/replay events are grouped per (track, UTC day): the first counts fully, the second
 *    half, later ones nothing — so looping a song all night is two endorsements, not forty.
 *  - a preview completion is 60% of a full-track completion, and a known completion ratio below
 *    90% scales the weight down linearly (never below half); unknown duration stays at full weight
 *    rather than manufacturing a ratio.
 *  - telemetry confidence (imports) scales the event.
 *  - artist spillover grows with the square root of the number of distinct endorsed songs, not the
 *    raw sum, so 40 plays of one song never outweigh 4 different liked songs.
 *  - explicit judgements (like/save/dislike/hide) are unchanged — a person saying so stays the
 *    strongest signal; the skip threshold rule is kept as in v1.
 */
export function buildFeedback2(events: FeedbackEvent[], nowTs: number, cfg: EngineConfig = DEFAULT_ENGINE): FeedbackView {
  const seen = new Set<string>();
  const track: Record<string, number> = {};
  const artistPos = new Map<string, Map<string, number>>(); // artist -> key -> best positive weight
  const artistNeg: Record<string, number> = {};
  const skippedByArtist = new Map<string, Set<string>>();
  const latest = new Map<string, [number, string]>();
  const hides = new Map<string, FeedbackEvent>();
  const perDay = new Map<string, number>(); // `${key}|${day}` -> behavioral events already counted
  const skipStreak = new Map<string, { n: number; ts: number; day: number }>(); // consecutive skip DAYS with no positive in between
  const albumPos = new Map<string, Map<string, number>>(); // album -> key -> best positive weight
  const albumNeg: Record<string, number> = {};
  const skippedByAlbum = new Map<string, Set<string>>();
  const albumNames: Record<string, string> = {};
  const sorted = [...events].sort((x, y) => x.ts - y.ts || (x.event_id < y.event_id ? -1 : x.event_id > y.event_id ? 1 : 0));
  for (const e of sorted) {
    if ((e.track as (typeof e.track & { kind?: string }))?.kind === 'radio-programme') continue;
    if (seen.has(e.event_id) || !(e.kind in FEEDBACK_WEIGHTS) || e.kind === 'seed') continue;
    seen.add(e.event_id);
    if (e.kind === 'skip') {
      // FEEDBACK-HONEST-001: at most one skip per song per UTC day counts toward the streak. Positives already
      // collapse per song-day; skips did not, so a song that kept resurfacing in one sitting could be rested for
      // thirty days by a single mood. Three skips still rest it — on three different days.
      const day = Math.floor(e.ts / 86400);
      const s = skipStreak.get(e.key);
      if (!s || s.day !== day) skipStreak.set(e.key, { n: (s?.n ?? 0) + 1, ts: e.ts, day });
      else skipStreak.set(e.key, { ...s, ts: e.ts });
    } else if (e.kind === 'complete' || e.kind === 'replay' || e.kind === 'qualified' || e.kind === 'partial' || e.kind === 'like' || e.kind === 'save') {
      skipStreak.delete(e.key); // any renewed interest ends the streak — hearing most of a song included
    }
    let base = FEEDBACK_WEIGHTS[e.kind]!;
    const conf = e.confidence === null || e.confidence === undefined ? 1 : Math.min(1, Math.max(0, e.confidence));
    if (e.kind === 'complete' || e.kind === 'replay' || e.kind === 'qualified' || e.kind === 'partial') {
      const day = Math.floor(e.ts / 86400);
      const slot = `${e.key}|${day}`;
      const had = perDay.get(slot) ?? 0;
      perDay.set(slot, had + 1);
      if (had >= 2) continue; // third+ behavioral endorsement of the same song that day says nothing new
      if (had === 1) base *= 0.5;
      if (e.medium === 'preview') base *= 0.6; // 30 seconds heard, not the song
      const heard = e.coverage ?? e.listened;
      const dur = Number(e.duration), lis = Number(heard);
      if (e.duration != null && heard != null && Number.isFinite(dur) && dur > 0 && Number.isFinite(lis) && lis >= 0) {
        const ratio = Math.min(1, lis / dur);
        // FEEDBACK-HONEST-001: what was really heard scales ANY behavioural row that reports it, not only a
        // `complete` — an imported play or a part-heard song that says how much was heard is read the same way.
        // A `partial` is scaled by the whole ratio: at a third heard it is a third of an already weak signal.
        if (ratio < 0.9) base *= e.kind === 'partial' ? Math.max(0.1, ratio) : Math.max(0.5, ratio);
      }
      // FEEDBACK-HONEST-001: `origin` was written on every event and read by nothing. A song the listener went and
      // chose themselves is better evidence than one autoplay handed them. Positives only — a skip is a skip —
      // and never for imported history, which has no in-app choice behind it.
      if (CHOSEN_ORIGINS.has(String(e.origin ?? ''))) base *= CHOSEN_BOOST;
    }
    const w = base * conf * decay(e.ts, nowTs, cfg.feedbackHalfLifeDays);
    track[e.key] = (track[e.key] ?? 0) + w;
    const a = e.artist ?? '';
    if (e.kind === 'like' || e.kind === 'dislike' || e.kind === 'hide') latest.set(e.key, [e.ts, e.kind]);
    // REMOVE-FOREVER-001: a removal (or a dislike, the Discover X) lasts until the listener likes or stars the song.
    if (e.kind === 'hide' || e.kind === 'dislike') hides.set(e.key, e);
    else if (e.kind === 'like' || e.kind === 'save') hides.delete(e.key);
    const ak = e.track ? albumKeyOf(e.track) : null;
    if (ak) {
      albumNames[ak] ??= cleanAlbumTitle(String(e.track!.album));
      if (e.kind === 'skip') {
        if (!skippedByAlbum.has(ak)) skippedByAlbum.set(ak, new Set());
        skippedByAlbum.get(ak)!.add(e.key);
      } else if (w > 0) {
        const m = albumPos.get(ak) ?? new Map<string, number>();
        albumPos.set(ak, m);
        m.set(e.key, Math.max(m.get(e.key) ?? 0, w));
      } else {
        albumNeg[ak] = (albumNeg[ak] ?? 0) + w * 0.25;
      }
    }
    if (!a) continue;
    if (e.kind === 'skip') {
      if (!skippedByArtist.has(a)) skippedByArtist.set(a, new Set());
      skippedByArtist.get(a)!.add(e.key);
    } else if (w > 0) {
      const m = artistPos.get(a) ?? new Map<string, number>();
      artistPos.set(a, m);
      m.set(e.key, Math.max(m.get(e.key) ?? 0, w));
    } else {
      artistNeg[a] = (artistNeg[a] ?? 0) + w * 0.5;
    }
  }
  const artist: Record<string, number> = { ...artistNeg };
  for (const [a, m] of artistPos) {
    // sqrt over distinct endorsed songs: breadth of liking an artist, with diminishing returns
    let sum = 0;
    for (const v of m.values()) sum += v;
    const mean = sum / m.size;
    artist[a] = (artist[a] ?? 0) + 0.5 * mean * Math.sqrt(m.size);
  }
  for (const [a, keys] of skippedByArtist) {
    if (keys.size >= cfg.artistSkipThreshold) artist[a] = (artist[a] ?? 0) - 0.5 * keys.size;
  }
  const excluded2 = new Set<string>();
  for (const [k, [, kind]] of latest) if (kind === 'dislike') excluded2.add(k);
  // Three consecutive skips with no renewed interest rest the song for 30 days.
  for (const [k, s] of skipStreak) if (s.n >= 3 && nowTs - s.ts < 30 * 86400) excluded2.add(k);
  const liked2 = new Set(Object.keys(artist).filter((a) => artist[a]! > 1.0));
  // ALBUM-TASTE-001: an album counts once two or more of its songs were endorsed (one song is the
  // artist's signal), with the artist's sqrt breadth at a smaller scale; skipping through three of its
  // songs lowers it as three skipped songs lower an artist.
  const album: Record<string, number> = { ...albumNeg };
  for (const [k, m] of albumPos) {
    if (m.size < 2) continue;
    let sum = 0;
    for (const v of m.values()) sum += v;
    album[k] = (album[k] ?? 0) + 0.4 * (sum / m.size) * Math.sqrt(m.size);
  }
  for (const [k, keys] of skippedByAlbum) {
    if (keys.size >= cfg.artistSkipThreshold) album[k] = (album[k] ?? 0) - 0.4 * keys.size;
  }
  for (const k of Object.keys(album)) if (!album[k]) delete album[k];
  for (const k of Object.keys(albumNames)) if (!(k in album)) delete albumNames[k];
  const { hidden, removed } = removalsOf(hides);
  return { track, artist, excluded: excluded2, hidden, removed, likedArtists: liked2, events: seen.size, album, albumNames };
}

/** The album part of a song's feedback, with the album's name; null when the listener has none for it. */
export function albumAffinity(t: AlbumOf, fb: FeedbackView): { score: number; name: string } | null {
  if (!fb.album) return null;
  const k = albumKeyOf(t);
  if (!k || !(k in fb.album)) return null;
  return { score: fb.album[k]!, name: fb.albumNames?.[k] ?? cleanAlbumTitle(String(t.album ?? '')) };
}

export function feedbackFit(t: Track, fb: FeedbackView): number | null {
  let s = 0;
  let found = false;
  if (t.key in fb.track) {
    s += fb.track[t.key]!;
    found = true;
  }
  for (const a of artistSet(t)) {
    if (a in fb.artist) {
      s += fb.artist[a]!;
      found = true;
    }
  }
  const al = albumAffinity(t, fb);
  if (al) {
    s += al.score;
    found = true;
  }
  if (!found) return null;
  return 0.5 + 0.5 * Math.tanh(s / 8.0);
}

// ---------------------------------------------------------------------------------------------
// scoring
// ---------------------------------------------------------------------------------------------
/** Multiplier for one factor: `near` at slider 0, 1.0 at 0.5, `far` at slider 1, linear in between. */
export function blend(near: number, far: number, a: number): number {
  if (a <= 0.5) return 1.0 + ((near - 1.0) * (0.5 - a)) / 0.5;
  return 1.0 + ((far - 1.0) * (a - 0.5)) / 0.5;
}

/**
 * Scoring weights for a point on the Familiar..Adventurous slider, plus the Newer↔Older lean.
 * AGE-SLIDER-001: the old boolean checkbox became a continuous lean — newness 1.0 reproduces the checkbox's
 * FRESH_WEIGHT_MULTIPLIER exactly, 0.5 changes nothing, and a full “Older” zeroes the new-release reward.
 */
export function modeWeights(w: Weights, adventurous: number, newness: number | boolean = 0.5): Record<Factor, number> {
  const d: Record<Factor, number> = { ...w };
  const a = Math.min(1, Math.max(0, adventurous));
  for (const [key, [near, far]] of Object.entries(MODE_MULTIPLIERS) as [Factor, [number, number]][]) d[key] *= blend(near, far, a);
  const n = typeof newness === 'boolean' ? (newness ? 1.0 : 0.5) : Math.min(1, Math.max(0, newness));
  const lean = 2 * n - 1;
  if (lean > 0) d.freshness *= 1 + (FRESH_WEIGHT_MULTIPLIER - 1) * lean;
  else if (lean < 0) d.freshness *= 1 + lean;
  return d;
}

export interface Context {
  seeds: Track[];
  vectors: Map<string, Float64Array>; // recording key -> vector (float64, as in Python; one model/preprocess id only)
  relatedArtists: Map<string, Set<string>>; // seed key -> folded related artist names (when fetched)
  feedback: FeedbackView;
  impressions: Record<string, number>;
  settings: Settings;
  now: Date;
  cfg?: EngineConfig;
  /** Listening taste from real playback. Absent (the golden parity path) means it is not scored. */
  taste?: TasteProfile | null;
  /**
   * Ranking v2 (the improved scorer). Absent or false keeps the exact v1/Python-parity behaviour;
   * every v2 change below is gated on this so the golden fixtures stay byte-stable.
   */
  rankV2?: boolean;
  /** Long/recent/session taste blend (v2 only); when present it replaces `taste` in scoring. */
  taste2?: TasteBlend | null;
  /**
   * ARTIST-SIZE-001: how much of its score a song keeps for its artist's size against the listener's (artist-size.ts
   * sizeFit, 0.05-1). Absent, or 1, changes nothing; it only ever lowers a score.
   */
  artistFit?: ((c: Track) => number | null) | undefined;
  /**
   * ERA-FIT-001: the time period the listener's own music sits in (era.ts). Plain data, not a function, so a pool
   * restored from storage still carries it. Absent changes nothing, and a song with no readable release year is never
   * a mismatch. TS-only, like taste2: the Python parity engine has no era band.
   */
  eraBand?: EraBand | null | undefined;
  /**
   * POP-SLIDER-001: the “mainstreamness” of a song, 0 (unheard-of) .. 1 (everywhere), from real listen data
   * (Deezer track rank, SoundCloud play counts, cached Deezer artist fans). Null means nothing is known and the
   * slider leaves the song alone. Absent, the slider changes nothing at all.
   */
  popSignal?: ((c: Track) => number | null) | undefined;
  /**
   * ARTIST-VARIETY-001: songs by each artist (primaryArtist) already in the queue still to play, or just heard. They
   * count against maxPerArtist, so batch after batch cannot pile one artist up. Absent changes nothing.
   */
  artistLoad?: Readonly<Record<string, number>> | undefined;
  /**
   * DISCOVER-BREADTH-001: reserve a share of the batch for distinct artists the listener does not already know
   * (`familiar`: starting-song artists and artists their listening already likes), but only ones that fit the
   * listening mood: a known taste fit below `minTaste` gets no reserved slot; no taste reading counts as fit.
   * Too few such artists and the rest fills as before. Absent changes nothing (golden parity).
   */
  breadth?: { familiar: ReadonlySet<string>; share: number; minTaste: number } | undefined;
  /**
   * GENRE-WORD-001: when set, an exploration-only pick (a genre chart or a colour ask: no service ever
   * called it related to anything the listener plays) must show it fits the mood - a taste fit, a close
   * sound, or a related genre - before it can enter the queue. Such a pick is held back as a last resort
   * rather than dropped, so a run can still fill when there is nothing better. Absent changes nothing.
   */
  moodGate?: boolean | undefined;
  /** Snapshot of the current listening mood, shared across scoring passes for one discovery. */
  listenerFit?: ListenerFit | undefined;
  sessionFit?: ((track: Track, vector?: Float64Array) => { value: number; confidence: number } | null) | undefined;
}

export function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export function seedFactors(c: Track, s: Track, ctx: Context): Record<string, number | null> {
  const v2 = Boolean(ctx.rankV2);
  const f: Record<string, number | null> = {};
  const va = ctx.vectors.get(c.key), vb = ctx.vectors.get(s.key);
  f.audio = va && vb ? calibrateAudio(dot(va, vb)) : null;
  // v2: a tag the seed itself donated (inferFromSeed) is not independent evidence of fitting that
  // seed, and a tag voted in by audio neighbours correlates with the audio factor when both exist.
  const cTags = v2
    ? (c.tags ?? []).filter((t) => !(t.inferred && (t.source === SEED_GUESS_SOURCE || (f.audio !== null && t.source === SOUND_GUESS_SOURCE))))
    : (c.tags ?? []);
  f.genre = G.similarity(s.tags ?? [], cTags);
  const shared = [...artistSet(c)].some((x) => artistSet(s).has(x));
  const rel = ctx.relatedArtists.get(s.key);
  if (shared) f.artist = 1.0;
  else if (rel !== undefined) f.artist = [...artistSet(c)].some((x) => rel.has(x)) ? 0.7 : 0.0;
  else f.artist = null;
  let best: number | null = null;
  let bestRelation: string | null = null;
  const families = new Set<string>();
  let anyCounting = false;
  for (const p of c.provenance ?? []) {
    if (p.seed !== s.key) continue;
    const [strength, , counts] = RELATION[p.relation] ?? [0.0, '', false];
    if (!counts) continue;
    anyCounting = true;
    if (typeof p.source === 'string' && p.source) families.add(p.source.split('-')[0]!);
    const v = strength * (1.0 / (1.0 + 0.03 * Math.max(0, p.rank ?? 0)));
    if (best === null || v > best) {
      best = v;
      bestRelation = p.relation;
    }
  }
  if (v2) {
    // Null stays null unless a relatedness list was actually consulted for this seed: a candidate
    // whose only link is a non-counting relation (catalogue search, genre chart) was never "asked
    // about", so its absence from nothing is not negative evidence.
    const asked = anyCounting || Boolean(ctx.relatedArtists.get(s.key)?.size);
    if (best !== null) {
      // Bounded corroboration: each extra *distinct provider family* that independently lists the
      // song adds a little. Duplicate rows from one family never stack (the set).
      best = Math.min(1, best + 0.08 * Math.max(0, families.size - 1));
      // The same fact counted twice: "another song by the seed's artist" already scores artist=1.0.
      if (bestRelation === 'seed_artist_top' && shared) best *= 0.5;
    }
    f.provider = best !== null ? best : asked ? 0.0 : null;
  } else {
    // This seed's providers were asked; not being in their lists is weak negative evidence.
    const asked = (c.provenance ?? []).some((p) => p.seed === s.key) || Boolean(ctx.relatedArtists.get(s.key)?.size);
    f.provider = best !== null ? best : asked ? 0.0 : null;
  }
  f.tempo = tempoFit(c.bpm, s.bpm);
  return f;
}

export function scoreOne(c: Track, ctx: Context): Scored {
  const cfg = ctx.cfg ?? DEFAULT_ENGINE;
  const w = modeWeights(cfg.weights, ctx.settings.adventurous, newnessOf(ctx.settings));
  const perSeed: Record<string, number> = {};
  const perSeedFactors: Record<string, Record<string, number | null>> = {};
  const perSeedWsum: Record<string, number> = {};
  const perSeedWs: Record<string, Record<string, number>> = {};
  /** COVERAGE-FULL-001: the part of the genre weight set aside because the services say the same thing. */
  const perSeedSetAside: Record<string, number> = {};
  for (const s of ctx.seeds) {
    const f = seedFactors(c, s, ctx);
    const ws: Record<string, number> = {};
    for (const k of SEED_FACTORS) {
      const v = f[k];
      if (v !== null && v !== undefined && w[k] > 0) ws[k] = w[k];
    }
    if ('genre' in ws && 'provider' in ws && (f.provider ?? 0) > 0) {
      perSeedSetAside[s.key] = ws.genre! * cfg.genreProviderOverlap;
      ws.genre! *= 1.0 - cfg.genreProviderOverlap;
    }
    const total = Object.values(ws).reduce((x, y) => x + y, 0);
    perSeedFactors[s.key] = f;
    perSeedWsum[s.key] = total;
    perSeedWs[s.key] = ws;
    if (total > 0) {
      let num = 0;
      for (const k of Object.keys(ws)) num += ws[k]! * Math.min(1, Math.max(0, f[k]!));
      perSeed[s.key] = num / total;
    }
  }
  // A lone tempo match can score 1.0. Compare against the strongest evidence
  // actually available for THIS candidate so sparse catalogues still work.
  const seedKeys = Object.keys(perSeed);
  const strongest = ctx.rankV2 && seedKeys.length > 1
    ? seedKeys.reduce((top, k) => Math.max(top, perSeedWsum[k]!), 0) : 0;
  const support = (k: string) => strongest ? 0.5 + 0.5 * (perSeedWsum[k]! / strongest) : 1;
  let bestKey: string | null = null;
  for (const k of seedKeys) {
    if (bestKey === null) bestKey = k;
    else {
      const a = perSeed[k]! * support(k), b = perSeed[bestKey]! * support(bestKey);
      const wa = perSeedWsum[k]!, wb = perSeedWsum[bestKey]!;
      if (a > b || (a === b && (wa > wb || (wa === wb && k > bestKey)))) bestKey = k;
    }
  }
  let blendVal = 0, seedW = 0;
  if (bestKey !== null) {
    const emph: Record<string, number> = {};
    for (const s of ctx.seeds) if (s.key in perSeed) emph[s.key] = Math.max(0.1, Number(s.emphasis ?? 1.0));
    let emphSum = 0, mean = 0;
    for (const k of seedKeys) {
      const weight = emph[k]! * support(k);
      mean += perSeed[k]! * weight;
      emphSum += weight;
    }
    mean /= emphSum;
    blendVal = cfg.bestSeedShare * perSeed[bestKey]! + (1 - cfg.bestSeedShare) * mean;
    seedW = perSeedWsum[bestKey]!;
  }
  const g: Record<string, number | null> = {
    feedback: feedbackFit(c, ctx.feedback),
    freshness: freshness(c.release, ctx.now),
    novelty: null,
  };
  const seedArtists = new Set<string>();
  for (const s of ctx.seeds) for (const a of artistSet(s)) seedArtists.add(a);
  const relatedAll = new Set<string>();
  for (const set of ctx.relatedArtists.values()) for (const a of set) relatedAll.add(a);
  const ca = artistSet(c);
  const inSeeds = [...ca].some((a) => seedArtists.has(a));
  const inRelated = [...ca].some((a) => relatedAll.has(a));
  // NOVELTY-UNKNOWN-001: with no artist named, whether the artist is new is unknown, not "new".
  if (ctx.rankV2 && ca.size === 0) g.novelty = null;
  else if (inSeeds) g.novelty = 0.0;
  else if (inRelated) g.novelty = 0.5; // liking an artist is rewarded by feedback; it must not also cost novelty
  else g.novelty = 1.0;
  let num = blendVal * seedW;
  let den = seedW;
  const used: Record<string, number> = {};
  for (const k of GLOBAL_FACTORS) {
    const gv = g[k];
    if (gv !== null && gv !== undefined && w[k] > 0) {
      num += w[k] * Math.min(1, Math.max(0, gv));
      den += w[k];
      used[k] = w[k];
    }
  }
  let affinity = den > 0 ? num / den : 0.0;
  // Listening taste blends in only when the caller passes it; without it the score is unchanged.
  // v2 passes a long/recent/session blend whose weight grows with evidence (confidence-aware).
  // ALGO-MANAGER-001: the active algorithm's taste weight; the default is exactly TASTE_WEIGHT.
  const tasteW = cfg.tasteWeight ?? TASTE_WEIGHT;
  if (ctx.rankV2 && ctx.taste2) {
    const tf2 = tasteFit2(c, ctx.taste2);
    if (tf2) {
      g.taste = tf2.value;
      const w2 = tasteW === TASTE_WEIGHT ? tf2.weight : Math.min(1, tf2.weight * (tasteW / TASTE_WEIGHT));
      affinity = affinity * (1 - w2) + w2 * tf2.value;
    }
  } else {
    const tf = ctx.taste ? tasteFit(c, ctx.taste) : null;
    if (tf) {
      g.taste = tf.value;
      affinity = affinity * (1 - tasteW) + tasteW * tf.value;
    }
  }
  // coverage over affinity factors (seed factors of the best seed + feedback when present)
  // v2: when no seed in the run has a vector, nothing can have audio evidence, so audio is not
  // "missing" — it is impossible, and it leaves the denominator instead of flattening everyone.
  const covFeedback = cfg.seedFeedbackWeight ?? w.feedback;
  let allAff = AFFINITY_FACTORS.reduce((x, k) => x + (k === 'feedback' ? covFeedback : w[k]), 0);
  if (ctx.rankV2) {
    const anySeedVector = ctx.seeds.some((s) => ctx.vectors.has(s.key));
    if (!anySeedVector) allAff -= w.audio;
    // COVERAGE-FULL-001: weight set aside as a repeat of the services' evidence is not evidence that is missing.
    // It left the "known" side above; it leaves the "could be known" side too, so full evidence reads as 1.
    if (bestKey !== null) allAff -= perSeedSetAside[bestKey] ?? 0;
  }
  const have = seedW + (g.feedback !== null && g.feedback !== undefined ? covFeedback : 0.0);
  const coverage = allAff > 1e-12 ? Math.min(1, have / allAff) : 0.0;
  // Unknown size is not a match: it leaves the multiplier neutral and writes no size factor.
  const fit = ctx.artistFit ? ctx.artistFit(c) : null;
  const sizeFit = typeof fit === 'number' && Number.isFinite(fit) ? Math.min(1, Math.max(0, fit)) : null;
  // ERA-FIT-001: the same for the time period. An unknown year leaves the multiplier neutral and writes no factor.
  const eraRaw = ctx.eraBand ? trackEraFit(c, ctx.eraBand) : null;
  const eraFit = typeof eraRaw === 'number' && Number.isFinite(eraRaw) ? Math.min(1, Math.max(0, eraRaw)) : null;
  // POP-SLIDER-001: the Underground↔Mainstream wish. Neutral slider or unknown listen data changes nothing.
  const pLean = 2 * popularityOf(ctx.settings) - 1;
  const m = pLean !== 0 && ctx.popSignal ? ctx.popSignal(c) : null;
  let popFit: number | null = null;
  let popUnknown: number | null = null;
  if (pLean !== 0 && typeof m === 'number' && Number.isFinite(m)) {
    const liked = pLean > 0 ? Math.min(1, Math.max(0, m)) : 1 - Math.min(1, Math.max(0, m));
    popFit = Math.max(ctx.rankV2 ? leanFloor(POP_FLOOR, pLean) : POP_FLOOR, 1 - Math.abs(pLean) * (1 - liked));
  } else if (pLean !== 0 && ctx.rankV2) {
    popUnknown = unknownLeanFit(pLean); // DISCOVER-LEAN-001: no listen data is half a match past the deadband
  }
  // AGE-SLIDER-001: the Newer↔Older wish over release YEARS (freshness only sees the last two months).
  const aLean = 2 * newnessOf(ctx.settings) - 1;
  const relYear = aLean !== 0 ? releaseYear(c.release ?? null) : null;
  let ageFit: number | null = null;
  let ageUnknown: number | null = null;
  if (aLean !== 0 && relYear !== null) {
    const span = Math.max(1, ctx.now.getUTCFullYear() - AGE_OLDEST);
    const t = Math.min(1, Math.max(0, (relYear - AGE_OLDEST) / span));
    const liked = aLean > 0 ? t : 1 - t;
    ageFit = Math.max(ctx.rankV2 ? leanFloor(AGE_FLOOR, aLean) : AGE_FLOOR, 1 - Math.abs(aLean) * (1 - liked));
  } else if (aLean !== 0 && ctx.rankV2) {
    ageUnknown = unknownLeanFit(aLean); // DISCOVER-LEAN-001: no release year is half a match past the deadband
  }
  // POP-SLIDER-002 / AGE-SLIDER-002: an explicit wish must not be fought by the automatic bands — at full
  // lean the scene-size and era bands are relaxed away entirely.
  const sizeRelaxed = sizeFit === null ? null : sizeFit ** (1 - Math.abs(pLean));
  const eraRelaxed = eraFit === null ? null : eraFit ** (1 - Math.abs(aLean));
  // Missing evidence is neutral. Custom expressions can opt in through the
  // two named inputs without silently changing their existing affinity/base.
  const preference = ctx.rankV2 && tasteW > 0 ? ctx.listenerFit?.(c) : null;
  if (preference) {
    const strength = preference.weight * Math.min(1, tasteW / TASTE_WEIGHT);
    g.preference = strength;
  }
  const mood = ctx.rankV2 ? ctx.sessionFit?.(c, ctx.vectors.get(c.key)) : null;
  if (mood && Number.isFinite(mood.value) && Number.isFinite(mood.confidence)) {
    g.mood = clamp01(mood.value);
    g.mood_confidence = clamp01(mood.confidence);
    if (!cfg.rankingFormula) affinity += 0.18 * g.mood_confidence * (g.mood - affinity);
  }
  // A sparse comparison (e.g. genre only) may already have affinity 1.
  // Apply independent listener evidence after coverage and before the sliders.
  const supported = affinity * (cfg.coverageFloor + (1 - cfg.coverageFloor) * coverage);
  const personal = cfg.rankingFormula ? supported : supported + (g.preference ?? 0) * (1 - supported);
  const final = personal * (sizeRelaxed ?? 1) * (eraRelaxed ?? 1) * (popFit ?? popUnknown ?? 1) * (ageFit ?? ageUnknown ?? 1);
  const factors: Record<string, number | null> = bestKey ? { ...perSeedFactors[bestKey] } : {};
  Object.assign(factors, g);
  if (sizeFit !== null) factors['size'] = sizeRelaxed;
  if (eraFit !== null) factors['era'] = eraRelaxed;
  if (popFit !== null) factors['listeners'] = popFit;
  if (ageFit !== null) factors['age'] = ageFit;
  // The unknown-data pull is shown under its own name so a row's listeners/age factor still means "measured".
  if (popUnknown !== null) factors['listeners_unknown'] = popUnknown;
  if (ageUnknown !== null) factors['age_unknown'] = ageUnknown;
  // DISCOVER-BREADTH-002: the best sound and genre match across every starting song. Read by the breadth gate only.
  let bestSonic: number | null = null;
  let bestGenre: number | null = null;
  for (const pf of Object.values(perSeedFactors)) {
    if (typeof pf['audio'] === 'number') bestSonic = Math.max(bestSonic ?? 0, pf['audio']);
    if (typeof pf['genre'] === 'number') bestGenre = Math.max(bestGenre ?? 0, pf['genre']);
  }
  if (bestSonic !== null) factors['sonicFit'] = bestSonic;
  if (bestGenre !== null) factors['genreFit'] = bestGenre;
  let weightsUsed: Record<string, number>;
  if (bestKey) {
    weightsUsed = { ...perSeedWs[bestKey] };
    Object.assign(weightsUsed, used);
  } else {
    weightsUsed = used;
  }
  const imp = ctx.impressions[c.key] ?? 0;
  const pen = Math.min(cfg.exposurePenaltyMax, cfg.exposurePenalty * imp);
  const custom = cfg.rankingFormula ? applyRankingFormula(cfg.rankingFormula, rankingInputs(final, affinity, coverage, factors, cfg.coverageFloor)) : null;
  return {
    track: c,
    final: custom?.score ?? final,
    ...(preference && !cfg.rankingFormula ? { preference: { ...preference, weight: g.preference! } } : {}),
    ...(custom?.error ? { formulaError: custom.error } : {}),
    affinity,
    coverage,
    bestSeed: bestKey,
    perSeed,
    factors,
    weightsUsed,
    tier: 'related',
    exposurePenalty: pen,
    reasons: [],
    uncertainty: [],
    newRelease: isNewRelease(c.release, ctx.now, cfg.newReleaseDays),
  };
}

export function scoreAll(candidates: Track[], ctx: Context): Scored[] {
  const seedKeys = new Set(ctx.seeds.map((s) => s.key));
  const eligible = recommendationGuard(ctx.seeds);
  const credited = searchCredit(ctx.seeds);
  const out: Scored[] = [];
  for (const c of candidates) {
    if (seedKeys.has(c.key) || ctx.feedback.excluded.has(c.key) || ctx.feedback.hidden.has(c.key)) continue;
    if (c.unavailable || !eligible(c) || !credited(c)) continue;
    const s = scoreOne(c, ctx);
    // REMOVE-FOREVER-001 (v2): songs like one the listener removed sink; the parity path is unchanged.
    const removed = ctx.rankV2 ? ctx.feedback.removed ?? [] : [];
    const keep = removed.length ? removedPenalty(c, removed, ctx.vectors) : 1;
    if (keep < 1) { s.final *= keep; s.removedNear = true; }
    out.push(s);
  }
  out.sort((x, y) => y.final - x.final || (x.track.key < y.track.key ? -1 : x.track.key > y.track.key ? 1 : 0));
  assignTiers(out, ctx);
  for (const s of out) {
    const [reasons, uncertainty] = explain(s, ctx);
    if ((ctx.cfg ?? DEFAULT_ENGINE).rankingFormula) {
      if (s.formulaError) uncertainty.push(`Custom formula could not score this song; built-in score used: ${s.formulaError}`);
      else reasons.unshift({ factor: 'formula', text: 'Ranked with your custom discovery formula. Built-in factor weights are reference values.', weight: 1 });
    }
    if (s.removedNear) uncertainty.push('Lowered: close to a song you removed.');
    s.reasons = reasons;
    s.uncertainty = uncertainty;
  }
  return out;
}

export function assignTiers(scored: Scored[], ctx: Context): void {
  if (!scored.length) return;
  const finals = scored.map((s) => s.final).sort((a, b) => b - a);
  const q = finals[Math.max(0, Math.floor(finals.length / 4) - 1)]!;
  for (const s of scored) {
    const rels = new Set((s.track.provenance ?? []).map((p) => p.relation));
    const exploration = rels.size > 0 && [...rels].every((r) => EXPLORATION_RELATIONS.has(r));
    if (exploration) s.tier = 'experimental';
    else if (s.final >= q && s.coverage >= 0.4) s.tier = 'strong';
    else if (s.factors.novelty === 1.0) s.tier = 'emerging';
    else s.tier = 'related';
    if (newnessOf(ctx.settings) > 0.5 && s.newRelease && s.tier === 'experimental') s.tier = 'emerging';
  }
}

// A one-step nudge toward Newer should not have the same effect as the end stop.
export function releaseBonus(ctx: Pick<Context, 'settings' | 'rankV2'>): number {
  const lean = Math.max(0, newnessOf(ctx.settings) * 2 - 1);
  return 0.15 * (ctx.rankV2 ? lean : Number(lean > 0));
}

export function tierShares(adventurous: number, cfg: EngineConfig = DEFAULT_ENGINE): Record<string, number> {
  const t = cfg.tiers;
  const base = { strong: t.strong, related: t.related, emerging: t.emerging, experimental: t.experimental };
  const safe = { strong: 0.6, related: 0.3, emerging: 0.08, experimental: 0.02 };
  const bold = { strong: 0.2, related: 0.25, emerging: 0.3, experimental: 0.25 };
  const a = Math.min(1, Math.max(0, adventurous));
  const out: Record<string, number> = {};
  if (a <= 0.5) {
    const k = a / 0.5;
    for (const n of Object.keys(base) as (keyof typeof base)[]) out[n] = safe[n] + (base[n] - safe[n]) * k;
  } else {
    const k = (a - 0.5) / 0.5;
    for (const n of Object.keys(base) as (keyof typeof base)[]) out[n] = base[n] + (bold[n] - base[n]) * k;
  }
  return out;
}

function sim(a: Scored, b: Scored, vectors: Map<string, Float64Array>): number {
  const va = vectors.get(a.track.key), vb = vectors.get(b.track.key);
  if (va && vb) return Math.max(0, dot(va, vb));
  const ta = a.track.tags ?? [], tb = b.track.tags ?? [];
  if (ta.length && tb.length) return G.similarity(ta, tb) ?? 0.0;
  return 0.0;
}

/**
 * DISCOVER-BREADTH-002: a reserved new-artist slot needs the mood (taste not known-off, sound not known-wrong) and at
 * least one positive signal: a close size, a related genre, or a close sound. Unknown is never a match.
 */
export const BREADTH_SIZE_CLOSE = 0.6;
export const BREADTH_GENRE_CLOSE = 0.4;
export const BREADTH_SONIC_CLOSE = 0.5;
export const BREADTH_SONIC_FLOOR = 0.2;
/** ERA-FIT-001: a reserved slot needs a period that is not a known miss, and counts a close one as a signal. */
export const BREADTH_ERA_CLOSE = 0.8;
export const BREADTH_ERA_FLOOR = 0.5;
/** GENRE-WORD-001: what an exploration-only pick must show to enter the queue ahead of the held-back ones. */
export const MOOD_GATE_TASTE = 0.45;
export const MOOD_GATE_SONIC = 0.45;

/** Selection keeps soft tier quotas, at most maxPerArtist per artist, seed coverage and an MMR-style penalty. */
export function select(scored: Scored[], ctx: Context): Scored[] {
  const cfg = ctx.cfg ?? DEFAULT_ENGINE;
  const n = cfg.queueSize;
  const shares = tierShares(ctx.settings.adventurous, cfg);
  const pools: Record<string, Scored[]> = {};
  for (const k of Object.keys(shares)) pools[k] = [];
  for (const s of scored) pools[s.tier]?.push(s);
  for (const k of Object.keys(pools)) {
    pools[k]!.sort((x, y) => y.final - y.exposurePenalty - (x.final - x.exposurePenalty) || (x.track.key < y.track.key ? -1 : x.track.key > y.track.key ? 1 : 0));
  }
  const chosen: Scored[] = [];
  const perArtist: Record<string, number> = { ...(ctx.artistLoad ?? {}) };
  // ARTIST-VARIETY-002 (owner, 2026-12-02): one song per artist until every artist in the pool has had one, then a
  // second. While any artist in these pools still has nothing picked the cap is one, so the first pass over a rich
  // pool is all different artists. Songs already waiting from earlier batches are in perArtist, so they count as that
  // artist's turn having been taken. The Python engine carries the same rule (server/airwave_discovery/engine.py).
  const poolArtists = new Set<string>();
  for (const k of Object.keys(pools)) {
    for (const s of pools[k]!) {
      const a = primaryArtist(s.track);
      // A song pushed down for resembling a removed one is not this rule's business: the cap must not
      // force an artist's turn out of songs breadth already refused (BREADTH-001).
      if (a && !s.removedNear) poolArtists.add(a);
    }
  }
  const capNow = (): number => {
    for (const a of poolArtists) if ((perArtist[a] ?? 0) === 0) return 1;
    return cfg.maxPerArtist;
  };
  const perSeed: Record<string, number> = {};
  const seeds = ctx.seeds.map((s) => s.key);
  const emphOf = (s: Track) => Math.max(0.1, Number(s.emphasis ?? 1.0));
  const emphTotal = ctx.seeds.reduce((x, s) => x + emphOf(s), 0) || 1.0;
  const seedShare: Record<string, number> = {};
  for (const s of ctx.seeds) seedShare[s.key] = emphOf(s) / emphTotal;
  const filled: Record<string, number> = {};
  for (const k of Object.keys(shares)) filled[k] = 0;
  const lam = 0.06 + 0.06 * Math.min(1.0, 2 * ctx.settings.adventurous);
  const valOf = (s: Scored): number => {
    let val = s.final - s.exposurePenalty;
    if (chosen.length) {
      const recent = chosen.slice(-6);
      val -= lam * Math.max(...recent.map((r) => sim(s, r, ctx.vectors)));
    }
    if (s.bestSeed && seeds.length > 1) {
      const expected = (seedShare[s.bestSeed] ?? 0) * (chosen.length + 1);
      val += 0.06 * Math.max(-1.0, Math.min(1.0, expected - (perSeed[s.bestSeed] ?? 0)));
    }
    if (s.newRelease) val += releaseBonus(ctx);
    return val;
  };
  const br = ctx.breadth;
  /**
   * GENRE-WORD-001: an exploration pick with no sign it suits the listener is held back. "No sign" means
   * no taste fit, no close sound and no related genre - which is exactly what a song that merely carried
   * the genre word in its title looked like once the word search that found it was gone.
   */
  const heldBack: Scored[] = [];
  if (ctx.moodGate) {
    const fits = (s: Scored): boolean => {
      if (s.tier !== 'experimental') return true;
      const f = s.factors;
      const t = f['taste'], sonic = f['sonicFit'], genre = f['genreFit'];
      if (typeof t === 'number' && Number.isFinite(t) && t < MOOD_GATE_TASTE) return false;
      if (typeof sonic === 'number' && sonic < BREADTH_SONIC_FLOOR) return false;
      // A locked or established session can support a chart pick even
      // before a fresh profile has accumulated long-term taste evidence.
      if (!cfg.rankingFormula && (f.mood_confidence ?? 0) >= 0.5 && (f.mood ?? 0) >= 0.7) return true;
      return (typeof t === 'number' && t >= MOOD_GATE_TASTE)
        || (typeof sonic === 'number' && sonic >= MOOD_GATE_SONIC)
        || (typeof genre === 'number' && genre >= BREADTH_GENRE_CLOSE);
    };
    for (const tier of Object.keys(pools)) {
      const keep: Scored[] = [];
      for (const s of pools[tier] ?? []) (fits(s) ? keep : heldBack).push(s);
      pools[tier] = keep;
    }
  }
  const newArtists = new Set<string>();
  /** Fits the mood and has one positive size, genre or sound signal (see BREADTH_* above). */
  const onMood = (s: Scored): boolean => {
    if (!br) return false;
    const f = s.factors;
    const t = f['taste'], size = f['size'], genre = f['genreFit'], sonic = f['sonicFit'], era = f['era'];
    if (typeof t === 'number' && Number.isFinite(t) && t < br.minTaste) return false;
    if (typeof sonic === 'number' && sonic < BREADTH_SONIC_FLOOR) return false;
    // ERA-FIT-001: a reserved slot is for a new artist who FITS. A known period mismatch is as much a miss as an
    // off-mood sound, so it cannot take one; it can still be chosen on score like any other song.
    if (typeof era === 'number' && era < BREADTH_ERA_FLOOR) return false;
    return (typeof size === 'number' && size >= BREADTH_SIZE_CLOSE)
      || (typeof genre === 'number' && genre >= BREADTH_GENRE_CLOSE)
      || (typeof sonic === 'number' && sonic >= BREADTH_SONIC_CLOSE)
      || (typeof era === 'number' && era >= BREADTH_ERA_CLOSE);
  };
  /** Small graded preference among qualified reserved picks; unknown signals add nothing. */
  const breadthBonus = (s: Scored): number => {
    const f = s.factors;
    const n = (x: number | null | undefined) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    return 0.05 * n(f['size']) + 0.05 * n(f['genreFit']) + 0.05 * n(f['sonicFit']) + 0.05 * n(f['era']);
  };
  const breadthPick = (): [string, Scored] | null => {
    if (!br) return null;
    if (newArtists.size >= Math.floor(br.share * (chosen.length + 1))) return null;
    let best: [string, Scored] | null = null;
    let bestVal = -1e9;
    for (const tier of Object.keys(pools)) {
      for (const s of pools[tier] ?? []) {
        const pa = primaryArtist(s.track);
        if (!pa || br.familiar.has(pa) || newArtists.has(pa)) continue;
        if ((perArtist[pa] ?? 0) >= capNow()) continue;
        if (s.removedNear) continue;
        if (!onMood(s)) continue; // known off-mood: no reserved slot
        const val = valOf(s) + breadthBonus(s);
        if (best === null || val > bestVal || (val === bestVal && s.track.key < best[1].track.key)) {
          best = [tier, s];
          bestVal = val;
        }
      }
    }
    return best;
  };
  while (chosen.length < n) {
    // DISCOVER-BREADTH-001: a reserved slot for a new, on-mood artist comes first while the batch is short of them.
    const reserved = breadthPick();
    if (reserved) {
      const [tier, s] = reserved;
      pools[tier] = (pools[tier] ?? []).filter((x) => x !== s);
      chosen.push(s);
      filled[tier] = (filled[tier] ?? 0) + 1;
      const pa = primaryArtist(s.track);
      perArtist[pa] = (perArtist[pa] ?? 0) + 1;
      newArtists.add(pa);
      if (s.bestSeed) perSeed[s.bestSeed] = (perSeed[s.bestSeed] ?? 0) + 1;
      continue;
    }
    // tier with the largest deficit that still has an eligible item
    const order = Object.keys(shares).sort((a, b) => {
      const da = -(shares[a]! * (chosen.length + 1) - filled[a]!);
      const db = -(shares[b]! * (chosen.length + 1) - filled[b]!);
      return da - db || (a < b ? -1 : a > b ? 1 : 0);
    });
    let picked: [string, Scored] | null = null;
    for (const tier of order) {
      let best: Scored | null = null;
      let bestVal = -1e9;
      for (const s of pools[tier] ?? []) {
        const pa = primaryArtist(s.track);
        if ((perArtist[pa] ?? 0) >= capNow()) continue;
        const val = valOf(s);
        if (val > bestVal || (val === bestVal && best !== null && s.track.key < best.track.key)) {
          best = s;
          bestVal = val;
        }
      }
      if (best !== null) {
        picked = [tier, best];
        break;
      }
    }
    if (picked === null) break;
    const [tier, s] = picked;
    pools[tier] = (pools[tier] ?? []).filter((x) => x !== s);
    chosen.push(s);
    filled[tier] = (filled[tier] ?? 0) + 1;
    const pa = primaryArtist(s.track);
    perArtist[pa] = (perArtist[pa] ?? 0) + 1;
    // Only an on-mood new artist counts toward the share; an off-mood one picked on score does not fill it.
    if (br && pa && !br.familiar.has(pa) && !s.removedNear && onMood(s)) newArtists.add(pa);
    if (s.bestSeed) perSeed[s.bestSeed] = (perSeed[s.bestSeed] ?? 0) + 1;
  }
  // A short batch takes the held-back exploration picks rather than leaving the listener with nothing.
  if (chosen.length < n && heldBack.length) {
    for (const s of heldBack.sort((a, b) => b.final - a.final)) {
      if (chosen.length >= n) break;
      const pa = primaryArtist(s.track);
      if (pa && (perArtist[pa] ?? 0) >= capNow()) continue;
      chosen.push(s);
      if (pa) perArtist[pa] = (perArtist[pa] ?? 0) + 1;
    }
  }
  return chosen;
}

/**
 * WP1 (plan 2026-11-24, A1/A4): order EVERY scored row for a re-rank of the existing queue. Same per-pick value as
 * `select` (final - exposure - similarity to the last six + seed balance + fresh bonus) but no tier quotas, no
 * per-artist cap and no early exit, so a re-rank can reorder the queue without dropping any of its songs.
 * `select` itself is untouched (golden parity).
 */
export function orderAll(scored: Scored[], ctx: Context): Scored[] {
  const left = [...scored];
  const chosen: Scored[] = [];
  const perSeed: Record<string, number> = {};
  const seeds = ctx.seeds.map((s) => s.key);
  const emphOf = (s: Track) => Math.max(0.1, Number(s.emphasis ?? 1.0));
  const emphTotal = ctx.seeds.reduce((x, s) => x + emphOf(s), 0) || 1.0;
  const seedShare: Record<string, number> = {};
  for (const s of ctx.seeds) seedShare[s.key] = emphOf(s) / emphTotal;
  const lam = 0.06 + 0.06 * Math.min(1.0, 2 * ctx.settings.adventurous);
  while (left.length) {
    // WP4 (M3): skip a row whose primary artist is one of the last two picked while another artist is available.
    const lastTwo = chosen.slice(-2).map((r) => primaryArtist(r.track));
    const spaced = left.some((s) => !tooClose(lastTwo, primaryArtist(s.track), 2));
    let bi = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < left.length; i++) {
      const s = left[i]!;
      if (spaced && tooClose(lastTwo, primaryArtist(s.track), 2)) continue;
      let val = s.final - s.exposurePenalty;
      if (chosen.length) val -= lam * Math.max(...chosen.slice(-6).map((r) => sim(s, r, ctx.vectors)));
      if (s.bestSeed && seeds.length > 1) {
        const expected = (seedShare[s.bestSeed] ?? 0) * (chosen.length + 1);
        val += 0.06 * Math.max(-1.0, Math.min(1.0, expected - (perSeed[s.bestSeed] ?? 0)));
      }
      if (s.newRelease) val += releaseBonus(ctx);
      if (bi < 0 || val > bestVal || (val === bestVal && s.track.key < left[bi]!.track.key)) {
        bi = i;
        bestVal = val;
      }
    }
    const [s] = left.splice(bi, 1);
    chosen.push(s!);
    if (s!.bestSeed) perSeed[s!.bestSeed] = (perSeed[s!.bestSeed] ?? 0) + 1;
  }
  return chosen;
}

// ---------------------------------------------------------------------------------------------
// explanations (only from factors that actually had evidence)
// ---------------------------------------------------------------------------------------------
function seedTitle(ctx: Context, key: string | null): string {
  for (const s of ctx.seeds) if (s.key === key) return `“${s.title}”`;
  return 'your starting songs';
}

export function explain(s: Scored, ctx: Context): [Reason[], string[]] {
  const reasons: Reason[] = [];
  const f = s.factors;
  const seed = seedTitle(ctx, s.bestSeed);
  const t = s.track;
  const contrib: Record<string, number> = {};
  for (const k of Object.keys(s.weightsUsed)) contrib[k] = (s.weightsUsed[k] ?? 0) * (f[k] ?? 0);
  if (s.preference) reasons.push(s.preference);
  if (!s.preference && f.taste !== null && f.taste !== undefined && f.taste >= 0.6 && ctx.taste) {
    const tf = tasteFit(t, ctx.taste);
    const g = tf?.genre;
    const what = g && (tf?.genrePart ?? 0) > 0.2 ? `${g.label} songs you have finished` : 'the tempo of songs you keep playing';
    reasons.push({ factor: 'taste', text: `Fits your listening: ${what}${t.bpm ? ` (${Math.round(t.bpm)} BPM)` : ''}.`, weight: 0.001 });
  } else if (f.taste !== null && f.taste !== undefined && f.taste <= 0.4 && ctx.taste) {
    reasons.push({ factor: 'taste', text: 'Your skips lean away from this kind of song, so it is here on other evidence.', weight: 0 });
  }
  if (!ctx.cfg?.rankingFormula && (f.mood ?? 0) >= 0.7 && (f.mood_confidence ?? 0) >= 0.25) {
    reasons.push({ factor: 'mood', text: 'Fits your current listening mood.', weight: 0.18 * f.mood_confidence! * f.mood! });
  }
  const provs = (t.provenance ?? []).filter((p) => p.seed === s.bestSeed);
  provs.sort((a, b) => -(RELATION[a.relation]?.[0] ?? 0) + (RELATION[b.relation]?.[0] ?? 0));
  if (provs.length && (f.provider ?? 0) > 0) {
    const label = RELATION[provs[0]!.relation]![1];
    const extra = provs[0]!.via ? ` (${provs[0]!.via})` : '';
    // v2: name the independent families that corroborated it — only when more than one really did.
    const fams = ctx.rankV2 ? new Set(provs.filter((p) => RELATION[p.relation]?.[2] && p.source).map((p) => p.source!.split('-')[0]!)) : new Set<string>();
    const corro = fams.size > 1 ? ` ${fams.size} services list it independently.` : '';
    reasons.push({ factor: 'provider', text: `${label} ${seed}${extra}.${corro}`, weight: contrib.provider ?? 0 });
  }
  if (f.audio !== null && f.audio !== undefined && f.audio >= 0.55) {
    reasons.push({ factor: 'audio', text: `Sounds close to ${seed}: timbre and production compared on 30-second previews (audio model).`, weight: contrib.audio ?? 0 });
  } else if (f.audio !== null && f.audio !== undefined && f.audio < 0.25) {
    reasons.push({ factor: 'audio', text: `Sounds quite different from ${seed} on the previews; it is here on other evidence.`, weight: 0 });
  }
  if (f.genre && f.genre >= 0.5) {
    const seedObj = ctx.seeds.find((x) => x.key === s.bestSeed);
    const st = new Set((seedObj?.tags ?? []).map((g) => g.name));
    const shared = (t.tags ?? []).filter((g) => st.has(g.name));
    const g = shared[0] ?? (t.tags ?? [])[0];
    if (g) {
      reasons.push({
        factor: 'genre',
        text: `${shared.length ? 'Shares' : 'Close to'} ${g.label} with ${seed} (${g.source.toLowerCase()}, ${g.scope} level).`,
        weight: contrib.genre ?? 0,
      });
    }
  }
  if (f.artist === 1.0) reasons.push({ factor: 'artist', text: `Same artist as ${seed}.`, weight: contrib.artist ?? 0 });
  else if (f.artist === 0.7) reasons.push({ factor: 'artist', text: `By an artist the providers list as related to ${seed}.`, weight: contrib.artist ?? 0 });
  if (f.tempo !== null && f.tempo !== undefined && f.tempo >= 0.6 && t.bpm) {
    const sb = ctx.seeds.find((x) => x.key === s.bestSeed)?.bpm;
    if (sb) reasons.push({ factor: 'tempo', text: `Similar tempo: ${Math.round(t.bpm)} vs ${Math.round(sb)} BPM (Deezer).`, weight: contrib.tempo ?? 0 });
  }
  if (f.feedback !== null && f.feedback !== undefined) {
    const al = albumAffinity(t, ctx.feedback);
    const txt =
      al && al.score > 0.5 && f.feedback > 0.55 ? `You keep playing the album ${al.name}.`
      : al && al.score < -0.5 && f.feedback < 0.45 ? `You skipped through the album ${al.name}, so it ranks lower.`
      : f.feedback > 0.55 ? 'You liked songs by this artist.' : 'Your earlier feedback lowered it.';
    reasons.push({ factor: 'feedback', text: txt, weight: contrib.feedback ?? 0 });
  }
  const rel = t.release;
  // ERA-FIT-001: the period is a multiplier, not a weighted factor, so its line carries no weight — like size's.
  if (f['era'] !== null && f['era'] !== undefined && ctx.eraBand) {
    const y = releaseYear(rel);
    const band = ctx.eraBand;
    const period = `${Math.round(band.from)}-${Math.round(band.to)}`;
    reasons.push(f['era'] >= 1
      ? { factor: 'era', text: `From the years you play: ${y} (your songs sit around ${period}).`, weight: 0.001 }
      : { factor: 'era', text: `From ${y}, outside the years you play (around ${period}), so it ranks lower.`, weight: 0 });
  }
  if (s.newRelease) reasons.push({ factor: 'freshness', text: `New release: ${rel!.date} (${rel!.source}).`, weight: contrib.freshness ?? 0 });
  // POP-SLIDER-001 / AGE-SLIDER-001: say when the listener's own sliders placed a song.
  const popF = s.factors['listeners'];
  const popLean = 2 * popularityOf(ctx.settings) - 1;
  if (typeof popF === 'number' && popF >= 0.9 && Math.abs(popLean) >= 0.3) {
    reasons.push({ factor: 'listeners', text: popLean > 0 ? 'A widely played pick, as your Mainstream setting asks.' : 'A low-listen pick, as your Underground setting asks.', weight: 0.001 });
  }
  const ageF = s.factors['age'];
  const ageLean = 2 * newnessOf(ctx.settings) - 1;
  if (typeof ageF === 'number' && ageF >= 0.9 && Math.abs(ageLean) >= 0.3 && releaseYear(rel) !== null) {
    reasons.push({ factor: 'age', text: ageLean > 0 ? `A recent release (${releaseYear(rel)}), as your Newer setting asks.` : `An older record (${releaseYear(rel)}), as your Older setting asks.`, weight: 0.001 });
  }
  if (f.novelty === 1.0 && ctx.settings.adventurous > 0.5) {
    reasons.push({ factor: 'novelty', text: 'An artist that is new to your starting songs.', weight: contrib.novelty ?? 0 });
  }
  const explore = (t.provenance ?? []).find((p) => EXPLORATION_RELATIONS.has(p.relation));
  if (explore && !reasons.some((r) => r.factor === 'provider' || r.factor === 'audio' || r.factor === 'artist')) {
    const g = explore.via;
    // COLOR-DISCOVERY-001: a song the listener's own colours asked for did not come off a chart, and
    // saying so would be a lie about where it came from.
    const text = explore.relation === 'taste_colour'
      ? `Your sound leans ${g ?? 'this way'}, so the services were asked for more of it.`
      : `An exploration pick from Deezer's ${g ? g + ' ' : 'genre '}chart, a genre Deezer gives ${seed}.`;
    reasons.push({ factor: 'exploration', text, weight: 0.001 });
  }
  // Evidence first; "new artist" and freshness describe the pick rather than why it fits.
  const several = reasons.length > 1;
  reasons.sort((a, b) => {
    const ka = (several && (a.factor === 'novelty' || a.factor === 'freshness') ? 1 : 0) as number;
    const kb = (several && (b.factor === 'novelty' || b.factor === 'freshness') ? 1 : 0) as number;
    return ka - kb || b.weight - a.weight;
  });
  const unc: string[] = [];
  if (rel && rel.kind === 'upload') unc.push(`Date shown is the upload date (${rel.date}), not a release date.`);
  if (rel && rel.precision === 'year') unc.push(`Only the release year (${rel.date}) is known.`);
  if (t.artist_from_url) unc.push('Artist name comes from the uploader\'s address on SoundCloud.');
  if (s.coverage < 0.4) unc.push('Little evidence about this one; it is a looser suggestion.');
  if (f.audio === null || f.audio === undefined) {
    unc.push('No audio comparison: no legitimately available preview for it, or it was not analysed in this request.');
  }
  return [reasons, unc];
}

export function recommend(candidates: Track[], ctx: Context): Scored[] {
  return select(scoreAll(candidates, ctx), ctx);
}

export function withSettings(ctx: Context, patch: Partial<Settings>): Context {
  return { ...ctx, settings: normaliseSettings({ ...ctx.settings, ...patch }) };
}
