import { algorithmHistory, algorithmPlaylists, importOrigins, importPauses, listeningTargets, playlistSource } from './listening-targets';
import { listeningMix } from './listening-mix';
/**
 * The app's own API (port of server/airwave_discovery/app.py), answered in-process so the Android APK
 * needs no server. `handle()` takes what the UI would have sent to /api/* and returns what the server
 * would have answered, status code included. Jobs run as async tasks; the browser polls them as before.
 */
import { canWarmAudio } from './shell';
import { BUILT_IN_ID, activeAlgorithm, applyAlgorithmPatch, engineFromSettings, settingsWithAlgorithms } from './algorithms';
import * as A from './audio';
import { isSimilarityPercent, selectSimilar, measureSound, relatedEvidence, SIMILAR_DEFAULT, SIMILAR_FLOOR, SIMILAR_LIMIT, type SoundHit, type SoundTrack } from './similar-sound';
import { customOutcome, normaliseCriteria, runCustomDiscovery, songIdOf, type CandidateTrack, type CustomCriteria, type CustomPorts } from './custom-discovery';
import { listenerTags, listenerPreferences, discoveryColours, discoveryFilter, familyOf, matchFamily, moodFocus } from './listener-preferences';
import { genreIdentity } from './genre-identity';
import { MOOD, buildMood, moodFit, moodMatch, moodOrder, moodTags, type Mood, type MoodCandidate, type MoodKind, type MoodPlanVersion, type MoodSignal } from './mood-queue';
import { MOOD_ROW_LIMIT } from './mood-request';
import { MOOD_MANUAL_KEY, applyMoodPatch, lockedMood, manualColours, moodState, readMoodManual, signalsWithManual, standingManual, type MoodManual } from './mood-manual';
/** CAR-MOOD-001: the presses the car may send with a mood question. */
const CAR_MOOD_KINDS = new Set(['like', 'dislike', 'similar', 'complete', 'skip']);
import type { Track as QueueTrack } from '../api';
import { linkedPlaylistRows, linkedQueueBase, linkedRows, readOrder } from './linked-order';
import type { Track as NativeTrack } from './track';
import { DEFAULT_ENGINE, TRANSFER, engineWithWeights } from './config';
import { EQ_DEFAULTS, parseEq } from './eq';
import { PLAY_THROUGH_DEFAULT, clampPlayThrough, clampSlider } from './crossfade';
import { countUnheard, REFILL_AT, UNHEARD_MINIMUM } from '../../../../docker-container/discovery-reserve.js';
import { TOPUP_SHARE } from './runway';
import { appendDiscovery, appendFillPhase, LISTENING_LOW_WATER, needsListeningDiscovery, newDiscoveryTracks, PRESS_BATCHES, PRESS_DATA_BYTES, PRESS_DATA_MIN_BYTES, PRESS_MIN_SONGS, PRESS_SOURCE_CAP, pressEta } from './discovery';
import { carryPool, unionRelated, unionSeeds } from './pool-carry';
import {
  PLAYLIST_TRACKS_MAX,
  PlaylistError,
  addToPlaylists,
  createPlaylist,
  deletePlaylist,
  parsePlaylists,
  playlistFullyPlayed,
  saveAlbum,
  playlistsHolding,
  findByName,
  removeFromPlaylists,
  renamePlaylist,
  unplayedCount,
  type Playlist,
} from './playlists';
import { Deezer, NeedsChoice, ProviderError, cached, type Ctx } from './deezer';
import * as E from './engine';
import { lastSessionSeeds } from './last-session';
import { buildTaste, tasteSummary, tasteFit, type TasteProfile } from './taste';
import { type Colour } from './taste-gather';
import { buildTasteBlend, liveSession, tasteFit2, type TasteBlend } from './taste2';
import { ARTIST_SUBS_KEY, MUSICBRAINZ_UA, artistName, lookupArtistSubs, withArtistSubs, type ArtistSubsMap } from './artist-subs';
import { bootNow, bootRequest } from './boot-marks';
import { fold, matchRecordings } from './identity';
import { recommendationGuard } from './recommendation-guard';
import { soundCloudCredit } from './verified-sources';
import { sourceIdentity } from './source-failure';
import { explicitness, findFullSong, type FullSongResult } from './full-song-chain';
import { setPreferExplicit } from './explicit-pref';
import { ytSignedIn } from './yt-signed-in';
import { reserveUnofficial, unofficialArtistQueries, isUnofficialCandidate, catalogVariant, UNOFFICIAL_ARTIST_BUDGET } from './unofficial';

/**
 * How long "no source has this song" stands before the engine asks again (SOURCE-CHAIN-001).
 * It used to be six hours, which with a quiet library meant a missing song stayed missing for the
 * rest of the day. Uploads appear over time, so a miss is a snapshot, not a verdict.
 */
const NO_SOURCE_TTL = 15 * 60;
/** FOLDER-IMPORT-001: an imported song's file answer should outlive any listening session. */
const IMPORTED_SOURCE_TTL = 10 * 365 * 86400;

import { buildProfile } from './profile';
import { collectAlgorithmData, mergeAlgorithmData, validateAlgorithmData } from './algorithm-data';
import { playlistMix } from './playlist-mix';
import { parseHeld, shapeLists, type Held } from './playlist-delta';
import { albumGenres, baseAlbumTitle, releaseGroupId, tagsFromReleaseGroup } from './album-genres';
import { seedWindow } from './seed-window';
import { DEFAULT_DIALS } from './dial-recovery';
import { CarHistory } from './car-history';
import type { Tag } from './genres';
import { classify, classifyAll, genreEvidence } from './classify';
import { makeTag, genreTags } from './genres';
import { inferFromArtist, inferFromSeed, inferFromSound, needsSub, recordArtistGenres, withoutNamesake, currentTags } from './infer';
import { fillGenres, mainGenre, stylesFor, subLabels } from './genre-fill';
import { Budget, type Lane } from './budget';
import { BlockedUrl, BudgetExceeded, Cancelled, FetchError, Http, CancelToken, type HttpPort, Meter } from './net';
import { dl, downloadsAvailable, hubRequest, urlAllowedFor } from './downloads';
import { dockerRadio } from './radio-transport';
import type { PublicYouTubeSearch, PublicYouTubeVideo } from './public-youtube';
import { CatalogRecovery, refused } from './catalog-recovery';
export type { PublicYouTubeVideo } from './public-youtube';
import { localAudioUrl, sourceUrlFor } from './local-audio';
import { serverDiscovery } from './server-discovery';
import { Job, Pipeline, pmap, type Embedder } from './pipeline';
import { FAV_ARTISTS_KEY, FAV_PER_RUN, addFav, favMap, favSeed, normaliseFav, normaliseFavs, removeFav, type FavArtist } from './fav-artists';
import { referenceSize, sizeFit, smallScene } from './artist-size';
import { listeningEraBand, releaseYear, type EraBand } from './era';
import { coldReason, coldStarters, type ColdStarter } from './cold-start';
import { artistLoad, selectNeverDry, withRecentListens } from './artist-variety';
import { FLOW_KEY, discoveryHeardTest, dryReason, flowPick, flowState } from './queue-data-flow';
import { startedOnRecord } from './shuffle-order';
import { SOURCE_LABELS, cleanTrack, playbackFor, round, type Dict } from './shape';
import { saveYouTubeBatch } from './youtube-music-data';
import type { YouTubeBatch } from './youtube-import';
import { trackSourceLabel } from './source-labels';
import { AppleMusic } from './apple';
import { Albums } from './albums';
import { ArtistNotOpened, Artists, partitionFeatures, type ArtistSource } from './artists';
import { ArtistExtrasReader } from './artist-extras';
import { albumKeyOf } from './album-key';
import { ALBUM_LOOKUP_VERSION, albumFromMusicBrainz, realAlbumFrom, wantsAlbum } from './album-name';
import { SoundCloud, stripHandle } from './soundcloud';
import { Bandcamp } from './bandcamp';
import { Audius } from './audius';
import { HearThis } from './hearthis';
import { InternetArchive } from './internet-archive';
import { Spotify, looksLikeUrl, normaliseUrl, providerForUrl } from './spotify';
import type { FeedbackRow, Store } from './store';
import { YouTubeMusic } from './ytmusic';
import { Genius, Shazam } from './listen/providers';
import { resolveHits, type Evidence } from './listen/identify';
import { breadthFor } from './breadth';
import { canMatch, confidentMatch, enrichImported, statedTags, uniqueTags } from './imported-genres';
import { isBrowserSong, removeBrowserSong } from './browser-music';

export interface LocalDeps {
  store: Store;
  port: HttpPort;
  /** Docker worker threads have no browser bridge. Keep this a host capability, not a synced preference. */
  catalogVariantsOnly?: boolean;
  /** The Docker worker gets a message port backed by the server's public metadata service. */
  publicYouTube?: PublicYouTubeSearch;
  /** Null when the audio model is not available; the engine then ranks on metadata alone. */
  encoder: Embedder | null;
  loadEncoder?: () => Promise<Embedder | null>;
  now?: () => number;
  /** Spotify search, only where a shell can run spotDL (Windows). Absent on Android, where Spotify search is unavailable. */
  /** Builds the Spotify search on this api's own Http client. Absent only in tests. */
  /** Only active-library evidence may invalidate a still-fresh provider answer. */
  rejectedSource?: (url: string) => boolean;
  spotifySearch?: (http: Http, store?: Store) => (q: string, limit: number, context?: Ctx) => Promise<Dict[]>;
}

export interface LocalResponse {
  status: number;
  body: unknown;
}

/**
 * A field a provider handed over in its `extra` bag, read from wherever it ended up.
 *
 * POP-SLIDER-001 (owner, 2026-12-08): `makeTrack` (track.ts) does `Object.assign(t, p.extra)`, so `extra` is FLATTENED
 * onto the track and `track.extra` exists on no song the app builds. Every reader that reached for `track.extra`
 * therefore found nothing: the Deezer track rank and the SoundCloud play count never reached the
 * Underground↔Mainstream slider (leaving it only the artist's follower count — one reading for every song by that
 * artist), and an Apple song's named genre never became its tag. Both shapes are accepted, so a song built by
 * `makeTrack`, restored from disk or constructed in a test all read alike.
 *
 * A `null` or missing value at the top level falls through to the nested bag; `0` is a real reading and is kept.
 */
export function extraField(t: unknown, key: string): unknown {
  const d = t as Dict | null | undefined;
  const flat = d?.[key];
  if (flat !== undefined && flat !== null) return flat;
  const nested = d?.['extra'] as Dict | undefined;
  const inner = nested?.[key];
  return inner !== undefined && inner !== null ? inner : flat;
}

/** What the listing shows about a song: its measured characteristics and how it fits the listening. */
export function characteristicsOf(c: Dict, taste: TasteProfile | null): Dict {
  // NAMESAKE-001: artist tags that belong to someone else with the same name are not this song's.
  let tags = [...currentTags((c['tags'] as Tag[] | undefined) ?? [])];
  // Apple Music names one genre per song (`primaryGenreName`) and sends no tag list: use it as the song's tag.
  const named = extraField(c, 'genre');
  if (!tags.length && typeof named === 'string' && named) {
    tags = genreTags(named, 'Apple Music genre', 'track', 0.7);
  }
  const seen = new Set<string>();
  tags.sort((a, b) => genreEvidence(b) - genreEvidence(a));
  const genres = tags
    .map((g) => String(g['label'] ?? g['name']))
    .filter((l) => l && !seen.has(l) && (seen.add(l), true))
    .slice(0, 4);
  const tf = taste ? tasteFit({ tags: tags as never, bpm: (c['bpm'] as number) ?? null }, taste) : null;
  const bpmIn = typeof c['bpm'] === 'number' ? (c['bpm'] as number) : null;
  const cls = classify(tags as never, bpmIn);
  // Every genre the tags name, not only the strongest (TAGS-MULTI-001). `family`/`subgenre` stay
  // as the first of them, so a song's place on the taste map is unchanged.
  const all = classifyAll(tags as never, bpmIn);
  const lead = tags[0];
  return {
    family: cls?.family ?? null,
    subgenre: cls?.subgenre ?? null,
    families: all.map((c) => ({ family: c.family, subgenre: c.subgenre, color: c.color })),
    tempo_fit: cls?.tempoFit ?? null,
    color: cls?.color ?? null,
    genre_inferred: lead ? Boolean(lead['inferred']) : null,
    genre_source: lead ? String(lead['source'] ?? '') : null,
    bpm: typeof c['bpm'] === 'number' ? Math.round(c['bpm'] as number) : null,
    genres,
    explicit: c['explicit'] ?? null,
    duration: typeof c['duration'] === 'number' ? Math.round(c['duration'] as number) : null,
    release_year: typeof (c['release'] as Dict | undefined)?.['date'] === 'string' ? String((c['release'] as Dict)['date']).slice(0, 4) : null,
    popularity: typeof extraField(c, 'popularity') === 'number' ? extraField(c, 'popularity') : null,
    taste_fit: tf ? round(tf.value, 2) : null,
  };
}

// `settings()` returns { ...DEFAULT_SETTINGS, ...stored }, so a new key defaults cleanly for an
// install that predates it — no migration needed.
/** FEATURES-FLOW-001: how long one request works on a look for features before answering with what it has. */
const FEATURE_SLICE_MS = 2500;
/** MOOD-DISCOVER-001: when the mood last asked for songs, and how often it may. */
const MOOD_DISCOVERY_AT = 'mood_discovery_at';
const MOOD_DISCOVERY_EVERY_S = 600;
/** AA-TOPUP-60-001: the distinct-first-play count at the last 60% top-up; a top-up needs a new first play after it. */
const TOPUP_HEARD_AT = 'topup_heard_at';
/** AA-TOPUP-60-002: the queue's size at that top-up. A queue only grows by top-ups, so a smaller one is a new queue. */
const TOPUP_QUEUE_AT = 'topup_queue_at';
/** ACTIVE-DISCOVERY-001: the last five-minute, actively-playing discovery request. */
const ACTIVE_DISCOVERY_AT = 'active_discovery_at';
const ACTIVE_DISCOVERY_EVERY_S = 300;
const DEFAULT_SETTINGS = { ...DEFAULT_DIALS, audio: true, daily_mb: TRANSFER.daily / 1e6, request_mb: TRANSFER.perRequest / 1e6, sample_mode: false, queue_size: DEFAULT_ENGINE.queueSize, similar_percent: SIMILAR_DEFAULT, cache_gb: 2, dl_parallel: 0, windows_preload: false, preload_target: 'count' as 'all' | 'count', preload_count: 100, discover_while_listening: true, queue_auto_clear: false, mood_queue: true, prefer_explicit: false, include_unofficial: false, mood_lead: true, genre_run_limit: 8, rank_v2: true, eq: EQ_DEFAULTS, mix: 0, local_mix: true, play_through: PLAY_THROUGH_DEFAULT };
/** How many songs one discovery run adds to the list: the user's choice in Settings. */
export const QUEUE_SIZE_MIN = 5;
export const QUEUE_SIZE_MAX = 100;
/** START-QUEUE-100-001 (owner, 2026-12-06): the app opens with at least this many songs ready to pick from. */
export const START_QUEUE_TARGET = 100;
/** At the five-song minimum, four batches cannot fill an empty queue. Bound work by the configured batch size. */
const openFillBatches = (perBatch: number): number => Math.ceil(START_QUEUE_TARGET / Math.max(QUEUE_SIZE_MIN, perBatch));
const FEEDBACK_KINDS = new Set(['qualified', 'like', 'dislike', 'hide', 'save', 'keep', 'replay', 'complete', 'skip', 'partial', 'unlike', 'unsave', 'undislike', 'unhide']);
/** PLAYLIST-QUEUE-001 store keys: the list now in the queue, the queue it replaced, the seed window. */
const QUEUE_PLAYLIST_KEY = 'queue_playlist';
/** IMPORT-GENRES-002: what the background lookup learned about imported PLAYS, by key (they are in no list). */
const IMPORT_META_KEY = 'import_meta';
/** How many imported plays' answers are kept at once. */
const IMPORT_META_MAX = 2000;
/** Songs saved lists were made with (ALBUM-OPEN-001), by key, so a list made from an album shows every song. */
const LIST_TRACKS_KEY = 'list_tracks';
/** QUEUE-DATA-FLOW-001: how many of the listener's artists the listening top-ups walk through, a few per run. */
const FLOW_POOL = 24;
/** TAGS-ALWAYS-001: genres looked up for saved songs that had none, by song key. */
const SAVED_TAGS_KEY = 'saved_tags';
/** TAGS-ALWAYS-001: release dates looked up for saved songs that had none (key -> release or year hint). */
const SAVED_DATES_KEY = 'saved_dates';
/** What says which album a song is on; a copy that leaves these out keeps them from another copy. */
const ALBUM_FIELDS = ['album', 'album_id', 'release'] as const;

/**
 * ALBUM-OPEN-001 / ALBUM-TASTE-001: the copy of a song that was played (often SoundCloud or YouTube) may
 * not name its album, though another copy with the same key does. Fill only what is missing, and only
 * when the copy names no album of its own, so a copy that says otherwise is never overwritten.
 */
function withAlbumOf(t: Dict, from: Dict | undefined): Dict {
  if (!from || t['album'] || !from['album']) return t;
  const out = { ...t };
  for (const f of ALBUM_FIELDS) if ((out[f] === undefined || out[f] === null || out[f] === '') && from[f]) out[f] = from[f];
  return out;
}

/** IMPORT-GENRES-001: what a confident catalogue match lent an imported song, kept on every copy of it. */
const IMPORT_FACTS = ['tags', 'artwork', 'duration', 'release', 'year_hint', 'catalogue_match', 'file_genre'] as const;
const blank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * IMPORT-GENRES-001: a fresher copy of an imported song (one played, queued or re-imported) does not
 * know the genres, cover and length its saved-list copy was given; fill only what it lacks.
 */
function withImportFactsOf(t: Dict, from: Dict | undefined): Dict {
  if (!from || from['provider'] !== 'imported') return t;
  // SAVED-GENRES-001: the same song streamed earlier (a catalogue copy with this key) lacks what a
  // confident match gave the imported copy. Lend only its genre facts and cover; never the file link.
  const facts = t['provider'] === 'imported' ? IMPORT_FACTS : from['catalogue_match'] ? LENT_TO_CATALOGUE : [];
  let out = t;
  for (const f of facts) {
    if (blank(out[f]) && !blank(from[f])) out = { ...out, [f]: from[f] };
  }
  return out;
}
const LENT_TO_CATALOGUE = ['tags', 'artwork', 'release', 'year_hint'] as const;
const QUEUE_SAVED_KEY = 'queue_saved';
const SEED_CURSOR_KEY = 'seed_cursor';
/** COLOR-DISCOVERY-001: how far previous runs have read into the listener's colours. */
const TASTE_CURSOR_KEY = 'taste_cursor';
const CAPS = ['search', 'resolve_link', 'related_candidates', 'artist_candidates', 'recent_candidates', 'playback_link'];

/**
 * Where a full-song embedding lives (FULL-SONG-EMBED-001).
 *
 * Preview vectors are keyed `deezer:<id>`, which a song with no Deezer match can never have — so
 * those songs were scored with no audio at all while still being shown a fit percentage. A full-song
 * vector is keyed by the song itself, is looked up first because it describes the song better, and
 * never overwrites the preview vector it supersedes.
 */
export const songVectorKey = (key: string): string => `song:${key}`;

const ok = (body: unknown, status = 200): LocalResponse => ({ status, body });
/** matchRecordings' verdict for an exact title and artist where one side has no duration (identity.ts). */
const NO_LENGTH = 'no duration to compare';
const fail = (status: number, message: string, extra: Dict = {}): LocalResponse => ({ status, body: { message, detail: message, ...extra } });
const unixNow = (): number => Date.now() / 1000;
/** The day the transfer counter is keyed by, same shape the store uses. */
const today = (): string => new Date().toISOString().slice(0, 10);
const newId = (): string => Math.random().toString(16).slice(2, 14).padEnd(12, '0');

/** The songs in `incoming` whose key the pool does not hold yet, in their original order. */
export function addNewCandidates(pool: Dict[], incoming: Dict[]): Dict[] {
  const have = new Set(pool.map((c) => String(c['key'])));
  const out: Dict[] = [];
  for (const c of incoming) {
    const k = String(c['key']);
    if (have.has(k)) continue;
    have.add(k);
    out.push(c);
  }
  return out;
}

/** TASTE-FULL-BOUND-001: the longest song, and the largest file, the page decodes to learn its sound. */
export const FULL_SONG_MAX_SECONDS = 600;
export const FULL_SONG_MAX_BYTES = 16 * 1024 * 1024;
/** SIMILAR-FULL-001: how long Find similar waits for the starting song's full recording to download. */
export const SIMILAR_FULL_WAIT_MS = 120_000;

/**
 * SIMILAR-FULL-001: the shell's downloader and queue cache as Find similar uses them. Tests replace it.
 * `held` is a finished file (queue cache or Music folder); `running` a download in flight.
 */
export interface ShellAudio {
  available: () => boolean;
  local: (url: string) => Promise<{ held: boolean; running: boolean; error: string | null }>;
  start: (url: string, label: string) => Promise<void>;
  read: (url: string) => Promise<Response>;
  pollMs: number;
}

const shellAudio: ShellAudio = {
  available: () => downloadsAvailable(),
  local: async (url) => {
    const r = await dl.local(url);
    return { held: Boolean(r.file), running: Boolean(r.running), error: r.error ?? null };
  },
  // Into the evictable queue cache ('original' bytes, cache=true), exactly as the queue fetches a song it is about to play.
  start: async (url, label) => { await dl.start(url, 'yt-dlp', 'original', label, true, false); },
  read: (url) => fetch(localAudioUrl(url)),
  pollMs: 2000,
};

/** The body, or null as soon as it is known to be over `max` bytes (the rest is never read). */
async function readAtMost(res: Response, max: number): Promise<Uint8Array | null> {
  const told = Number(res.headers.get('content-length'));
  if (Number.isFinite(told) && told > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

/**
 * START-FAST-002: the routes the first screen draws from, every one answerable from the small tables
 * (kv, seeds, feedback) alone — never from the cache or vector tables still being read.
 */
const START_FAST_ROUTES = new Set(['/api/last', '/api/settings', '/api/saved', '/api/playlists', '/api/seeds', '/api/feedback/state']);

export class LocalApi {
  readonly carHistory = new CarHistory();
  readonly store: Store;
  readonly http: Http;
  private readonly budget: Budget;
  readonly dz: Deezer;
  readonly ytm: YouTubeMusic;
  readonly sc: SoundCloud;
  readonly bandcamp: Bandcamp;
  readonly audius: Audius;
  readonly hearthis: HearThis;
  readonly archive: InternetArchive;
  readonly apple: AppleMusic;
  readonly albums: Albums;
  readonly artists: Artists;
  readonly extras: ArtistExtrasReader;
  /** FEATURES-FLOW-001: looks for features in progress, by artist id. */
  private readonly featureLooks = new Map<string, ReturnType<Artists['featureLook']>>();
  readonly sp: Spotify;
  readonly genius: Genius;
  readonly shazam: Shazam;
  private readonly spotifySearch: ((q: string, limit: number, context?: Ctx) => Promise<Dict[]>) | null;
  readonly pipeline: Pipeline;
  private encoder: Embedder | null;
  private readonly loadEncoder?: () => Promise<Embedder | null>;
  private installingModel: Promise<LocalResponse> | null = null;
  private jobs = new Map<string, Job>();
  /** SIMILAR-FULL-001: the shell's downloader, as Find similar reaches it (tests replace it). */
  shellAudio: ShellAudio = shellAudio;
  private settingsWrite = Promise.resolve();
  private playlistWrite = Promise.resolve();
  private readonly playlistListeners = new Set<() => void>();

  /** The shared database owner publishes saved-list changes even without a phone page. */
  onPlaylistsChanged(listener: () => void): () => void {
    this.playlistListeners.add(listener);
    return () => { this.playlistListeners.delete(listener); };
  }
  private playlistsChanged(): void {
    for (const listener of this.playlistListeners) { try { listener(); } catch { /* a view cannot fail a saved edit */ } }
  }
  private currentJob: string | null = null;
  private stopped = false;
  private get finding(): boolean {
    return !!this.currentJob && this.jobs.get(this.currentJob)?.done === false;
  }
  // Only the Android engine subscribes. Register here, before the UI can disappear between
  // pressing Find and receiving the job id. A replacement job owns the lifetime from then on.
  onDiscoveryChange?: (running: boolean, cancelled?: boolean) => void;
  onAutomaticQueuePause?: (paused: boolean) => void;
  onQueueCommit?: (tracks: QueueTrack[]) => void;

  // The car needs the stored song metadata only. Read rows and seeds from the
  // same snapshot, without enriching the whole queue or requiring /last to
  // exist (a newly loaded playlist may still consist entirely of seeds).
  linkedQueueTracks(keys:readonly string[]):QueueTrack[] {
    const seeds=this.store.seeds() as unknown as QueueTrack[];
    const items=this.store.peek<{items?:import('../api').RecItem[]}>('last_result')?.items??[];
    const rows=linkedPlaylistRows(items,seeds,!!this.store.peek(QUEUE_PLAYLIST_KEY));
    return linkedRows(linkedQueueBase(rows,seeds),keys).map(row=>row.track);
  }

  unavailableForPreload?: (key: string) => boolean;
  private clearedForRefill = new Set<string>();
  private handoffWrite: Promise<unknown> = Promise.resolve();

  private beginDiscovery(job: Job, handoff = false): void {
    if(this.store.peek('hub_queue_empty'))this.store.drop('hub_queue_empty');
    if (this.stopped) this.onAutomaticQueuePause?.(false);
    this.stopped = false;
    this.jobs.set(job.id, job);
    this.currentJob = job.id;
    this.onDiscoveryChange?.(true);
    if (handoff && this.onDiscoveryChange) this.handoffWrite = this.trackPendingJob(job.id).catch(() => undefined);
  }

  private endDiscovery(job: Job): void {
    if (job.done) return;
    job.done = true;
    job.phase = job.error ? (job.error === 'cancelled' ? 'cancelled' : 'failed') : 'done';
    if (this.currentJob === job.id) this.onDiscoveryChange?.(false, job.token.cancelled);
  }
  /**
   * QUEUE-CLEAR-REFILL-001: the songs in the queue when it was last cleared, and, per refill job, the ones it must not
   * offer back. The same sliders and history ask the same sources and rank the same way, so without this a refill
   * hands back the very songs that were just cleared; the owner asked for "100 more songs". Held only for that one
   * refill, never for good.
   */
  private lastCleared: Set<string> = new Set();
  private refillAvoid = new Map<string, Set<string>>();
  /**
   * QUEUE-GENRES-STALE-001: a job's write to the queue (or its candidate pool) lands only while the job is still
   * wanted, decided at the moment of writing. Every store write first waits on a disk check, so a job that passed its
   * cancel check could otherwise land after a Clear had dropped the queue and put the cleared songs back.
   */
  private async putFor(job: Job, key: 'last_result' | 'last_pool', value: Dict | ((current?:Dict)=>Dict)): Promise<boolean> {
    let saved!:Dict;
    const written = await this.store.update<Dict>(key, current => {
      if (job.token.cancelled) return undefined;
      saved = typeof value === 'function' ? value(current) : value;
      return saved;
    });
    if (written && key === 'last_result' && !job.token.cancelled) {
      this.onQueueCommit?.(((saved['items'] ?? []) as { track: QueueTrack }[]).map(row => row.track));
    }
    return written;
  }
  /** A song the refill job `job` may offer: anything except a song just cleared. */
  private notCleared(job: string): (t: Dict) => boolean {
    const avoid = this.refillAvoid.get(job);
    return (t) => !avoid || !avoid.has(String(t['key'] ?? ''));
  }
  /**
   * X-REMOVED-001 (owner, 2026-12-09): "Ensure songs that are x'd aren't recommended again after being removed".
   * True for a song the listener X'd (a dislike) or removed, read from the feedback as it is now, so taking the X
   * back (which deletes the dislike) or liking the song frees it again (REMOVE-FOREVER-001). A song's key already
   * folds the copies of one recording together — another service, Remastered, Clean or Explicit, feat. — so those
   * are refused too, while a remix, live or sped-up version, another song by the same artist, or a song of the same
   * name by someone else stays welcome. The ranked run already drops these (engine `choose`) and so does Find similar
   * (SIMILAR-REMOVED-001); the public-catalog fill and Customize discovery use this.
   */
  private refusedTest(automatic = false): (t: Dict) => boolean {
    const rows = this.store.feedback();
    const fb = E.buildFeedback2(rows as never, unixNow());
    // A phone or car can start another song while a provider batch is in flight.
    const heard = automatic && discoveryHeardTest('listening', rows as never, unixNow());
    const started = automatic && this.queueStarts();
    return (t) => {
      const k = String(t['key'] ?? '');
      return Boolean(k) && (fb.excluded.has(k) || fb.hidden.has(k) || (started && started.has(k)) || (heard && heard(t)));
    };
  }
  /** The last finished run's candidates and context, kept so the player can re-rank them live. */
  private pool: { cands: Dict[]; ctx: E.Context; job: Job } | null = null;
  private readonly catalog: CatalogRecovery;
  private readonly workerCatalog: boolean;
  private health: Dict = {};
  private healthAt = 0;
  private healthRun: Promise<Dict> | null = null;
  private audioCheck: Dict = { state: 'not_tested' };
  private readonly started = performance.now();

  private readonly rejectedSource?: LocalDeps["rejectedSource"];

  constructor(deps: LocalDeps) {
    this.rejectedSource = deps.rejectedSource;
    this.store = deps.store;
    this.encoder = deps.encoder;
    this.loadEncoder = deps.loadEncoder;
    this.http = new Http(deps.port);
    // ALLOWANCE-ARCH-001: one budget for every lane; the shell says whether the connection is metered.
    this.budget = new Budget(this.store, () => Number(this.settings()['daily_mb']) * 1e6);
    this.http.onMetered = (m) => this.budget.network(m);
    void this.http.metered();
    this.dz = new Deezer(this.http, this.store);
    const docker = typeof window !== 'undefined' && !!window.AirwaveNative?.docker;
    this.catalog = new CatalogRecovery(deps.publicYouTube);
    this.workerCatalog = !!deps.publicYouTube;
    this.ytm = new YouTubeMusic(this.http, this.store, deps.catalogVariantsOnly || docker, this.catalog);
    this.sc = new SoundCloud(this.http, this.store);
    this.bandcamp = new Bandcamp(this.http, this.store);
    this.audius = new Audius(this.http, this.store);
    this.hearthis = new HearThis(this.http, this.store);
    this.archive = new InternetArchive(this.http, this.store);
    this.apple = new AppleMusic(this.http, this.store);
    this.albums = new Albums(this.http, this.dz, this.store, this.ytm, this.sc, this.bandcamp);
    this.artists = new Artists(this.http, this.dz, this.ytm, this.store, this.albums);
    this.extras = new ArtistExtrasReader(this.http, this.store, { sc: this.sc, bandcamp: this.bandcamp, audius: this.audius, albums: this.albums });
    this.sp = new Spotify(this.http, this.store);
    this.genius = new Genius(this.http);
    this.shazam = new Shazam(this.http);
    this.spotifySearch = deps.spotifySearch ? deps.spotifySearch(this.http, this.store) : null;
    const publicSearch: PublicYouTubeSearch | undefined = deps.publicYouTube ?? (docker ? async (query, limit) => {
      const result = await hubRequest<{items: PublicYouTubeVideo[]}>('youtube-public', {query,limit,background:true});
      return result.items;
    } : undefined);
    this.pipeline = new Pipeline(this.store, this.http, this.dz, this.ytm, this.sc, this.apple, this.spotifySearch,
      this.encoder, deps.catalogVariantsOnly || docker, publicSearch);
    this.store.expireImpressions(unixNow() - DEFAULT_ENGINE.exposureWindowDays * 86400 * 4);
  }

  settings(): Dict {
    const stored: Dict = { ...(this.store.get<Dict>('settings', {}) ?? {}) };
    if ('mode' in stored) {
      const old = stored['mode'];
      delete stored['mode'];
      stored['fresh'] ??= old === 'new';
      if (old === 'similar') stored['adventurous'] = Math.min(Number(stored['adventurous'] ?? 0.5), 0.25);
    }
    // AGE-SLIDER-001: the “prefer new releases” checkbox became the Older↔Newer slider. A ticked box becomes a
    // full Newer lean (same 5× weight it always had); an unticked one is the neutral middle. The old key is
    // dropped from the answer; putSettings still accepts it from an older page and stores the slider instead.
    if (!('newness' in stored)) stored['newness'] = stored['fresh'] === true ? 1.0 : 0.5;
    delete stored['fresh'];
    // ALGO-MANAGER-001: legacy weights/ranking_formula migrate into the active user algorithm "My formula".
    return settingsWithAlgorithms({ ...DEFAULT_SETTINGS, ...stored, play_through: 100 }); // FULL-COMPLETION-001 migrates stored early-overlap values
  }

  /**
   * The allowance for the lookups that start a song (which YouTube video to play, a fresh preview address).
   * They read a few kilobytes and the song itself streams from YouTube's player, so a spent daily discovery
   * allowance must not stop a song from playing. What they read still counts toward the day's total.
   */
  private playbackMeter(): Meter {
    // Deliberately independent of the owner's daily discovery allowance: finding the audio for a
    // song they are trying to play must not be refused because the day's browsing budget is spent
    // (see "looks up the full song even when the day's discovery allowance is used up"). Every byte
    // is still counted through the sink, so Settings shows it.
    //
    // 8 MB, not 3: resolving a song may have to read SoundCloud's client-id bundle, which is
    // 2,950,727 bytes and served uncompressed (measured 2026-11-05). At 3 MB there was never room
    // left after the YouTube searches, so the SoundCloud leg died before it ever searched and every
    // song it could have rescued was reported as having no source. 8 MB is the native bridge's own
    // per-request ceiling (MainActivity.kt maxBytes). The id is then cached for a day, so the cost
    // is paid once rather than per song.
    return this.budget.meter('playback', 8_000_000);
  }

  /**
   * FEATURES-ALL-002: every page of an artist's features is up to a few hundred small Deezer reads
   * and up to sixty YouTube Music search pages (about 55 KB each as they are asked for). One search's
   * cap cut that short part-way and left the list saying "incomplete" on every look. Measured for a
   * well known artist: about 4 MB. The day's allowance still bounds it. FEATURES-FLOW-001 takes the
   * look a few seconds per request; each request's share is far under this cap.
   */
  private featureMeter(): Meter {
    return this.budget.meter('interactive', 12_000_000);
  }

  /**
   * ALLOWANCE-ARCH-001: what the listener asked for (a search, an artist or album page). Counted, never
   * refused for the allowance; the cap bounds one request only.
   */
  private searchMeter(): Meter {
    // Per-search cap sized so one search can read SoundCloud's ~2.9 MB client-id bundle plus the other
    // providers' answers.
    return this.budget.meter('interactive', 6_000_000);
  }

  /** ALLOWANCE-ARCH-001: work nobody asked for by hand. The only lane the allowance limits, and only on mobile data. */
  private backgroundMeter(): Meter {
    return this.budget.meter('background', 6_000_000);
  }

  /** One discovery batch: the listener's own when they started it, background when listening topped the queue up. */
  private jobMeter(settings: Dict, lane: Lane): Meter {
    return this.budget.meter(lane, Math.trunc(Number(settings['request_mb'] ?? TRANSFER.perRequest / 1e6) * 1e6));
  }

  /** When paused background work can carry on by itself, for an answer that had to stop. */
  private resumes(): { resumes_at?: number } {
    const at = this.budget.state().resumes_at;
    return at ? { resumes_at: at } : {};
  }

  private netAsked = 0;
  /** Asks the shell whether the connection is metered, at most twice a minute; costs no network. */
  private async syncNetwork(): Promise<void> {
    if (unixNow() - this.netAsked < 30) return;
    this.netAsked = unixNow();
    await this.http.metered();
  }

  // ---------------------------------------------------------------------------------------
  async handle(method: string, rawPath: string, body: Dict | null = null, token?: CancelToken): Promise<LocalResponse> {
    const u = new URL(rawPath, 'http://local');
    const path = u.pathname;
    const q = u.searchParams;
    const m = method.toUpperCase();
    const began = bootNow();
    // START-FAST-002: the first screen's routes answer from the small tables at once; every other route waits for
    // the deferred cache/vector read, so nothing re-fetches over the network what the store already holds on disk.
    if (!this.store.loadedAll && !START_FAST_ROUTES.has(path)) await this.store.whenLoaded;
    try {
      if (m === 'POST' && path === '/api/hub/sync') {
        const { syncHub } = await import('./hub-sync');
        await this.settingsWrite;
        const probe=body?.queueProbe;
        const queueProbe=Number.isSafeInteger(probe?.count)&&probe.count>=0&&probe.count<=20000&&
          typeof probe.order==='string'&&/^[0-9a-f]{8}$/i.test(probe.order)
          ? {count:probe.count,order:probe.order.toLowerCase()} : undefined;
        const status = await syncHub(this.store, body?.resolve, this.finding, body?.diagnostics,()=>{
          // A clear on the linked device invalidates every in-flight result
          // belonging to the previous queue, including a deferred car refill.
          if(this.currentJob&&this.finding)this.cancelJob(this.currentJob);
          this.currentJob=null;
          this.store.drop('pending_discovery_jobs');
          this.store.drop('pending_discovery_resumed');
          this.lastCleared.clear();
          this.clearedForRefill.clear();
        },queueProbe,library=>this.linkedQueueTracks(readOrder(library).keys));
        if (status.changed) {
          setPreferExplicit(this.settings().prefer_explicit === true);
          this.moodManualNow = undefined;
          this.moodLogNow = null;
          this.lastMemo = this.listsMemo = null;
          this.pool = null;
          this.store.drop('last_pool');
          if((status.queueCleared||status.queueChanged)&&this.onQueueCommit){
            const order=readOrder(status.phone?.library??'');
            this.onQueueCommit(this.linkedQueueTracks(order.keys));
          }
        }
        return ok(status);
      }
      if (m === 'GET' && path === '/api/youtube/catalog') return ok(await this.catalog.lookup(q.get('q') ?? '', false, this.searchMeter(), token));
      if (m === 'GET' && path === '/api/health') return ok(await this.healthRoute(q.get('refresh') === '1' || q.get('refresh') === 'true', q.get('repair') === '1'));
      if (m === 'GET' && path === '/api/search') return ok(await this.search(q.get('q') ?? '', q.get('sources') ?? 'ytmusic,deezer,soundcloud,apple', Number(q.get('limit') ?? 12), token, q.get('background') === '1'));
      if (m === 'GET' && path === '/api/search/lyrics') return await this.searchLyrics(q.get('q') ?? '', token);
      if (m === 'GET' && path === '/api/search/albums') return ok(await this.searchAlbums(q.get('q') ?? '', token));
      if (m === 'POST' && path === '/api/album') return await this.album(body ?? {}, token);
      if (m === 'GET' && path === '/api/search/artists') return ok(await this.searchArtists(q.get('q') ?? '', token));
      if (m === 'POST' && path === '/api/artist') return await this.artist(body ?? {}, 'page', token);
      if (m === 'POST' && path === '/api/artist/songs') return await this.artist(body ?? {}, 'songs', token);
      if (m === 'POST' && path === '/api/artist/features') return await this.artist(body ?? {}, 'features', token);
      if (m === 'POST' && path === '/api/artist/sources') return await this.artist(body ?? {}, 'sources', token);
      if (m === 'POST' && path === '/api/identify/audio') return await this.identifyAudio(body ?? {});
      if (m === 'POST' && path === '/api/radio/analyse') return await this.radioAnalyse(body ?? {});
      if (m === 'POST' && path === '/api/radio/genres') {
        const t = body?.['track'] as Dict; if (!t?.['key'] || !t?.['title']) return fail(400, 'A track is required');
        const found = await this.lookUpGenres(t, this.backgroundMeter());
        const tags = found.tags.length ? found.tags : this.knownGenres()(t);
        const enriched = { ...found.track, tags };
        const characteristics = this.genreFiller([{ track: enriched }])(enriched, characteristicsOf(enriched, null));
        return ok({ track: cleanTrack(enriched), characteristics });
      }
      if (m === 'POST' && path === '/api/resolve') return await this.resolve(String(body?.['url'] ?? ''), token);
      if (m === 'POST' && path === '/api/complete-spotify') return ok(await this.completeSpotify(String(body?.['title'] ?? ''), String(body?.['artist'] ?? ''), token));
      if (path === '/api/seeds') return m === 'PUT' ? await this.putSeeds(body ?? {}) : ok(this.seedsView());
      if (path === '/api/fav-artists') {
        if (m === 'POST') {
          const change = this.settingsWrite.then(() => this.editFavArtists(body ?? {}));
          this.settingsWrite = change.then(() => undefined, () => undefined);
          return await change;
        }
        await this.settingsWrite;
        return ok(this.favArtistsView());
      }
      if (path === '/api/settings') {
        if (m === 'PUT') {
          // Read, merge and write as one operation: concurrent slider/toggle writes must not replace each other.
          const saved = this.settingsWrite.then(() => this.putSettings(body ?? {}));
          this.settingsWrite = saved.then(() => undefined, () => undefined);
          return await saved;
        }
        await this.settingsWrite;
        return ok(this.settings());
      }
      if (m === 'POST' && path === '/api/recommend') {
        // MOBILE-SPEED-001: interactive "Find new music" needs the same current-network answer as a hidden fill.
        // Otherwise a new cellular connection runs the Wi-Fi metadata timeouts for the entire first pass.
        await this.syncNetwork();
        return this.recommend(body ?? {});
      }
      if (m === 'POST' && path === '/api/recommend/active') {
        await this.syncNetwork();
        return this.activeRecommend(String(body?.['current_key'] ?? ''));
      }
      if (m === 'POST' && path === '/api/similar') return this.similar(body ?? {});
      if (m === 'POST' && path === '/api/discover/custom') return this.discoverCustom(body ?? {});
      // A lock-screen event can arrive while the original job id is still committing.
      if (path.startsWith('/api/jobs/pending')) await this.handoffWrite;
      if (m === 'POST' && path === '/api/jobs/pending/resume') return await this.resumePendingJobs();
      if (m === 'GET' && path === '/api/jobs/pending/current') return this.pendingJobStatus();
      if (m === 'DELETE' && path === '/api/jobs/pending/current') return await this.clearCurrentPendingJob(String(body?.['job'] ?? ''));

      if (m === 'POST' && path === '/api/jobs/pending') return await this.trackPendingJob(String(body?.['job'] ?? ''));
      if (m === 'GET' && path === '/api/jobs/pending') return this.pendingJobs();
      const job = /^\/api\/jobs\/([A-Za-z0-9]+)$/.exec(path);
      if (job) return m === 'DELETE' ? this.cancelJob(job[1]!) : this.jobStatus(job[1]!, q);
      if (m === 'GET' && path === '/api/export') {
        await this.settingsWrite;
        return ok(this.store.export());
      }
      if (m === 'POST' && path === '/api/feedback') return await this.feedback(body ?? {});
      if (m === 'POST' && path === '/api/import/remove') {
        const change=Promise.all([this.playlistWrite,this.settingsWrite]).then(()=>this.removeImports(body??{}));
        this.playlistWrite=this.settingsWrite=change.then(()=>undefined,()=>undefined);
        return await change;
      }
      if (m === 'POST' && path === '/api/import/history') {
        const change=this.settingsWrite.then(()=>this.importHistory(body??{}));
        this.settingsWrite=change.then(()=>undefined,()=>undefined);
        return await change;
      }
      if (m === 'POST' && path === '/api/import/youtube-music') {
        const change = this.playlistWrite.then(async () => {
          try {
            const paused=importPauses(this.settings().import_pauses)[body?.source==='spotify'?'spotify':'youtube'];
            if(paused && (paused==='all'||body?.type!=='playlist'))return fail(409,'Resume imports in Listening history first.');
            const counts = await saveYouTubeBatch(this.store, body as YouTubeBatch, this.storedPlaylists(), unixNow());
            if (counts.playlists) this.playlistsChanged();
            return ok(counts);
          } catch (error) {
            if (error instanceof PlaylistError) return fail(400,error.message);
            throw error;
          }
        });
        this.playlistWrite = change.then(() => undefined, () => undefined);
        return await change;
      }
      // PROFILE-DATA-001: the listener's data as an algorithm file carries it, out and (merged) back in.
      if (m === 'GET' && path === '/api/algorithm-data') { await this.settingsWrite; return ok(collectAlgorithmData(this.store)); }
      if (m === 'POST' && path === '/api/import/algorithm-data') return await this.importAlgorithmData(body);
      if (m === 'POST' && path === '/api/import/local') return await this.importLocal(body ?? {});
      if (m === 'GET' && path === '/api/feedback/state') return ok(q.get('flags')==='1'?this.store.feedbackFlags():this.feedbackState());
      if (m === 'POST' && path === '/api/impressions') return await this.impressions(body ?? {});
      if (m === 'POST' && path === '/api/full-song') return await this.fullSong(body ?? {});
      if (m === 'POST' && path === '/api/embed-local') return await this.embedLocal(body ?? {});
      if (m === 'GET' && path === '/api/saved') return ok(this.saved());
      if (m === 'POST' && path === '/api/history/queue') {
        const known = this.knownTracks();
        const tracks = this.carHistory.replace(Array.isArray(body?.keys) ? body.keys : [], key => known.get(key) as QueueTrack | undefined);
        return ok({ tracks });
      }
      if (m === 'GET' && path === '/api/history/youtube-music') {
        const cutoff=unixNow()-7*86400;
        const feedback=this.store.feedback();
        const covers=new Map<string,string>();
        const remember=(key:string,t?:Dict|null)=>{
          if(typeof t?.artwork==='string' && t.artwork) covers.set(key,t.artwork);
        };
        for(const field of [IMPORT_META_KEY,LIST_TRACKS_KEY]){
          for(const [key,t] of Object.entries(this.store.peek<Record<string,Dict>>(field)??{}))remember(key,t);
        }
        for(const row of feedback)remember(row.key,row.track);
        const plays=feedback.filter(row=>row.ts>=cutoff && row.kind==='qualified' &&
          (row.origin==='import:youtube-music'||row.origin==='import:spotify') && typeof row.track?.['title']==='string')
          .map(row=>({id:row.key,title:row.track!['title'],artist:String((row.track?.['artists'] as string[])?.[0]??row.artist),
            at:row.ts*1000,imported:true,artwork:covers.get(row.key)}));
        return ok({plays});
      }
      if (m === 'POST' && path === '/api/history/track') {
        const key = String(body?.['key'] ?? '');
        const track = key && this.knownTracks().get(key);
        return ok({ track: track && track['key'] === key ? track : null });
      }
      if (m === 'POST' && path === '/api/genres') return ok(await this.genresFor(((body ?? {})['tracks'] as Dict[] | undefined) ?? []));
      // PLAYLIST-DELTA-001: a caller that names the versions it holds is sent only the lists that changed.
      if (m === 'GET' && path === '/api/playlists') return ok(this.playlists(parseHeld(q.get('have'))));
      if (m === 'POST' && path === '/api/playlists') {
        // Phone and car can edit at once: serialize the complete read/merge/write, not just IO.
        const change = this.playlistWrite.then(() => this.playlistAction(body ?? {}));
        this.playlistWrite = change.then(() => undefined, () => undefined);
        return await change;
      }
      if (m === 'GET' && path === '/api/status') return ok(await this.status());
      if (m === 'POST' && path === '/api/reset') {
        const reset = this.settingsWrite.then(() => this.reset(Boolean(body?.['clear_cache'])));
        this.settingsWrite = reset.then(() => undefined, () => undefined);
        return await reset;
      }
      if (m === 'POST' && path === '/api/reset/taste') return this.resetTaste();
      if (m === 'POST' && path === '/api/queue/clear') {
        // Keep a playable queue until an unattended replacement can actually start.
        if (body?.['idle'] === true) {
          await this.settingsWrite;
          await this.syncNetwork();
          if (this.settings()['queue_auto_clear'] === false) return fail(409, 'Automatic queue clearing is off.');
          if (this.budget.state().paused || (typeof navigator !== 'undefined' && navigator.onLine === false))
            return fail(409, 'Waiting for discovery data before refreshing the queue.');
          if (typeof window !== 'undefined' && window.AirwaveNative?.sessionDue?.() === false)
            return fail(409, 'Listening resumed.');
        }
        const cleared = await this.clearQueue(body?.['hold']===true,typeof body?.library==='string'?body.library:undefined);
        if (cleared.status===200 && !body?.idle && typeof window !== 'undefined' &&
            window.AirwaveNative?.docker && window.AirwaveNative.hubMode==='guest') {
          await this.store.put('guest_start_seen','cleared');
        }
        // The Android activity can disappear before it receives the clear acknowledgement.
        // The service must own both halves of a refresh, even if its caller disconnects.
        if (cleared.status !== 200 || !this.onDiscoveryChange || body?.['refill'] !== true) return cleared;
        await this.settingsWrite;
        await this.syncNetwork();
        const refill = this.recommend({ trigger: 'refill' });
        return ok({ ok: true, refill: refill.body });
      }
      if (m === 'POST' && path === '/api/queue/playlist') return await this.queueFromPlaylist(String(body?.['id'] ?? ''));
      if (m === 'POST' && path === '/api/queue/restore') return await this.restoreQueue();
      if (m === 'POST' && path === '/api/queue/add') return await this.queueAdd(body ?? {});
      if (m === 'POST' && path === '/api/queue/genres') return await this.queueGenres(body ?? {});
      if (m === 'GET' && path === '/api/playlists/mix') return this.playlistMixRoute(q.get('id') ?? '');
      if (m === 'GET' && path === '/api/queue/mix') return this.queueMixRoute();
      if (m === 'POST' && path === '/api/model/install') return await this.installModel();
      if (m === 'POST' && path === '/api/model/selftest') return await this.selftest();
      if (m === 'POST' && path === '/api/rerank') return await this.rerank(body ?? {});
      if (m === 'POST' && path === '/api/mood') return this.mood(body ?? {});
      if (m === 'GET' && path === '/api/mood/manual') return ok(this.moodManualState());
      if (m === 'POST' && path === '/api/mood/manual') return await this.setMoodManual(body ?? {});
      if (m === 'GET' && path === '/api/profile') return ok(this.profile());
      if (m === 'GET' && path === '/api/last') {
        const last = this.lastQueue();
        return last ? ok(last) : fail(404, 'No earlier recommendations yet.');
      }
      const pv = /^\/api\/preview-url\/deezer\/(\d{1,20})$/.exec(path);
      if (m === 'GET' && pv) return await this.previewUrl(pv[1]!);
      return fail(404, 'Not found');
    } catch (e) {
      if (e instanceof BlockedUrl) return ok({ kind: 'error', error: 'blocked', message: e.message, detail: e.message }, 400);
      return fail(500, `${(e as Error).name}: ${(e as Error).message}`);
    } finally {
      bootRequest(path, began);
    }
  }

  // ---- health --------------------------------------------------------------------------
  private async probe<T>(fn: () => Promise<T>, good: (v: T) => [boolean, string]): Promise<Dict> {
    const t0 = performance.now();
    try {
      const v = await fn();
      const [yes, detail] = good(v);
      return { state: yes ? 'working' : 'degraded', detail, checked: unixNow(), latency_ms: Math.trunc(performance.now() - t0) };
    } catch (e) {
      return { state: 'unavailable', detail: `${(e as Error).name}: ${String((e as Error).message).slice(0, 110)}`, checked: unixNow(), latency_ms: null };
    }
  }

  private async refreshHealth(repair = false): Promise<Dict> {
    const unsupported = { state: 'unsupported', detail: 'this provider offers no keyless way to do this', checked: unixNow(), latency_ms: null };
    // Never claim a live capability from a cached result or the offline fallback.
    // Reuse SoundCloud's credential refresh path, bypassing only its result cache.
    const meter = repair ? this.backgroundMeter() : this.searchMeter();
    const token = new CancelToken();
    const c: Ctx = { meter, token };
    const ytClient = new YouTubeMusic(this.http, undefined, true);
    const untested = (detail: string) => ({state:'not_tested',detail,checked:0,latency_ms:null});
    const playback = untested('Playback requires a verified audio source, not a search result.');
    const live = (fn: () => Promise<unknown[]>) => this.probe(fn, rows =>
      [rows.length > 0, rows.length ? 'Live search answered' : 'No results returned']);
    const previous = this.health;
    const states: Dict = {};
    const tasks: Record<string, () => Promise<Dict>> = {
      deezer: () => live(() => new Deezer(this.http).search('daft punk', 1, c)),
      ytmusic: async () => {
        let id: string | undefined;
        const search = await this.probe(async () => {
          id = (await ytClient.search('daft punk', 1, c)).find(t => t.platform_id)?.platform_id;
          return id;
        }, value => [!!value, value ? 'Live song search answered' : 'No song ID returned']);
        states.radio = id ? await this.probe(() => ytClient.radio(id!, 4, c),
          rows => [rows.length > 0, rows.length ? 'Radio answered' : 'No related songs returned']) : untested('Search did not return a seed for radio.');
        return search;
      },
      youtube: () => live(() => ytClient.searchYouTube('daft punk', 1, c)),
      soundcloud: () => live(() => this.sc.search('flickermood forss', 1, {...c,refresh:true})),
      spotify: () => this.probe(() => new Spotify(this.http).resolveLink('https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b', c),
        t => [Boolean(t.title), 'oEmbed title and artwork']),
      bandcamp: () => live(() => new Bandcamp(this.http).search('Giant Step Ben Prunty', 3, c)),
      audius: () => live(() => new Audius(this.http).search('Bass Go Boom LOUDWERX', 3, c)),
      hearthis: () => live(() => new HearThis(this.http).search('Creative Commons', 5, c)),
      archive: () => live(() => new InternetArchive(this.http).search('Cold Funk', 3, c)),
    };
    const pending = Object.entries(tasks).filter(([name]) => {
      const caps = previous[name];
      if (!repair || !caps || Object.values<Dict>(caps).some(v => ['degraded','unavailable'].includes(v.state))) return true;
      states[name] = name === 'spotify' ? caps.resolve_link : caps.search;
      if (name === 'ytmusic') states.radio = caps.related_candidates;
      return false;
    });
    const timer = setTimeout(() => token.cancel('Source check timed out'), 25000);
    try {
      await Promise.all(Array.from({length:3}, async () => {
        for (let entry; (entry = pending.shift()); ) states[entry[0]] = await entry[1]();
      }));
    } finally { clearTimeout(timer); }
    const {deezer:dz,ytmusic:yt,radio:ytRadio,youtube:ytSite,soundcloud:sc,spotify:spm,
      bandcamp:bc,audius:au,hearthis:ht,archive:ar} = states;
    const caps = (names: string[], h: Dict): Dict => Object.fromEntries(names.map((n) => [n, h]));
    const out: Dict = {
      deezer: {search:dz,...caps(['resolve_link','related_candidates','artist_candidates','recent_candidates'],untested('Not checked by search.')),playback_link:playback},
      ytmusic: {search:yt,related_candidates:ytRadio,resolve_link:untested('No link checked.'),artist_candidates:untested('Artist lookup not tested.'),playback_link:playback},
      youtube: {search:ytSite,related_candidates:untested('No related lookup performed.'),playback_link:playback},
      soundcloud: {search:sc,...caps(['resolve_link','related_candidates'],untested('Not checked by search.')),playback_link:playback},
      spotify: {resolve_link:spm,playback_link:playback},
      // Fallback sources only do search + play; the remaining columns fall through to 'unsupported'.
      bandcamp: {search:bc,playback_link:playback},
      audius: {search:au,playback_link:playback},
      hearthis: {search:ht,playback_link:playback},
      archive: {search:ar,playback_link:playback},
    };
    for (const p of Object.keys(out)) for (const cap of CAPS) out[p][cap] ??= unsupported;
    out['spicetify'] = { companion: { state: 'not_tested', detail: 'Optional Spotify desktop bridge; not part of the phone app.', checked: unixNow(), latency_ms: null } };
    this.health = out;
    this.healthAt = unixNow();
    return out;
  }

  private async healthRoute(refresh: boolean, repair = false): Promise<Dict> {
    // ALLOWANCE-REFRESH-001: "Check again" also gives the day's download allowance back, before the
    // probes run, so the very next search, discovery or genre read has room. A plain read (the
    // Settings screen opening) never clears anything.
    // ALLOWANCE-ARCH-001: it also fills the background reserve at once.
    const refreshed = refresh ? { cleared_bytes: this.store.clearTransfer(), restored_bytes: this.budget.refill(), day: today() } : null;
    if (refresh || repair || !Object.keys(this.health).length || unixNow() - this.healthAt > 600) {
      this.healthRun ??= this.refreshHealth(repair && !refresh).finally(() => (this.healthRun = null));
      await this.healthRun;
    }
    const blocked = ['youtube','ytmusic'].filter(name => {
      const result = this.health[name]?.search;
      return result?.state === 'unavailable' && refused(result.detail);
    });
    // One explicit probe covers both clients. Passive checks spend no public quota.
    if (refresh && blocked.length) await this.catalog.lookup('daft punk', false, this.searchMeter());
    const catalog = this.catalog.observation();
    const providers: Dict = {...this.health, youtube:{...this.health.youtube,catalog}};
    if (catalog.state === 'working' || catalog.state === 'degraded') for (const name of blocked) {
      const direct = providers[name].search;
      const detail = direct.detail + (catalog.state === 'working' ? ' Public catalog available.' : ' Cached catalog only.');
      providers[name] = {...providers[name],search:{...direct,state:'degraded',detail}};
    }
    return { providers, checked_at: this.healthAt, audio: this.audioState(), ...(refreshed ? { allowance_refreshed: refreshed } : {}) };
  }

  private audioState(): Dict {
    return {
      model: A.MODEL_ID, preprocess: A.PREPROCESS_ID, dim: A.DIM, installed: this.encoder !== null, download_bytes: 0, install_mode: this.loadEncoder ? 'bundled' : 'unavailable',
      source: 'Full songs from the queue cache, else Deezer 30-second previews', license: 'AGPL-3.0 (AudioMuse-AI-DCLAP)', check: this.audioCheck, vectors: this.store.vectorCount(),
    };
  }

  // ---- search / resolve ----------------------------------------------------------------
  private dedupe(lists: Dict[][]): Dict[] {
    const prefer = this.settings()['prefer_explicit'] === true;
    const out: Dict[] = [];
    for (const lst of lists) {
      for (const t of lst) {
        const dup = out.find((o) => o['key'] === t['key'] && matchRecordings(o as never, t as never).verdict === 'same');
        if (dup) {
          // EXPLICIT-PREFER-001: with explicit preferred, the explicit row of the same recording is the one shown.
          if (prefer && dup['provider'] === t['provider'] && explicitness(t as never) === true && explicitness(dup as never) === false) {
            const also = dup['also_on'];
            Object.keys(dup).forEach((k) => delete dup[k]);
            Object.assign(dup, t, also ? { also_on: also } : {});
            continue;
          }
          (dup['also_on'] ??= []).push({ provider: t['provider'], url: t['url'], id: t['platform_id'] });
          continue;
        }
        // The provider may return a cached row shared with a simultaneous search.
        out.push({ ...t, also_on: [...(t['also_on'] ?? [])] });
      }
    }
    return out;
  }

  // Scoped to this engine/library. The phone and car can independently abandon the same lookup.
  private readonly searches = new Map<string, { work: Promise<Dict[]>; token: CancelToken; readers: number }>();
  private searchOnce(key: string, caller: CancelToken | undefined, start: (token: CancelToken) => Promise<Dict[]>): Promise<Dict[]> {
    caller?.check();
    let entry = this.searches.get(key);
    if (!entry) {
      if (this.searches.size >= 64) throw new ProviderError('Search is busy. Try again shortly.');
      const token = new CancelToken();
      const work = start(token).finally(() => {
        if (this.searches.get(key)?.token === token) this.searches.delete(key);
      });
      entry = { work, token, readers: 0 };
      this.searches.set(key, entry);
    }
    const flight = entry;
    flight.readers++;
    return new Promise((resolve, reject) => {
      const leave = () => {
        if (!--flight.readers && this.searches.get(key) === flight) {
          this.searches.delete(key);
          flight.token.cancel();
        }
        reject(new Cancelled(caller?.reason));
      };
      caller?.signal.addEventListener('abort', leave, { once: true });
      flight.work.then(resolve, reject).finally(() => caller?.signal.removeEventListener('abort', leave));
    });
  }

  private async search(qIn: string, sources: string, limitIn: number, token?: CancelToken, background = false): Promise<Dict> {
    const q = qIn.normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!q) return { query: q, results: [], sources: {} };
    if (looksLikeUrl(q)) {
      const r = await this.resolve(q, token);
      return r.body as Dict;
    }
    const t0 = performance.now();
    const meter = this.searchMeter();
    meter.search = !background;
    const wanted = [...new Set(sources.split(',').filter((x) => ['ytmusic', 'youtube', 'deezer', 'soundcloud', 'apple', 'spotify'].includes(x)))];
    if (!wanted.length) wanted.push('ytmusic');
    const limit = Math.max(1, Math.min(25, Number.isFinite(limitIn) ? limitIn : 12));
    const status: Dict = {};
    const prov: Record<string, { search(q: string, n: number, c: Ctx): Promise<Dict[]> }> = {
      ytmusic: this.ytm as never,
      youtube: {search: (q, n, c) => this.ytm.searchYouTube(q,n,c) as unknown as Promise<Dict[]>},
      deezer: this.dz as never,
      soundcloud: this.sc as never,
      apple: this.apple as never,
      spotify: { search: (q, n, c) => (this.spotifySearch ? this.spotifySearch(q, n, c) : Promise.reject(new ProviderError('Spotify search runs only in the Windows app.'))) },
    };
    const lists = await Promise.all(
      wanted.map(async (name) => {
        const t = performance.now();
        try {
          const res = await this.searchOnce(`${background ? 'idle:' : ''}${name}:${limit}:${q.toLowerCase()}`, token, shared => {
            const context = { meter, token: shared, foreground: !background };
            return prov[name]!.search(q, limit, context);
          });
          status[name] = { state: 'ok', count: res.length, ms: Math.trunc(performance.now() - t) };
          return res;
        } catch (e) {
          // SRC-BUDGET-001: refused because the DAY's allowance is spent (not this search's own cap), so
          // the search line can say the allowance is all used up and not offer a refresh that cannot help.
          const spent = e instanceof BudgetExceeded && meter.daily - meter.total <= 0;
          status[name] = { state: spent ? 'budget' : 'failed', detail: `${(e as Error).name}: ${String((e as Error).message).slice(0, 120)}`, ms: Math.trunc(performance.now() - t) };
          return [] as Dict[];
        }
      }),
    );
    const results = this.dedupe(lists).map((t) => ({ ...cleanTrack(t), also_on: t['also_on'] ?? [] }));
    const ms = performance.now() - t0;
    return { query: q, results, sources: status, ms: Math.round(ms), bytes: meter.total };
  }

  // ---- albums (ALBUM-SEARCH-001, ALBUM-OPEN-001) ------------------------------------------
  private async searchAlbums(raw: string, token?: CancelToken): Promise<Dict> {
    const q = raw.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!q || looksLikeUrl(q)) return { query: q, albums: [], sources: {} };
    const t0 = performance.now();
    const meter = this.searchMeter();
    const r = await this.albums.search(q, 12, { meter, token });
    return { query: q, albums: r.albums, sources: r.sources, ms: Math.round(performance.now() - t0), bytes: meter.total };
  }

  // ---- artists (ARTIST-PAGE-001) ----------------------------------------------------------
  private async searchArtists(raw: string, token?: CancelToken): Promise<Dict> {
    const q = raw.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!q || looksLikeUrl(q)) return { query: q, artists: [] };
    const meter = this.searchMeter();
    const r = await this.artists.searchWithWhy(q, 6, { meter, token });
    return { query: q, artists: r.artists, ...(r.why ? { why: r.why } : {}), bytes: meter.total };
  }

  /** `{ id?, name? }` opens that artist; with `every`, the songs on all their albums and singles too. */
  private async artist(body: Dict, want: 'page' | 'songs' | 'features' | 'sources', token?: CancelToken): Promise<LocalResponse> {
    const every = want !== 'page';
    const meter = want === 'features' ? this.featureMeter() : this.searchMeter();
    const refreshToken = typeof body['refreshToken'] === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(body['refreshToken']) ? body['refreshToken'] : undefined;
    const ctx = { meter, refresh: body['refresh'] === true, refreshToken, token };
    const id = typeof body['id'] === 'string' ? body['id'].slice(0, 80) : '';
    const name = typeof body['name'] === 'string' ? body['name'].trim().slice(0, 200) : '';
    if (!id && !name) return fail(400, 'id or name required');
    try {
      const target = { ...(id ? { id } : {}), ...(name ? { name } : {}) };
      const a = await this.artists.open(target, ctx);
      const clean = (list: readonly object[]) => list.map((t) => cleanTrack(t as Dict));
      if (!every) return ok({ artist: { ...a, songs: clean(a.songs) } });
      // ARTIST-ALL-SOURCES-001: what SoundCloud, Apple Music, Bandcamp and Audius add, asked on its own
      // so the page never waits on four more services, and one of them failing costs nothing else.
      if (want === 'sources') {
        const x = await this.extras.read(a, ctx);
        return ok({ songs: clean(x.songs), albums: x.albums, singles: x.singles, sources: x.sources });
      }
      // FEATURES-ALL-001: the features are their own request, so the song list never waits on the few
      // hundred small reads that confirm them, and one failing does not lose the other.
      // FEATURES-FLOW-001: a look takes up to a minute, so it is taken a few seconds per request. Each
      // answer has every feature confirmed so far and `more` while another request would add to it;
      // the page lists them as they come. Work is done only while the page keeps asking.
      if (want === 'features') {
        // OPEN-HEAL-001: a look begun on a page that opened without a service is not carried on once
        // the page has that service; the new look asks it too (what Deezer said is remembered).
        const lookKey = `${a.id}|${a.links.deezer ? 'd' : ''}${a.links.ytmusic ? 'y' : ''}:${refreshToken || ''}`;
        let job = this.featureLooks.get(lookKey);
        if (!job) {
          // A handful of looks at most are kept: one left half way is picked up if the page returns.
          if (this.featureLooks.size >= 4) this.featureLooks.delete(this.featureLooks.keys().next().value as string);
          job = this.artists.featureLook(a, ctx);
          this.featureLooks.set(lookKey, job);
        }
        const found = await job.step(ctx, FEATURE_SLICE_MS);
        if (!found.more) this.featureLooks.delete(lookKey);
        return ok({ features: clean(found.features), complete: found.complete, more: found.more });
      }
      const all = await this.artists.everySong(a, ctx, { features: false });
      return ok({ songs: clean(all.songs), features: [], opened: all.opened, failed: all.failed, featuresComplete: true });
    } catch (e) {
      // ARTIST-FALLBACK-001: song credits carry names no service has a page for - uploader handles,
      // small self-releases, a name spelt another way. Tapping one lands on what this app holds by
      // that name rather than on an error.
      if (e instanceof ProviderError && name) {
        // ARTIST-SOURCES-001: what happened to each service goes with the page, so it never says a
        // service has no page for this name when the service was not read at all.
        const local = this.localArtist(name, e instanceof ArtistNotOpened ? e.sources : undefined);
        // ARTIST-FALLBACK-002: the page asks for every song next, with the local id. That request gets
        // its own shape; answered with a second page, the screen had no song list and the app went blank.
        if (want === 'features') return ok({ features: [], complete: true });
        // A name Deezer and YouTube Music have no page for can still have one elsewhere: an account
        // SoundCloud or Audius vouches for, or a page whose songs are the ones held here.
        if (want === 'sources') {
          const x = await this.extras.read({ id: String(local['id']), name, songs: local['songs'] as { title: string }[], features: local['features'] as { title: string }[], albums: [], singles: [] }, ctx);
          return ok({ songs: x.songs.map((t) => cleanTrack(t as Dict)), albums: x.albums, singles: x.singles, sources: x.sources });
        }
        if (every) return ok({ songs: local['songs'], features: local['features'], opened: 0, failed: 0, featuresComplete: true });
        return ok({ artist: local });
      }
      // Opened by id alone there is no name to fall back on: give the real reason, not "no artist named".
      if (e instanceof ArtistNotOpened) {
        const why = Object.values(e.sources).find((x) => x.state === 'failed')?.why;
        if (why === 'allowance') return fail(429, 'The daily transfer allowance is used up.', { code: 'budget' });
        if (why === 'offline') return fail(503, 'No connection.', { code: 'offline' });
        if (why === 'busy') return fail(503, 'The artist service is busy.', { code: 'busy' });
      }
      return this.identifyFailure(e, 'artist');
    }
  }

  /**
   * ALBUM-GENRE-DETAIL-001: what MusicBrainz's listeners call this record. Two small requests, both
   * cached a month and charged to the day's allowance: a search that proves which release-group is
   * meant, then the lookup that carries its genres (a search answer has none). Any failure, or a
   * release nobody tagged, simply adds nothing.
   */
  private async releaseGroupTags(title: string, artist: string, meter: Meter | undefined, artistKnown: Tag[] = []): Promise<Tag[]> {
    if (!title || title.length > 120 || artist.length > 120) return [];
    const headers = { 'user-agent': MUSICBRAINZ_UA, accept: 'application/json' };
    const get = (url: string, key: string) =>
      cached(this.store, key, 'metadata', 30 * 24 * 3600, () =>
        this.http.getJson<Dict>(url, { maxBytes: 150_000, ...(meter ? { meter } : {}), category: 'metadata', headers }),
      );
    try {
      // A reissue is the same record: MusicBrainz files "A Great Chaos (Deluxe)" as "A Great Chaos".
      const asked = baseAlbumTitle(title);
      const q = `release:"${asked.replace(/"/g, ' ')}"${artist ? ` AND artist:"${artist.replace(/"/g, ' ')}"` : ''}`;
      const found = await get(`https://musicbrainz.org/ws/2/release-group?query=${encodeURIComponent(q)}&fmt=json&limit=1`, `mb:rg:${fold(artist)}:${fold(asked)}`);
      const id = releaseGroupId(found, title, artist);
      if (!id) return [];
      const full = await get(`https://musicbrainz.org/ws/2/release-group/${id}?inc=tags+genres&fmt=json`, `mb:rgtags:${id}`);
      return tagsFromReleaseGroup(full, undefined, undefined, artistKnown);
    } catch {
      return [];
    }
  }

  /** The songs this app already holds credited to a name, as an artist page of its own. */
  private localArtist(name: string, seen?: Record<string, ArtistSource>): Dict {
    const held = [...this.knownTracks().values()].filter((t) =>
      ((t['artists'] as string[] | undefined) ?? (t['artist'] ? [String(t['artist'])] : [])).some((n) => fold(String(n)) === fold(name)),
    );
    const { songs, features } = partitionFeatures(held as never, name);
    return {
      id: `local:${fold(name)}`, name, picture: null, detail: null, local: true,
      songs: (songs as Dict[]).map((t) => cleanTrack(t)),
      features: (features as Dict[]).map((t) => cleanTrack(t)),
      albums: [], singles: [], links: {},
      sources: Object.fromEntries(
        (['deezer', 'ytmusic'] as const).map((p) => {
          const s = seen?.[p];
          return [p, s?.state === 'failed' ? { state: 'failed', why: s.why ?? 'failed' } : { state: 'none' }];
        }),
      ),
    };
  }

  /** `{ id }` opens that album; `{ track }` opens the album the song sits on. */
  private async album(body: Dict, token?: CancelToken): Promise<LocalResponse> {
    const meter = this.searchMeter();
    const id = typeof body['id'] === 'string' ? body['id'] : '';
    const track = body['track'] && typeof body['track'] === 'object' ? (body['track'] as Dict) : null;
    if (!id && !track) return fail(400, 'id or track required');
    try {
      const a = id ? await this.albums.open(id, { meter, token }) : await this.albums.openFor(track as never, { meter, token });
      if (!a) return fail(404, 'No album for this song was found on Deezer, Apple Music, YouTube Music or SoundCloud.', { code: 'none' });
      // ALBUM-SOUND-001: the album's own sound, from the genres of its songs, in the shape the
      // Sound card draws for the listener's taste and for a saved list. Album songs come straight
      // from the provider and usually carry no tags of their own, so what the service says about
      // the album itself (Deezer and Apple state a genre) stands in for a song it cannot place.
      const tracks = a.tracks.map((t) => cleanTrack(t as Dict));
      const own = this.genresOfTrack();
      const stated = a.genres.map((g) => makeTag(String(g), 'album genre', 'album', 0.6)).filter((t): t is Tag => Boolean(t));
      const artist = String((a as Dict)['artist'] ?? '');
      const subsKey = fold(artist);
      // ALBUM-GENRE-DETAIL-001, step one: what this artist is known for. Asked once per artist
      // (MusicBrainz, cached a month, inside the day's allowance) and remembered for everything
      // else that reads a genre.
      if (artist && artist.length <= 80 && !(this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {})[subsKey]?.tags.length) {
        try {
          await lookupArtistSubs(this.store, this.http, artist, { meter }, (key, fn) => cached(this.store, key, 'metadata', 30 * 24 * 3600, fn) as Promise<never>, unixNow());
        } catch {
          /* no subgenre detail is not a failed album */
        }
      }
      const subs = this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {};
      // Step two: what MusicBrainz's listeners call THIS record ("neo-soul", "rage"), which is
      // finer than a service's one-word album genre. Ties go to what the artist is known for, so a
      // single stray vote does not take a slot from the style the record is actually in.
      const mbTags = await this.releaseGroupTags(String((a as Dict)['title'] ?? ''), artist, meter, subs[subsKey]?.tags ?? []);
      const albumTags = [...mbTags, ...stated.filter((t) => !mbTags.some((m) => m.name === t.name))];
      const genresOf = (t: Dict): Tag[] => albumGenres({ ...t, tags: own(t) }, { albumTags, subs, artist });
      // ALBUM-RAGE-001: when the songs were placed from album-level tags they all carry the same
      // ones, so the bar is drawn from the strength of that evidence rather than from 21 identical
      // play counts. A record whose songs carry their own tags still counts songs.
      const fromAlbum = tracks.every((t) => !own(t).length);
      const mix = playlistMix(tracks, genresOf, unixNow(), { byEvidence: fromAlbum });
      const tagged = tracks.map((t) => ({ ...t, tags: genresOf(t) }));
      return ok({ album: { ...a, tracks: tagged, mix } });
    } catch (e) {
      if (e instanceof ProviderError) return fail(404, e.message, { code: 'none' });
      return this.identifyFailure(e, 'album');
    }
  }

  // ---- identify by lyrics / audio ------------------------------------------------------
  /** What went wrong with a Genius/Shazam call, in terms the UI has copy for. */
  private identifyFailure(e: unknown, what: 'lyrics' | 'audio' | 'album' | 'artist'): LocalResponse {
    const msg = String((e as Error)?.message ?? e);
    if (e instanceof BudgetExceeded) return fail(429, 'The daily transfer allowance is used up.', { code: 'budget' });
    if (/HTTP (429|5\d\d)/.test(msg)) return fail(503, `The ${what} service is busy.`, { code: 'busy' });
    if (/HTTP 4\d\d/.test(msg)) return fail(502, `The ${what} service refused the request.`, { code: 'refused' });
    if (e instanceof FetchError || e instanceof TypeError || /network|timed out|fetch|Socket|Unknown ?Host|Connect/i.test(msg)) return fail(503, 'No connection.', { code: 'offline' });
    return fail(500, `${(e as Error).name}: ${msg}`, { code: 'failed' });
  }

  private searchersForIdentify(): Record<string, { search(q: string, n: number, c: Ctx): Promise<Dict[]> }> {
    return { deezer: this.dz as never, ytmusic: this.ytm as never, apple: this.apple as never };
  }

  private async searchLyrics(raw: string, token?: CancelToken): Promise<LocalResponse> {
    const q = raw.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!q) return ok({ query: q, results: [], sources: {}, mode: 'lyrics', ms: 0 });
    const t0 = performance.now();
    const meter = this.searchMeter();
    const c: Ctx = { meter, token };
    let hits;
    try {
      hits = await this.genius.searchLyrics(q, c);
    } catch (e) {
      return this.identifyFailure(e, 'lyrics');
    }
    const tagged = hits.map((h) => ({ ...h, evidence: { kind: 'lyrics', snippet: h.snippet, ranges: h.ranges } as Evidence }));
    const { results, unplayable } = await resolveHits(tagged, this.searchersForIdentify(), c);
    return ok({
      query: q, mode: 'lyrics', results, ms: Math.round(performance.now() - t0), bytes: meter.total,
      sources: { genius: { state: 'ok', count: hits.length }, ...(unplayable ? { unplayable: { state: 'skipped', count: unplayable } } : {}) },
      named: hits.length, unplayable,
    });
  }

  private async identifyAudio(body: Dict): Promise<LocalResponse> {
    const uri = String(body['signature'] ?? '');
    const ms = Number(body['ms']);
    if (!uri.startsWith('data:audio/vnd.shazam.sig;base64,') || uri.length > 400_000) return fail(400, 'That is not a fingerprint.', { code: 'bad_request' });
    if (!Number.isFinite(ms) || ms < 1000 || ms > 30_000) return fail(400, 'The clip length is not valid.', { code: 'bad_request' });
    const t0 = performance.now();
    const meter = this.searchMeter();
    const c: Ctx = { meter };
    let hit;
    try {
      hit = await this.shazam.identify(uri, ms, c);
    } catch (e) {
      return this.identifyFailure(e, 'audio');
    }
    if (!hit) return ok({ query: '', mode: 'audio', results: [], sources: { shazam: { state: 'ok', count: 0 } }, ms: Math.round(performance.now() - t0), bytes: meter.total, named: 0, unplayable: 0 });
    const { results, unplayable } = await resolveHits([{ ...hit, evidence: { kind: 'audio', offset: hit.offset } as Evidence }], this.searchersForIdentify(), c);
    return ok({
      query: `${hit.artist} ${hit.title}`, mode: 'audio', results, ms: Math.round(performance.now() - t0), bytes: meter.total,
      sources: { shazam: { state: 'ok', count: 1 }, ...(unplayable ? { unplayable: { state: 'skipped', count: unplayable } } : {}) },
      named: 1, unplayable, heard: { title: hit.title, artist: hit.artist },
    });
  }

  private async resolve(raw: string, token?: CancelToken): Promise<LocalResponse> {
    const meter = this.searchMeter();
    const t0 = performance.now();
    meter.search = true;
    const c: Ctx = { meter, token };
    let track: Dict;
    try {
      let url: string;
      try {
        url = normaliseUrl(raw.slice(0, 2000));
      } catch (e) {
        if (e instanceof BlockedUrl) throw e;
        return ok({ kind: 'error', error: 'unresolved', message: 'That does not look like a music link. Search for the song by name instead.' }, 422);
      }
      const name = providerForUrl(url);
      const p = { deezer: this.dz, ytmusic: this.ytm, soundcloud: this.sc, spotify: this.sp }[name];
      track = (await p.resolveLink(url, c)) as Dict;
    } catch (e) {
      if (e instanceof NeedsChoice) {
        const p: Dict = { ...e.payload };
        p['tracks'] = ((p['tracks'] as Dict[]) ?? []).map(cleanTrack);
        return ok({ kind: 'choice', choice: e.kind, message: e.message, ...p });
      }
      if (e instanceof BlockedUrl) return ok({ kind: 'error', error: 'blocked', message: e.message }, 400);
      if (e instanceof ProviderError || e instanceof FetchError) return ok({ kind: 'error', error: 'unresolved', message: e.message }, 422);
      return ok({ kind: 'error', error: 'unresolved', message: `Could not read that link (${(e as Error).name}).` }, 422);
    }
    const out: Dict = { kind: 'track', track: cleanTrack(track), ms: Math.round(performance.now() - t0) };
    if (track['incomplete'] || !(track['artists'] as string[] | undefined)?.length) {
      const options = await this.spotifyOptions(track['title'], '', c);
      return ok({
        kind: 'choice', choice: 'artist',
        message: `Spotify identified “${track['title']}” but not its artist. Pick the matching song or type the artist.`,
        track: cleanTrack(track), tracks: options,
      });
    }
    if (track['warning']) out['warning'] = track['warning'];
    return ok(out);
  }

  // Spotify oEmbed often omits the artist. A denied catalog must not erase
  // another catalog's candidates. Keep selection in the listener's hands.
  private async spotifyOptions(title: string, artist: string, c: Ctx): Promise<Dict[]> {
    const q = (artist + ' ' + title).trim();
    const n = artist ? 8 : 6;
    const context = { ...c, foreground: true };
    const base = { title, artists: [artist], duration: null, version: null };
    const matches = (row: Dict) => artist
      ? matchRecordings(base as never, row as never).verdict !== 'different'
      : fold(row['title'] ?? '') === fold(title);
    // A cold provider must not hold the choices open for a full network timeout.
    const collect = async (run: (token: CancelToken) => Promise<Dict[]>) => {
      const token = new CancelToken();
      const stop = () => token.cancel();
      c.token?.check();
      c.token?.signal.addEventListener('abort',stop,{once:true});
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([run(token),new Promise<Dict[]>(resolve => {
          timer = setTimeout(() => { resolve([]); stop(); },3000);
        })]);
      } catch {
        c.token?.check();
        return [];
      } finally {
        clearTimeout(timer);
        c.token?.signal.removeEventListener('abort',stop);
      }
    };
    const [dz,sc] = await Promise.all([
      collect(token => this.dz.search(q,n,{...context,token})),
      collect(token => this.sc.search(q,n,{...context,token})),
    ]);
    const rows = [...dz,...sc];
    c.token?.check();
    if (!rows.some(matches)) rows.push(...await collect(token => this.ytm.search(q,n,{...context,token})));
    c.token?.check();
    const good = rows.filter(matches);
    return this.dedupe([good.length ? good : rows]).slice(0,10).map(row => ({...cleanTrack(row),also_on:row['also_on']}));
  }

  private async completeSpotify(title: string, artist: string, token?: CancelToken): Promise<Dict> {
    const meter = this.searchMeter();
    meter.search = true;
    return {tracks:await this.spotifyOptions(title.slice(0,200),artist.slice(0,200).trim(),{meter,token})};
  }

  // ---- seeds / settings ----------------------------------------------------------------
  private async putSeeds(body: Dict): Promise<LocalResponse> {
    const seeds = body['seeds'] ?? [];
    if (!Array.isArray(seeds)) return fail(400, 'seeds must be a list.');
    const out: Dict[] = [];
    const keys = new Set<string>();
    for (const t of seeds as Dict[]) {
      if (!t || typeof t !== 'object' || !t['key'] || !t['provider'] || !t['platform_id']) return fail(400, 'Each seed needs a provider, id and key.');
      if (keys.has(t['key'])) continue;
      keys.add(t['key']);
      const c = cleanTrack(t);
      c['emphasis'] = Math.min(2, Math.max(0.5, Number(t['emphasis'] ?? 1)));
      out.push(c);
    }
    await this.store.setSeeds(out);
    return ok(this.seedsView());
  }

  /**
   * The starting songs, and the saved list they came from when one was sent to the now playing queue
   * (PLAYLIST-QUEUE-001). `can_restore` says the queue it replaced is held and can come back.
   */
  private seedsView(): Dict {
    const pl = this.store.get<{ id: string; name: string }>(QUEUE_PLAYLIST_KEY);
    const source=this.store.seeds() as Dict[];
    const context={playlist:pl?{id:pl.id,name:pl.name}:null,can_restore:this.store.peek(QUEUE_SAVED_KEY)!=null};
    if(!source.length)return {seeds:[],...context};
    // GENRE-LOAD-001: a starting song with no tags of its own is shown with what is already known of it.
    const known = this.knownGenres();
    // TAGS-ALWAYS-001: or with genres looked up for it in the background (a starting song nothing knew).
    const found = this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {};
    const tagged = source.map((t) => {
      if (((t['tags'] as unknown[] | undefined) ?? []).length) return t;
      const tags = known(t);
      if (tags.length) return { ...t, tags };
      const looked = found[String(t['key'])];
      return looked?.length ? { ...t, tags: looked } : t;
    }).map((t) => this.withDate(t));
    if (tagged.some((t) => this.savedWants(t))) this.kickSavedGenres();
    // GENRE-ALL-001: and with a main genre and a subgenre, like every row of the queue.
    const fill = this.genreFiller(((this.store.get<Dict>('last_result')?.['items'] ?? []) as Dict[]), tagged);
    const seeds = tagged.map((t) => ({ ...t, characteristics: fill(t, characteristicsOf(t, null)) }));
    return { seeds, ...context };
  }

  /** Every track the engine holds a copy of, by key: feedback rows, the list, starting songs. */
  private knownTracks(): Map<string, Dict> {
    const byKey = new Map<string, Dict>();
    // IMPORT-GENRES-002: what the background lookup found out about imported plays, lowest priority of all.
    for (const [k, t] of Object.entries(this.store.get<Record<string, Dict>>(IMPORT_META_KEY) ?? {})) byKey.set(k, t);
    // Songs a list was made with (an album saved as a list); any fresher copy below replaces them.
    const held = this.store.get<Record<string, Dict>>(LIST_TRACKS_KEY) ?? {};
    for (const [k, t] of Object.entries(held)) byKey.set(k, t);
    // SAVED-GENRES-001: carry an imported copy's confirmed facts through later catalogue copies.
    // IMPORTED-LIST-SOURCE-001: a catalogue match must not replace the file the listener actually
    // added to the list. The list's imported copy owns its source; other copies can lend album facts.
    const put = (k: string, t: Dict) => {
      const prev = byKey.get(k);
      const file = held[k];
      const source = file?.['provider'] === 'imported' && typeof file['url'] === 'string' && file['url'].startsWith('imported:')
        ? withAlbumOf(file, t) : t;
      const merged=withImportFactsOf(withImportFactsOf(withAlbumOf(source, prev), prev), file);
      // A notification for an existing playlist track can be just a title and artist.
      byKey.set(k, !merged.artwork && prev?.artwork ? {...merged,artwork:prev.artwork} : merged);
    };
    for (const r of this.store.feedback()) if (r.track) put(r.key, r.track as Dict);
    for (const it of (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[]) {
      if (it.track) put(String(it.track['key']), it.track);
    }
    for (const s of this.store.seeds() as Dict[]) put(String(s['key']), s);
    return byKey;
  }

  /**
   * PLAYLIST-QUEUE-001: a saved list takes the place of the now playing queue. Every song in it becomes
   * a starting song (in the list's order, equal emphasis), the songs discovered for the old queue go,
   * and the old queue is held so it can be brought back. Switching from one list straight to another
   * keeps the listener's own queue as the one to restore. Nothing changes when the list cannot be used.
   */
  private async queueFromPlaylist(id: string): Promise<LocalResponse> {
    const list = this.storedPlaylists().find((l) => l.id === id);
    if (!list) return fail(404, 'That list no longer exists.');
    const known = this.knownTracks();
    const seeds: Dict[] = [];
    let missing = 0;
    for (const e of list.entries) {
      const t = known.get(e.key);
      if (!t || !t['provider'] || !t['platform_id']) {
        missing++;
        continue;
      }
      seeds.push({ ...cleanTrack(t), key: e.key, emphasis: 1 });
    }
    if (!seeds.length) return fail(400, list.entries.length ? 'None of the songs in this list can be looked up any more.' : 'This list is empty. Save some songs to it first.');
    if (this.finding) return fail(409, 'Press Stop before replacing the queue.');
    if ((this.store.get(QUEUE_SAVED_KEY) ?? null) === null) {
      await this.store.put(QUEUE_SAVED_KEY, { seeds: this.store.seeds(), last_result: this.store.get('last_result') });
    }
    await this.store.setSeeds(seeds);
    await this.store.put(QUEUE_PLAYLIST_KEY, { id: list.id, name: list.name, at: unixNow() });
    await this.store.put(SEED_CURSOR_KEY, 0);
    this.dropDiscoveries();
    return ok({ ...this.seedsView(), missing });
  }

  /**
   * QUEUE-ADD-001: a song the listener added goes into the now playing queue right after `after` (the
   * song playing), or at the top, and is kept there: the stored list is what a reload brings back, and a
   * discovery batch only appends to it. A song already queued is moved, never repeated.
   */
  private async queueAdd(body: Dict): Promise<LocalResponse> {
    const item = body['item'] as Dict | undefined;
    const track = item?.['track'] as Dict | undefined;
    if (!item || !track || typeof track['key'] !== 'string' || !track['key']) return fail(400, 'Which song?');
    const key = String(track['key']);
    const after = typeof body['after'] === 'string' ? body['after'] : null;
    const append = body['placement'] === 'append';
    // GENRE-LOAD-001: a song the listener adds never went through a discovery run, so its genres are
    // worked out here from what is already known. What is not known is looked up by /api/queue/genres.
    const added = this.withKnownGenres({ items: [{ ...item, added: true }] })['items'][0] as Dict;
    let next!:Dict;
    await this.store.update<Dict>('last_result', (last = { phase:'final',items:[],count:0,asked:0,sources:{},audio:{},timings:{},transfer:{} })=>{
      const current = (last['items'] ?? []) as Dict[];
      const rest = current.filter(x => x.track.key !== key);
      if (append && rest.length !== current.length) { next=last; return undefined; }
      const i = append ? rest.length - 1 : after ? rest.findIndex(x => x.track.key === after) : -1;
      const items = [...rest.slice(0, i + 1), added, ...rest.slice(i + 1)].map((x, n) => ({ ...x, rank: n + 1 }));
      next = { ...last, items, count: items.length, saved_at: last['saved_at'] ?? unixNow() };
      return next;
    });
    return ok(this.completed(next));
  }

  // ---- genres for the rows that have none (GENRE-LOAD-001) -------------------------------
  /** A row is placed once its characteristics name a genre or a family. */
  private static placed(item: Dict): boolean {
    const c = item['characteristics'] as Dict | undefined;
    return Boolean(c && (((c['genres'] as unknown[] | undefined) ?? []).length || c['family']));
  }

  /** Placed by a guess of ours alone ("pop, lent by the starting song"): shown, and still worth asking about. */
  private static guessed(item: Dict): boolean {
    const tags = ((item['track'] as Dict | undefined)?.['tags'] as Tag[] | undefined) ?? [];
    return tags.length > 0 && tags.every((g) => g?.inferred);
  }

  /**
   * What is already known of a song's genres, with no request: its own tags, what the services said
   * when it was a starting song, what MusicBrainz's listeners call its artist, and only then a guess
   * from the artist's other songs.
   */
  private knownGenres(): (t: Dict) => Tag[] {
    const own = this.genresOfTrack();
    return (t: Dict): Tag[] => {
      const got = own(t);
      if (got.some((g) => !g.inferred)) return got;
      const artist = (this.store.peek<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {})[fold(artistName(t))]?.tags ?? [];
      return artist.length ? structuredClone(artist) : got;
    };
  }

  /** The row with its genres worked out from `tags`; everything else it carries is kept. */
  private labelled(item: Dict, tags: Tag[], taste: TasteProfile | null): Dict {
    const track = { ...(item['track'] as Dict), tags };
    return { ...item, track, characteristics: { ...((item['characteristics'] as Dict | undefined) ?? {}), ...characteristicsOf(track, taste) } };
  }

  /** A stored queue with every unplaced row given what is already known about it. Asks nothing. */
  private withKnownGenres(result: Dict): Dict {
    const items = (result['items'] ?? []) as Dict[];
    if (items.every((x) => LocalApi.placed(x))) return result;
    const known = this.knownGenres();
    let taste: TasteProfile | undefined;
    const next = items.map((item) => {
      if (LocalApi.placed(item) || !item['track']) return item;
      const tags = known(item['track'] as Dict);
      return tags.length ? this.labelled(item, tags, (taste ??= this.taste())) : item;
    });
    return { ...result, items: next };
  }

  // ---- a main genre and a subgenre on every row (GENRE-ALL-001) --------------------------
  private static yearOf(t: Dict): number | null {
    const d = (t['release'] as Dict | undefined)?.['date'];
    const y = typeof d === 'string' ? Number(d.slice(0, 4)) : NaN;
    return Number.isFinite(y) && y > 1900 ? y : null;
  }

  /**
   * Whether a song has a main genre and nothing finer, and its artist is still worth a look: the
   * artist's subgenres are remembered and not yet on the song, or its style words were never asked
   * for (or were remembered before they were kept; that answer is still in the cache).
   */
  private wantsArtist(track: Dict): boolean {
    const tags = (track['tags'] as Tag[] | undefined) ?? [];
    if (!mainGenre(tags)) return false;
    const name = artistName(track);
    const k = fold(name);
    if (!k || name.length > 80) return false;
    const known = (this.store.peek<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {})[k];
    if (subLabels(tags).length || stylesFor(tags, known?.styles).length) return false;
    if (known?.styles !== undefined) return needsSub(tags) && known.tags.length > 0;
    return !this.store.cacheGet(`styletry:${k}`)?.value;
  }

  /** Whether a song with a main genre and no subgenre has no year yet, and Deezer has not been asked for one. */
  private wantsYear(track: Dict): boolean {
    const tags = (track['tags'] as Tag[] | undefined) ?? [];
    if (!mainGenre(tags) || LocalApi.yearOf(track) || typeof track['year_hint'] === 'number') return false;
    const known = (this.store.peek<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {})[fold(artistName(track))];
    if (subLabels(tags).length || stylesFor(tags, known?.styles).length) return false;
    return !this.store.cacheGet(`yeartry:${String(track['key'] ?? '')}`)?.value;
  }

  /**
   * What each row is shown with beyond its own tags: the style words its artist is known for, and
   * whatever it still lacks of "a main genre and a subgenre", filled from what is known and marked
   * with where it came from (genre-fill.ts). Worked out when a list is sent, never stored, so it
   * always reflects what is known now. `genre_pending` tells the page a lookup can still improve it.
   */
  private genreFiller(items: Dict[], seeds: Dict[] = this.store.seeds() as Dict[]): (track: Dict, chars: Dict) => Dict {
    // Read in place (START-FAST-001): only strings and numbers are taken from these two maps.
    const subs = this.store.peek<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {};
    const artistGenres = this.store.peek<Record<string, Record<string, number>>>('artist_genres') ?? {};
    const tagsOf = (t: Dict): Tag[] => [...currentTags((t['tags'] as Tag[] | undefined) ?? [])];
    const stylesOf = (t: Dict): string[] => stylesFor(tagsOf(t), subs[fold(artistName(t))]?.styles);
    const list = [...seeds, ...items.map((x) => x['track'] as Dict)].filter(Boolean).map((t) => ({ tags: tagsOf(t), styles: stylesOf(t), year: LocalApi.yearOf(t) }));
    return (track, chars) => {
      const tags = tagsOf(track);
      const styles = stylesOf(track);
      const bpm = typeof track['bpm'] === 'number' ? (track['bpm'] as number) : null;
      const yearHint = typeof track['year_hint'] === 'number' ? (track['year_hint'] as number) : null;
      const fill = fillGenres({ tags, styles, year: LocalApi.yearOf(track), yearHint, bpm, artist: artistName(track), artistGenres, list });
      const main = mainGenre(tags);
      const unplaced = !tags.some((g) => g && !g.inferred);
      const pending = unplaced ? !this.store.cacheGet(`genretry:${String(track['key'] ?? '')}`)?.value : this.wantsArtist(track) || this.wantsYear(track);
      return { ...chars, styles, fill, ...(main && !main.onPicker ? { main_off: main.label } : {}), ...(pending ? { genre_pending: true } : {}) };
    };
  }

  /** A list as it is sent to the page: every row with its styles and fills (see genreFiller). */
  private completed(result: Dict): Dict {
    const items = (result['items'] ?? []) as Dict[];
    if (!items.length) return result;
    // NAMESAKE-001: a row saved with a namesake's artist tags, or a subgenre the table has since
    // corrected, is re-read with today's tags; its sound and fit measurements are kept.
    const now = items.map((x) => {
      const t = x['track'] as Dict | undefined;
      const tags = (t?.['tags'] as Tag[] | undefined) ?? [];
      const clean = currentTags(tags);
      if (!t || clean === tags) return x;
      const track = { ...t, tags: clean };
      const fresh = characteristicsOf(track, null);
      const old = (x['characteristics'] as Dict | undefined) ?? {};
      return { ...x, track, characteristics: { ...old, family: fresh['family'], subgenre: fresh['subgenre'], families: fresh['families'], color: fresh['color'], genres: fresh['genres'] } };
    });
    const fill = this.genreFiller(now);
    return { ...result, items: now.map((x) => (x['track'] ? { ...x, characteristics: fill(x['track'] as Dict, (x['characteristics'] as Dict | undefined) ?? {}) } : x)) };
  }

  /** Ask MusicBrainz what its listeners call an artist; a failure is not retried for a while, so the looking ends. */
  private async askArtist(track: Dict, meter: Meter): Promise<void> {
    const artist = artistName(track);
    try {
      await lookupArtistSubs(this.store, this.http, artist, { meter }, (key, fn) => cached(this.store, key, 'metadata', 30 * 24 * 3600, fn) as Promise<never>, unixNow());
    } catch (e) {
      if (e instanceof BudgetExceeded) throw e;
      await this.store.cachePut(`styletry:${fold(artist)}`, 'metadata', true, 6 * 3600);
    }
  }

  // ---- IMPORT-GENRES-001: imported songs' genres, cover and length ------------------------

  /** Pause between two imported songs looked up in the background, so a big folder never floods a service. */
  importedGenresGapMs = 400;
  private importedGenresRun: Promise<void> | null = null;

  /** Imported songs held for saved lists that have no genre yet, can be looked up, and were not tried lately. */
  private importedWanting(): Dict[] {
    const held = this.store.get<Record<string, Dict>>(LIST_TRACKS_KEY) ?? {};
    const inLists = new Set(this.storedPlaylists().flatMap((l) => l.entries.map((e) => e.key)));
    const want = Object.entries(held)
      .filter(([k, t]) => inLists.has(k) && t?.['provider'] === 'imported' && !t['catalogue_match'] && !statedTags(t).length && canMatch(t) && !this.store.cacheGet(`importtry:${k}`)?.value)
      .map(([, t]) => t);
    // IMPORT-GENRES-002: imported PLAYS (Spotify, ListenBrainz) are history, not files — they sit in no list, so
    // the list-only rule left a whole listening past blank for ever. Each such song is asked about once, however
    // many times it was played, and the answer is kept where every reader of the history can see it.
    const meta = this.store.get<Record<string, Dict>>(IMPORT_META_KEY) ?? {};
    const seen = new Set(want.map((t) => String(t['key'])));
    for (const r of this.store.feedback()) {
      const key = r.key;
      if (seen.has(key) || meta[key] || !String(r.origin ?? '').startsWith('import:')) continue;
      const t = (r.track as Dict | null) ?? null;
      if (!t || statedTags(t).length || !canMatch(t) || this.store.cacheGet(`importtry:${key}`)?.value) continue;
      seen.add(key);
      want.push({ ...t, key });
      if (want.length >= IMPORT_META_MAX) break;
    }
    return want;
  }

  /** Start, once, the background lookup of every imported song still without a genre. No route awaits it. */
  private kickImportedGenres(): void {
    if (this.importedGenresRun) return;
    this.importedGenresRun = this.importedGenresLoop()
      .catch(() => undefined)
      .finally(() => { this.importedGenresRun = null; });
  }

  /** Resolves once no background lookup of imported songs is running. */
  async importedGenresSettled(): Promise<void> {
    while (this.importedGenresRun) await this.importedGenresRun;
  }

  /** One song at a time, each answer saved on the list's copy at once, so the page fills in as it goes. */
  private async importedGenresLoop(): Promise<void> {
    for (let n = 0; n < 2000; n++) {
      const next = this.importedWanting()[0];
      if (!next) return;
      const key = String(next['key']);
      let found: Dict | null = null;
      let ttl = 7 * 24 * 3600; // no confident match: not asked again for a week
      try {
        found = await this.lookUpImported(next, this.backgroundMeter());
        if (found) ttl = 30 * 24 * 3600;
      } catch (e) {
        if (e instanceof BudgetExceeded) return; // the day's allowance is spent: the next start carries on
        ttl = 6 * 3600; // a service failed: try again later
      }
      await this.store.cachePut(`importtry:${key}`, 'metadata', true, ttl);
      if (found) {
        const held = { ...(this.store.get<Record<string, Dict>>(LIST_TRACKS_KEY) ?? {}) };
        if (held[key]) {
          held[key] = found;
          await this.store.put(LIST_TRACKS_KEY, held);
          } else if (this.store.hasImportedFeedback(key)) {
          // IMPORT-GENRES-002: an imported play belongs to no list, so its answer is kept in its own map, which
          // `knownTracks` reads. Bounded, and the oldest answers go first when it is full.
          const meta = { ...(this.store.get<Record<string, Dict>>(IMPORT_META_KEY) ?? {}) };
          meta[key] = found;
          const keys = Object.keys(meta);
          if (keys.length > IMPORT_META_MAX) for (const k of keys.slice(0, keys.length - IMPORT_META_MAX)) delete meta[k];
          await this.store.put(IMPORT_META_KEY, meta);
        }
      }
      if (this.importedGenresGapMs > 0) await new Promise((r) => setTimeout(r, this.importedGenresGapMs));
    }
  }

  /**
   * The song as a confident Deezer match describes it, or null when there is none: the album's
   * genres (MusicBrainz's subgenres for the artist when no finer genre is stated, the queue's own
   * GENRE-ALL-001 step), the cover and the length. The playback link stays the file.
   */
  private async lookUpImported(song: Dict, meter: Meter): Promise<Dict | null> {
    const c: Ctx = { meter };
    const q = `${String(((song['artists'] as unknown[]) ?? [])[0] ?? '')} ${String(song['title'] ?? '')}`.trim();
    const hit = confidentMatch(song as never, await this.dz.search(q, 10, c));
    if (!hit) return null;
    const full = await this.dz.withGenres(await this.dz.track(String(hit.match.platform_id), c), c);
    let out: Dict = enrichImported(song, { tags: (full.tags as Tag[]) ?? [], artwork: full.artwork, duration: full.duration }, song['file_genre']);
    out['catalogue_match'] = { provider: 'deezer', id: String(hit.match.platform_id), proven: hit.proven };
    const rel = (full as Dict)['release'] as Dict | undefined;
    out = LocalApi.dated(out, { release: typeof rel?.['date'] === 'string' ? rel : null, proven: hit.proven });
    if (statedTags(out).length && this.wantsArtist(out)) {
      if ((this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {})[fold(artistName(out))]?.styles === undefined) await this.askArtist(out, meter);
      out = withArtistSubs(out, this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {});
      // TAGS-CANON-001: the artist's words may repeat a genre the album named ("hip hop" beside "Rap/Hip Hop").
      out = { ...out, tags: uniqueTags((out['tags'] as Tag[] | undefined) ?? []) };
    }
    return out;
  }

  /**
   * Look up the genres of the queue's rows that still have none, a few at a time: the song's album
   * genre on Deezer (finding the song there first when it came from another service), then what
   * MusicBrainz's listeners call its artist. Every answer is cached and charged to the day's
   * allowance. A song nothing could place is not asked about again for a day, so the looking ends.
   */
  private async queueGenres(body: Dict): Promise<LocalResponse> {
    const last = this.store.get<Dict>('last_result');
    const items = ((last?.['items'] ?? []) as Dict[]).slice();
    const more = (t: Dict): boolean => this.wantsArtist(t) || this.wantsYear(t);
    // ALBUM-NAME-001: a row showing only its single's name is not settled until its album has been looked up.
    const settled = (x: Dict): boolean => LocalApi.placed(x) && !LocalApi.guessed(x) && !more((x['track'] as Dict | undefined) ?? {}) && !wantsAlbum((x['track'] as Dict | undefined) ?? {});
    if (!last || items.every(settled)) return ok({ items: [], left: 0 });
    // ALLOWANCE-ARCH-001: background work. On mobile data it draws on the reserve: smaller batches when it runs
    // low, and none while it is paused (the answer says when it resumes).
    await this.syncNetwork();
    const limit = this.budget.batch(Math.max(1, Math.min(12, Math.trunc(Number(body['limit'])) || 6)));
    if (limit === 0) return ok({ items: [], left: items.filter((x) => !settled(x)).length, spent: true, ...this.resumes() });
    const known = this.knownGenres();
    const meter = this.backgroundMeter();
    const taste = this.taste();
    // What each row shows now, to tell afterwards which rows changed.
    const shown = (list: Dict[]): string[] => {
      const fill = this.genreFiller(list);
      return list.map((x) => {
        const c = x['track'] ? fill(x['track'] as Dict, {}) : {};
        const t = (x['track'] as Dict | undefined) ?? {};
        return JSON.stringify([t['tags'] ?? [], c['styles'], c['fill'], c['main_off'] ?? null, c['genre_pending'] ?? false, t['album'] ?? null, t['album_looked'] ?? false]);
      });
    };
    const before = shown(items);
    let asked = 0;
    let left = 0;
    let spent = false;
    let stored = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const track = item['track'] as Dict | undefined;
      if (settled(item) || !track) continue;
      const key = String(track['key'] ?? '');
      const had = LocalApi.placed(item);
      let counted = false;
      let waiting = false;
      /** One look per row and call, however many services it takes; false when this call may ask no more. */
      const mayAsk = (): boolean => {
        if (counted) return true;
        if (spent || asked >= limit) return false;
        asked += 1;
        counted = true;
        return true;
      };
      let tags = known(track);
      let dated = track;
      try {
        if (!tags.some((g) => !g.inferred) && !this.store.cacheGet(`genretry:${key}`)?.value) {
          if (!mayAsk()) waiting = true;
          else {
            const found = await this.lookUpGenres(track, meter);
            await this.store.cachePut(`genretry:${key}`, 'metadata', true, 24 * 3600);
            await this.store.cachePut(`yeartry:${key}`, 'metadata', true, 30 * 24 * 3600);
            dated = found.track;
            if (found.tags.length) tags = found.tags;
          }
        }
        // GENRE-ALL-001: a main genre and nothing finer. Ask what MusicBrainz's listeners call the
        // artist (once), and put the subgenres they name on the song.
        if (!waiting && this.wantsArtist({ ...dated, tags })) {
          const k = fold(artistName(track));
          if ((this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {})[k]?.styles === undefined) {
            if (!mayAsk()) waiting = true;
            else await this.askArtist(track, meter);
          }
          if (!waiting) tags = ((withArtistSubs({ ...dated, tags }, this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {}) as Dict)['tags'] as Tag[]) ?? tags;
        }
        // Still nothing finer: the year the song came out names its era. Deezer states it.
        if (!waiting && this.wantsYear({ ...dated, tags })) {
          if (!mayAsk()) waiting = true;
          else {
            await this.store.cachePut(`yeartry:${key}`, 'metadata', true, 30 * 24 * 3600);
            try {
              dated = LocalApi.dated(dated, await this.deezerFacts(track, { meter }));
            } catch (e) {
              if (e instanceof BudgetExceeded) throw e;
            }
          }
        }
        // ALBUM-NAME-001: the service answered with the song's single; find the album the song is on.
        if (!waiting && wantsAlbum(dated)) {
          if (!mayAsk()) waiting = true;
          else {
            const artist = artistName(track);
            const title = String(track['title'] ?? '');
            let found: { album: string; album_id: string | null; confirmed?: boolean } | null = null;
            const bare = title.replace(/\s*[([](?:feat|ft|with)\b[^)\]]*[)\]]/gi, '');
            try {
              // Deezer first: its answer opens the album page. (Its artist:/track: form answers nothing here.)
              const cands = await this.dz.search(`${artist} ${bare}`, 15, { meter });
              found = realAlbumFrom(dated, cands as never);
            } catch (e) {
              if (e instanceof BudgetExceeded) throw e;
            }
            // Deezer often lists only the single; MusicBrainz lists every release the recording is on.
            if (!found) {
              try {
                const q = `recording:"${bare.replace(/"/g, ' ')}" AND artist:"${artist.replace(/"/g, ' ')}"`;
                const body = await cached(this.store, `mb:rec:${fold(artist)}:${fold(bare)}`, 'metadata', 30 * 24 * 3600, () =>
                  this.http.getJson<Dict>(`https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(q)}&fmt=json&limit=10`, { maxBytes: 400_000, meter, category: 'metadata', headers: { 'user-agent': MUSICBRAINZ_UA, accept: 'application/json' } }));
                const mb = albumFromMusicBrainz(body, dated);
                if (mb) found = { album: mb.album, album_id: null, ...(mb.titleTrack ? { confirmed: true } : {}) };
              } catch (e) {
                if (e instanceof BudgetExceeded) throw e;
              }
            }
            dated = { ...dated, album_looked: ALBUM_LOOKUP_VERSION, ...(found ? { album: found.album, album_confirmed: true, ...(found.album_id ? { album_id: found.album_id } : {}) } : {}) };
          }
        }
      } catch (e) {
        // The allowance is used up: say what is left rather than guess, and ask no more this time.
        if (!(e instanceof BudgetExceeded)) throw e;
        spent = true;
        waiting = true;
      }
      if (waiting) left += 1;
      const newTags = tags.length > 0 && !(had && !tags.some((g) => !g.inferred)) && JSON.stringify(tags) !== JSON.stringify(track['tags'] ?? []);
      if (!newTags && dated === track) continue;
      // Nothing new in the tags of a row already showing its guess: only its year is kept.
      items[i] = newTags ? this.labelled({ ...item, track: dated }, tags, taste) : this.labelled({ ...item, track: dated }, (track['tags'] as Tag[] | undefined) ?? [], taste);
      stored = true;
    }
    // QUEUE-GENRES-STALE-001: the look-ups above can take seconds, and the queue may have been cleared, refilled or
    // changed meanwhile. Put the tagged rows into the queue as it is NOW, by key; a row no longer there stays gone, and
    // a cleared queue stays cleared. Writing `{ ...last, items }` back here undid every change made in the meantime.
    if (stored) {
      const tagged = new Map<string, Dict>();
      for (const x of items) {
        const k = String(((x['track'] as Dict | undefined) ?? {})['key'] ?? '');
        if (k) tagged.set(k, x);
      }
      await this.store.update<Dict>('last_result', (now) => {
        if (!now) return undefined;
        let changed = false;
        const rows = ((now['items'] ?? []) as Dict[]).map((x) => {
          const t = tagged.get(String(((x['track'] as Dict | undefined) ?? {})['key'] ?? ''));
          if (!t || t === x) return x;
          changed = true;
          return { ...t, rank: x['rank'] };
        });
        return changed ? { ...now, items: rows } : undefined;
      });
    }
    // Every row that now shows something else: the ones looked up, and any whose estimate moved with them.
    const after = shown(items);
    const fill = this.genreFiller(items);
    const out: Dict[] = [];
    items.forEach((x, i) => {
      const track = x['track'] as Dict | undefined;
      if (!track || after[i] === before[i]) return;
      out.push({ key: String(track['key'] ?? ''), tags: track['tags'] ?? [], characteristics: fill(track, (x['characteristics'] as Dict | undefined) ?? {}), ...(track['album_looked'] ? { album: track['album'] ?? null, album_id: track['album_id'] ?? null, album_looked: track['album_looked'], album_confirmed: Boolean(track['album_confirmed']) } : {}) });
    });
    return ok({ items: out, left, ...(spent ? { spent: true, ...this.resumes() } : {}) });
  }

  /**
   * What Deezer states about a song: its album's genres and its release date. `proven` says the
   * Deezer song is this recording; a row with no length can only be matched by title and artist,
   * which is enough for the kind of music and its era but is not claimed as this song's own date.
   */
  private async deezerFacts(track: Dict, c: Ctx): Promise<{ tags: Tag[]; release: Dict | null; proven: boolean }> {
    let did = track['provider'] === 'deezer' ? String(track['platform_id'] ?? '') : String(((track['links'] as Dict | undefined)?.['deezer'] as Dict | undefined)?.['id'] ?? '');
    let proven = Boolean(did);
    if (!did) {
      const found = await this.dz.findMatch(track as never, c);
      proven = Boolean(found.match);
      const same = found.match ?? found.uncertain.find((u) => (u as Dict)['match_note'] === NO_LENGTH) ?? null;
      did = String(same?.platform_id ?? '');
    }
    if (!did) return { tags: [], release: null, proven: false };
    const full = await this.dz.withGenres(await this.dz.track(did, c), c);
    const rel = (full as Dict)['release'] as Dict | undefined;
    return { tags: (full.tags as Tag[]).filter((g) => g && typeof g.name === 'string'), release: typeof rel?.['date'] === 'string' ? rel : null, proven };
  }

  /** The track with a release year Deezer stated: its own date when proven, a marked hint otherwise. */
  private static dated(track: Dict, facts: { release: Dict | null; proven: boolean }): Dict {
    if (!facts.release || LocalApi.yearOf(track)) return track;
    if (facts.proven) return { ...track, release: facts.release };
    const y = Number(String(facts.release['date']).slice(0, 4));
    return Number.isFinite(y) && y > 1900 ? { ...track, year_hint: y } : track;
  }

  /** The genres of a song nothing has placed, and its year: Deezer first, then MusicBrainz's word for the artist. */
  private async lookUpGenres(track: Dict, meter: Meter): Promise<{ tags: Tag[]; track: Dict }> {
    const c: Ctx = { meter };
    let dated = track;
    try {
      const facts = await this.deezerFacts(track, c);
      dated = LocalApi.dated(track, facts);
      if (facts.tags.length) return { tags: facts.tags, track: dated };
    } catch (e) {
      if (e instanceof BudgetExceeded) throw e;
    }
    const artist = artistName(track);
    if (!artist || artist.length > 80) return { tags: [], track: dated };
    try {
      const tags = await lookupArtistSubs(this.store, this.http, artist, { meter }, (key, fn) => cached(this.store, key, 'metadata', 30 * 24 * 3600, fn) as Promise<never>, unixNow());
      return { tags, track: dated };
    } catch (e) {
      if (e instanceof BudgetExceeded) throw e;
      return { tags: [], track: dated };
    }
  }

  /** Bring back the queue a saved list replaced: its starting songs and the songs discovered for it. */
  private async restoreQueue(): Promise<LocalResponse> {
    const held = this.store.get<{ seeds: Dict[]; last_result: Dict | null }>(QUEUE_SAVED_KEY);
    if (!held) return fail(409, 'There is no earlier queue to bring back.');
    if (this.finding) return fail(409, 'Press Stop before replacing the queue.');
    this.dropDiscoveries();
    await this.store.setSeeds(held.seeds ?? []);
    if (held.last_result) await this.store.put('last_result', held.last_result);
    this.store.drop(QUEUE_SAVED_KEY);
    this.store.drop(QUEUE_PLAYLIST_KEY);
    await this.store.put(SEED_CURSOR_KEY, 0);
    return ok(this.seedsView());
  }

  /** The songs discovered for the current queue, and everything a re-rank would compare against. */
  private dropDiscoveries(): void {
    this.store.drop('last_result');
    this.clearedForRefill.clear();
    this.onQueueCommit?.([]);
    this.pool = null;
    this.store.drop('last_pool');
    this.store.drop('discovery_events');
  }

  /**
   * A song's genres from whichever source knows them: its own tags, then what the services said
   * when it was a starting song, then its artist's other songs. [] when none of them does, so a
   * mix can say honestly how much of a list or album it could place.
   */
  private genresOfTrack(): (t: Dict) => Tag[] {
    const artists = this.store.peek<Record<string, Record<string, number>>>('artist_genres') ?? {};
    return (t: Dict): Tag[] => {
      const own = ((t['tags'] as Tag[] | undefined) ?? []).filter((g) => g && typeof g.name === 'string');
      if (own.length) return own;
      const prof = this.store.cacheGet(`seedprofile:${t['id']}`, true)?.value as Dict | undefined;
      const dzTags = (((prof?.['dz'] as Dict | null)?.['tags'] as Tag[] | undefined) ?? []).filter((g) => g && typeof g.name === 'string');
      if (dzTags.length) return dzTags;
      const guess = inferFromArtist(t, artists);
      return guess ? [guess] : [];
    };
  }

  /** PLAYLIST-MIX-001: a saved list's own listening mix, for the Sound card. */
  private playlistMixRoute(id: string): LocalResponse {
    const list = this.storedPlaylists().find((l) => l.id === id);
    if (!list) return fail(404, 'That list no longer exists.');
    const known = this.knownTracks();
    const tracks = list.entries.map((e) => known.get(e.key)).filter((t): t is Dict => Boolean(t));
    const ownGenres = this.genresOfTrack();
    // IMPORT-GENRES-001: an imported song counts only with genres of its own (a confident match);
    // no guess from a same-named artist colours a list of the listener's own files.
    const genresOf = (t: Dict): Tag[] => (t['provider'] === 'imported' ? statedTags(t) : ownGenres(t));
    // A song the engine holds no copy of still counts as one of the list's songs, just not placed.
    return ok({ id: list.id, name: list.name, ...playlistMix(tracks, genresOf, unixNow()), songs: list.entries.length });
  }

  /** MIX-QUEUE-001: the Sound card's mix for what is loaded now: starting songs plus the queue rows. */
  private queueMixRoute(): LocalResponse {
    const known = this.knownTracks();
    const seen = new Set<string>();
    const tracks: Dict[] = [];
    const add = (t: Dict | undefined | null) => {
      const key = t && String(t['key'] ?? '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      tracks.push(known.get(key) ?? t!);
    };
    for (const seed of this.store.seeds() as Dict[]) add(seed);
    const items = ((this.store.get<Dict>('last_result')?.['items'] ?? []) as { track?: Dict }[]);
    for (const item of items) add(item.track);
    const ownGenres = this.genresOfTrack();
    const genresOf = (t: Dict): Tag[] => (t['provider'] === 'imported' ? statedTags(t) : ownGenres(t));
    return ok({ id: 'queue', name: 'Now playing queue', ...playlistMix(tracks, genresOf, unixNow()), songs: tracks.length });
  }

  private async putSettings(body: Dict): Promise<LocalResponse> {
    const previous = this.store.peek<Dict>('settings') ?? {};
    const cur = this.settings();
    // ALGO-MANAGER-001: algorithms, active_algorithm and the legacy ranking_formula/weights keys.
    try { Object.assign(cur, applyAlgorithmPatch(cur, body)); }
    catch (e) { return fail(400, (e as Error).message); }
    // AGE-SLIDER-001: an older page's checkbox body still lands, as the slider position it means.
    if ('fresh' in body && !('newness' in body)) cur['newness'] = body['fresh'] === true ? 1.0 : 0.5;
    delete cur['fresh'];
    for (const [key, min, max] of [['adventurous', 0, 1], ['newness', 0, 1], ['popularity', 0, 1], ['daily_mb', 5, 2000], ['request_mb', 2, 200]] as const) {
      if (!(key in body)) continue;
      const value = body[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail(400, `${key} must be a finite number`);
      cur[key] = Math.min(max, Math.max(min, value));
    }
    for (const k of ['audio', 'sample_mode', 'rank_v2', 'discover_while_listening', 'queue_auto_clear', 'mood_queue', 'prefer_explicit', 'include_unofficial']) if (k in body) cur[k] = Boolean(body[k]);
    // WP6: the mood plan's rollback switch ('v1' = the old order).
    if ('mood_plan' in body) cur['mood_plan'] = body['mood_plan'] === 'v1' ? 'v1' : 'v2';
    // 0.20.19: mood lead (on by default) and the same-genre run limit from row 13 on (0 = off; 3, 5 or 8).
    if ('mood_lead' in body) cur['mood_lead'] = Boolean(body['mood_lead']);
    if ('genre_run_limit' in body) { const n = Number(body['genre_run_limit']); cur['genre_run_limit'] = [0, 3, 5, 8].includes(n) ? n : 8; }
    if ('similar_percent' in body) {
      if (!isSimilarityPercent(body['similar_percent'])) return fail(400, 'similar_percent must be a whole number between 40 and 95');
      cur['similar_percent'] = body['similar_percent'];
    }
    if ('queue_size' in body) {
      const n = Math.round(Number(body['queue_size']));
      if (!Number.isFinite(n) || n < QUEUE_SIZE_MIN || n > QUEUE_SIZE_MAX) return fail(400, `queue_size must be between ${QUEUE_SIZE_MIN} and ${QUEUE_SIZE_MAX}`);
      cur['queue_size'] = n;
    }
    if ('cache_gb' in body) {
      const gb = Number(body['cache_gb']);
      if (!Number.isFinite(gb) || gb < 0.25 || gb > 20) return fail(400, 'cache_gb must be between 0.25 and 20');
      cur['cache_gb'] = gb;
    }
    // 0 means "let the shell pick its own safe default" (a phone's ceiling is lower than a desktop's).
    if ('dl_parallel' in body) {
      const n = Math.round(Number(body['dl_parallel']));
      if (!Number.isFinite(n) || n < 0 || n > 6) return fail(400, 'dl_parallel must be between 0 and 6');
      cur['dl_parallel'] = n;
    }
    if ('windows_preload' in body) cur['windows_preload'] = body['windows_preload'] === true;
    if ('preload_target' in body) {
      const t = String(body['preload_target']);
      if (t !== 'all' && t !== 'count') return fail(400, "preload_target must be 'all' or 'count'");
      cur['preload_target'] = t;
    }
    if ('preload_count' in body) {
      const n = Math.round(Number(body['preload_count']));
      if (!Number.isFinite(n) || n < 1 || n > 500) return fail(400, 'preload_count must be between 1 and 500');
      cur['preload_count'] = n;
    }
    // The EQ and the mixer are stored through their own parsers, so a hand-edited or stale value
    // cannot put an out-of-range gain or a NaN slider into the audio graph.
    if ('listening_targets' in body) cur.listening_targets = listeningTargets(body.listening_targets);
    if ('import_pauses' in body) cur.import_pauses = importPauses(body.import_pauses);
    if ('eq' in body) cur['eq'] = parseEq(body['eq']);
    if ('local_mix' in body) cur['local_mix'] = body['local_mix'] === true;
    if ('mix' in body) cur['mix'] = clampSlider(Number(body['mix']));
    if ('dj_intensity' in body) cur['dj_intensity'] = clampSlider(Number(body['dj_intensity'])) || 50;
    if ('play_through' in body) cur['play_through'] = clampPlayThrough(body['play_through']);
    delete cur['ranking_formula']; // derived from the active algorithm on every read, never stored
    // Keep the stored record sparse. Saving a device limit on a fresh client
    // must not publish a full set of factory defaults as edits to the account.
    const saved = { ...cur };
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      if (!(key in body) && !(key in previous) && saved[key] === value) delete saved[key];
    }
    if (!('algorithms' in body) && !('algorithms' in previous) && Array.isArray(saved.algorithms) && !saved.algorithms.length) delete saved.algorithms;
    if (!('active_algorithm' in body) && !('active_algorithm' in previous) && saved.active_algorithm === BUILT_IN_ID) delete saved.active_algorithm;
    await this.store.put('settings', saved);
    if ('prefer_explicit' in body) setPreferExplicit(cur['prefer_explicit'] === true);
    return ok(settingsWithAlgorithms(cur));
  }

  // ---- starred artists (ARTIST-FAV-001) and artist size (ARTIST-SIZE-001) ----------------------
  /** ARTIST-FAV-ALGO-001: the active algorithm's starred artists; every other preset keeps its own. */
  private favArtists(): FavArtist[] {
    const alg = activeAlgorithm(this.settings());
    const raw = this.store.get(FAV_ARTISTS_KEY);
    const map = favMap(raw, alg.id);
    // A list from before lists were per algorithm is pinned to the algorithm active now, once.
    if (Array.isArray(raw)) void this.store.put(FAV_ARTISTS_KEY, map);
    return map[alg.id] ?? [];
  }

  // Only the active algorithm's positive feedback can supply reference names.
  // Do not learn them from the recommendation pool or rejected uploads.
  private recommendationFilter(extra: Dict[] = []) {
    const rows = algorithmHistory([...this.store.feedbackView()], this.store.peek<Dict>('settings') ?? {});
    const blocked = new Set(rows.filter(r => r.kind === 'hide' || r.kind === 'dislike').map(r => r.key));
    const known = new Map<string, Dict>();
    for (const row of rows) {
      if ((row.kind === 'like' || row.kind === 'save') && row.track && !blocked.has(row.key)) known.set(row.key, row.track);
    }
    for (const t of [...this.store.seeds(), ...extra]) known.set(t['key'], t);
    return recommendationGuard([...known.values()], this.favArtists());
  }

  private favArtistsView(): Dict {
    const alg = activeAlgorithm(this.settings());
    return { artists: this.favArtists(), algorithm: { id: alg.id, name: alg.name } };
  }

  /** `{op: 'add', artist}`, `{op: 'remove', name}` or `{op: 'set', artists}`; answers with the whole list. */
  private async editFavArtists(body: Dict): Promise<LocalResponse> {
    const op = String(body['op'] ?? '');
    let list = this.favArtists();
    if (op === 'add') {
      const a = normaliseFav(body['artist']);
      if (!a) return fail(400, 'An artist with a name is needed.');
      list = addFav(list, { ...a, addedAt: Date.now() });
    } else if (op === 'remove') {
      const name = String(body['name'] ?? '').trim();
      if (!name) return fail(400, 'Which artist?');
      list = removeFav(list, name);
    } else if (op === 'set') {
      list = normaliseFavs(body['artists']);
    } else return fail(400, 'Unknown change to the artist list.');
    // Only the active algorithm's list changes; lists of algorithms since deleted are dropped.
    const s = this.settings();
    const alg = activeAlgorithm(s);
    const all = favMap(this.store.get(FAV_ARTISTS_KEY), alg.id);
    const live = new Set([BUILT_IN_ID, ...((settingsWithAlgorithms(s)['algorithms'] as { id: string }[]) ?? []).map((a) => a.id)]);
    const next: Record<string, FavArtist[]> = {};
    for (const [id, l] of Object.entries(all)) if (live.has(id) && l.length) next[id] = l;
    if (list.length) next[alg.id] = list; else delete next[alg.id];
    await this.store.put(FAV_ARTISTS_KEY, next);
    return ok(this.favArtistsView());
  }

  /** Each starred artist as a starting point, its Deezer id found by name when the star did not carry one. */
  private async favSeeds(job: Job, favs: readonly FavArtist[]): Promise<{ seed: Dict; profile: Dict }[]> {
    const c = { meter: job.meter ?? undefined, token: job.token };
    const tracks = favs.length ? [...this.knownTracks().values()] : [];
    return pmap(favs, 3, async (a) => {
      let id = a.deezerId;
      if (!id) id = await this.dz.artistByName(a.name, c).then((x) => x?.id ?? null, () => null);
      const part = favSeed(a, id);
      const { artistCandidates } = await import('./artist-candidates');
      const known = tracks.filter((t) => ((t['artists'] as string[] | undefined) ?? []).some((n) => fold(stripHandle(n)) === fold(stripHandle(a.name)))) as unknown as NativeTrack[];
      part.profile['soundcloud_artist_candidates'] = await this.pipeline.call(job, `star-sc:${a.name.slice(0, 24)}`,
        () => artistCandidates(this.sc, a.name, known, c, this.store), [] as NativeTrack[]);
      return part;
    });
  }

  /** The typical Deezer follower count of the starting and starred artists, or null when none is known. */
  private async sizeReference(job: Job, seedViews: readonly Dict[], profiles: Record<string, Dict>, favs: readonly FavArtist[]): Promise<number | null> {
    const c = { meter: job.meter ?? undefined, token: job.token };
    const byName = new Map(favs.map((f) => [fold(f.name), f]));
    const asks = new Map<string, { id: string | null; name: string; fans: number | null }>();
    for (const sv of seedViews) {
      const name = String((sv['artists'] as string[] | undefined)?.[0] ?? '');
      if (!name || asks.has(fold(name))) continue;
      const fav = byName.get(fold(name));
      const dz = ((profiles[String(sv['key'])]?.['dz'] as Dict | null)?.['artist_ids'] as Dict | undefined)?.['deezer'];
      asks.set(fold(name), { id: typeof dz === 'string' && dz ? dz : fav?.deezerId ?? null, name, fans: fav?.fans ?? null });
      if (asks.size >= 12) break;
    }
    const fans = await pmap([...asks.values()], 3, (a) => (a.fans !== null ? Promise.resolve(a.fans) : this.dz.artistFans(a.id, a.name, c).catch(() => null)));
    return referenceSize(fans);
  }

  /**
   * SIZE-RESTART-001 / SIZE-FIRST-001: the size fit from follower counts the store ALREADY holds (Deezer keeps them
   * cached for a week), with no provider call at all. This is what sizes the provisional first queue — shown while
   * the services are still answering — and a pool restored after the app was closed, both of which used to rank with
   * the size rule silently switched off. An artist the cache has never seen stays unknown, as always.
   */
  private cachedSizeFit(reference: number | null): ((t: E.Track) => number | null) | null {
    if (reference === null) return null;
    const fansOf = (t: E.Track): number | null => {
      const d = t as unknown as Dict;
      const dz = (d['artist_ids'] as Dict | undefined)?.['deezer'];
      const name = String(t.artists?.[0] ?? d['artist'] ?? '');
      const hit = (typeof dz === 'string' && dz ? this.store.cacheGet(`dz:artfans:${dz}`, true) : null)
        ?? (fold(name) ? this.store.cacheGet(`dz:artfans:n:${fold(name)}`, true) : null);
      return typeof hit?.value === 'number' && hit.value > 0 ? hit.value : null;
    };
    return (t) => {
      const n = fansOf(t);
      return n === null ? null : sizeFit(n, reference);
    };
  }

  /**
   * POP-SLIDER-001: how widely played a song is, 0 (unheard of) .. 1 (everywhere), from listen data already on
   * hand — the Deezer track rank a search answered with, a SoundCloud play count, or the cached Deezer follower
   * count of the song's artist (the week-long cache ARTIST-SIZE-001 keeps). Log scales, because listens are.
   * Null = nothing known, and the scorer leaves the song alone. No provider call is ever made for this.
   */
  private popSignal(): (t: E.Track) => number | null {
    const log01 = (v: number, lo: number, hi: number): number => Math.min(1, Math.max(0, (Math.log10(v) - lo) / (hi - lo)));
    return (t) => {
      const d = t as unknown as Dict;
      const rank = Number(extraField(t, 'popularity'));
      if (Number.isFinite(rank) && rank > 0) return log01(rank, 3, 6); // Deezer rank: ~1k obscure .. 1M chart-topping
      const plays = Number(extraField(t, 'plays'));
      if (Number.isFinite(plays) && plays > 0) return log01(plays, 2, 7); // SoundCloud plays: 100 .. 10M
      const dz = (d['artist_ids'] as Dict | undefined)?.['deezer'];
      const name = String(t.artists?.[0] ?? d['artist'] ?? '');
      const hit = (typeof dz === 'string' && dz ? this.store.cacheGet(`dz:artfans:${dz}`, true) : null)
        ?? (fold(name) ? this.store.cacheGet(`dz:artfans:n:${fold(name)}`, true) : null);
      const fans = typeof hit?.value === 'number' ? hit.value : null;
      return fans !== null && fans > 0 ? log01(fans, 2, 7) : null; // Deezer artist fans: 100 .. 10M
    };
  }

  /** The size fit of each leading song's main artist; null when no artist could be sized. */
  private async sizeFitFor(job: Job, reference: number, tracks: readonly Dict[]): Promise<((t: E.Track) => number | null) | null> {
    const c = { meter: job.meter ?? undefined, token: job.token };
    const artists = new Map<string, { id: string | null; name: string }>();
    for (const t of tracks) {
      const name = String((t['artists'] as string[] | undefined)?.[0] ?? '');
      if (!name || artists.has(fold(name))) continue;
      const dz = (t['artist_ids'] as Dict | undefined)?.['deezer'];
      artists.set(fold(name), { id: typeof dz === 'string' && dz ? dz : null, name });
      if (artists.size >= 80) break;
    }
    const list = [...artists.entries()];
    const sizes = await pmap(list, 4, ([, a]) => this.dz.artistFans(a.id, a.name, c).catch(() => null));
    const fans = new Map<string, number>();
    list.forEach(([k], i) => { const n = sizes[i]; if (typeof n === 'number') fans.set(k, n); });
    job.timings['sized_artists'] = fans.size;
    const cached = this.cachedSizeFit(reference);
    if (!fans.size) return cached;
    // A candidate outside this run's sample (the leading 120 rows, 80 distinct artists) is sized from the cache when
    // an earlier run asked about that artist: an unsampled row used to count as a PERFECT size fit and could
    // out-rank the rows the rule had just pushed down.
    return (t) => {
      const n = fans.get(fold(String(t.artists?.[0] ?? '')));
      return n === undefined ? (cached ? cached(t) : null) : sizeFit(n, reference);
    };
  }

  // ---- recommend -----------------------------------------------------------------------
  /**
   * Starts one discovery batch. Searching is one way in; finishing a song from a list that has
   * nearly run out is the other, and both add at most `queue_size` songs the list does not hold.
   */
  /** The disposable Docker worker has no access to the phone's starts or prior queue. */
  private workerAvoid = new Set<string>();
  excludeClearedTracks(keys:string[]):void { this.workerAvoid = new Set(keys); }

  private queueStarts(): Set<string> {
    const keys = startedOnRecord();
    for (const key of this.workerAvoid) keys.add(key);
    return keys;
  }

  private async dispatchDiscovery(job:Job,body:Dict,local:()=>Promise<unknown>) {
    const shell = typeof window !== 'undefined' ? window.AirwaveNative : undefined;
    const automatic = ['queue','listening','open','refill'].includes(body.trigger) || (!body.trigger && !!body.current_key);
    const avoid = new Set(this.refillAvoid.get(job.id));
    for (const key of this.queueStarts()) avoid.add(key);
    if (automatic) {
      for (const list of [body.played, body.exclude]) {
        if (Array.isArray(list)) for (const key of list) if (typeof key === 'string') avoid.add(key);
      }
      if (body.current_key) avoid.add(body.current_key);
      this.refillAvoid.set(job.id, avoid);
    }
    try {
      if(shell?.docker || (!shell?.desktopHub && shell?.hubAvailable?.())){
        const handled=await serverDiscovery(this.store,job,body,avoid,
          result=>this.putFor(job,'last_result',result),()=>this.refusedTest(true)).catch(()=>false);
        if(job.token.cancelled||this.currentJob!==job.id)return;
        if(handled){this.endDiscovery(job);return}
      }
      await local();
    } finally {
      this.refillAvoid.delete(job.id);
    }
  }

  private recommend(body: Dict = {}, handoff = true): LocalResponse {
    if (this.finding) return ok({ job: null, active_job: this.currentJob, reason: 'Discovery is already running.' });
    const held=this.store.peek('hub_queue_empty');
    const cleared=held && (held===this.store.peek<{library:string}>('hub_cursor_v1')?.library ||
      held===this.store.peek<{library:string}>('hub_queue_clear')?.library) &&
      !this.store.peek('last_result') && !this.store.seeds().length;
    if ((this.stopped || cleared) && ['open', 'listening', 'queue'].includes(String(body['trigger']))) {
      return ok({ job: null, skip: 'stopped', reason: 'Press Find new music to resume discovery.' });
    }
    let seeds = this.store.seeds() as Dict[];
    const settings = this.settings();
    // START-QUEUE-100-001: an app open fills the Discover queue to START_QUEUE_TARGET songs, in chained
    // background batches. Opening the app is the listener's own act, never timer work; each batch is held to
    // the listening top-up's small ceiling, so a metered allowance is respected batch by batch.
    if (body['trigger'] === 'open') {
      const reserve = body.reserve === true;
      if (reserve && (settings.discover_while_listening === false || this.store.peek(QUEUE_PLAYLIST_KEY) ||
          !this.store.peek<Dict>('last_result')?.items?.length || this.store.peek<Dict>('last_result')?.sample)) {
        return ok({ job: null, skip: 'inactive' });
      }
      const need = this.openFillNeed();
      if (reserve && START_QUEUE_TARGET - need > REFILL_AT) return ok({ job: null, skip: 'queue-full' });
      const now = unixNow();
      if (need <= 0) {
        if (body['refresh'] !== true) return ok({ job: null, skip: 'queue-full', reason: `The queue already holds ${START_QUEUE_TARGET} songs ready to pick from.` });
        const pause = this.automaticRefreshPause(settings, now);
        if (pause) return pause;
      }
      // LAST-PLAYS-SEED-001: last session's plays lead, run-only; the listener's own starting songs follow.
      const lead = lastSessionSeeds(this.scoringRows() as never);
      const mood = need <= 0 ? this.moodStartSeeds(settings) : null;
      const first = new Map<string, Dict>();
      for (const t of [...(mood?.seeds ?? []), ...lead, ...seeds]) {
        if (t.key && !first.has(t.key)) first.set(t.key, t);
      }
      const openSeeds = [...first.values()];
      const bootstrap = !openSeeds.length && !this.coldStarters().length;
      const allowance = this.budget.state();
      if (allowance.paused) return ok({ job: null, skip: 'data-paused', reason: 'Finding songs is paused to save mobile data.', ...(allowance.resumes_at ? { resumes_at: allowance.resumes_at } : {}) });
      const job = new Job(newId());
      if (need <= 0) {
        // Keep the full queue and add one small batch, without running a second fill.
        if (bootstrap) {
          const rows = this.store.get<Dict>('last_result')?.['items'] as { track: Dict }[] | undefined;
          const feedback = E.buildFeedback2(this.scoringRows() as never, now);
          const starter = rows?.find(({ track: t }) => t?.key && t.provider !== 'imported' &&
            !this.unavailableForPreload?.(t.key) && !feedback.hidden.has(t.key) && !feedback.excluded.has(t.key));
          if (!starter) return ok({ job: null, skip: 'no-seeds', reason: 'No eligible starting song or artist for a refresh.' });
          openSeeds.push(starter.track);
        }
        this.beginDiscovery(job, true);
        void this.store.put(ACTIVE_DISCOVERY_AT, now).catch(() => undefined);
        const size = Math.min(10, Number(settings['queue_size'] ?? DEFAULT_ENGINE.queueSize));
        void this.dispatchDiscovery(job,body,()=>this.runJob(job, openSeeds, { ...settings, queue_size: size }, 'listening', 'background', Boolean(mood)));
        return ok({ job: job.id });
      }
      this.beginDiscovery(job, true);
      if (this.clearedForRefill.size) this.refillAvoid.set(job.id, this.clearedForRefill);
      // No setup required: when there are no plays, stars or starting songs yet, draw the first queue from
      // the public catalog. As soon as the listener plays something, subsequent opens use their own history.
      void this.dispatchDiscovery(job,body,()=>bootstrap ? this.runBootstrapOpen(job, settings) : this.runOpenFill(job, openSeeds, settings));
      return ok({ job: job.id });
    }
    // QUEUE-CLEAR-REFILL-001 (owner, 2026-12-08): "when the user presses the clear queue button it should
    // automatically find and load 100 more songs for the user based on their current 3 slider settings, listening
    // algorithm, and listening mood". The opening fill's chained batches towards START_QUEUE_TARGET, with three
    // differences: the listening mood leads (MOOD-DEFAULT-001, so "Follow my listening mood" off means none), it
    // is interactive work because the listener pressed a button, and the queue has just been cleared. The sliders and the ranking choice ride in `settings` to every batch, and each top-up
    // batch also asks the listener's own artists (QUEUE-DATA-FLOW-001), so all of it is theirs.
    if (body['trigger'] === 'refill') {
      if (this.openFillNeed() <= 0) return ok({ job: null, reason: `The queue already holds ${START_QUEUE_TARGET} songs ready to pick from.` });
      const allowance = this.budget.state();
      if (allowance.paused) return ok({ job: null, reason: 'Finding songs is paused to save mobile data.', ...(allowance.resumes_at ? { resumes_at: allowance.resumes_at } : {}) });
      const mood = this.moodStartSeeds(settings);
      const seen = new Set<string>();
      const refillSeeds = [...(mood?.seeds ?? []), ...lastSessionSeeds(this.scoringRows() as never), ...seeds]
        .filter((t) => { const k = String(t['key']); if (seen.has(k)) return false; seen.add(k); return true; });
      const bootstrap = !refillSeeds.length && !this.coldStarters().length;
      const job = new Job(newId());
      this.beginDiscovery(job, true);
      this.clearedForRefill = this.lastCleared;
      this.refillAvoid.set(job.id, this.lastCleared);
      this.lastCleared = new Set();
      void this.dispatchDiscovery(job,body,()=>bootstrap ? this.runBootstrapOpen(job, settings) : this.runOpenFill(job, refillSeeds, settings, 'interactive', Boolean(mood)));
      return ok({ job: job.id, ...(mood ? { mood: mood.leading } : {}) });
    }
    // AA-TOPUP-60-002: 'queue' is the share-of-the-queue top-up; it runs as a listening top-up.
    const queueShare = body['trigger'] === 'queue';
    const listening = body['trigger'] === 'listening' || queueShare;
    let playlist = false;
    let moodLead: string[] | undefined;
    let moodStarts = false;
    let lane: Lane = 'interactive';
    if (listening) {
      const guard = queueShare ? this.queueShareGuard(body, settings) : this.listeningGuard(body, settings);
      if (guard.skip) return ok({ job: null, reason: guard.reason, ...(guard.resumes_at ? { resumes_at: guard.resumes_at } : {}) });
      seeds = guard.seeds;
      moodLead = guard.mood;
      lane = guard.lane;
      playlist = 'playlist' in guard && guard.playlist === true;
    } else {
      // MOOD-DEFAULT-001: an ordinary Discover run leads with songs that fit the current mood; the listener's own
      // starting songs follow. No clear mood (or an explicit mood_queue opt-out) leaves the run as it was.
      const mood = this.moodStartSeeds(settings);
      if (mood) {
        const keys = new Set(mood.seeds.map((t) => String(t['key'])));
        seeds = [...mood.seeds, ...seeds.filter((s) => !keys.has(String(s['key'])))];
        moodLead = mood.leading;
        moodStarts = true;
      }
    }
    // ARTIST-FAV-001: starred artists are starting points of their own, so they alone are enough to discover from.
    // NEXT-FAV-COLD-001 (owner, 2026-11-23): "the find my new favorite button should work without a starting song
    // and with no songs in queue. It should use the users listening algorithm, taste map, and favorite artist".
    // With no starting song the run begins from the stars, the listening and the taste map instead.
    // POPULAR-FALLBACK-001 (owner, 2026-12-24): a listener with none of those gets random popular music from the
    // public catalog rather than an error. Opening the app and pressing Find never show 'Nothing to go on yet'.
    const starters = this.coldStarters();
    const noData = !seeds.length && !starters.length;
    if (noData && (!listening || !this.favArtists().length)) {
      const job = new Job(newId());
      this.beginDiscovery(job, !listening && handoff);
      for (const [k, j] of this.jobs) if (j.done && unixNow() - j.started > 900) this.jobs.delete(k);
      const want = Math.min(QUEUE_SIZE_MAX, Math.max(PRESS_MIN_SONGS, Number(settings['queue_size'] ?? DEFAULT_ENGINE.queueSize)));
      const kind: 'press' | 'listening' = listening ? 'listening' : 'press';
      void this.dispatchDiscovery(job, body, () => this.runPopularFallback(job, settings, want, kind));
      return ok({ job: job.id });
    }
    if (!seeds.length && listening && !this.favArtists().length) return fail(400, 'Add at least one starting song first.');
    const job = new Job(newId());
    this.beginDiscovery(job, !listening && handoff);
    for (const [k, j] of this.jobs) if (j.done && unixNow() - j.started > 900) this.jobs.delete(k);
    if (listening) {
      void this.dispatchDiscovery(job,body,()=>playlist
        ? this.runJob(job, seeds, settings, 'listening', lane, moodStarts)
        : this.runListeningFill(job, seeds, settings, lane));
    } else {
      // PRESS-MIN-50-001: a press owes at least PRESS_MIN_SONGS, or the slider's larger size.
      const want = Math.min(QUEUE_SIZE_MAX, Math.max(PRESS_MIN_SONGS, Number(settings['queue_size'] ?? DEFAULT_ENGINE.queueSize)));
      void this.dispatchDiscovery(job,body,()=>this.runPress(job, seeds, settings, lane, moodStarts, want));
    }
    return ok(moodLead ? { job: job.id, mood: moodLead } : { job: job.id });
  }

  /**
   * NEXT-FAV-CUSTOM-001 (owner, 2026-11-19): Find my next favorite with the listener's own criteria (custom-discovery.ts).
   * Found songs go to the end of Now playing, like Find similar's; nothing already there is repeated.
   */
  private discoverCustom(body: Dict): LocalResponse {
    const crit = normaliseCriteria(body['criteria'] as Dict | undefined);
    const exclude = new Set((Array.isArray(body['exclude']) ? body['exclude'] : []).filter((k): k is string => typeof k === 'string').slice(0, 5000));
    if (this.finding) return fail(409, 'Press Stop before starting another search.');
    const job = new Job(newId());
    this.beginDiscovery(job);
    void this.runCustom(job, crit, exclude, this.settings());
    return ok({ job: job.id, criteria: crit });
  }

  private async runCustom(job: Job, crit: CustomCriteria, exclude: Set<string>, settings: Dict): Promise<void> {
    const p = this.pipeline;
    const meter = this.jobMeter(settings, 'interactive'); job.meter = meter;
    const c: Ctx = { token: job.token, meter };
    const lastAtStart = this.store.get<Dict>('last_result');
    try {
      job.phase = 'gathering'; job.progress = 'Starting';
      job.found = { added: 0, target: crit.count, pass: 1, passes: 1, eta_s: null };
      const taste = this.taste();
      const known = new Set<string>();
      for (const s of this.store.seeds() as Dict[]) for (const a of (s['artists'] as string[] | undefined) ?? []) known.add(fold(a));
      for (const r of this.historyRows()) {
        if (!['like', 'save', 'complete', 'replay', 'qualified'].includes(r.kind) || !r.track) continue;
        for (const a of ((r.track as Dict)['artists'] as string[] | undefined) ?? []) known.add(fold(a));
      }
      const previous = ((lastAtStart?.['items'] as Dict[] | undefined) ?? []);
      const excludeSongs = new Set<string>();
      for (const it of previous) {
        const t = it['track'] as Dict | undefined;
        if (typeof t?.['key'] === 'string') exclude.add(t['key']);
        if (t?.['title']) excludeSongs.add(songIdOf(t as { title: string; artists?: string[]; artist?: string }));
      }
      // X-REMOVED-001: the page only sends what it has on screen, which after a Clear or a restart no longer holds
      // the songs the listener X'd. Every song X'd or removed is refused here from the feedback itself.
      const fbNow = E.buildFeedback2(this.scoringRows() as never, unixNow());
      for (const k of [...fbNow.excluded, ...fbNow.hidden]) exclude.add(k);
      const providers = [
        ['deezer', this.dz], ['ytmusic', this.ytm], ['soundcloud', this.sc], ['bandcamp', this.bandcamp],
        ['audius', this.audius], ['hearthis', this.hearthis], ['internet-archive', this.archive],
      ] as const;
      const usable = (list: NativeTrack[]) => list.filter((t) => Boolean(t?.['key']) && t['kind'] !== 'video') as unknown as CandidateTrack[];
      // Only the artist with exactly this name: a search for a name Deezer lacks answers someone else entirely.
      const dzTopByName = async (name: string): Promise<CandidateTrack[]> => {
        const who = await this.dz.artistByName(name, c);
        return who ? usable(await this.dz.artistTop(who.id, 10, c)) : [];
      };
      // UNOFFICIAL-YT-001: the checkbox governs custom discovery too. Bound and memoise by artist,
      // independently of catalogue pages: fan uploads can exist when the catalogues know nothing.
      const unofficial = new Map<string, Promise<CandidateTrack[]>>();
      const ports: CustomPorts = {
        ...(settings['include_unofficial'] === true ? { unofficial: (name: string) => {
          const key = fold(name);
          const prior = unofficial.get(key);
          if (prior) return prior;
          if (!key || unofficial.size >= UNOFFICIAL_ARTIST_BUDGET) return Promise.resolve([]);
          const seed = { title: '', artists: [name] };
          const rows = pmap(unofficialArtistQueries([seed], p.catalogVariantsOnly), 2, (ask) =>
            p.call(job, `custom-unofficial:${ask.query}`, async () => {
              const found = await p.searchVariants(job, ask.query, c);
              const accept = p.catalogVariantsOnly ? catalogVariant : isUnofficialCandidate;
              return found.filter((t) => accept(t, [seed]))
                .map((t) => ({ ...t, kind: 'song', unofficial: true }));
            }, [] as NativeTrack[])).then((lists) =>
              [...new Map(lists.flat().map((t) => [t['platform_id'], t])).values()] as unknown as CandidateTrack[]);
          unofficial.set(key, rows);
          return rows;
        } } : {}),
        progress: (s, matches) => { job.progress = s; job.found!.added = matches; },
        check: () => job.token.check(),
        openArtist: async (a) => {
          const v = await p.call<Awaited<ReturnType<Artists['open']>> | null>(job, `custom-artist-page:${a.name ?? a.id ?? ''}`,
            () => this.artists.open({ id: a.id, name: a.name }, c), null);
          if (!v) throw new ProviderError('No artist page answered.');
          const { artistCandidates, mergeArtistCandidates } = await import('./artist-candidates');
          const extra = await p.call(job, `custom-sc:${v.name.slice(0, 24)}`, () => artistCandidates(this.sc, v.name, v.songs, c, this.store), [] as NativeTrack[]);
          return { name: v.name, songs: mergeArtistCandidates(v.songs, extra) as unknown as CandidateTrack[], features: v.features as unknown as CandidateTrack[], similar: v.similar ?? [] };
        },
        everySong: async (t) => {
          const v = await this.artists.open({ ...(t.id ? { id: t.id } : {}), name: t.name }, c);
          return usable((await this.artists.everySong(v, c, { features: false })).songs as unknown as NativeTrack[]);
        },
        artistTop: async (name, id) => {
          const dz = id && /^dz:\d{1,15}$/.test(id) ? id.slice(3) : null;
          const own = await p.call(job, `custom-top:${name.slice(0, 24)}`, () => (dz ? this.dz.artistTop(dz, 10, c).then(usable) : dzTopByName(name)), [] as CandidateTrack[]);
          // Catalogue hits do not suppress the artist's verified SoundCloud-only uploads.
          const { artistCandidates, mergeArtistCandidates } = await import('./artist-candidates');
          let catalogue = own;
          if (!catalogue.length) {
            const yt = await p.call(job, `custom-yt:${name.slice(0, 24)}`, () => this.ytm.search(name, 10, c), [] as NativeTrack[]);
            catalogue = usable(yt).filter((t) => fold(t.artists?.[0] ?? t.artist ?? '') === fold(name));
          }
          const extra = await p.call(job, `custom-sc:${name.slice(0, 24)}`, () => artistCandidates(this.sc, name, catalogue as unknown as NativeTrack[], c, this.store), [] as NativeTrack[]);
          return mergeArtistCandidates(catalogue, extra as unknown as CandidateTrack[]);
        },
        search: async (term, kind) => {
          // A genre's own words only on the catalogue services: on upload sites they match titles, not genres.
          const asked = kind === 'words' ? providers.filter(([name]) => name === 'deezer' || name === 'ytmusic') : providers;
          const lists = await pmap(asked, 3, async ([name, provider]) =>
            p.call(job, `custom-${name}`, () => provider.search(name === 'deezer' && kind === 'artist' ? `artist:"${term.replace(/"/g, ' ')}"` : term, 8, c), [] as NativeTrack[]));
          const out: NativeTrack[] = [];
          for (let i = 0; i < 8; i++) for (const l of lists) if (l[i]) out.push(l[i] as NativeTrack);
          return usable(out);
        },
        related: async (name) => p.call(job, `custom-rel:${name.slice(0, 24)}`, async () => {
          const who = await this.dz.artistByName(name, c);
          return who ? (await this.dz.relatedArtists(who.id, 6, c)).map((a) => ({ name: a.name, id: `dz:${a.id}` })) : [];
        }, [] as { name: string; id?: string }[]),
        enrichGenres: async (tracks) => { await p.enrich(job, tracks as unknown as Dict[], 60); },
      };
      const tasteGenres = taste.events ? this.colourList(taste).slice(0, 4).map((g) => genreIdentity(g.label || g.name)?.key).filter((k): k is string => Boolean(k)) : [];
      const turn = Number(this.store.get<number>('custom_turn') ?? 0) || 0;
      // CUSTOM-SIZE-001: the listener's own scene sizes a custom run too — the stars' and their listening's typical
      // Deezer following, read from the cache so a custom run costs no extra provider calls. Unknown sizes change
      // nothing, and the size only ever weighs a song down.
      const customRef = referenceSize([
        ...this.favArtists().map((a) => a.fans),
        ...[...known].slice(0, 12).map((n) => {
          const hit = this.store.cacheGet(`dz:artfans:n:${n}`, true);
          return typeof hit?.value === 'number' ? hit.value : null;
        }),
      ]);
      const customSize = this.cachedSizeFit(customRef);
      job.timings['size_ref'] = customRef ?? 0;
      const res = await runCustomDiscovery(crit, ports, {
        allowCandidate: this.recommendationFilter(),
        exclude, excludeSongs, known, taste, year: new Date().getFullYear(), tasteGenres, turn, includeUnofficial: settings['include_unofficial'] === true,
        ...(customSize ? { sizeFit: (t: CandidateTrack) => customSize(t as unknown as E.Track) } : {}),
      });
      await this.store.put('custom_turn', turn + 1);
      job.token.check();
      const current = this.store.get<Dict>('last_result') ?? lastAtStart ?? { phase: 'final', items: [], count: 0, asked: 0, sources: {}, audio: {}, timings: {}, transfer: {} };
      const before = (current['items'] as Dict[] | undefined) ?? [];
      const have = new Set(before.map((it) => (it['track'] as Dict | undefined)?.['key']));
      const refusedNow = this.refusedTest(true);
      const fresh = res.picked.filter((pk) => !have.has(pk.track.key) && !refusedNow(pk.track as unknown as Dict));
      const items = fresh.map((pk, i) => {
        const track = pk.track as unknown as Dict;
        // CUSTOM-EVIDENCE-001: these rows used to claim full coverage and "moderate" evidence whatever was known
        // about the song. Coverage is what the custom score could actually read: its genres, its date, and whether
        // there was a taste to compare it to. Same words and thresholds as a discovery run's rows.
        const known = [statedTags(track).length > 0, Boolean(releaseYear(track as never)), taste !== null];
        const coverage = round(known.filter(Boolean).length / known.length, 3);
        return {
          rank: before.length + i + 1, track: cleanTrack(track), score: round(pk.score, 3), coverage,
          tier: 'related', evidence: coverage >= 0.6 ? 'strong' : coverage >= 0.35 ? 'moderate' : 'thin',
          reasons: [{ factor: 'custom', weight: round(pk.score, 3), text: pk.reason }],
          uncertainty: [], new_release: false, factors: { custom: round(pk.score, 3) }, weights: { custom: 1 },
          sources: [track['unofficial'] === true ? SOURCE_LABELS['custom-unofficial']! : trackSourceLabel(track)], playback: playbackFor(track), characteristics: characteristicsOf(track, taste), found: 'custom', custom: true,
        };
      });
      const next = this.withKnownGenres({ ...current, phase: 'final', items: [...before, ...items], count: before.length + items.length, saved_at: unixNow() });
      job.token.check();
      if (items.length && !(await this.putFor(job, 'last_result', next))) job.token.check();
      job.found.added = items.length;
      job.result = {
        added: items.length, asked: crit.count, candidates: res.candidates, missed: res.missed,
        reason: customOutcome(items.length, crit.count, job.sources as Record<string, { state: string }>, res.missed, { genres: crit.genres.length, artists: crit.artists.map((a) => a.name), queued: res.queued }),
        queue: items.length ? this.completed(next) : null, sources: job.sources,
      };
    } catch (e) { job.error = e instanceof Cancelled ? 'cancelled' : (e as Error).message || 'Custom discovery failed.'; }
    finally { this.endDiscovery(job); }
  }

  /** SIMILAR-SOUND-001: one song in a list, one calibrated audio threshold, every full-song source.
   * Unlike a general recommendation, a metadata-only candidate can NEVER pass the match threshold.
   * Only vetted providers supply tracks; their *own* full-song playback link is preserved.
   */
  private similar(body: Dict): LocalResponse {
    const seed = body['track'] as Dict | undefined;
    if (!seed || typeof seed['key'] !== 'string' || !seed['key'] || !seed['title'] || !(seed['artists'] as unknown[])?.length) return fail(400, 'Choose a song from a list first.');
    const settings = this.settings();
    if (!isSimilarityPercent(settings['similar_percent'])) return fail(400, 'Set a whole-number sound match from 40 to 95% in Settings.');
    if (this.finding) return fail(409, 'Press Stop before starting another search.');
    // MOOD-QUEUE-001: asking for songs that sound like this one is the strongest mood signal there is.
    this.noteMood(seed, 'similar');
    const job = new Job(newId());
    this.beginDiscovery(job);
    void this.runSimilar(job, seed, settings);
    return ok({ job: job.id });
  }

  /**
   * Put the found songs at the end of the queue. SIMILAR-MIN-001 (owner, 2026-11-19): "find similar song
   * should at bare minimum find 3 similar songs". Songs at the chosen sound match come first; when fewer
   * than three reach it, the closest measured songs below it make up three, each saying its real
   * percentage; when even that is short (no audio to compare), related songs from the same search fill
   * in, each saying its sound was not compared. Nothing already in the list is repeated.
   */
  private async addSimilar(job: Job, sv: Dict, threshold: number, hits: SoundHit<SoundTrack>[], candidates: Dict[], lastAtStart: Dict | null | undefined, unmeasuredNote: string): Promise<void> {
    const current = this.store.get<Dict>('last_result') ?? lastAtStart ?? { phase: 'final', items: [], count: 0, asked: 0, sources: {}, audio: {}, timings: {}, transfer: {} };
    const previous = (current['items'] as Dict[] | undefined) ?? [];
    const existing = previous.map((it) => it['track'] as SoundTrack);
    // SIMILAR-REMOVED-001: this route read no listening history at all, so a song the listener had REMOVED or
    // disliked came straight back, and songs they had already heard were offered as new ones. A removal lasts
    // until they like the song again (REMOVE-FOREVER-001), so those are dropped outright; an already-heard song is
    // held back and only used if nothing else can reach the floor of three (SIMILAR-MIN-001 still wins).
    const fb = E.buildFeedback2(this.scoringRows() as never, unixNow());
    const refused = new Set([...fb.excluded, ...fb.hidden]);
    const heard = this.heardKeys();
    const allowed = hits.filter((h) => !refused.has(h.track.key));
    const unheard = allowed.filter((h) => !heard.has(h.track.key));
    const matches: (SoundHit<SoundTrack> & { unmeasured?: boolean })[] = selectSimilar(sv as SoundTrack, existing, unheard, threshold);
    if (matches.length < SIMILAR_FLOOR) {
      const taken = [sv as SoundTrack, ...existing, ...matches.map((m) => m.track)];
      const fillRelated = (previouslyHeard: boolean) => {
        for (const t of candidates as SoundTrack[]) {
          if (matches.length >= SIMILAR_FLOOR) break;
          if (refused.has(t.key) || heard.has(t.key) !== previouslyHeard) continue;
          if (taken.some(x => x.key === t.key || matchRecordings(x, t).verdict === 'same')) continue;
          matches.push({ track: t, match: NaN, unmeasured: true });
          taken.push(t);
        }
      };
      fillRelated(false);
      // Only revisit heard songs to reach the floor. Keep the actual measurement
      // and its threshold flag instead of calling an analysed song unmeasured.
      matches.push(...selectSimilar(sv as SoundTrack, taken, allowed.filter(h => heard.has(h.track.key)),
        threshold, SIMILAR_FLOOR - matches.length));
      if (matches.length < SIMILAR_FLOOR) {
        taken.push(...matches.map(m => m.track));
        fillRelated(true);
      }
    }
    const seedTitle = String(sv['title']);
    const freshItems = matches.map(({ track, match, below, unmeasured }, i) => ({
      rank: previous.length + i + 1, track: cleanTrack(track as Dict), score: unmeasured ? 0 : match / 100, coverage: unmeasured ? 0 : 1,
      tier: 'related', evidence: unmeasured ? 'weak' : below ? 'moderate' : 'strong', best_seed: { key: sv['key'], title: sv['title'], artist: (sv['artists'] as string[])[0] },
      reasons: [{ factor: unmeasured ? 'related' : 'audio', weight: unmeasured ? 0 : match / 100, text: unmeasured
        ? `Related to “${seedTitle}” by ${String(track['provider'])}; its sound could not be compared.`
        : below ? `${match}% calibrated sound match to “${seedTitle}” (DCLAP audio vectors): one of the closest found, below your ${threshold}%.`
        : `${match}% calibrated sound match to “${seedTitle}” (DCLAP audio vectors).` }],
      uncertainty: [], new_release: false, factors: unmeasured ? {} : { audio: match / 100 }, weights: unmeasured ? {} : { audio: 1 },
      sources: [trackSourceLabel(track as Dict)], playback: playbackFor(track as Dict), characteristics: characteristicsOf(track as Dict, null),
      found: 'similar', sound_match: unmeasured ? null : match, ...(below ? { sound_below: true } : {}), ...(unmeasured ? { sound_unmeasured: true } : {}),
    }));
    const next = this.withKnownGenres({ ...current, phase: 'final', items: [...previous, ...freshItems], count: previous.length + freshItems.length, saved_at: unixNow() });
    // A list replacement or cancellation in mid-search cannot be undone by this late completion.
    job.token.check();
    if (!(await this.putFor(job, 'last_result', next))) job.token.check();
    const reached = matches.filter((m) => !m.below && !m.unmeasured).length;
    const below = matches.filter((m) => m.below).length;
    const unmeasured = matches.filter((m) => m.unmeasured).length;
    job.result = { added: freshItems.length, reached, below, unmeasured, minimum: threshold,
      matches: freshItems.map((it) => ({ key: (it.track as Dict)['key'], match: it.sound_match, provider: (it.track as Dict)['provider'], ...(it.sound_below ? { below: true } : {}), ...(it.sound_unmeasured ? { unmeasured: true } : {}) })),
      reason: freshItems.length ? (unmeasured ? unmeasuredNote : '') : 'Every song found is already in your list. The list is unchanged.',
      queue: this.completed(next), sources: job.sources, audio: job.audio };
  }

  private async runSimilar(job: Job, seed: Dict, settings: Dict): Promise<void> {
    const p = this.pipeline;
    const start = performance.now();
    const threshold = Number(settings['similar_percent']);
    const lastAtStart = this.store.get<Dict>('last_result');
    const meter = this.jobMeter(settings, 'interactive'); job.meter = meter;
    const c: Ctx = { token: job.token, meter };
    try {
      if (settings['audio'] === false) {
        job.result = { added: 0, minimum: threshold, matches: [], reason: 'Audio matching is off in Settings. Turn it on and try again.', sources: {}, audio: {} };
        return;
      }
      job.phase = 'gathering'; job.progress = `Finding candidates from every service for “${seed['title']}”`;
      const seedProf = await p.profileSeed(job, seed);
      job.token.check();
      const sv = p.seedView(seed, seedProf);
      // The normal recommendation graph retrieves Deezer, YouTube Music and SoundCloud relatives.
      // The other four full-song providers have search, not related-song APIs. Query every provider
      // with the seed's real genre if known, else its artist. They only supply candidates: the audio
      // vector still decides what passes, not the search term or the service's own "related" label.
      const cfg = { ...engineFromSettings(settings), perSourceCap: 20, mergedCap: 180, queueSize: SIMILAR_LIMIT };
      const allowCandidate = this.recommendationFilter([sv]);
      const { cands: related } = await p.gather(job, [sv], { [String(sv['key'])]: seedProf }, cfg, false, undefined, undefined, undefined, { allowCandidate, includeUnofficial: settings['include_unofficial'] === true });
      job.token.check();
      const tag = ((sv['tags'] as Tag[] | undefined) ?? []).find((t) => t && !t.inferred)?.name;
      const query = String(tag ?? (sv['artists'] as string[])[0] ?? sv['artist'] ?? '').trim();
      const src = [
        ['deezer', this.dz], ['ytmusic', this.ytm], ['soundcloud', this.sc], ['bandcamp', this.bandcamp],
        ['audius', this.audius], ['hearthis', this.hearthis], ['internet-archive', this.archive],
      ] as const;
      const searched = query ? await pmap(src, 3, async ([name, provider]) =>
        p.call(job, `similar-${name}`, () => provider.search(query, 12, c), [] as NativeTrack[]),
      ) : [];
      job.token.check();
      // Each provider contributes in turn. Scan the whole related pool even
      // when the short genre searches stop at twelve. Keep network work bounded.
      const refused = this.refusedTest();
      const heard = this.heardKeys();
      const evidence = new Map<Dict, number>();
      const score = (t: Dict) => evidence.get(t) ?? 0;
      const bySource = [...searched, related].map(group => group
        .filter(t => t?.['key'] && t['kind'] !== 'video' && !t['unavailable'] && !refused(t) && allowCandidate(t))
        .map(t => {
          evidence.set(t, relatedEvidence(sv as SoundTrack, t as SoundTrack));
          return t;
        }).sort((a, b) => score(b) - score(a)));
      const balanced: Dict[] = [];
      const depth = Math.max(...bySource.map(group => group.length));
      for (let i = 0; i < depth; i++) for (const group of bySource) if (group[i]) balanced.push(group[i]!);
      const existing = ((lastAtStart?.['items'] ?? []) as Dict[]).map(x => x['track'] as Dict).filter(Boolean);
      const cached = new Map<Dict, Float32Array>();
      for (const t of balanced) {
        const v = this.moodVector(t);
        if (v) cached.set(t, v);
      }
      // Prefer a provider copy with actual audio, and keep unheard songs ahead
      // of repeats. Do this before spending one of the sixty enrichment slots.
      const priority = (t: Dict) => Number(heard.has(String(t['key']))) * 2 - Number(cached.has(t));
      const candidates = newDiscoveryTracks(balanced.sort((a, b) => priority(a) - priority(b)), [sv, ...existing]);
      const fallback = [...candidates].sort((a, b) => score(b) - score(a));
      job.timings['candidates'] = candidates.length;
      const getVector = async (t: Dict): Promise<Float64Array | null> => {
        const own = cached.get(t) ?? this.moodVector(t);
        if (own) return Float64Array.from(own);
        const did = String(t['dz_preview_id'] || t['dz_id'] || (t['provider'] === 'deezer' ? t['platform_id'] : '') || '');
        if (did && settings['audio'] !== false && this.encoder) return p.vectorFor(job, did, String(t['preview'] || ''));
        return null;
      };
      job.phase = 'listening'; job.progress = `Comparing real sound vectors at ${threshold}% or higher`;
      let seedVec = await getVector(sv);
      if (!seedVec && settings['audio'] !== false && this.encoder) {
        const dz = seedProf['dz'] as Dict | null;
        const did = String(sv['dz_preview_id'] || (sv['provider'] === 'deezer' ? sv['platform_id'] : '') || '');
        if (did) seedVec = await p.vectorFor(job, did, String(sv['preview'] || dz?.['preview'] || ''));
      }
      // SIMILAR-FULL-001 (owner, 2026-12-06): "find similar song should use the full song recording if it cant find
      // the song on deezer previews". No vector yet and no Deezer preview to make one from: listen to the song itself.
      if (!seedVec && settings['audio'] !== false && this.encoder) seedVec = await this.seedFromFullSong(job, sv);
      if (!seedVec) {
        // SIMILAR-MIN-001: no sound to compare with, but three related songs are still added, said as such.
        const tried = typeof job.audio['seed_full'] === 'string' ? ` (full recording: ${job.audio['seed_full']})` : '';
        const why = settings['audio'] === false ? 'Sound matching is off in Settings' : `No Deezer preview or full recording of this song could be analysed${tried}`;
        await this.addSimilar(job, sv, threshold, [], fallback, lastAtStart, `${why}, so these are related songs whose sound was not compared.`);
        return;
      }
      // Read an existing vector or a known Deezer match; resolve missing platform matches only for
      // the bounded candidate pool. No guessed vector is ever used as a sound match.
      const known = candidates.filter(t => cached.has(t));
      const unknown = candidates.filter(t => !cached.has(t)).slice(0, 60);
      if (unknown.length) await p.enrich(job, unknown, unknown.length);
      job.token.check();
      let compared = 0;
      const hits = await pmap([...known, ...unknown], 3, async (t, i) => {
        job.token.check(); job.progress = `Comparing song ${i + 1} of ${known.length + unknown.length}`;
        let v: Float64Array | null;
        try { v = await getVector(t); }
        catch (e) { if (!(e instanceof BudgetExceeded)) throw e; job.audio['stopped'] = 'Transfer allowance reached; compared only available sounds.'; v = null; }
        const match = measureSound(seedVec, v);
        if (match === null) return null;
        compared += 1;
        return { track: t as SoundTrack, ...match };
      });
      job.token.check();
      // Discovery keeps a small bench of unshown recordings. Reuse only real
      // matches from its cached audio, never spend transfer or fill from guesses.
      const bench = this.store.get<Dict>('last_pool')?.['bench'];
      const tested = new Set([sv, ...existing, ...known, ...unknown].map(t => t['key']));
      if (Array.isArray(bench)) for (const t of (bench as Dict[]).slice(0, 100)) {
        job.token.check();
        if (!t?.['key'] || tested.has(t['key']) || t['kind'] === 'video' || t['unavailable'] || refused(t)) continue;
        const match = measureSound(seedVec, this.moodVector(t));
        if (!match) continue;
        tested.add(t['key']);
        compared++;
        if (match.match >= threshold) hits.push({ track: t as SoundTrack, ...match });
      }
      job.audio['compared'] = compared;
      await this.addSimilar(job, sv, threshold, hits.filter((h): h is NonNullable<typeof h> => h !== null), fallback, lastAtStart, compared ? '' : 'No candidates had analysable audio, so these are related songs whose sound was not compared.');
      job.timings['total_ms'] = Math.round(performance.now() - start);
    } catch (e) { job.error = e instanceof Cancelled ? 'cancelled' : `${(e as Error).name}: ${(e as Error).message}`; }
    finally { this.endDiscovery(job); }
  }

  /**
   * Decides whether a finished song should spend anything on providers. Only a completed song that
   * came from the list counts, and only while the unplayed remainder is nearly gone; a skip, a
   * replay, a pause or a preview from search never starts a search. One listen starts one batch.
   */
  private listeningGuard(body: Dict, settings: Dict): { skip: true; reason: string; resumes_at?: number } | { skip: false; seeds: Dict[]; mood?: string[]; lane: Lane; playlist?: boolean } {
    const seeds = this.store.seeds() as Dict[];
    const eventId = String(body['event_id'] ?? '');
    const event = this.store.feedback().find((f) => (f as unknown as Dict)['event_id'] === eventId) as unknown as Dict | undefined;
    if (!event) return { skip: true, reason: 'That listen is not on record yet.' };
    // A saved list is not a discovery queue: it is topped up only once the listener has heard
    // everything already in it, rather than at the queue's low-water mark.
    const listId = String(body['list_id'] ?? event['list_id'] ?? '');
    if (listId) {
      const list = this.storedPlaylists().find((l) => l.id === listId);
      if (!list) return { skip: true, reason: 'That list is gone.' };
      const played = this.playedKeys();
      played.add(String(event['key']));
      if (!playlistFullyPlayed(list, played)) {
        const left = unplayedCount(list, played);
        return { skip: true, reason: `${left} ${left === 1 ? 'song' : 'songs'} in “${list.name}” still to play.` };
      }
    }
    const items = (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[];
    // QUEUE-HEARD-001 (owner, 2026-11-20): every song already heard counts, not only those the page played since it
    // last opened (`exclude`). Songs finished or skipped in earlier sessions, or by the phone's engine while the
    // page was closed, are on record; without them a queue heard over several days never looked low.
    const played = new Set<string>([...(Array.isArray(body['exclude']) ? body['exclude'] : []).map(String), ...this.heardKeys()]);
    played.add(String(event['key']));
    // Played FROM the list, not merely present in it: a preview started from the search box carries
    // origin 'search' and must not spend anything on providers.
    const origin = String(event['origin'] ?? 'queue');
    const known = items.some((x) => x.track['key'] === event['key']) || seeds.some((s) => s['key'] === event['key']);
    const inList = known && origin === 'queue';
    const remaining = items.filter((x) => !played.has(String(x.track['key']))).length;
    // MOOD-DISCOVER-001: a queue with songs left can still lack any that fit the listening mood; then the
    // mood's own songs seed a search (at most once every ten minutes, never for a saved list).
    const enabled = settings['discover_while_listening'] !== false;
    // The fixed five stays the hard floor that asks regardless of what was asked before; the runway (QUEUE-RUNWAY-001)
    // rides with the 60% share rule below, which asks once per new first play (topUpShare).
    const lowWater = needsListeningDiscovery(enabled, String(event['kind'] ?? ''), inList, remaining);
    // AA-TOPUP-60-001 (owner, 2026-11-25): 60% of the queue's songs played for the first time tops it up too.
    // AA-TOPUP-60-002 (owner, 2026-12-04): any song that has been in the player counts, a 0-second skip included.
    // A replay is not a song new to the player; the queue path (queueShareGuard) asks on every change of song instead.
    const listened = ['complete', 'skip', 'partial'].includes(String(event['kind'] ?? ''));
    const share = !listId && listened && inList && enabled ? this.topUpShare(items, played) : null;
    const low = lowWater || share !== null;
    const want = !lowWater && !listId && enabled && inList && event['kind'] === 'complete' ? this.moodWantsMore(items, played, settings) : null;
    if (!low && !want) return { skip: true, reason: 'The list does not need more songs yet.' };
    const active = this.currentJob ? this.jobs.get(this.currentJob) : null;
    if (active && !active.done) return { skip: true, reason: 'Discovery is already running.' };
    // ALLOWANCE-ARCH-001: a top-up nobody asked for by hand waits for the reserve on mobile data, and says when it resumes.
    // QUEUE-NEVER-DRY-001 (owner, 2026-11-22): "the discovery / now playing queue needs to keep finding new music, the
    // user should never be able to fully listen to all the songs in now playing queue twice without anything new being
    // found". A queue that is nearly all heard is what plays next, so its top-up is playback, which the allowance never
    // limits; only the mood's optional top-up waits for the reserve.
    const allowance = this.budget.state();
    if (!low && allowance.paused) return { skip: true, reason: 'Finding new songs is paused to save mobile data.', ...(allowance.resumes_at ? { resumes_at: allowance.resumes_at } : {}) };
    const handled = (this.store.get<string[]>('discovery_events') ?? []) as string[];
    if (handled.includes(eventId)) return { skip: true, reason: 'Already discovered for this listen.' };
    void this.store.put('discovery_events', [...handled.slice(-99), eventId]);
    if (share !== null) this.markToppedUp(share, items.length);
    // Follow what was actually heard as well as the original starting songs, without editing them:
    // the listener owns that list.
    const heard = (event['track'] ?? null) as Dict | null;
    if (want) {
      void this.store.put(MOOD_DISCOVERY_AT, unixNow());
      const first = [...want.seeds, ...(heard ? [heard] : [])];
      const firstKeys = new Set(first.map((t) => String(t['key'])));
      return { skip: false, seeds: [...first.filter((t, i) => first.findIndex((u) => u['key'] === t['key']) === i), ...seeds.filter((s) => !firstKeys.has(String(s['key'])))], mood: want.leading, lane: 'background' };
    }
    return { skip: false, seeds: heard ? [heard, ...seeds.filter((s) => s['key'] !== event['key'])] : seeds, lane: 'playback', playlist: !!listId };
  }

  /**
   * AA-TOPUP-60-001 / AA-TOPUP-60-002: the number of distinct queue songs that have been in the player ([played]: every
   * listen on record — complete, partial or skip — plus the songs the caller saw played, a 0-second skip included) when
   * that reaches 60% of the queue or the distinct unheard reserve is running low.
   * A top-up that adds nothing waits for the next song new to the player, so it cannot repeat on replays.
   */
  private topUpShare(items: { track: Dict }[], played: ReadonlySet<string>, dry = false): number | null {
    const queue = new Set(items.map((x) => String(x?.track?.['key'] ?? '')).filter(Boolean));
    if (!queue.size) return null;
    let heard = 0;
    for (const k of queue) if (played.has(k)) heard++;
    if (heard <= this.toppedUpAt(items.length)) {
      return dry && !this.unheardQueueCount(played) ? heard : null;
    }
    if (heard >= queue.size * TOPUP_SHARE || queue.size - heard <= LISTENING_LOW_WATER) return heard;
    // Proactive headroom waits for the data reserve. A dry player retains
    // its existing bounded playback allowance.
    if (!dry && this.budget.state().paused) return null;
    return this.unheardQueueCount(played) <= REFILL_AT ? heard : null;
  }

  /** AA-TOPUP-60-002: the in-player count at the last top-up of this queue; 0 for a queue started since. */
  private toppedUpAt(size: number): number {
    const at = Number(this.store.get(TOPUP_HEARD_AT) ?? 0);
    const was = Number(this.store.get(TOPUP_QUEUE_AT) ?? 0);
    return was > size ? 0 : Number.isFinite(at) ? at : 0;
  }

  private markToppedUp(count: number, size: number): void {
    void this.store.put(TOPUP_HEARD_AT, count);
    void this.store.put(TOPUP_QUEUE_AT, size);
  }

  /**
   * AA-TOPUP-60-002 (owner, 2026-12-04): "Once the current amount of songs in queue reach 60% played, even if a song was
   * played for a second or 0 seconds if 60% of the current songs in the queue have been in the player or if the queue
   * only has 40% un played songs then the discovery engine should find more songs based on the users mood, taste map,
   * and listening algorithim". Asked on every change of song in the Discover queue (`trigger: 'queue'`), with the songs
   * the player has had ([body.played]) — no listen needs to be on record. `dry: true` is a queue with nothing unplayed
   * left at all (a Next press found nothing): that one is never refused for having asked at this count before.
   * The run is the listening top-up (taste map, starred and learned artists; never a song already heard), led by the
   * listening mood's songs when the mood is clear.
   */
  private queueShareGuard(body: Dict, settings: Dict): { skip: true; reason: string; resumes_at?: number } | { skip: false; seeds: Dict[]; mood?: string[]; lane: Lane } {
    if (settings['discover_while_listening'] === false) return { skip: true, reason: 'Finding songs while listening is switched off.' };
    const items = (this.store.peek<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[];
    if (!items.length) return { skip: true, reason: 'The queue is empty.' };
    const current = String(body['current_key'] ?? '');
    const played = new Set<string>([...(Array.isArray(body['played']) ? body['played'] : []).map(String), ...this.heardKeys()]);
    if (current) played.add(current);
    const inPlayer = this.topUpShare(items, played, body.dry === true);
    if (inPlayer === null) return { skip: true, reason: 'The list does not need more songs yet.' };
    const active = this.currentJob ? this.jobs.get(this.currentJob) : null;
    if (active && !active.done) return { skip: true, reason: 'Discovery is already running.' };
    this.markToppedUp(inPlayer, items.length);
    const seeds = this.store.seeds() as Dict[];
    const now = items.find((x) => String(x.track['key']) === current)?.track ?? null;
    const mood = this.moodStartSeeds(settings);
    const first = [...(mood?.seeds ?? []), ...(now ? [now] : [])];
    const firstKeys = new Set(first.map((t) => String(t['key'])));
    const lead = first.filter((t, i) => first.findIndex((u) => u['key'] === t['key']) === i);
    return { skip: false, seeds: [...lead, ...seeds.filter((sd) => !firstKeys.has(String(sd['key'])))], ...(mood ? { mood: mood.leading } : {}), lane: 'playback' };
  }

  /**
   * MOOD-DISCOVER-001: whether the songs left in the queue hold too few for the current mood (fewer than
   * MOOD.lead at the Familiar/Adventurous fit bar), and if so the mood's strongest songs to search from.
   */
  private moodWantsMore(items: { track: Dict }[], played: Set<string>, settings: Dict): { seeds: Dict[]; leading: string[] } | null {
    if (settings['mood_queue'] === false) return null;
    const now = unixNow();
    if (now - Number(this.store.get(MOOD_DISCOVERY_AT) ?? 0) < MOOD_DISCOVERY_EVERY_S) return null;
    const tagsOf = (t: Dict) => moodTags(characteristicsOf(t, null) as never);
    const mood = this.moodInForce(this.moodSignals(now, tagsOf), now);
    // Two recent completes are enough to gather, even though passive
    // listening has a gentler influence on v2 ranking than an explicit like.
    if (mood.pos.weight < 3) return null;
    const left = items.filter((x) => x?.track?.['key'] && !played.has(String(x.track['key'])));
    const { fit } = moodFit(left.map((x) => ({ key: String(x.track['key']), tags: tagsOf(x.track), vector: this.moodVector(x.track) })), mood);
    const a = Number(settings['adventurous'] ?? 1.0);
    const bar = 0.65 - 0.3 * Math.max(0, Math.min(1, Number.isFinite(a) ? a : 0.5));
    if (left.filter((x) => (fit[String(x.track['key'])] ?? 0) >= bar).length >= MOOD.lead) return null;
    const seeds = this.moodSeedRows(now, mood);
    return seeds.length ? { seeds, leading: mood.leading } : null;
  }

  /**
   * Up to three recent mood signals, weighted by strength and recency.
   * MOOD-SET-001: with a mood the listener set, only songs heard since it was set and that fit it count; a mood
   * locked to genres nothing heard fits has no songs, and discovery goes by its genres alone (manualColours).
   */
  private moodSeedRows(now: number, mood?: Mood): Dict[] {
    const strong = new Set(['like', 'save', 'similar', 'complete', 'replay']);
    const seeds: Dict[] = [];
    const manual = this.moodManual(now);
    const from = manual ? manual.since : 0;
    const fits = (t: Dict) => !manual || !mood || (moodMatch({ key: String(t['key']), tags: moodTags(characteristicsOf(t, null) as never), vector: null }, mood).m ?? 0) > 0;
    const refused = this.refusedTest();
    const rows = [
      ...this.store.feedback().filter((r) => strong.has(r.kind) && r.ts >= from && now - r.ts <= MOOD.maxAgeS && !String(r.origin ?? '').startsWith('import:') && r.track)
        .map((r) => ({ ts: r.ts, track: r.track as Dict, w: r.kind === 'like' || r.kind === 'save' ? 2 : r.kind === 'replay' ? 1.5 : 1 })),
      ...this.moodLog().filter((r) => r['kind'] === 'similar' && r['track'])
        .map((r) => ({ ts: Number(r['ts']), track: r['track'] as Dict, w: 3 })),
    ].filter(r => r.ts >= from && r.ts <= now + 60 && now - r.ts <= MOOD.maxAgeS && !refused(r.track))
      .map(r => ({ ...r, score: r.w * Math.pow(0.5, Math.max(0, now - r.ts) / MOOD.halfLifeS) }))
      .sort((x, y) => y.score - x.score || y.ts - x.ts);
    // Give each artist a chance to seed a different neighbourhood, then fill
    // any spare slots for a listener who's been playing just one artist.
    const artists = new Set<string>();
    const seen = new Set<string>();
    const extra: Dict[] = [];
    for (const { track } of rows) {
      const key = String(track['key']);
      if (seen.has(key) || !fits(track)) continue;
      seen.add(key);
      const artist = E.primaryArtist(track as E.Track);
      if (artist && artists.has(artist)) extra.push(track);
      else {
        seeds.push(track);
        if (artist) artists.add(artist);
        if (seeds.length === 3) break;
      }
    }
    seeds.push(...extra.slice(0, 3 - seeds.length));
    return seeds;
  }

  /**
   * MOOD-DEFAULT-001 (owner, 2026-11-25): an ordinary Discover run starts from the listener's current mood. Returns
   * the mood's songs to start from, or null when mood-based listening is off (an explicit opt-out) or the mood is
   * not yet clear (confidence below 0.5, or no mood songs to go on).
   */
  private moodStartSeeds(settings: Dict): { seeds: Dict[]; leading: string[] } | null {
    if (settings['mood_queue'] === false) return null;
    const now = unixNow();
    const tagsOf = (t: Dict) => moodTags(characteristicsOf(t, null) as never);
    const mood = this.moodInForce(this.moodSignals(now, tagsOf), now);
    // Two recent completes are enough to gather, even though passive
    // listening has a gentler influence on v2 ranking than an explicit like.
    if (mood.pos.weight < 3) return null;
    const seeds = this.moodSeedRows(now, mood);
    return seeds.length ? { seeds, leading: mood.leading } : null;
  }

  private jobStatus(id: string, query?: URLSearchParams): LocalResponse {
    const j = this.jobs.get(id);
    if (!j) return fail(404, 'unknown job');
    if (j.token.cancelled) return ok({ job: id, phase: 'cancelled', done: true, error: 'cancelled', progress: 'Stopped', result: null, elapsed_ms: 0, sources: j.sources, found: j.found });
    const found = j.found && { ...j.found };
    const timing = j.pressTiming;
    if (found && timing && !j.done) {
      // PRESS-PROGRESS-001: status is polled continuously. Recompute from the actual wall time of this press so waits
      // on mobile provider pacing/retries are reflected, and the ETA moves even while no songs arrive.
      // Count the rows already shown while providers or audio comparisons are still running.
      // Keep this snapshot separate from the cumulative total committed by runPress.
      found.added = Math.min(found.target, found.added + timing.visibleThisPass);
      const elapsedS = unixNow() - j.started;
      // The first preview can contain only a few verified style matches,
      // then an entire batch lands together. Its slope is not a time estimate.
      found.eta_s = !timing.passSecs.length && found.added < found.target ? null
        : pressEta({ added: found.added, target: found.target, passSecs: timing.passSecs, elapsedS });
    }
    // App.follow applies an intermediate queue only when its phase or size changes.
    // Skip completion and serialization only for that caller's acknowledged batch.
    // No server-side cursor: a new page, other callers and final replies still get everything.
    const seen = !j.done && query && Array.isArray(j.result?.items) &&
      query.get('seenPhase') === j.result.phase && query.get('seenSize') === String(j.result.items.length);
    const result = seen ? null : j.result ? this.completed(j.result) : j.result;
    return ok({ job: j.id, phase: j.phase, progress: j.progress, found, done: j.done, error: j.error, result, elapsed_ms: Math.round((unixNow() - j.started) * 1000), sources: j.sources });
  }

  private async trackPendingJob(id: string): Promise<LocalResponse> {
    if (!/^[A-Za-z0-9]{1,80}$/.test(id)) return fail(400, 'Invalid discovery job id.');
    const pending = this.store.get<string[]>('pending_discovery_jobs') ?? [];
    if (this.jobs.get(id)?.token.cancelled || (this.jobs.has(id) && id !== this.currentJob)) return ok({ job: null });
    if (pending.length !== 1 || pending[0] !== id) {
      await this.store.putBatch([['pending_discovery_jobs', [id]], ['pending_discovery_resumed', {}]]);
    }
    return ok({ job: id });
  }

  private async resumePendingJobs(): Promise<LocalResponse> {
    const pending = this.store.get<string[]>('pending_discovery_jobs') ?? [];
    if (!pending.length) return ok({ job: null, done: true });
    const resumedJobs = this.store.get<Record<string, string>>('pending_discovery_resumed') ?? {};
    const id = pending.find((candidate) => !resumedJobs[candidate]) ?? pending[pending.length - 1]!;
    if (this.jobs.has(id)) return this.jobStatus(id);
    const resumedId = resumedJobs[id];
    if (resumedId) {
      const existing = this.jobs.get(resumedId);
      if (existing && !existing.done) return this.jobStatus(resumedId);
      if (existing?.done) return this.jobStatus(resumedId);
      return ok({ job: resumedId, done: true, error: null, result: this.store.get('last_result') ?? null });
    }
    const active = this.currentJob ? this.jobs.get(this.currentJob) : null;
    if (active && !active.done) {
      return ok({ job: null, done: false, reason: 'Another discovery is finishing before the pending run resumes.' });
    }
    const restarted = this.recommend({}, false);
    const newId = String((restarted.body as Dict)?.['job'] ?? '');
    if (!newId) return restarted;
    await this.store.putBatch([['pending_discovery_resumed', { ...resumedJobs, [id]: newId }]]);
    return this.jobStatus(newId);
  }

  private async forgetPendingJob(id: string): Promise<void> {
    await this.store.update<string[]>('pending_discovery_jobs', pending => pending?.includes(id) ? pending.filter(x => x !== id) : undefined);
  }

  private pendingJobs(): LocalResponse {
    const ids = (this.store.get<string[]>('pending_discovery_jobs') ?? []).filter((id) => this.jobs.has(id));
    return ok({ jobs: ids });
  }

  private pendingJobStatus(): LocalResponse {
    const pending = this.store.get<string[]>('pending_discovery_jobs') ?? [];
    const id = pending[pending.length - 1];
    if (!id) return ok({ job: null, done: true });
    if (this.jobs.has(id)) return this.jobStatus(id);
    const resumed = this.store.get<Record<string, string>>('pending_discovery_resumed')?.[id];
    if (!resumed) return ok({ job: null, done: false, pending_id: id });
    return this.jobs.has(resumed) ? this.jobStatus(resumed) : ok({ job: resumed, done: true, error: null, result: this.store.get('last_result') ?? null });
  }

  private async clearCurrentPendingJob(expected: string): Promise<LocalResponse> {
    const pending = this.store.get<string[]>('pending_discovery_jobs') ?? [];
    const id = pending[pending.length - 1];
    if (!id) return ok({ ok: true });
    if (expected && id !== expected && this.store.get<Record<string, string>>('pending_discovery_resumed')?.[id] !== expected) return ok({ ok: true });
    const activeId = this.store.get<Record<string, string>>('pending_discovery_resumed')?.[id] ?? id;
    if (this.jobs.get(activeId)?.done === false) return ok({ ok: false });
    await this.store.putBatch([['pending_discovery_jobs', pending.filter((job) => job !== id)]]);
    const resumed = { ...(this.store.get<Record<string, string>>('pending_discovery_resumed') ?? {}) };
    delete resumed[id];
    await this.store.putBatch([['pending_discovery_resumed', resumed]]);
    await this.store.flush();
    return ok({ ok: true });
  }

  // The foreground tab and playback service share one interval. A clock change
  // must not suppress future searches until a timestamp in the future is reached.
  private automaticRefreshPause(settings: Dict, now: number): LocalResponse | null {
    if (settings['discover_while_listening'] === false) return ok({ job: null, skip: 'auto-off', reason: 'Discovery while listening is turned off.' });
    const elapsed = now - Number(this.store.get(ACTIVE_DISCOVERY_AT) ?? 0);
    if (elapsed >= 0 && elapsed < ACTIVE_DISCOVERY_EVERY_S) {
      return ok({ job: null, skip: 'cooldown', reason: 'The active-listening discovery interval has not elapsed yet.' });
    }
    return null;
  }

  private async activeRecommend(currentKey: string): Promise<LocalResponse> {
    if (this.stopped) return ok({ job: null, skip: 'stopped', reason: 'Discovery stopped.' });
    const settings = this.settings();
    const now = unixNow();
    const pause = this.automaticRefreshPause(settings, now);
    if (pause) return pause;
    if (this.budget.state().paused) return ok({ job: null, skip: 'data-paused', reason: 'Finding songs is paused to save mobile data.' });
    if (!currentKey || currentKey.includes('/') || currentKey.startsWith('radio:')) return ok({ job: null, reason: 'The current item is not in the Discover queue.' });
    const items = (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[];
    const track = items.find((item) => item.track?.['key'] === currentKey)?.track;
    if (!track) return ok({ job: null, reason: 'The current song is not in the Discover queue.' });
    const existing = this.currentJob ? this.jobs.get(this.currentJob) : null;
    if (existing && !existing.done) return ok({ job: null, reason: 'Discovery is already running.' });
    const seeds = [track, ...(this.store.seeds() as Dict[]).filter((seed) => seed['key'] !== currentKey)];
    const job = new Job(newId());
    this.beginDiscovery(job);
    for (const [k, j] of this.jobs) if (j.done && unixNow() - j.started > 900) this.jobs.delete(k);
    void this.dispatchDiscovery(job,{current_key:currentKey},()=>this.runListeningFill(job, seeds, settings, 'background'));
    await this.store.put(ACTIVE_DISCOVERY_AT, now);
    return ok({ job: job.id });
  }

  private cancelJob(id: string): LocalResponse {
    const resumed = this.store.get<Record<string, string>>('pending_discovery_resumed') ?? {};
    const job = this.jobs.get(resumed[id] ?? id);
    if (job && job.id === this.currentJob && !this.stopped) {
      this.stopped = true;
      this.onAutomaticQueuePause?.(true);
      // A final batch can finish between the last progress poll and the tap.
      if (job.done) this.onDiscoveryChange?.(false, true);
      else {
        job.error = 'cancelled';
        job.result = null;
        job.token.cancel('cancelled by you');
        this.endDiscovery(job);
      }
    }
    const original = Object.keys(resumed).find(key => resumed[key] === id) ?? id;
    // The original native handoff can still be waiting on its disk check.
    this.handoffWrite = this.handoffWrite.then(() => this.forgetPendingJob(original)).catch(() => undefined);
    return ok({ ok: true });
  }

  private serialise(scored: E.Scored[], ctx: E.Context, phase: string, job: Job): Dict {
    const seeds = new Map(ctx.seeds.map((s) => [s.key, s as Dict]));
    const items = scored.map((x, i) => {
      const c = x.track as Dict;
      const best = x.bestSeed ? seeds.get(x.bestSeed) : undefined;
      const factors: Dict = {};
      for (const [k, v] of Object.entries(x.factors)) factors[k] = typeof v === 'number' && !Number.isInteger(v) ? round(v, 3) : v;
      return {
        rank: i + 1, track: cleanTrack(c), score: round(x.final, 4), coverage: round(x.coverage, 2), tier: x.tier,
        evidence: x.coverage >= 0.6 ? 'strong' : x.coverage >= 0.35 ? 'moderate' : 'thin',
        best_seed: best ? { key: x.bestSeed, title: best['title'], artist: best['artist'] } : null,
        reasons: x.reasons, uncertainty: x.uncertainty, new_release: x.newRelease, factors,
        weights: Object.fromEntries(Object.entries(x.weightsUsed).map(([k, v]) => [k, round(v, 3)])),
        sources: [...new Set(((c['provenance'] as Dict[]) ?? []).map((p) => SOURCE_LABELS[p['source']] ?? p['source']))].sort(),
        playback: playbackFor(c),
        characteristics: characteristicsOf(c, ctx.taste ?? null),
      };
    });
    const cfg = ctx.cfg ?? DEFAULT_ENGINE;
    return {
      phase, items, count: items.length, asked: cfg.queueSize, ranking_formula: cfg.rankingFormula ?? null, fresh: E.newnessOf(ctx.settings) > 0.5, adventurous: ctx.settings.adventurous,
      newness: E.newnessOf(ctx.settings), popularity: E.popularityOf(ctx.settings),
      sources: job.sources, audio: { ...job.audio }, timings: job.timings, transfer: job.meter ? { ...job.meter.counts } : {}, candidates: job.timings['candidates'],
    };
  }

  /**
   * START-QUEUE-100-001: a brand-new listener has no history to recommend from. Start with the public Deezer
   * chart (not a fabricated taste profile or a demand to configure the app); the first real plays steer later runs.
   * It is background work, metered like every other open fill, and never starts playback.
   */
  private async runBootstrapOpen(job: Job, settings: Dict): Promise<void> {
    try {
      job.phase = 'gathering';
      job.progress = 'Finding songs to get you started';
      job.found = { added: START_QUEUE_TARGET - this.openFillNeed(), target: START_QUEUE_TARGET, pass: 1, passes: 1, eta_s: null };
      job.meter = this.budget.meter('background', this.budget.topUpCap(Math.trunc(Number(settings['request_mb'] ?? TRANSFER.perRequest / 1e6) * 1e6)));
      const c: Ctx = { token: job.token, meter: job.meter };
      const addChart = async (genreId: number, limit: number): Promise<void> => {
        const tracks = await this.dz.genreChart(genreId, limit, c);
        job.token.check();
        const previous = (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[];
        const fresh = this.notCleared(job.id);
        const refused = this.refusedTest(true);
        const ready = tracks.filter((raw) => {
          if (!fresh(raw as unknown as Dict) || this.unavailableForPreload?.(raw.key)) return false;
          // X-REMOVED-001: a chart pick the listener X'd or removed never comes back.
          if (refused(raw as unknown as Dict)) return false;
          const playback = playbackFor(raw as unknown as Dict);
          return Boolean(playback.preview || playback.embed?.url);
        });
        const rows = ready.map((raw, i) => {
          const track = raw as unknown as Dict;
          return {
            rank: i + 1, track: cleanTrack(track), score: 0, coverage: 0, tier: 'related', evidence: 'thin',
            best_seed: null, reasons: [{ factor: 'catalog', text: 'A public catalog pick while your listening taste takes shape.', weight: 0 }],
            uncertainty: [], new_release: false, factors: {}, weights: {}, sources: [trackSourceLabel(track)],
            playback: playbackFor(track), characteristics: characteristicsOf(track, null),
          };
        });
        const items = appendDiscovery(previous, rows, this.openFillNeed());
        job.result = {
          phase: 'final', items, count: items.length, asked: START_QUEUE_TARGET,
          sources: {}, audio: {}, timings: {}, transfer: { ...job.meter!.counts },
          discovery: { added: items.length - previous.length, limit: START_QUEUE_TARGET, trigger: 'open' },
        };
        if (!(await this.putFor(job, 'last_result', { ...job.result, saved_at: unixNow() }))) job.token.check();
      };
      await addChart(0, START_QUEUE_TARGET);
      job.found.added = START_QUEUE_TARGET - this.openFillNeed();
      // One chart can contain two versions of the same recording. The queue de-duplicates them, so a nominal
      // 100-song response can leave 99 playable rows. Ask a few other public genres only when actually short.
      if (this.openFillNeed() > 0 && !this.budget.state().paused) {
        const ids = [...new Set(Object.values(await this.dz.genreIds(c)))].filter((id) => Number.isInteger(id) && id > 0).slice(0, 8);
        for (const id of ids) {
          if (this.openFillNeed() <= 0 || this.budget.state().paused || job.token.cancelled) break;
          job.progress = `${START_QUEUE_TARGET - this.openFillNeed()} songs ready; finding more to get you started`;
          await addChart(id, Math.max(20, Math.min(START_QUEUE_TARGET, this.openFillNeed() + 10)));
          job.found.added = START_QUEUE_TARGET - this.openFillNeed();
        }
      }
      if (this.openFillNeed() > 0) job.progress = `${START_QUEUE_TARGET - this.openFillNeed()} playable songs found; the rest need a connection or more catalog results.`;
    } catch (e) {
      job.error = e instanceof Cancelled ? 'cancelled' : `${(e as Error).name}: ${(e as Error).message}`;
    } finally {
      this.endDiscovery(job);
    }
  }

  /**
   * POPULAR-FALLBACK-001 (owner, 2026-12-24): when there is nothing to go on yet, a press or listening top-up
   * loads a random mix of popular public-catalog charts instead of refusing with an error. Genre charts are
   * chosen in random order and shuffled, and songs already in the queue or refused/X'd are skipped.
   */
  private async runPopularFallback(job: Job, settings: Dict, want: number, trigger: 'press' | 'listening'): Promise<void> {
    try {
      job.phase = 'gathering';
      job.progress = 'Finding popular music for you';
      const previous = (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[];
      job.found = { added: 0, target: want, pass: 1, passes: 1, eta_s: null };
      job.meter = trigger === 'listening'
        ? this.budget.meter('background', this.budget.topUpCap(Number(settings['request_mb'] ?? TRANSFER.perRequest / 1e6) * 1e6))
        : this.budget.meter('interactive', PRESS_DATA_BYTES);
      const c: Ctx = { token: job.token, meter: job.meter };
      let added = 0;
      const shuffle = <T,>(list: readonly T[]): T[] => {
        const out = [...list];
        for (let i = out.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [out[i], out[j]] = [out[j]!, out[i]!];
        }
        return out;
      };
      const addChart = async (genreId: number, limit: number): Promise<boolean> => {
        const tracks = await this.dz.genreChart(genreId, limit, c);
        job.token.check();
        const current = (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[];
        const fresh = this.notCleared(job.id);
        const refused = this.refusedTest(true);
        const ready = tracks.filter((raw) => {
          if (!fresh(raw as unknown as Dict) || this.unavailableForPreload?.(raw.key)) return false;
          if (refused(raw as unknown as Dict)) return false;
          const playback = playbackFor(raw as unknown as Dict);
          return Boolean(playback.preview || playback.embed?.url);
        });
        if (!ready.length) return false;
        const rows = shuffle(ready).map((raw, i) => {
          const track = raw as unknown as Dict;
          return {
            rank: i + 1, track: cleanTrack(track), score: 0, coverage: 0, tier: 'related', evidence: 'thin',
            best_seed: null, reasons: [{ factor: 'catalog', text: 'A popular public catalog pick chosen at random while your listening taste takes shape.', weight: 0 }],
            uncertainty: [], new_release: false, factors: {}, weights: {}, sources: [trackSourceLabel(track)],
            playback: playbackFor(track), characteristics: characteristicsOf(track, null),
          };
        });
        const remaining = Math.max(0, want - added);
        const items = appendDiscovery(current, rows, remaining);
        const delta = items.length - current.length;
        if (delta <= 0) return false;
        added += delta;
        job.result = {
          phase: 'final', items, count: items.length, asked: want, started_from: 'Popular music from the public catalog',
          sources: {}, audio: {}, timings: {}, transfer: { ...job.meter!.counts },
          discovery: { added, limit: want, trigger: trigger === 'listening' ? 'listening' : 'search' },
        };
        job.found!.added = added;
        if (!(await this.putFor(job, 'last_result', { ...job.result, saved_at: unixNow() }))) job.token.check();
        return true;
      };
      let ids: number[] = [];
      try {
        ids = [...new Set(Object.values(await this.dz.genreIds(c)))].filter((id) => Number.isInteger(id) && id > 0);
      } catch { ids = []; }
      const choices = shuffle(ids).slice(0, 8);
      if (!choices.length) choices.push(0);
      for (const id of choices) {
        if (added >= want || this.budget.state().paused || job.token.cancelled) break;
        job.progress = `${added} popular songs ready; finding more`;
        await addChart(id, Math.max(20, Math.min(100, want - added + 20))).catch((e) => {
          if (e instanceof Cancelled) throw e;
        });
      }
      if (added < want && !choices.includes(0) && !this.budget.state().paused && !job.token.cancelled) {
        await addChart(0, Math.max(20, Math.min(100, want - added + 20))).catch((e) => {
          if (e instanceof Cancelled) throw e;
        });
      }
      if (!job.result) {
        job.result = {
          phase: 'final', items: previous, count: previous.length, asked: want, started_from: 'Popular music from the public catalog',
          sources: {}, audio: {}, timings: {}, transfer: { ...job.meter.counts },
          discovery: { added: 0, limit: want, trigger: trigger === 'listening' ? 'listening' : 'search' },
        };
      }
      job.progress = added ? `${added} popular songs ready` : 'No new popular songs were available right now.';
    } catch (e) {
      job.error = e instanceof Cancelled ? 'cancelled' : `${(e as Error).name}: ${(e as Error).message}`;
    } finally {
      this.endDiscovery(job);
    }
  }

  /**
   * PRESS-MIN-50-001 (owner, 2026-12-09): "the find my favorite button should get atleast 50 songs each time" — and
   * later, "The find my next favorite button only found 3 songs in my last run, not 50". Asking for fifty was not
   * enough: one batch adds only what is genuinely new, and a listener whose queue already holds that neighbourhood
   * gets a handful. So a press is driven like the opening fill — batches on one job, each one excluding what the
   * queue already holds — until it owes nothing, a batch adds nothing (the services have no more right now), or the
   * batch cap is reached. The progress line says how many of the target it has, so a short press explains itself.
   */
  private async runPress(job: Job, seeds: Dict[], settings: Dict, lane: Lane, moodStarts: boolean, target: number): Promise<void> {
    const size = () => (this.store.get<Dict>('last_result')?.['items'] ?? []).length;
    // The total this press added, read by the finally below as well as by the loop.
    let after = 0;
    // The last batch that actually brought songs. A later batch that finds nothing new writes a "no new songs this
    // time" result — true of that batch, wrong for the press — so its result is put back.
    let best: Dict | null = null;
    try {
      const start = size();
      // PRESS-MIN-50-001: even an empty/small queue needs more than one search pass if the sources return a trickle.
      // The shared data cap and two dry passes are the meaningful stops; the batch count is only a safety bound.
      let dry = 0;
      // Each follow-on pass starts at songs this press actually added, never songs it was already asked about or that
      // were already waiting in the queue. The queue's existing rows used to leak into extras because job.result contains
      // the whole queue; that made "snowball" passes start from familiar songs again and could not widen the pool.
      const heldAtStart = ((this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[]).map((x) => String(x.track?.['key'] ?? ''));
      const asked = new Set([...seeds.map((x) => String(x['key'])), ...heldAtStart].filter(Boolean));
      let extras: Dict[] = [];
      // A press keeps searching until it reaches the target, reaches the shared data boundary, has two genuinely dry
      // passes or hits the last-resort batch ceiling. The ceiling is not evidence that the pool is dry.
      const batches = PRESS_BATCHES;
      // PRESS-DATA-001: one budget for the whole press, so the passes cannot multiply what a press costs on mobile
      // data, and the run can say plainly when data rather than music is what stopped it.
      const pressMeter = this.budget.meter(lane, PRESS_DATA_BYTES);
      // PRESS-PROGRESS-001: the bar has something to draw from the first moment, and the estimate has real pass times
      // to work from as soon as one pass is behind it.
      const passSecs: number[] = [];
      const startedAt = unixNow();
      let passStarted = startedAt;
      const report = (batch: number) => {
        const added = Math.max(0, size() - start);
        job.found = {
          added,
          target,
          pass: Math.min(batch + 1, batches),
          passes: batches,
          eta_s: pressEta({ added, target, passSecs, passElapsedS: unixNow() - passStarted, elapsedS: unixNow() - startedAt }),
        };
        job.pressTiming = { visibleThisPass: 0, passSecs: [...passSecs] };
      };
      report(0);
      for (let batch = 0; batch < batches; batch++) {
        if (job.token.cancelled || this.currentJob !== job.id) return;
        if (batch > 0 && pressMeter.remaining() < PRESS_DATA_MIN_BYTES) {
          job.progress = after > 0
            ? `${after} of ${target} songs found; the data limit for this press ran out`
            : 'The data limit for this press ran out before any songs were found';
          if (after > 0) return;
          job.error = job.error ?? 'the data limit for this press ran out';
          return;
        }
        // ALLOWANCE-ARCH-001: a press is the listener asking by hand, so it is never refused by the mobile-data
        // allowance the way a background top-up is. The run meters itself and a spent interactive lane ends the
        // chain below instead of failing the press.
        const before = size() - start;
        passStarted = unixNow();
        await this.runJob(job, seeds, settings, 'search', lane, moodStarts, false, Math.max(1, target - before), batch > 0, pressMeter, extras);
        passSecs.push(Math.max(0.5, unixNow() - passStarted));
        if (job.error) {
          // A later batch can be refused by the allowance after the first has already delivered songs: keep them and
          // stop, rather than turning a partly successful press into a failed one.
          if (after > 0 && /BudgetExceeded|allowance/i.test(job.error)) job.error = null;
          if (job.error) return;
          break;
        }
        after = size() - start;
        if (after > before) {
          best = (job.result as Dict | null) ?? best;
          // Only the rows appended by THIS pass become follow-on starting points. `job.result.items` is the whole queue,
          // not a batch, so walking it leaked pre-existing queue songs back into the snowball and kept asking the old
          // neighbourhood. The new slice is run-only and starts from actual fresh additions.
          const queueItems = ((this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[]);
          const newlyAdded = queueItems.slice(start + before, start + after);
          for (const row of newlyAdded) {
            const track = row.track;
            const key = String(track?.['key'] ?? '');
            if (!track || !key || track['unofficial'] || asked.has(key)) continue;
            asked.add(key);
            extras = [...extras.slice(-2), track];
            if (extras.length >= 3) break;
          }
        } else if (best) job.result = best;
        report(batch + 1);
        if (after >= target) {
          job.progress = `${after} songs found`;
          if (job.found) job.found.eta_s = null;
          return;
        }
        dry = after > before ? 0 : dry + 1;
        if (dry >= 2) {
          job.progress = `${after} of ${target} songs found; no more like these right now`;
          if (job.found) job.found.eta_s = null;
          return;
        }
        job.progress = `${after} of ${target} songs found; looking for more`;
      }
      // The batch cap ran out with the press still short: say what it reached rather than showing a half-filled run.
      if (after > 0) job.progress = `${after} of ${target} songs found; no more like these right now`;
      if (job.found) job.found.eta_s = null;
    } finally {
      // PRESS-MIN-50-001: each batch merges only its own count, so a press that ended on a silent batch would report
      // nothing found. The total is what this press added to the list, which is what the button tells the listener.
      const r = job.result as Dict | null;
      if (r) {
        const d = (r['discovery'] as Dict | undefined) ?? {};
        r['discovery'] = { ...d, added: Math.max(after, Number(d['added'] ?? 0)) };
      }
      this.endDiscovery(job);
    }
  }

  /**
   * START-QUEUE-100-001: fill the queue towards the target in chained batches on one job, so the page's
   * progress chip follows the whole fill. Each batch meters like a listening top-up; a batch that adds
   * nothing new ends the fill (the services have no more to give right now).
   */
  private async runOpenFill(job: Job, seeds: Dict[], settings: Dict, lane: Lane = 'background', moodStarts = false): Promise<void> {
    try {
      const passes = openFillBatches(Number(settings['queue_size'] ?? DEFAULT_ENGINE.queueSize));
      for (let batch = 0; batch < passes; batch++) {
        if (job.token.cancelled || this.currentJob !== job.id) return;
        if (this.budget.state().paused) {
          job.progress = 'Finding more songs is paused to save mobile data.';
          return;
        }
        const before = this.openFillNeed();
        job.found = { added: START_QUEUE_TARGET - before, target: START_QUEUE_TARGET, pass: batch + 1, passes, eta_s: null };
        await this.runJob(job, seeds, settings, 'open', lane, moodStarts, false);
        if (job.error) return;
        const after = this.openFillNeed();
        job.found.added = START_QUEUE_TARGET - after;
        if (after <= 0 || after >= before) return;
        job.progress = `${START_QUEUE_TARGET - after} songs ready; finding more towards ${START_QUEUE_TARGET}`;
      }
    } finally {
      this.endDiscovery(job);
    }
  }

  // The first batch is the normal listening request. Continue only while
  // making progress below the floor. Keep the user's per-batch limit and
  // recheck live history and the data allowance between provider calls.
  private async runListeningFill(job: Job, seeds: Dict[], settings: Dict, lane: Lane): Promise<void> {
    const avoid = this.refillAvoid.get(job.id);
    const size = Math.max(QUEUE_SIZE_MIN, Number(settings.queue_size ?? DEFAULT_ENGINE.queueSize));
    const passes = Math.max(3, Math.ceil(UNHEARD_MINIMUM / size));
    let added = 0;
    try {
      let before = this.unheardQueueCount(avoid);
      const target = Math.max(size, UNHEARD_MINIMUM - before);
      for (let pass = 0; pass < passes; pass++) {
        if (job.token.cancelled || this.currentJob !== job.id) return;
        // Reuse the first pass's meter. Splitting the search must not reset
        // its mobile data cap or hide earlier transfer totals.
        job.found = { added, target, pass: pass + 1, passes, eta_s: null };
        await this.runJob(job, seeds, settings, 'listening', lane, false, false, undefined, false, job.meter ?? undefined);
        added = job.found.added;
        if (job.error || job.token.cancelled || this.currentJob !== job.id || this.budget.state().paused ||
            job.meter?.remaining() === 0 || this.settings().discover_while_listening === false || this.store.peek(QUEUE_PLAYLIST_KEY)) return;
        const after = this.unheardQueueCount(avoid);
        if (after >= UNHEARD_MINIMUM || after <= before) return;
        before = after;
      }
    } finally {
      const result = job.result as Dict | null;
      if (result?.discovery) result.discovery.added = added;
      if (!job.done) this.endDiscovery(job);
    }
  }

  private openFillNeed(): number {
    return Math.max(0, START_QUEUE_TARGET - this.unheardQueueCount());
  }

  /** Exclude hidden, unplayable and heard recordings, including provider aliases. */
  unheardQueueCount(played: ReadonlySet<string> = new Set()): number {
    const items = (this.store.peek<Dict>('last_result')?.['items'] ?? []) as { track: Dict; playback?: ReturnType<typeof playbackFor> }[];
    const rows = this.store.feedbackView();
    const heard = discoveryHeardTest('listening', rows as never, unixNow());
    const started = this.queueStarts();
    const feedback = E.buildFeedback2(rows as never, unixNow());
    return countUnheard(items, (t: Dict) => played.has(t.key) || started.has(t.key) || heard(t), (t, row) => {
      if (this.unavailableForPreload?.(t.key) || feedback.hidden.has(t.key) || feedback.excluded.has(t.key)) return false;
      const playback = row.playback ?? playbackFor(t);
      return Boolean(playback.preview || playback.embed?.url);
    }, row => row?.track);
  }

  private async runJob(job: Job, seeds: Dict[], settings: Dict, trigger: 'search' | 'listening' | 'open' = 'search', lane: Lane = trigger === 'search' ? 'interactive' : 'background', moodStarts = false, finish = true, pressSize?: number, widen = false, pressMeter?: Meter, followOn: Dict[] = []): Promise<void> {
    const p = this.pipeline;
    const t0 = performance.now();
    const since = () => Math.round(performance.now() - t0);
    // The list as it stands. A batch adds to it; lowering the limit never shortens it.
    const previous = (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[];
    const held = [...(this.store.seeds() as Dict[]), ...previous.map((x) => x.track)];
    // ARTIST-VARIETY-001: the songs by each artist already waiting in the queue, and in the last few listens, count
    // against the per-artist cap, so batch after batch cannot pile one artist up.
    const listens = this.store.feedback().filter((r) => r.kind === 'complete' || r.kind === 'skip' || r.kind === 'partial');
    // WP4 (A5): the load is the songs waiting PLUS the artists of the last RECENT_LISTENS listens (newest last).
    const heardKeys = new Set([...this.queueStarts(), ...listens.map((r) => r.key)]);
    const recent = [...listens].sort((a, b) => a.ts - b.ts);
    // QUEUE-FILL-KEEP-001: the rows this run has already shown stay in the queue (merge, below), so each later phase
    // chooses against them as waiting songs too, or the cap could be met once by the first wave and again by the final.
    const shownSoFar = () => (((job.result as Dict | null)?.['items'] ?? []) as { track: Dict }[]).filter((x) => !previous.some((p) => p.track['key'] === x.track['key']));
    const waitingNow = () => artistLoad([...previous, ...shownSoFar()], heardKeys);
    // WP4 (A5) never-dry escape (QUEUE-NEVER-DRY-001): a batch that would come back with fewer than NEVER_DRY_MIN songs
    // is chosen again without the recent listens. select() itself is unchanged.
    const choose = (sc: Parameters<typeof E.select>[0], c: E.Context) => {
      const waiting = waitingNow();
      return selectNeverDry((l) => E.select(sc, { ...c, artistLoad: l }), withRecentListens(waiting, recent), waiting);
    };
    const load = () => withRecentListens(waitingNow(), recent);
    // PRESS-MIN-50-001: a press of Find my next favorite asks for at least PRESS_MIN_SONGS songs; a slider set
    // higher still wins, and the slider's maximum still caps it. A top-up or an opening fill keeps its own size.
    const configured = Number(settings['queue_size'] ?? DEFAULT_ENGINE.queueSize);
    // PRESS-MIN-50-001: a chained press passes what it still owes (pressSize), so one press lands on its target
    // instead of overshooting by a whole batch.
    const limit = trigger === 'search'
      ? Math.min(QUEUE_SIZE_MAX, Math.min(pressSize ?? Number.POSITIVE_INFINITY, Math.max(PRESS_MIN_SONGS, configured)))
      : configured;
    // Only count this job's matches, never the restored queue.
    if (trigger === 'listening') job.found ??= { added: 0, target: limit, pass: 1, passes: 1, eta_s: null };
    const alreadyAdded = job.found?.added ?? 0;
    const merge = (batch: Dict, refresh?: Dict): Dict => {
      // QUEUE-ADD-001: append to the queue as it stands now, so a song the listener added while this
      // batch was being found is kept rather than overwritten by the queue as it was at the start.
      const now = (this.store.get<Dict>('last_result')?.['items'] ?? previous) as { track: Dict }[];
      // QUEUE-FILL-KEEP-001: the rows this run has already shown (its last answer) stay, in their places, refreshed
      // by this phase; the phase's own new rows follow them. The listener's queue never loses a row to a later phase.
      const shown = ((job.result as Dict | null)?.['items'] ?? []) as { track: Dict }[];
      const refused = this.refusedTest(true);
      const incoming = ((batch['items'] ?? []) as { track: Dict }[]).filter(x => !refused(x.track));
      const items = appendFillPhase(now, shown, incoming, limit, { before: previous, drop: (x) => !unheard(x.track) || refused(x.track), refresh: (refresh?.['items'] ?? []) as { track: Dict }[] });
      // NEXT-FAV-COLD-001: a run with no starting song says which of the three it read.
      if (job.pressTiming) job.pressTiming.visibleThisPass = Math.max(0, items.length - now.length);
      if (trigger === 'listening' && job.found) job.found.added = alreadyAdded + Math.max(0, items.length - now.length);
      const from = coldReason(coldUsed);
      return { ...batch, items, count: items.length, ...(from ? { started_from: from } : {}), discovery: { added: items.length - now.length, limit, trigger } };
    };
    /** NEXT-FAV-COLD-001: filled in below once the seedless run knows its starting artists. */
    let coldUsed: ColdStarter[] = [];
    // QUEUE-DATA-FLOW-001: a top-up never offers a song the listener has already finished or skipped.
    // A manual Discover refresh and a background refill use the same lifetime history.
    const heardBefore = this.refusedTest(true);
    const fresh = this.notCleared(job.id);
    const unheard = (t: Dict): boolean => (!heardBefore || !heardBefore(t)) && fresh(t);
    try {
      // PRESS-MIN-50-001: the first pass of a press asks exactly what it asked before, so a press that lands its
      // target changes nothing else in the engine. Only a follow-on pass — one that exists because fifty was not
      // reached — asks each source wider, because forty per starting point clips the pool before it can reach fifty.
      const baseCfg = engineFromSettings(settings);
      // PRESS-DATA-001: ask wide only while there is budget for it. A pass with almost nothing left asks what a single
      // run asks, so it lands what it can instead of being clipped when the last megabytes run out.
      const cfg = widen && (job.meter?.remaining() ?? 0) > PRESS_DATA_MIN_BYTES
        ? { ...baseCfg, queueSize: limit, perSourceCap: Math.max(baseCfg.perSourceCap, Math.min(PRESS_SOURCE_CAP, limit * 2)) }
        : { ...baseCfg, queueSize: limit };
      const es = E.normaliseSettings({ adventurous: settings['adventurous'], newness: settings['newness'], popularity: settings['popularity'] } as Partial<E.Settings>);
      // QUEUE-DATA-FLOW-001: a top-up while listening is never refused for the allowance when the queue is running
      // dry, so on mobile data each one is held to a small ceiling instead (Budget.topUpCap).
      const topUp = trigger !== 'search';
      // A manual search or listening refill shares one meter across its passes.
      job.meter = pressMeter ?? (topUp
        ? this.budget.meter(lane, this.budget.topUpCap(Math.trunc(Number(settings['request_mb'] ?? TRANSFER.perRequest / 1e6) * 1e6)))
        : this.jobMeter(settings, lane));
      job.phase = 'profiling';
      job.progress = 'Looking up your starting songs';
      // PLAYLIST-QUEUE-001: a long list of starting songs (a saved list sent to the queue) is asked
      // about a window at a time; every starting song still counts when the songs found are scored,
      // with its profile from the cache when it has been looked up before.
      const win = seedWindow(seeds, Number(this.store.get(SEED_CURSOR_KEY) ?? 0), trigger === 'search' ? 0 : 1);
      if (seeds.length > win.window.length) await this.store.put(SEED_CURSOR_KEY, win.next);
      const asked = new Set(win.window.map((sd) => String(sd['key'])));
      const profs = await pmap(win.window, 3, (sd) => p.profileSeed(job, sd));
      const profiles: Record<string, Dict> = {};
      win.window.forEach((sd, i) => (profiles[sd['key']] = profs[i] as Dict));
      for (const sd of seeds) {
        if (asked.has(String(sd['key']))) continue;
        profiles[sd['key']] = (this.store.cacheGet(`seedprofile:${sd['id']}`, true)?.value as Dict | undefined) ?? { dz: null, ytm_vid: null, dz_uncertain: [] };
      }
      // ARTIST-FAV-001: the newest starred artists join as starting points of their own (their radio, top songs and
      // related artists), on every Find my next favorite run with no Customize options needed.
      // NEXT-FAV-COLD-001: with no starting song the run's starting points are the listener's stars, the artists
      // their listening says they like, and their taste map's colours — in that order, run-only.
      // MOOD-DEFAULT-001: mood seeds lead an ordinary Discover run; the listening/taste starters still feed it.
      const cold = topUp || (seeds.length > 0 && !moodStarts) ? [] : this.coldStarters(FAV_PER_RUN);
      coldUsed = cold;
      const asFav = (cs: ColdStarter): FavArtist => this.favArtists().find((f) => fold(f.name) === fold(cs.name)) ?? { name: cs.name, deezerId: null, fans: null, picture: null, pageId: null, addedAt: 0 };
      // QUEUE-DATA-FLOW-001 (owner, 2026-11-23): "the discovery engine doesnt continously find new songs ... you
      // repeat the same songs". A top-up used to ask only the starting songs, so once their sources were spent every
      // run came back with what the queue already held. Each top-up now also asks a few of the listener's own
      // artists — starred, then learned from listening, then their sound's — carrying on where the last one stopped.
      const flow = flowState(this.store.get(FLOW_KEY));
      const seedArtists = new Set(win.window.map((sd) => fold(String((sd['artists'] as string[] | undefined)?.[0] ?? sd['artist'] ?? ''))));
      const flowPool = topUp ? this.coldStarters(FLOW_POOL).filter((cs) => !seedArtists.has(fold(cs.name))) : [];
      const walk = flowPick(flowPool, flow);
      const settleFlow = async (added: number) => {
        if (topUp) await this.store.put(FLOW_KEY, { cursor: walk.next, dry: added > 0 ? 0 : flow.dry + 1 });
      };
      const favs = topUp
        ? walk.picked.map(asFav)
        : cold.length
          ? cold.map(asFav)
          : this.rotatedStars().slice(0, FAV_PER_RUN);
      job.timings['cold_start'] = cold.length;
      if (cold.length) job.progress = 'Reading your listening and your sound';
      const favParts = await this.favSeeds(job, favs);
      for (const f of favParts) profiles[String(f.seed['key'])] = f.profile;
      const seedViews = [...seeds.map((sd) => p.seedView(sd, profiles[sd['key']] as Dict)), ...favParts.map((f) => f.seed)];
      const gatherViews = seedViews.filter((sv) => asked.has(String(sv['key'])) || sv['fav_artist'] === true);
      // DISCOVER-FAST-001: follow-on songs widen provider queries only. They are
      // already queue members, not listener seeds (which ranking excludes).
      // Reuse provider metadata from the pass that found them instead of
      // profiling the same recording across catalogues again.
      for (const track of followOn) {
        const key = String(track['key']);
        if (profiles[key]) continue;
        const dz = track['provider'] === 'deezer' ? track : null;
        const ytm_vid = track['provider'] === 'ytmusic' ? track['platform_id'] : null;
        profiles[key] = { dz, ytm_vid, dz_uncertain: [] };
        gatherViews.push(track);
      }
      // ARTIST-SIZE-001: the size the list aims for, from the starting and starred artists' Deezer followers.
      const sizeRef = await this.sizeReference(job, seedViews, profiles, favs);
      job.timings['size_ref'] = sizeRef ?? 0;
      job.timings['seeds'] = seeds.length;
      job.timings['seeds_asked'] = gatherViews.length;
      job.timings['profile_ms'] = since();
      job.phase = 'gathering';
      job.progress = 'Asking the music services for related songs';
      // Feedback and impressions are ready before gathering so the first wave can be scored honestly.
      const fb = settings['rank_v2'] !== false ? E.withSavedAlbums(E.buildFeedback2(this.scoringRows() as never, unixNow(), cfg), this.savedAlbumKeys()) : E.buildFeedback(this.scoringRows() as never, unixNow(), cfg);
      // DISCOVER-BREADTH-001: a share of every batch is kept for new artists who fit the mood.
      const breadth = breadthFor(seedViews as never, fb, es.adventurous);
      // ERA-FIT-001: the time period to aim at, from the starting songs and the songs the listening says they like.
      // It is plain data, so every wave of this run — and a re-rank after a restart — can carry it.
      const eraBand = listeningEraBand(seedViews as never, this.scoringRows() as never);
      job.timings['era_center'] = eraBand?.center ?? 0;
      const imps = this.store.impressions(unixNow() - cfg.exposureWindowDays * 86400);
      const v2 = settings['rank_v2'] !== false;
      const rows = this.historyRows();
      const taste = this.taste(rows);
      const taste2 = v2 ? this.taste2(rows) : null;
      const listener = v2 ? this.preferences(rows) : null;
      const listenerFit = listener?.fit;
      const mood = this.currentDiscoveryMood(settings);
      const sessionFit = this.discoveryMood(settings, mood);
      const focus = moodFocus(mood);
      const eligible = discoveryFilter(focus, this.tagReader(), seedViews);
      const es2 = es;
      // First wave: as soon as a few sources answer, a provisional queue is scored and shown while
      // the remaining sources, genres and audio comparisons keep loading. Same scorer, same honesty
      // rules — only the evidence is thinner, and the phase says so.
      const onPartial = (quick: Dict[], relPartial: Map<string, Set<string>>) => {
        try {
          const relMapQ = new Map([...relPartial].filter(([, v]) => v.size));
          const ctxQ: E.Context = {
            seeds: seedViews as never, vectors: new Map(), relatedArtists: relMapQ, feedback: fb, impressions: imps,
            settings: es2, now: new Date(), cfg, taste, rankV2: v2, taste2, listenerFit, sessionFit, artistLoad: load(), breadth, moodGate: true, eraBand,
            popSignal: this.popSignal(),
            // SIZE-FIRST-001: the first queue the listener sees is sized from cached follower counts, so an
            // underground list does not lead with mainstream rows that then stay (the batch appends).
            artistFit: this.cachedSizeFit(sizeRef) ?? undefined,
          };
          // Rows shown now stay put. Wait for the size lookup on related
          // artists when only the starred artist's audience is known.
          const early = eligible(E.scoreAll(newDiscoveryTracks(quick, held).filter(unheard) as never, ctxQ));
          const quickChosen = choose(early.filter(s => sizeRef === null || s.factors.size != null ||
            !s.track.provenance?.some(p => p.relation === 'related_artist_top')), ctxQ);
          if (quickChosen.length) {
            job.result = merge(this.serialise(quickChosen, ctxQ, 'gathering', job));
            job.progress = `First ${quickChosen.length} songs found; still asking the other services`;
          }
        } catch {
          /* a failed provisional wave never fails the request */
        }
      };
      // ALBUM-TASTE-001: albums the listener keeps playing are fetched whole for a starting song on them.
      const deepAlbums = new Set(Object.entries(fb.album ?? {}).filter(([, v]) => v >= E.ALBUM_DEEP_MIN).map(([k]) => k));
      // COLOR-DISCOVERY-001: the colours the Sound card draws are handed to the gather step as a
      // source of their own, and the cursor moves on, so the next run asks for music this one did
      // not. This is what lets discovery keep going once every starting song's sources are spent.
      const colourCursor = Math.max(0, Math.trunc(Number(this.store.get(TASTE_CURSOR_KEY) ?? 0)));
      const colours = discoveryColours(this.moodColours(this.colourList(taste)), listener?.colours ?? [], focus);
      if (colours.length || this.favArtists().length > FAV_PER_RUN) await this.store.put(TASTE_CURSOR_KEY, colourCursor + 1);
      job.timings['taste_colours'] = colours.length;
      // MOBILE-SPEED-001: the manual Find button gets the same cheap-first provisional wave on cellular as a
      // listening top-up. Every source still runs; the final merge preserves original order and ranking.
      // Starred artists rotate through source requests. Protect every star on
      // this algorithm, including those not sampled by this pass.
      const allowCandidate = this.recommendationFilter([...seedViews, ...followOn]);
      const gathered = await p.gather(job, gatherViews, profiles, cfg, E.newnessOf(es) > 0.5, onPartial, deepAlbums, { colours, cursor: colourCursor }, { allowCandidate, skipCharts: smallScene(sizeRef), cheapFirst: !this.budget.unmetered, preferExplicit: settings['prefer_explicit'] === true, includeUnofficial: settings['include_unofficial'] === true, lean: { popularity: E.popularityOf(es), newness: E.newnessOf(es) } });
      const related = gathered.related;
      // Only songs the list does not already hold can take a slot in this batch — and, for a top-up, only songs
      // the listener has not already heard (QUEUE-DATA-FLOW-001: a heard song must never come back as new).
      const cands = newDiscoveryTracks(gathered.cands, held).filter(unheard);
      job.timings['gather_ms'] = since() - job.timings['profile_ms'];
      job.timings['candidates'] = cands.length;
      if (!cands.length) {
        await settleFlow(0);
        job.result = merge({
          phase: 'final', items: [], count: 0, asked: cfg.queueSize, sources: job.sources, audio: job.audio, timings: job.timings,
          transfer: { ...job.meter.counts },
          // QUEUE-DATA-FLOW-001: a top-up that found nothing new says what it asked and what the next one asks.
          empty_reason: topUp
            ? dryReason(
              { seeds: win.window.filter((sd) => seeds.some((s0) => s0['key'] === sd['key'])).length, artists: walk.picked.map((x) => x.name), colours: colours.length },
              flowPick(flowPool, { cursor: walk.next, dry: flow.dry + 1 }).picked.map((x) => x.name).filter((nm) => !walk.picked.some((x) => x.name === nm)),
            )
            : previous.length
            ? colours.length
              ? 'No new songs this time. Your list is unchanged; the next run reads further into your sound.'
              : 'No new songs this time. Your list is unchanged. Finish or like a few songs and your sound starts finding more on its own.'
            : coldUsed.length
              // NEXT-FAV-COLD-001: a seedless run names what it read rather than blaming starting songs there are none of.
              ? `No service returned songs for ${coldUsed.slice(0, 3).map((x) => x.name).join(', ')}. Try again, or add a starting song.`
              : 'No service returned related songs for these starting songs.',
        });
        return;
      }
      const vectors = new Map<string, Float64Array>();
      const dzIdOf = (sv: Dict): string | null => sv['dz_preview_id'] || sv['dz_id'] || (sv['provider'] === 'deezer' ? sv['platform_id'] : null) || null;
      for (const sv of [...seedViews, ...cands]) {
        const did = dzIdOf(sv);
        // The full song first: it is the better description, and it is the only one a song with no
        // Deezer match ever gets.
        const v =
          this.store.vectorGet(songVectorKey(String(sv['key'])), A.MODEL_ID, A.PREPROCESS_ID) ??
          (did ? this.store.vectorGet(`deezer:${did}`, A.MODEL_ID, A.PREPROCESS_ID) : null);
        if (v) vectors.set(sv['key'], Float64Array.from(v));
      }
      const relMap = new Map([...related].filter(([, v]) => v.size));
      const ctx: E.Context = { popSignal: this.popSignal(), seeds: seedViews as never, vectors, relatedArtists: relMap, feedback: fb, impressions: imps, settings: es, now: new Date(), cfg, taste, rankV2: v2, taste2, listenerFit, sessionFit, artistLoad: load(), breadth, moodGate: true, eraBand };
      let scored = E.scoreAll(cands as never, ctx);
      let chosen = choose(eligible(scored), ctx);
      // ARTIST-SIZE-001: the leading songs' artists are sized and the list is ranked again with their fit.
      if (sizeRef !== null) {
        job.progress = 'Matching artists of a similar size';
        // DISCOVER-BREADTH-002: the sample reaches past the top 60 so breadth picks get a real size reading.
        const fit = await this.sizeFitFor(job, sizeRef, scored.slice(0, 120).map((x) => x.track as Dict));
        if (fit) { ctx.artistFit = fit; scored = E.scoreAll(cands as never, ctx); chosen = choose(eligible(scored), ctx); }
      }
      job.timings['metadata_ms'] = since();
      // DISCOVER-LEAN-001: every scored candidate rides along so a kept first-wave row takes this phase's reading of it.
      job.result = merge(this.serialise(chosen, ctx, 'metadata', job), this.serialise(scored, ctx, 'metadata', job));

      job.token.check();
      job.phase = 'enriching';
      job.progress = 'Reading genres and tempo for the leading songs';
      const leadKeys = scored.slice(0, 40).map((x) => x.track.key);
      const lead = leadKeys.map((k) => cands.find((c) => c['key'] === k)).filter((c): c is Dict => Boolean(c));
      await p.enrich(job, lead, 40);
      // Automatic queue fills can still rank metadata without downloading audio previews.
      const useAudio = () => settings['audio'] !== false && (trigger === 'search' || canWarmAudio());
      if (useAudio() && this.encoder) {
        job.phase = 'listening';
        job.progress = 'Comparing how the songs sound (30-second previews)';
        const ta = performance.now();
        try {
          // Previews are fetched only for the songs asked about this run; the rest use a stored vector.
          for (const sv of gatherViews) {
            if (!useAudio()) break;
            if (!seedViews.includes(sv)) continue;
            const did = sv['dz_preview_id'] || (sv['provider'] === 'deezer' ? sv['platform_id'] : null);
            const prof = (profiles[sv['key']] as Dict)['dz'] as Dict | null;
            if (did && !vectors.has(sv['key'])) {
              const v = await p.vectorFor(job, did, sv['preview'] || prof?.['preview'] || null);
              if (v) vectors.set(sv['key'], v);
            }
          }
          if (seedViews.some((sv) => vectors.has(sv['key']))) {
            const rescored = E.scoreAll(cands as never, ctx);
            const pool0 = rescored.map((x) => x.track as Dict).filter((t) => !vectors.has(t['key']) && t['dz_id'] && t['preview']);
            const budgetN = cfg.audioCandidatesPerRequest;
            // v2: sample across provisional ranking bands instead of only the current top, so audio
            // evidence is not handed exclusively to the songs metadata already favoured.
            // Top 8 as-is, then every 4th of the next 32, then every 8th of the next 80.
            let todo = pool0;
            if (settings['rank_v2'] !== false && pool0.length > budgetN) {
              const picks: Dict[] = [];
              const take = (xs: Dict[], stride: number) => xs.filter((_, i) => i % stride === 0);
              picks.push(...pool0.slice(0, 8));
              picks.push(...take(pool0.slice(8, 40), 4));
              picks.push(...take(pool0.slice(40, 120), 8));
              for (const t of pool0) {
                if (picks.length >= budgetN) break;
                if (!picks.includes(t)) picks.push(t);
              }
              todo = picks.slice(0, budgetN);
            }
            // Three at a time: the next previews download while the worker analyses one.
            await pmap(todo.slice(0, budgetN), 3, async (c) => {
              job.token.check();
              if (!useAudio()) return;
              job.progress = `Comparing how the songs sound (${(job.audio['embedded'] ?? 0) + 1} of ${Math.min(budgetN, todo.length)})`;
              const v = await p.vectorFor(job, c['dz_id'], c['preview']);
              if (v) vectors.set(c['key'], v);
            });
          } else {
            job.audio['skipped'] = 'No starting song has a legitimately available preview, so there is nothing to compare against.';
          }
        } catch (e) {
          if (!(e instanceof BudgetExceeded)) throw e;
          const dayLeft = job.meter.remaining();
          job.audio['stopped'] = dayLeft < 2_000_000 ? "Stopped listening early: today's transfer allowance is nearly used (Settings → Daily allowance)." : "Stopped listening early: this request's transfer allowance is used.";
        }
        job.audio['ms'] = Math.round(performance.now() - ta);
        job.audio['compared'] = cands.filter((c) => vectors.has(c['key'])).length;
        if (job.audio['embedded'] && job.audio['compared'] && seedViews.some((sv) => vectors.has(sv['key']))) {
          this.audioCheck = { state: 'working', detail: `Compared ${job.audio['compared']} songs on real previews in the last request`, infer_ms: job.audio['infer_ms'], checked: unixNow() };
        }
      } else if (!this.encoder) {
        job.audio['skipped'] = 'Audio model not available on this device.';
      } else {
        job.audio['skipped'] = settings['audio'] === false ? 'Audio matching is turned off in Settings.' : 'Background preloading is off.';
      }
      job.token.check();
      // Tempo for leading songs the embedding did not reach: a few preview downloads, so a song
      // with no genre tag can still be placed on the map by how fast it is.
      if (useAudio()) {
        const needTempo = E.scoreAll(cands as never, ctx)
          .map((x) => cands.find((cd) => cd['key'] === x.track.key))
          .filter((t): t is Dict => Boolean(t && !t['bpm'] && t['dz_id'] && t['preview']))
          .slice(0, 10);
        try {
          for (const t of needTempo) {
            if (!useAudio()) break;
            await p.tempoFor(job, String(t['dz_id']), String(t['preview']));
          }
        } catch (e) {
          if (!(e instanceof BudgetExceeded)) throw e;
        }
      }
      this.fillMeasuredBpm([...seedViews, ...cands]);
      // GENRE-LOAD-001: the songs about to be shown that still have no genre are read first, so a
      // guess is only made for a song no service could place.
      {
        const byKey = new Map(cands.map((c) => [String(c['key']), c]));
        job.progress = 'Reading genres for the songs found';
        await p.genresForShown(job, E.select(E.scoreAll(cands as never, ctx), ctx).map((x) => byKey.get(x.track.key)).filter((c): c is Dict => Boolean(c)));
      }
      // Genre inference for songs no provider labeled: the artist's other songs, then the sound,
      // then the recommending seed. Inferred tags are marked and never overwrite real metadata.
      await recordArtistGenres(this.store, [...seedViews, ...cands]);
      {
        const amap = this.store.get<Record<string, Record<string, number>>>('artist_genres') ?? {};
        const labeled = [...seedViews, ...cands].filter((t) => ((t['tags'] as { inferred?: boolean }[] | undefined) ?? []).some((g) => !g.inferred));
        scored = E.scoreAll(cands as never, ctx);
        const bestOf = new Map(scored.map((x) => [x.track.key, x.bestSeed]));
        for (const cand of cands) {
          if (((cand['tags'] as unknown[] | undefined) ?? []).length) continue;
          const seed = seedViews.find((sv) => sv['key'] === bestOf.get(String(cand['key'])));
          const tag = inferFromArtist(cand, amap) ?? inferFromSound(cand, vectors, labeled) ?? inferFromSeed(seed);
          if (tag) cand['tags'] = [tag];
        }
      }
      // A song placed in hip-hop only by inference (its artist's other songs) had no tag when enrich
      // asked for subgenres, so it was skipped. Ask again now that every song has its family.
      job.progress = 'Naming hip-hop subgenres';
      scored = E.scoreAll(cands as never, ctx);
      chosen = choose(eligible(scored, true), ctx);
      // Ask about the songs the person will see, in ranked order, not the raw gathering order.
      const byKey = new Map(cands.map((c) => [String(c['key']), c]));
      const shown = chosen.map((x) => byKey.get(x.track.key)).filter((c): c is Dict => Boolean(c));
      await p.subgenresFromMusicBrainz(job, shown, 12);
      scored = E.scoreAll(cands as never, ctx);
      chosen = choose(eligible(scored, true), ctx);
      // UNOFFICIAL-SONGS-001: with the setting on, a run that found unofficial candidates but chose
      // none reserves a place for the best one, so a leak or a mashup is not lost to a batch made
      // entirely of catalogue songs. Off (the default) leaves the batch exactly as chosen.
      if (settings['include_unofficial'] === true) chosen = reserveUnofficial(chosen, eligible(scored, true), Number(settings['queue_size'] ?? DEFAULT_ENGINE.queueSize));
      job.timings['total_ms'] = since();
      const baseQueue=this.store.peek<Dict>('last_result');
      const finalResult=merge(this.serialise(chosen, ctx, 'final', job), this.serialise(scored, ctx, 'final', job));
      job.result = finalResult;
      // The pool keeps every song the list holds, so a later re-rank can reorder all of them.
      // WP2 (plan 2026-11-24, A2): a carried row keeps its raw candidate (provenance, dz_id, links) from the old pool,
      // related artists and seeds are unioned across runs, and the best non-chosen rows wait on a separate bench.
      const oldPool = this.pool ?? this.restorePool();
      const oldSaved = this.store.get<Dict>('last_pool');
      const oldRows = [...(oldPool?.cands ?? []), ...(((oldSaved?.['bench'] as Dict[] | undefined) ?? []))];
      const rankedKeys = [...scored].sort((a, b) => b.final - a.final).map((x) => x.track.key);
      // QUEUE-FILL-KEEP-001: the queue's new rows are what this run SHOWED (kept first-wave rows included), not only
      // the final choice, so the pool holds every queued row and a re-rank returns each of them (A1/A4).
      const wasThere = new Set(previous.map((p) => String(p.track['key'] ?? '')));
      const addedRows = (((job.result as Dict | null)?.['items'] ?? []) as { track: Dict }[]).filter((x) => !wasThere.has(String(x.track['key'] ?? '')));
      const candKeys = new Set(cands.map((c) => String(c['key'] ?? '')));
      const poolSource = [...cands, ...addedRows.map((x) => x.track).filter((t) => !candKeys.has(String(t['key'] ?? '')))];
      const carried = carryPool(previous as never, oldRows, addedRows.map((x) => String(x.track['key'] ?? '')), poolSource, rankedKeys, 100);
      const poolRelated = unionRelated(relMap, oldPool?.ctx.relatedArtists ?? null);
      const poolSeeds = unionSeeds(seedViews as Dict[], (oldPool?.ctx.seeds as unknown as Dict[] | undefined) ?? null, 40);
      const poolCands = carried.cands;
      job.token.check();
      this.pool = { cands: poolCands, ctx: { ...ctx, seeds: poolSeeds as never, relatedArtists: poolRelated }, job };
      await this.putFor(job, 'last_pool', {
        cands: poolCands, bench: carried.bench, seeds: poolSeeds, related: [...poolRelated].map(([k, v]) => [k, [...v]]), settings: es, weights: settings['weights'] ?? null,
        // ERA-FIT-001: the run's period, so a re-rank after an app restart still matches it.
        era_band: eraBand ?? null,
        // SIZE-RESTART-001: the size the list aimed at. The fit itself is a function and cannot be stored, but the
        // reference plus the cached follower counts rebuild it with no provider call.
        size_ref: sizeRef ?? null,
      });
      if (!(await this.putFor(job, 'last_result', current=>{
        // Writing the pool and checking disk space both yield. If a linked
        // edit landed meanwhile, append only this pass's new rows to it.
        if(this.store.peek('last_result')!==baseQueue){
          const rows=current?.items??[];
          const fresh=finalResult.items.slice((baseQueue?.items??previous).length);
          const items=appendDiscovery(rows,fresh,fresh.length);
          job.result={...finalResult,items,count:items.length,
            discovery:{...finalResult.discovery,added:items.length-rows.length}};
        }
        return {...job.result,saved_at:unixNow()};
      }))) {
        if (this.pool?.job === job) this.pool = null;
        job.token.check();
      }
      await settleFlow(Number(((job.result as Dict | null)?.['discovery'] as Dict | undefined)?.['added'] ?? 0));
    } catch (e) {
      job.error = e instanceof Cancelled ? 'cancelled' : `${(e as Error).name}: ${(e as Error).message}`;
    } finally {
      if (finish || job.error) {
        this.endDiscovery(job);
      }
    }
  }

  // ---- live re-rank --------------------------------------------------------------------
  /**
   * Re-score the last run's candidate pool with the feedback and listening taste as they are now.
   * The player calls this after every skip or full listen, so the upcoming songs change at once
   * without asking any service again. `exclude` holds keys already played in this session.
   */
  private async rerank(body: Dict): Promise<LocalResponse> {
    const pool = this.pool ?? this.restorePool();
    if (!pool) return fail(409, 'Find recommendations first; there is no song pool to re-rank yet.');
    this.pool = pool;
    const cfg = pool.ctx.cfg ?? DEFAULT_ENGINE;
    const settings = this.settings();
    const exclude = new Set(((body['exclude'] as unknown[]) ?? []).map((k) => String(k)).slice(0, 500));
    const v2 = settings['rank_v2'] !== false;
    // Re-ranking reorders the songs the list already holds and adds nothing, so the discovery limit
    // must not trim it here: a smaller limit would otherwise drop songs the listener still has.
    // WP2 step 3: a vector made since the run (a song played to the end, a preview compared) counts in this re-rank.
    const vectors = new Map(pool.ctx.vectors);
    for (const sv of [...(pool.ctx.seeds as unknown as Dict[]), ...pool.cands]) {
      const k = String(sv['key'] ?? '');
      if (!k || vectors.has(k)) continue;
      const did = sv['dz_preview_id'] || sv['dz_id'] || (sv['provider'] === 'deezer' ? sv['platform_id'] : null);
      const v = this.store.vectorGet(songVectorKey(k), A.MODEL_ID, A.PREPROCESS_ID) ?? (did ? this.store.vectorGet(`deezer:${did}`, A.MODEL_ID, A.PREPROCESS_ID) : null);
      if (v) vectors.set(k, Float64Array.from(v));
    }
    const rows = this.historyRows();
    const ctx: E.Context = {
      ...pool.ctx,
      vectors,
      // AGE-SLIDER-001 / POP-SLIDER-001: a slider move re-ranks the held songs under the CURRENT settings.
      settings: E.normaliseSettings({ adventurous: settings['adventurous'], newness: settings['newness'], popularity: settings['popularity'] }),
      popSignal: this.popSignal(),
      // ARTIST-VARIETY-001: the pool's own songs are the queue; counting them as already waiting would cap them out.
      artistLoad: undefined,
      // ALGO-MANAGER-001: the algorithm active NOW ranks the pool, over the run's own engine base.
      cfg: { ...engineFromSettings(settings, cfg), queueSize: Math.max(pool.cands.length, 1) },
      feedback: v2 ? E.withSavedAlbums(E.buildFeedback2(this.scoringRows() as never, unixNow(), cfg), this.savedAlbumKeys()) : E.buildFeedback(this.scoringRows() as never, unixNow(), cfg),
      impressions: this.store.impressions(unixNow() - cfg.exposureWindowDays * 86400),
      taste: this.taste(rows),
      rankV2: v2,
      taste2: v2 ? this.taste2(rows) : null,
      listenerFit: v2 ? this.preferences(rows).fit : undefined,
      sessionFit: this.discoveryMood(settings),
      now: new Date(),
    };
    // WP1 (plan 2026-11-24, A1/A4): a re-rank orders only the songs the queue holds now. Pool rows that were never
    // chosen stay out, and every queued row comes back (orderAll has no artist cap or tier quota; WP4/M3 only spaces artists). Queue rows with no
    // pool row are not returned; the page's mergeRerank keeps them where they are (SHUFFLE-STAY-001).
    const stored = this.store.get<Dict>('last_result');
    // WP1 step 4 (A8): found rows (Find similar, custom discovery; old stored rows marked added + custom/sound_match)
    // are movable but never re-scored, so they are not candidates here; mergeRerank keeps them in place.
    const isFound = (it: Dict) => Boolean(it['found']) || Boolean(it['custom']) || 'sound_match' in it;
    const queued = new Set(((stored?.['items'] ?? []) as Dict[]).filter((it) => !isFound(it)).map((it) => String((it['track'] as Dict | undefined)?.['key'] ?? '')));
    queued.delete('');
    // No stored queue at all (an old install, or a pool restored on its own): rank the pool; the page still ignores rows
    // it never queued. A stored queue that is empty ranks nothing.
    const allowCandidate = this.recommendationFilter();
    const cands = pool.cands.filter((c) => (!stored || queued.has(String(c['key']))) && !exclude.has(String(c['key'])) && allowCandidate(c));
    const chosen = E.orderAll(E.scoreAll(cands as never, ctx), ctx);
    const out = this.serialise(chosen, ctx, 'live', pool.job) as Dict;
    out['taste'] = tasteSummary(ctx.taste);
    out['pool'] = pool.cands.length;
    return ok(this.completed(out));
  }

  // ---- listening mood (MOOD-QUEUE-001) -----------------------------------------------------
  /** Signals that are not feedback rows ("Find similar sound"), newest last, at most a window's worth. */
  private noteMood(track: Dict, kind: MoodKind): void {
    const log = this.moodLog().filter((r) => unixNow() - Number(r['ts']) <= MOOD.maxAgeS);
    log.push({ kind, ts: unixNow(), track: cleanTrack(track as never) });
    // The write lands asynchronously; the answer to the same request must already count this press.
    this.moodLogNow = log.slice(-MOOD.window);
    void this.store.put('mood_log', this.moodLogNow);
  }

  private moodLogNow: Dict[] | null = null;
  /** WP6 (M1): the keys the mood moved in its recent plans, newest last (at most MOOD.movedKeep = 64). */
  private moodMoved: string[] = [];
  /** Ephemeral, measured playback only. Never add a synthetic listen to history. */
  private liveMood: MoodSignal | null = null;
  /** For tests: the moved keys the finished-song discount reads. */
  moodMovedForTest(): string[] { return [...this.moodMoved]; }
  private moodLog(): Dict[] { return [...(this.moodLogNow ?? this.store.get<Dict[]>('mood_log') ?? [])]; }

  /**
   * Every listening signal of the last 90 minutes: saved judgements and plays, then the presses kept
   * only for the mood (Find similar, and car presses made with the phone closed). A car press the page
   * later saves as feedback is the same press: a logged one within ten minutes of a matching
   * feedback row is not counted again.
   */
  private moodSignals(now: number, tagsOf: (t: Dict, c?: Dict | null) => ReturnType<typeof moodTags>): MoodSignal[] {
    const signals: MoodSignal[] = [];
    const tagsFor = this.tagReader();
    const resolved = (t: Dict) => {
      const tags = tagsFor(t);
      return tagsOf({ ...t, tags });
    };
    // MOOD-RADIO-001: radio stores a finished listen it cannot verify as `qualified` (RADIO-TASTE-001) and a late
    // Next press stores `partial`. Both are listening, so the mood reads them; neither used to exist for it at all.
    const kinds: Record<string, MoodKind> = {
      complete: 'complete', replay: 'replay', like: 'like', dislike: 'dislike', hide: 'dislike', skip: 'skip', save: 'like',
      qualified: 'complete', partial: 'partial',
    };
    const saved: { key: string; kind: MoodKind; ts: number }[] = [];
    for (const r of this.store.feedback()) {
      const kind = kinds[r.kind];
      if (!kind || now - r.ts > MOOD.maxAgeS || String(r.origin ?? '').startsWith('import:') || !r.track) continue;
      const t = r.track as Dict;
      saved.push({ key: r.key, kind, ts: r.ts });
      signals.push({ key: r.key, kind, ts: r.ts, tags: resolved(t), vector: this.moodVector(t), listened: r.listened, duration: r.duration ?? (typeof t['duration'] === 'number' ? (t['duration'] as number) : null) });
    }
    for (const r of this.moodLog()) {
      const t = r['track'] as Dict | undefined;
      const ts = Number(r['ts']);
      if (!t?.['key'] || now - ts > MOOD.maxAgeS) continue;
      const key = String(t['key']);
      const kind = r['kind'] as MoodKind;
      if (saved.some((s) => s.key === key && s.kind === kind && Math.abs(s.ts - ts) <= 600)) continue;
      signals.push({ key, kind, ts, tags: resolved(t), vector: this.moodVector(t) });
    }
    return signals;
  }

  private moodManualNow: MoodManual | null | undefined;
  /** MOOD-SET-001: the mood the listener set by hand, while it stands (a lock until unlocked; a set mood 90 minutes). */
  private moodManual(now: number): MoodManual | null {
    if (this.moodManualNow === undefined) this.moodManualNow = readMoodManual(this.store.get<unknown>(MOOD_MANUAL_KEY));
    return standingManual(this.moodManualNow, now);
  }

  /**
   * MOOD-SET-001: the listening mood in force. Locked: exactly what the listener locked (chosen genres, the mood as
   * it stood, or blank) — listening does not move it. Set: the chosen genres and the listening since. Otherwise the
   * mood listening gives.
   */
  private moodInForce(signals: MoodSignal[], now: number, opts: { plan?: MoodPlanVersion; moved?: ReadonlySet<string> } = {}): Mood {
    const manual = this.moodManual(now);
    opts = {
      plan: opts.plan ?? (this.settings()['mood_plan'] === 'v1' ? 'v1' : 'v2'),
      moved: opts.moved ?? new Set(this.moodMoved),
    };
    if (!manual) {
      const mood = buildMood(signals, now, opts);
      // Only refine a single broad family. Direct session evidence and
      // manual choices always win, and these hints never create plays.
      if (opts.plan === 'v2' && mood.pos.mains.size === 1 && mood.leading.length === 1 &&
          ![...mood.pos.subs.keys()].some(k => k.startsWith('sub:'))) {
        const hint = this.preferences().colours.find(c => c.score >= 1.5 &&
          mood.pos.mains.has('family:' + familyOf(c.name)) && !mood.neg.subs.has('sub:' + c.name));
        if (hint) {
          mood.pos.subs.set('sub:' + hint.name, mood.pos.weight * 0.4);
          mood.leading.push(hint.label);
        }
      }
      return mood;
    }
    if (manual.locked) return lockedMood(manual, buildMood(signals.filter((s) => s.kind === 'dislike'), now, opts), opts.plan ?? 'v2');
    return buildMood(signalsWithManual(signals, manual), now, opts);
  }

  /** MOOD-SET-001: genres the listener chose lead the colours discovery asks the services for. */
  /** Compute the listener side once per run. Candidate evidence can improve
   * between partial, metadata and audio passes, so read it at scoring time. */
  private currentDiscoveryMood(settings: Dict): Mood | null {
    if (settings['mood_queue'] === false || settings['rank_v2'] === false) return null;
    const now = unixNow();
    const signals = this.moodSignals(now, t => moodTags(characteristicsOf(t, null) as never));
    if (this.liveMood && now - this.liveMood.ts < MOOD.halfLifeS) signals.push(this.liveMood);
    const mood = this.moodInForce(signals, now);
    return mood.confidence ? mood : null;
  }

  private discoveryMood(settings: Dict, mood = this.currentDiscoveryMood(settings)): E.Context['sessionFit'] {
    if (!mood) return undefined;
    const tagsFor = this.tagReader();
    const cached = new WeakMap<E.Track, { tags: string; vector: Float64Array | undefined; value: number | null }>();
    return (track, vector) => {
      // Avoid giving a song credit twice for a genre borrowed from a seed.
      const genres = tagsFor(track).map(t => t.name);
      const tags = genres.join('\n');
      let hit = cached.get(track);
      if (!hit || hit.tags !== tags || hit.vector !== vector) {
        const { m, d } = moodMatch({ key: track.key, tags: moodTags({ genres }), vector: vector ?? null }, mood);
        hit = { tags, vector, value: m === null ? null : Math.max(0, m - MOOD.dislikePenalty * d) };
        cached.set(track, hit);
      }
      return hit.value === null ? null : { value: hit.value, confidence: mood.confidence };
    };
  }

  private moodColours(colours: Colour[]): Colour[] {
    const manual = this.moodManual(unixNow());
    if (!manual?.genres.length || this.settings()['mood_queue'] === false) return colours;
    const mine = manualColours(manual.genres, Math.max(0, ...colours.map((c) => c.score)));
    const names = new Set(mine.map((c) => c.name));
    return [...mine, ...colours.filter((c) => !names.has(c.name))];
  }

  private moodManualState(): Dict {
    const now = unixNow();
    const tagsOf = (t: Dict) => moodTags(characteristicsOf(t, null) as never);
    const version: MoodPlanVersion = this.settings()['mood_plan'] === 'v1' ? 'v1' : 'v2';
    return { ...moodState(this.moodManual(now), this.moodInForce(this.moodSignals(now, tagsOf), now, { plan: version })), following: this.settings()['mood_queue'] !== false } as unknown as Dict;
  }

  /** MOOD-SET-001: set, lock, unlock or blank the mood. Body: { genres?, locked?, blank?, auto? }. */
  private async setMoodManual(body: Dict): Promise<LocalResponse> {
    const now = unixNow();
    const tagsOf = (t: Dict) => moodTags(characteristicsOf(t, null) as never);
    const live = this.moodInForce(this.moodSignals(now, tagsOf), now);
    const next = applyMoodPatch(this.moodManual(now), body, live, now);
    this.liveMood = null;
    this.moodManualNow = next;
    await this.store.put(MOOD_MANUAL_KEY, next);
    return ok(this.moodManualState());
  }

  /** For tests: the signals the mood is built from right now. */
  moodSignalsForTest(): { key: string; kind: string }[] {
    return this.moodSignals(unixNow(), (t) => moodTags(characteristicsOf(t, null) as never)).map((s) => ({ key: s.key, kind: s.kind }));
  }

  /** The measured sound of a song, when the app has analysed it (full song first, then the preview). */
  private moodVector(t: Dict): Float32Array | null {
    const did = t['dz_preview_id'] || t['dz_id'] || (t['provider'] === 'deezer' ? t['platform_id'] : null);
    return this.store.vectorGet(songVectorKey(String(t['key'] ?? '')), A.MODEL_ID, A.PREPROCESS_ID)
      ?? (did ? this.store.vectorGet(`deezer:${did}`, A.MODEL_ID, A.PREPROCESS_ID) : null);
  }

  /**
   * MOOD-QUEUE-001: the order the songs still to come should play in for the current listening mood.
   * Body: `upcoming` (the movable songs, engine order: {track, characteristics?}), `shown` (their keys
   * as on screen now), `current` (the song playing: {track, characteristics?}). The caller decides
   * what may move (played, current and hand-added songs never do; albums and saved lists only with
   * shuffle on). Off in Settings = the order given, unchanged.
   */
  private mood(body: Dict): LocalResponse {
    const settings = this.settings();
    const list = (Array.isArray(body['upcoming']) ? (body['upcoming'] as Dict[]) : []).slice(0, MOOD_ROW_LIMIT)
      .filter((u) => u && typeof u === 'object' && typeof (u['track'] as Dict | undefined)?.['key'] === 'string');
    const keys = list.map((u) => String((u['track'] as Dict)['key']));
    const scoring = body['scoreOnly'] === true;
    if (!scoring) this.liveMood = null;
    const scoreRows = (Array.isArray(body['score']) ? (body['score'] as Dict[]) : []).slice(0, MOOD_ROW_LIMIT)
      .filter(u => u && typeof (u['track'] as Dict | undefined)?.['key'] === 'string');
    const tagsFor = this.tagReader();
    const tasteScores: Record<string, number> = Object.create(null);
    if (scoring && scoreRows.length) {
      const blend = settings['rank_v2'] !== false ? this.taste2() : null;
      const legacy = blend ? null : this.taste();
      for (const row of scoreRows) {
        const track = row['track'] as Dict;
        const features = { tags: tagsFor(track), bpm: row['characteristics']?.bpm ?? track['bpm'] ?? null };
        const rating = blend ? tasteFit2(features, blend) : tasteFit(features, legacy);
        if (rating) tasteScores[track['key']] = rating.value;
      }
    }
    const scores = scoring ? { tasteFit: tasteScores } : {};
    if (settings['mood_queue'] === false) return ok({ ...scores, order: keys, changed: false, moved: [], off: true, leading: [], confidence: 0 });
    // CAR-MOOD-001: the car's press, sent with the question while the phone app is closed.
    const sig = body['signal'] as Dict | undefined;
    const sigTrack = sig?.['track'] as Dict | undefined;
    if (!scoring && sigTrack && typeof sigTrack['key'] === 'string' && CAR_MOOD_KINDS.has(String(sig!['kind']))) this.noteMood(sigTrack, String(sig!['kind']) as MoodKind);
    const now = unixNow();
    const tagsOf = (t: Dict, c?: Dict | null) => {
      const info = c?.family || c?.subgenre || c?.families?.length || c?.genres?.length || c?.styles?.length ? c : characteristicsOf(t, null);
      return moodTags({ ...info, styles: [...(info.styles ?? []), ...tagsFor(t).map(tag => tag.name)] });
    };
    const signals = this.moodSignals(now, tagsOf);
    if (scoring && this.liveMood && now - this.liveMood.ts < MOOD.halfLifeS) signals.push(this.liveMood);
    const cur = body['current'] as Dict | undefined;
    const curTrack = cur?.['track'] as Dict | undefined;
    // WP6 (M2, D2): the page sends the seconds of the song playing heard so far (`current.heard`); v2 ramps on it.
    const heard = Number(cur?.['heard']);
    if (!scoring && curTrack?.['key']) {
      const signal: MoodSignal = { key: String(curTrack['key']), kind: 'current', ts: now,
        tags: tagsOf(curTrack, cur?.['characteristics']),
        vector: this.moodVector(curTrack), listened: Number.isFinite(heard) ? heard : 0 };
      signals.push(signal);
      if (heard > 0 && Number.isFinite(heard)) this.liveMood = signal;
    }
    // WP6 (setting mood_plan, default 'v2'): 'v1' is the old order, one switch away.
    const version: MoodPlanVersion = settings['mood_plan'] === 'v1' ? 'v1' : 'v2';
    const mood = this.moodInForce(signals, now, { plan: version, moved: new Set(this.moodMoved) });
    const cands: MoodCandidate[] = list.map((u) => {
      const t = u['track'] as Dict;
      const score = Number(u['score']);
      const artists = t['artists'];
      const artist = Array.isArray(artists) && artists.length ? String(artists[0]) : typeof t['artist'] === 'string' ? (t['artist'] as string) : '';
      return { key: String(t['key']), tags: tagsOf(t, u['characteristics'] as Dict | undefined), vector: this.moodVector(t), artist, score: u['score'] != null && Number.isFinite(score) ? score : null };
    });
    const shown = Array.isArray(body['shown']) ? (body['shown'] as unknown[]).slice(0, MOOD_ROW_LIMIT).map(String) : undefined;
    const adventurous = Number(settings['adventurous'] ?? 1.0);
    // 0.20.19: mood lead first, then the run cap from row 13 on (see mood-queue.ts moodOrderV2).
    const lead = settings['mood_lead'] !== false;
    const rl = Number(settings['genre_run_limit']);
    const runLimit = Number.isFinite(rl) ? rl : 8;
    const plan = moodOrder(cands, mood, Number.isFinite(adventurous) ? adventurous : 1.0, { shown, version, lead, runLimit });
    // WP6 (M1): a finished song the mood moved in a recent plan counts 1 instead of 2.
    if (!scoring && plan.changed) this.moodMoved = [...this.moodMoved.filter((k) => !plan.moved.includes(k)), ...plan.moved].slice(-MOOD.movedKeep);
    // MOOD-SHUFFLE-001: how well each song fits, for the shuffle's weighted pick. `score` adds songs that
    // may not move (hand-added, or a list played in shuffle) but are still picked from.
    const extra = scoreRows
      .filter((u) => !keys.includes(String((u['track'] as Dict)['key'])))
      .map((u) => { const t = u['track'] as Dict; return { key: String(t['key']), tags: tagsOf(t, u['characteristics'] as Dict | undefined), vector: this.moodVector(t) }; });
    const { fit } = moodFit([...cands, ...extra], mood);
    return ok({ ...plan, ...scores, fit, leading: mood.leading, confidence: round(mood.confidence, 2), manual: moodState(this.moodManual(now), mood) });
  }

  /** Songs the catalogue gave no tempo for get the one measured from their preview, when there is one. */
  private fillMeasuredBpm(list: Dict[]): void {
    for (const sv of list) {
      if (sv['bpm']) continue;
      const did = sv['dz_preview_id'] || sv['dz_id'] || (sv['provider'] === 'deezer' ? sv['platform_id'] : null);
      const m = did ? this.store.get<number>(`bpm:${did}`) : undefined;
      if (typeof m === 'number' && m > 0) {
        sv['bpm'] = m;
        sv['bpm_measured'] = true;
      }
    }
  }

  /** Rebuild the live pool after an app restart from what the last finished run stored. */
  private restorePool(): { cands: Dict[]; ctx: E.Context; job: Job } | null {
    const saved = this.store.get<Dict>('last_pool');
    if (!saved || !Array.isArray(saved['cands']) || !Array.isArray(saved['seeds'])) return null;
    let cfg;
    try {
      cfg = engineWithWeights(saved['weights'] ?? undefined);
    } catch {
      cfg = DEFAULT_ENGINE;
    }
    const cands = saved['cands'] as Dict[];
    const seeds = saved['seeds'] as Dict[];
    this.fillMeasuredBpm([...seeds, ...cands]);
    const vectors = new Map<string, Float64Array>();
    for (const sv of [...seeds, ...cands]) {
      const did = sv['dz_preview_id'] || sv['dz_id'] || (sv['provider'] === 'deezer' ? sv['platform_id'] : null);
      // Same order as the discovery path: the full song wins over the 30-second preview.
      const v =
        this.store.vectorGet(songVectorKey(String(sv['key'])), A.MODEL_ID, A.PREPROCESS_ID) ??
        (did ? this.store.vectorGet(`deezer:${did}`, A.MODEL_ID, A.PREPROCESS_ID) : null);
      if (v) vectors.set(sv['key'], Float64Array.from(v));
    }
    const related = new Map<string, Set<string>>(((saved['related'] as [string, string[]][]) ?? []).map(([k, v]) => [k, new Set(v)]));
    const es = E.normaliseSettings((saved['settings'] as Dict) ?? {});
    const saveBand = saved['era_band'] as EraBand | null | undefined;
    const ctx: E.Context = {
      seeds: seeds as never, vectors, relatedArtists: related, feedback: E.buildFeedback([], unixNow(), cfg), impressions: {}, settings: es, now: new Date(), cfg,
      popSignal: this.popSignal(),
      // ERA-FIT-001: a restored pool keeps the period of the run that built it; a pool saved before this existed has
      // none, and the next run writes one.
      eraBand: saveBand && typeof saveBand.from === 'number' && typeof saveBand.to === 'number' ? saveBand : null,
    };
    // SIZE-RESTART-001: size the restored pool from the cached follower counts of the run that built it.
    const savedRef = Number(saved['size_ref'] ?? 0);
    const restoredFit = this.cachedSizeFit(Number.isFinite(savedRef) && savedRef > 0 ? Math.round(savedRef) : null);
    if (restoredFit) ctx.artistFit = restoredFit;
    const job = new Job('restored');
    const last = this.store.get<Dict>('last_result');
    if (last) {
      job.sources = (last['sources'] as never) ?? {};
      job.audio = (last['audio'] as never) ?? {};
    }
    return { cands, ctx, job };
  }

  // ---- feedback ------------------------------------------------------------------------
  private async feedback(body: Dict): Promise<LocalResponse> {
    const kind = String(body['kind']);
    if (!FEEDBACK_KINDS.has(kind)) return fail(400, 'unknown feedback kind');
    const t: Dict = body['track'] ?? {};
    const key = t['key'];
    if (!key) return fail(400, 'track.key required');
    if (kind.startsWith('un')) return ok({ removed: this.store.removeFeedback(key, [kind.slice(2)]) });
    const eventId = String(body['event_id'] ?? '').slice(0, 80);
    if (!eventId) return fail(400, 'event_id required (used to deduplicate)');
    const listened = body['listened'] ?? null;
    if (['complete', 'skip', 'partial', 'replay'].includes(kind) && (listened === null || !(Number(listened) >= 0 && Number(listened) <= 3600))) return fail(400, 'playback events need the listened duration');
    // RADIO-TASTE-001: a radio programme is not a song; whatever reports it, nothing is learned from it.
    if (t['kind'] === 'radio-programme' && FEEDBACK_KINDS.has(kind)) return ok({ recorded: false, duplicate: false });
    const onRadio = body['medium'] === 'radio';
    // The phone page and the service page can both follow one station. Once the full listen is
    // stored, a late thirty-second note for the same listen is the same listen, not a second one.
    if (onRadio && kind === 'qualified' && this.store.hasFeedback(`${eventId}:full`.slice(0, 80))) return ok({ recorded: false, duplicate: true });
    // REMOVE-FOREVER-001: a like or a star (save) takes back an earlier removal, so the song may come back.
    const takenBack = kind === 'like' ? this.store.removeFeedback(key, ['dislike', 'hide']) : kind === 'save' ? this.store.removeFeedback(key, ['hide']) : 0;
    // REMOVE-FOREVER-001 + WP1: taking a removal back is an explicit membership change, so the song returns to the
    // saved queue here (a re-rank itself only reorders the queue and never adds a song).
    if (takenBack > 0) await this.restoreRemoved(String(key));
    if (kind === 'dislike') this.store.removeFeedback(key, ['like']);
    const artist = (t['artists'] as string[] | undefined)?.[0]?.toLowerCase() ?? '';
    // v2 telemetry: optional, validated, stored alongside the event (old callers simply omit it).
    const num = (x: unknown, lo: number, hi: number): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? x : null);
    const str = (x: unknown, allowed?: string[]): string | null => (typeof x === 'string' && x.length > 0 && x.length <= 64 && (!allowed || allowed.includes(x)) ? x : null);
    const meta = {
      duration: num(body['duration'], 1, 36000),
      coverage: num(body['coverage'], 0, 36000),
      medium: str(body['medium'], ['preview', 'full', 'embed', 'radio']),
      session: str(body['session']),
      origin: str(body['origin']),
      confidence: num(body['confidence'], 0, 1),
    };
    const hasMeta = Object.values(meta).some((v) => v !== null);
    // RADIO-TASTE-001: one radio listen is one event, kept at its fullest. Most of the song heard
    // replaces the thirty-second note; a later report of the same full listen with more heard
    // replaces the earlier one. The listen keeps the time it happened.
    let heardAt: number | undefined;
    // LISTEN-TIME-001: a listen that happened while the app was closed (the car, the screen off) is reported when the
    // app wakes. The engine says when it really happened, and the day it happened is what v2's per-day collapse and
    // the decay read, so the event keeps its own time. A time in the future or older than a year is not a listen.
    const at = num(body['at'], unixNow() - 365 * 86400, unixNow() + 300);
    if (at !== null) heardAt = Math.round(at);
    if (onRadio && kind === 'complete') {
      const same = { key: String(key), medium: 'radio' };
      const replaces = typeof body['supersedes'] === 'string' ? body['supersedes'].slice(0, 80) : '';
      const earlier = this.store.hasFeedback(eventId)
        ? (meta.coverage !== null ? this.store.replaceFeedback(eventId, { ...same, kind: 'complete', coverageBelow: meta.coverage - 1 }) : null)
        : (replaces ? this.store.replaceFeedback(replaces, { ...same, kind: 'qualified' }) : null);
      heardAt = earlier?.ts;
    }
    const known = this.knownTracks().get(String(key));
    const stored = cleanTrack(t['album'] ? t : withAlbumOf(t, known));
    // Sync carries this row to other devices, so keep the genres and tempo the app already knows
    // about the song with it; a linked browser starts with an empty memory store and cannot fill
    // them from local catalogue state like the device that recorded the play can.
    if (known && !statedTags(stored).length && Array.isArray(known['tags'])) stored['tags'] = known['tags'];
    if (known && (stored['bpm'] === null || stored['bpm'] === undefined) && known['bpm'] !== null && known['bpm'] !== undefined) stored['bpm'] = known['bpm'];
    if (known && (!stored['album'] || stored['album'] === known['album']) && !stored['release'] && known['release']) stored['release'] = known['release'];
    const added = await this.store.addFeedback(eventId, key, kind, artist, stored, listened === null ? null : Number(listened), heardAt, hasMeta ? meta : undefined);
    // REMOVE-FOREVER-001: a removed song leaves the saved queue too, so it is not there after a restart.
    if (kind === 'hide' || kind === 'dislike') {
      const last = this.store.get<Dict>('last_result');
      const items = (last?.['items'] ?? []) as Dict[];
      const rest = items.filter((x) => String((x['track'] as Dict | undefined)?.['key']) !== String(key));
      if (last && rest.length !== items.length) await this.store.put('last_result', { ...last, items: rest.map((x, i) => ({ ...x, rank: i + 1 })), count: rest.length });
    }
    return ok({ recorded: added, duplicate: !added });
  }

  /** Put a song whose removal was taken back into the saved queue again, from the pool, at the end. */
  private async restoreRemoved(key: string): Promise<void> {
    const last = this.store.get<Dict>('last_result');
    if (!last) return;
    const items = (last['items'] ?? []) as Dict[];
    if (items.some((x) => String((x['track'] as Dict | undefined)?.['key']) === key)) return;
    const cand = (this.pool ?? this.restorePool())?.cands.find((c) => String(c['key']) === key);
    if (!cand) return;
    const rest = [...items, { track: cleanTrack(cand as never), rank: items.length + 1, reasons: [], playback: playbackFor(cand as never) }];
    await this.store.put('last_result', { ...last, items: rest, count: rest.length });
  }

  /** Import a parsed history file: pre-validated events from engine/import.ts, original timestamps kept. */
  private async importAlgorithmData(body: Dict | null | undefined): Promise<LocalResponse> {
    let data;
    try { data = validateAlgorithmData(body); } catch (e) { return fail(400, (e as Error).message); }
    const counts = await mergeAlgorithmData(this.store, data);
    return ok(counts);
  }

  private async removeImports({source,playlists}:{source?:unknown;playlists?:unknown}):Promise<LocalResponse> {
    if((source!=='youtube' && source!=='spotify') || typeof playlists!=='boolean')return fail(400,'Choose a listening source.');
    const settings=this.store.get<Dict>('settings')??{};
    const pauses=importPauses(settings.import_pauses);
    pauses[source]=playlists||pauses[source]==='all'?'all':'history';
    settings.import_pauses=pauses;
    settings.listening_targets={...listeningTargets(settings.listening_targets),[source]:[]};
    const events=this.store.feedback();
    const forgotten=events.filter(e=>e.origin===importOrigins[source]);
    const ids=new Set(forgotten.map(e=>e.event_id));
    const keys=new Set(forgotten.map(e=>e.key));
    const lists=this.storedPlaylists();
    const keep=lists.filter(list=>!playlists||playlistSource(list.id)!==source);
    const retained=new Set(keep.flatMap(list=>list.entries.map(e=>e.key)));
    const writes:[string,unknown][]=[['settings',settings]];
    if(keep.length!==lists.length){
      const held=this.store.get<Dict>(LIST_TRACKS_KEY)??{};
      for(const list of lists)if(!keep.includes(list))for(const {key} of list.entries){
        keys.add(key);
        if(!retained.has(key))delete held[key];
      }
      writes.push(['playlists',keep],[LIST_TRACKS_KEY,held]);
    }
    // A local play and a different service can refer to the same recording.
    for(const e of events)if(!ids.has(e.event_id))retained.add(e.key);
    const meta=this.store.get<Dict>(IMPORT_META_KEY);
    if(meta){
      for(const key of keys)if(!retained.has(key))delete meta[key];
      writes.push([IMPORT_META_KEY,meta]);
    }
    await this.store.putBatch(writes);
    // Keep the sync cursor intact. Its prior event IDs and playlist hashes
    // let the next exchange propagate only these removals to linked devices.
    this.store.dropSyncedEvents(ids);
    await this.store.flush();
    if(keep.length!==lists.length)this.playlistsChanged();
    this.store.drop('last_pool');
    this.pool=null;
    return ok({signals:ids.size,playlists:lists.length-keep.length,listening_targets:settings.listening_targets,import_pauses:pauses});
  }

  private async importHistory(body: Dict): Promise<LocalResponse> {
    const events = body['events'];
    if (!Array.isArray(events) || events.length === 0) return fail(400, 'events[] required (parse the file with engine/import first)');
    if (events.length > 2500) return fail(400, 'too many events in one call (cap 2500)');
    let recorded = 0;
    let duplicates = 0;
    const pauses=importPauses(this.settings().import_pauses);
    let paused=0;
    const now = unixNow();
    for (const raw of events) {
      const e = raw as Dict;
      const eventId = String(e['event_id'] ?? '').slice(0, 80);
      const key = String(e['key'] ?? '');
      const kind = String(e['kind'] ?? '');
      const ts = Number(e['ts']);
      // imports may only carry playback kinds; explicit judgements stay a live-user action
      if (!eventId.startsWith('imp-') || !key || key.length > 512 || !['complete', 'skip', 'qualified'].includes(kind)) continue;
      if (!Number.isFinite(ts) || ts <= 0 || ts > now + 86400) continue;
      const origin = e['origin'];
      if (origin !== 'import:spotify' && origin !== 'import:listenbrainz' && origin !== 'import:youtube-music') continue;
      if ((origin===importOrigins.spotify && pauses.spotify)||(origin===importOrigins.youtube && pauses.youtube)) {
        paused++;
        continue;
      }
      const listened = typeof e['listened'] === 'number' && Number.isFinite(e['listened']) ? Math.max(0, Math.min(36000, e['listened'])) : null;
      const confidence = typeof e['confidence'] === 'number' ? Math.max(0, Math.min(1, e['confidence'])) : 0.6;
      const track = { key, title: String(e['title'] ?? '').slice(0, 300), artists: [String(e['artist'] ?? '').slice(0, 300)] };
      const added = await this.store.addFeedback(eventId, key, kind, track.artists[0]!.toLowerCase(), track, listened, ts, { duration: null, medium: null, session: null, origin, confidence });
      if (added) recorded += 1;
      else duplicates += 1;
    }
    await this.store.flush();
    return ok({ recorded, duplicates, skipped: events.length - recorded - duplicates - paused, ...(paused ? {paused} : {}) });
  }

  private feedbackState(): Dict {
    return { ...this.store.feedbackFlags(), taste: tasteSummary(this.taste()) };
  }

  /** Saved plays with each hip-hop artist's remembered subgenres added to a track that only names the family. */
  private tagReader() {
    return listenerTags(
      this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY) ?? {},
      this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {},
      this.store.get<Record<string, Dict>>(IMPORT_META_KEY) ?? {},
      this.store.get<Dict>('last_result')?.['items'] ?? [],
    );
  }

  private historyMemo?: { version: number; rows: FeedbackRow[] };

  private scoringRows(): FeedbackRow[] {
    return algorithmHistory(this.store.feedback(), this.store.peek<Dict>('settings') ?? {});
  }

  private historyRows(): FeedbackRow[] {
    if (this.historyMemo?.version === this.store.version) return this.historyMemo.rows;
    const tagsFor = this.tagReader();
    // IMPORT-GENRES-002: an imported play carries a title, an artist and a time — no genres, no tempo, no release
    // date — so thousands of them taught nothing. A row with nothing to teach borrows it from what the app already
    // knows about that exact song (the catalogue the queue cached, a playlist's copy, the background import
    // lookup's own answers). No network, and never over the top of what the row itself recorded.
    const known = this.knownTracks();
    const imported = this.store.get<Record<string, Dict>>(IMPORT_META_KEY) ?? {};
    const fill = (t: Dict, key: string): Dict => {
      // A catalogue copy carried through `knownTracks` may itself be the row's own blank copy, so the import
      // lookup's own answer is preferred whenever it is the one that actually states a genre.
      const cat = known.get(key);
      const found = imported[key];
      const better = found && statedTags(found).length ? found : cat && statedTags(cat).length ? cat : (cat ?? found);
      if (!better) return t;
      const out = { ...t };
      if (!statedTags(t).length) {
        const tags = Array.isArray(better['tags']) ? (better['tags'] as unknown[]) : [];
        if (tags.length) out['tags'] = tags;
      }
      if (out['bpm'] === null || out['bpm'] === undefined) {
        if (better['bpm'] !== null && better['bpm'] !== undefined) out['bpm'] = better['bpm'];
      }
      if (!out['release'] && better['release']) out['release'] = better['release'];
      return out;
    };
    const rows = this.scoringRows().map(r => {
      if (!r.track) return r;
      const track = fill(r.track, r.key);
      const tags = tagsFor(track);
      return { ...r, track: tags.length || track['tags']?.length ? { ...track, tags } : track };
    });
    this.historyMemo = { version: this.store.version, rows };
    return rows;
  }

  /** For tests: the rows taste is built from, after the history has borrowed what the app knows (IMPORT-GENRES-002). */
  tasteRowsForTest(): { key: string; kind: string; tags: { name: string }[]; bpm: number | null }[] {
    return this.historyRows().map((r) => ({
      key: r.key, kind: r.kind,
      tags: (Array.isArray((r.track as Dict | null)?.['tags']) ? ((r.track as Dict)['tags'] as { name: string }[]) : []),
      bpm: ((r.track as Dict | null)?.['bpm'] as number | null) ?? null,
    }));
  }

  /** For tests: how many stored judgements taste counts as evidence at all (TASTE-EVIDENCE-001). */
  tasteEvidenceForTest(): { rows: number; informative: number } {
    const t = this.taste();
    return { rows: this.store.feedback().length, informative: t.informative };
  }

  /** The listening taste as of now, from every stored playback and feedback event. */
  /**
   * NEXT-FAV-COLD-001: the artists a Find my next favorite with no starting song begins from — the listener's
   * starred artists, then the artists their listening says they like, then their taste map's colours. Run-only:
   * nothing here is written into the starting songs or the starred list.
   */
  private rotatedStars(): FavArtist[] {
    const stars = this.favArtists();
    if (stars.length <= FAV_PER_RUN) return stars;
    const start = Math.max(0, Math.trunc(Number(this.store.get(TASTE_CURSOR_KEY) ?? 0))) % stars.length;
    return stars.slice(start).concat(stars.slice(0, start));
  }

  private coldStarters(want = FAV_PER_RUN): ColdStarter[] {
    const settings = this.settings();
    const rows = this.historyRows();
    const profile = settings['rank_v2'] !== false ? this.preferences(rows) : null;
    const focus = moodFocus(this.currentDiscoveryMood(settings));
    const tagsFor = this.tagReader();
    const stars = this.rotatedStars().filter(a => !focus || matchFamily(tagsFor({ artists: [a.name] }), focus) !== false);
    const colours = discoveryColours(this.moodColours(this.colourList(this.taste(rows))), profile?.colours ?? [], focus);
    const blocked = new Set(rows.filter(r => r.kind === 'hide' || r.kind === 'dislike').map(r => r.key));
    return coldStarters({
      starred: stars.map(a => a.name),
      rows: rows.filter(r => !blocked.has(r.key) && (!focus || (r.track && matchFamily(tagsFor(r.track), focus) !== false))),
      // Use the requested styles for reference artists. Their broader
      // genre remains available through the separate chart search.
      colours: focus?.subs.length ? colours.filter(c => focus.subs.some(s => s.name === c.name)) : colours,
      now: unixNow(),
      cursor: Math.max(0, Math.trunc(Number(this.store.get(TASTE_CURSOR_KEY) ?? 0))),
    }, want);
  }

  private colourList(taste: TasteProfile): Colour[] {
    const sum = tasteSummary(taste);
    const list = (sum?.['genres'] ?? []) as { name: string; label: string; score: number }[];
    return list.filter((g) => g.score > 0).map((g) => ({ name: g.name, label: g.label || g.name, score: g.score }));
  }

  private preferencesMemo?: { version: number; at: number; value: ReturnType<typeof listenerPreferences> };

  private preferences(rows = this.historyRows()) {
    const now = unixNow();
    if (this.preferencesMemo?.version === this.store.version && now - this.preferencesMemo.at < 60) return this.preferencesMemo.value;
    const held = this.store.get<Record<string, Dict>>(LIST_TRACKS_KEY) ?? {};
    const library = algorithmPlaylists(this.storedPlaylists(), this.store.peek<Dict>('settings') ?? {})
      .flatMap(list => list.entries.map(e => held[e.key]).filter((t): t is Dict => !!t));
    const value = listenerPreferences(rows, this.favArtists().map(a => a.name), this.tagReader(), now, library);
    this.preferencesMemo = { version: this.store.version, at: now, value };
    return value;
  }

  taste(rows = this.historyRows()): TasteProfile {
    const events = rows.map((r) => ({ key: r.key, kind: r.kind, ts: r.ts, track: r.track }));
    const taste = buildTaste(events, unixNow());
    // Only summaries need the chart. Ranking itself stays independent of presentation.
    let mix: ReturnType<typeof listeningMix> | undefined;
    return { ...taste, get listening() { return mix ??= listeningMix(events); } };
  }

  /** v2 three-horizon taste (long / recent / this session), confidence-aware. */
  taste2(history = this.historyRows()): TasteBlend {
    const rows = history.map((r) => ({
      key: r.key, kind: r.kind, ts: r.ts, track: r.track,
      event_id: r.event_id, medium: r.medium ?? null, confidence: r.confidence ?? null, session: r.session ?? null,
    }));
    // TASTE-SESSION-001: the live session is the one the page stamped on the newest recent judgement.
    return buildTasteBlend(rows, unixNow(), liveSession(rows, unixNow()));
  }

  /** Everything the recommender tracks and how it uses it, for the "Your profile" screen. */
  private profile(): Dict {
    const settings = this.settings();
    const cfg = { ...engineFromSettings(settings), queueSize: Number(settings['queue_size'] ?? DEFAULT_ENGINE.queueSize) };
    const now = unixNow();
    return buildProfile({
      events: this.historyRows(),
      seeds: this.store.seeds() as Dict[],
      settings,
      impressions: this.store.impressions(now - cfg.exposureWindowDays * 86400),
      lastResult: this.store.get<Dict>('last_result') ?? null,
      poolSize: this.pool?.cands.length ?? ((this.store.get<Dict>('last_pool')?.['cands'] as Dict[] | undefined)?.length ?? null),
      vectors: this.store.vectorCount(),
      cfg,
      nowTs: now,
    });
  }

  private async impressions(body: Dict): Promise<LocalResponse> {
    const keys = ((body['keys'] as unknown[]) ?? []).map((k) => String(k).slice(0, 300)).slice(0, 60);
    if (keys.length) await this.store.addImpressions(keys);
    return ok({ recorded: keys.length });
  }

  private saved(): Dict {
    const rows = this.store.feedback();
    const removed = new Set(rows.filter((r) => r.kind === 'dislike').map((r) => r.key));
    const seen = new Set<string>();
    const items: Dict[] = [];
    for (const r of [...rows].reverse()) {
      if ((r.kind === 'like' || r.kind === 'save') && !seen.has(r.key) && !removed.has(r.key) && r.track) {
        seen.add(r.key);
        items.push({ track: r.track, kind: r.kind, ts: r.ts });
      }
    }
    // TAGS-ALWAYS-001 (owner, 2026-11-19): every saved row shows its genres and subgenres, worked out as
    // a Discover row's are: the song's own tags (or a fresher copy's, or ones looked up for it), then
    // what genre-fill estimates for what it still lacks. Songs with no stated genre are looked up once.
    const fresher = this.knownTracks();
    const found = this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {};
    const known = this.knownGenres();
    const placed = items.map((x) => {
      const t = x['track'] as Dict;
      const key = String(t['key']);
      const own = statedTags(t).length ? (t['tags'] as Tag[]) : statedTags(fresher.get(key) ?? {}).length ? (fresher.get(key)!['tags'] as Tag[]) : found[key]?.length ? found[key]! : known(t);
      return { ...x, track: this.withDate(own.length ? { ...t, tags: own } : t) };
    });
    const fill = this.genreFiller(placed);
    if (placed.some((x) => this.savedWants(x['track'] as Dict))) this.kickSavedGenres();
    return { items: placed.map((x) => ({ ...x, characteristics: fill(x['track'] as Dict, characteristicsOf(x['track'] as Dict, null)) })) };
  }

  /**
   * TAGS-ALWAYS-001 (owner, 2026-11-19: "all music should be tagged"): genres for songs shown outside the
   * lists the engine keeps, such as search results. What is already known is used at once; up to ten songs
   * nothing knows are looked up per request (each once a day, inside the allowance) and remembered like saved songs.
   */
  private async genresFor(tracks: Dict[]): Promise<Dict> {
    const found = () => this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {};
    const known = this.knownGenres();
    const tagged = (t: Dict): Dict => {
      if (statedTags(t).length) return this.withDate(t);
      const own = found()[String(t['key'])] ?? known(t);
      return this.withDate(own.length ? { ...t, tags: own } : t);
    };
    const list = tracks.filter((t) => t && typeof t === 'object' && t['key'] && t['kind'] !== 'radio-programme').slice(0, 30).map((t) => cleanTrack(t));
    // Answer at once with what is known; songs nothing knows are looked up in the background and the
    // page asks again (a lookup can take seconds per song on a phone).
    const unknown = list.filter((t) => !statedTags(tagged(t)).length && !this.store.cacheGet(`genretry:${String(t['key'])}`)?.value);
    if (unknown.length) {
      // The queue takes its last entry first: put this list's first row last, so lookups go top down.
      for (const t of [...unknown].reverse()) { const k = String(t['key']); this.genreQueue.delete(k); this.genreQueue.set(k, t); }
      this.kickGenreQueue();
    }
    const rows = list.map((t) => ({ track: tagged(t) }));
    const fill = this.genreFiller(rows, []);
    const items: Record<string, Dict | null> = {};
    const pending = new Set(unknown.map((t) => String(t['key'])));
    // A song still being looked up answers null (the page asks again); one no service knows is
    // estimated from the artist's other rows, the era or the list (GENRE-ALL-001, drawn dashed).
    for (const r of rows) {
      const key = String(r.track['key']);
      items[key] = pending.has(key) ? null : fill(r.track, characteristicsOf(r.track, null) ?? {});
    }
    return { items, pending: [...pending] };
  }

  /** Songs from search results waiting for a genre lookup, newest request last (TAGS-ALWAYS-001). */
  private genreQueue = new Map<string, Dict>();
  private genreQueueRun: Promise<void> | null = null;
  private kickGenreQueue(): void {
    if (this.genreQueueRun) return;
    this.genreQueueRun = (async () => {
      for (let n = 0; n < 60 && this.genreQueue.size; n++) {
        // The newest results first: they are the ones on screen.
        const [key, t] = [...this.genreQueue.entries()].at(-1)!;
        this.genreQueue.delete(key);
        if (this.store.cacheGet(`genretry:${key}`)?.value) continue;
        try {
          const { tags } = await this.lookUpGenres(t, this.backgroundMeter());
          if (tags.length) await this.store.put(SAVED_TAGS_KEY, { ...(this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {}), [key]: tags });
          await this.store.cachePut(`genretry:${key}`, 'metadata', true, 24 * 3600);
        } catch (e) {
          if (e instanceof BudgetExceeded) { this.genreQueue.clear(); return; }
          await this.store.cachePut(`genretry:${key}`, 'metadata', true, 6 * 3600);
        }
      }
    })().catch(() => undefined).finally(() => { this.genreQueueRun = null; });
  }

  /** Resolves once no background genre lookup for search results is running (tests). */
  async genreQueueSettled(): Promise<void> {
    while (this.genreQueueRun) await this.genreQueueRun;
  }

  /** A saved or starting song with no stated genre, or a main genre and no subgenre, not looked up today. */
  private savedWants(t: Dict): boolean {
    const key = String(t['key'] ?? '');
    if (!statedTags(t).length) return !this.store.cacheGet(`genretry:${key}`)?.value;
    if (this.wantsArtist(t) && !this.store.cacheGet(`substry:${key}`)?.value) return true;
    // Still nothing finer once the artist was asked: the year it came out names its era.
    return this.wantsYear(this.withDate(t));
  }

  /** A saved song with the release date looked up for it, when it had none (TAGS-ALWAYS-001). */
  private withDate(t: Dict): Dict {
    if (LocalApi.yearOf(t) || typeof t['year_hint'] === 'number') return t;
    const d = (this.store.get<Record<string, Dict>>(SAVED_DATES_KEY) ?? {})[String(t['key'] ?? '')];
    return d ? { ...t, ...d } : t;
  }

  private savedGenresRun: Promise<void> | null = null;
  private kickSavedGenres(): void {
    if (this.savedGenresRun) return;
    this.savedGenresRun = this.savedGenresLoop().catch(() => undefined).finally(() => { this.savedGenresRun = null; });
  }

  /** Resolves once no background lookup of saved songs' genres is running. */
  async savedGenresSettled(): Promise<void> {
    while (this.savedGenresRun) await this.savedGenresRun;
  }

  /** One saved song at a time; each answer is kept so the next read of Saved shows it. */
  private async savedGenresLoop(): Promise<void> {
    for (let n = 0; n < 200; n++) {
      const items = (this.savedRaw());
      const next = items.find((t) => this.savedWants(t));
      if (!next) return;
      const key = String(next['key']);
      const unplaced = !statedTags(next).length;
      const artistAsk = !unplaced && this.wantsArtist(next) && !this.store.cacheGet(`substry:${key}`)?.value;
      const mark = unplaced ? `genretry:${key}` : artistAsk ? `substry:${key}` : `yeartry:${key}`;
      try {
        if (unplaced) {
          const { tags } = await this.lookUpGenres(next, this.backgroundMeter());
          if (tags.length) await this.store.put(SAVED_TAGS_KEY, { ...(this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {}), [key]: tags });
        } else if (artistAsk) {
          // A main genre and no subgenre: what MusicBrainz's listeners call the artist (GENRE-ALL-001).
          await this.askArtist(next, this.backgroundMeter());
        } else {
          // Still nothing finer: the year the song came out (Deezer), so its era names the subgenre.
          const dated = LocalApi.dated(next, await this.deezerFacts(next, { meter: this.backgroundMeter() }));
          const date = dated['release'] ? { release: dated['release'] } : typeof dated['year_hint'] === 'number' ? { year_hint: dated['year_hint'] } : null;
          if (date) await this.store.put(SAVED_DATES_KEY, { ...(this.store.get<Record<string, Dict>>(SAVED_DATES_KEY) ?? {}), [key]: date });
        }
        await this.store.cachePut(mark, 'metadata', true, mark.startsWith('yeartry') ? 30 * 24 * 3600 : 24 * 3600);
      } catch (e) {
        if (e instanceof BudgetExceeded) return;
        await this.store.cachePut(mark, 'metadata', true, 6 * 3600);
      }
    }
  }

  /** The saved songs' tracks with whatever tags are already known for them (no lookups). */
  private savedRaw(): Dict[] {
    const found = this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {};
    const fresher = this.knownTracks();
    const out: Dict[] = [];
    const seen = new Set<string>();
    const rows = this.store.feedback();
    const removed = new Set(rows.filter((r) => r.kind === 'dislike').map((r) => r.key));
    for (const r of [...rows].reverse()) {
      if ((r.kind !== 'like' && r.kind !== 'save') || !r.track || seen.has(r.key) || removed.has(r.key)) continue;
      seen.add(r.key);
      const t = r.track as Dict;
      const tags = statedTags(t).length ? t['tags'] : statedTags(fresher.get(r.key) ?? {}).length ? fresher.get(r.key)!['tags'] : found[r.key] ?? [];
      out.push(this.withDate({ ...t, tags }));
    }
    // TAGS-ALWAYS-001: starting songs nothing knows the genre of are looked up the same way.
    const known = this.knownGenres();
    for (const s of this.store.seeds() as Dict[]) {
      const key = String(s['key'] ?? '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const tags = statedTags(s).length ? s['tags'] : known(s).length ? known(s) : found[key] ?? [];
      out.push(this.withDate({ ...s, tags }));
    }
    // And the songs of saved lists and albums (imported files have their own lookup; programmes are not songs).
    for (const l of this.storedPlaylists()) for (const e of l.entries) {
      if (seen.has(e.key)) continue;
      const t = fresher.get(e.key);
      if (!t || t['kind'] === 'radio-programme' || t['provider'] === 'imported') continue;
      seen.add(e.key);
      const tags = statedTags(t).length ? t['tags'] : known(t).length ? known(t) : found[e.key] ?? [];
      out.push(this.withDate({ ...t, tags }));
    }
    return out;
  }

  // ---- saved lists ---------------------------------------------------------------------

  private storedPlaylists(): Playlist[] {
    return parsePlaylists(this.store.get('playlists'));
  }

  /** Android Auto needs playback sources and ordering at launch. Genre inference,
   * played counts and scoring belong to the full playlist view on the phone. */
  servicePlaylists(): import('./service-library').ServicePlaylist[] {
    const lists=this.storedPlaylists();
    if(!lists.length)return [];
    const tracks=this.knownTracks();
    return lists.map(({id,name,album,entries})=>({
      id,name,album:album??null,
      items:entries.map(({key})=>({key,track:(tracks.get(key) as QueueTrack|undefined)??null})),
    }));
  }

  /** Every song the listener has actually finished, which is what gates a list's own discovery. */
  /** QUEUE-HEARD-001: songs the listener has heard at least once: finished or skipped, in any session. */
  /** QUEUE-RUNWAY-001: the heard songs for the service's background fill, which must not count them as candidates. */
  heardQueueKeys(): Set<string> { return this.heardKeys(); }

  private heardKeys(): Set<string> {
    // WP3: a partial listen (Next pressed mid-song) is heard too.
    const heard = this.queueStarts();
    for (const r of this.store.feedbackView()) {
      if (r.kind === 'complete' || r.kind === 'skip' || r.kind === 'partial' || r.kind === 'replay') heard.add(r.key);
    }
    return heard;
  }

  private playedKeys(): Set<string> {
    return new Set(this.store.feedback().filter((r) => r.kind === 'complete').map((r) => r.key));
  }

  /**
   * The lists, each with the songs it holds resolved back to tracks. A song whose track was never
   * recorded still counts towards the list's length, so the discovery gate cannot be fooled by it.
   */
  /** START-FAST-001: the saved queue as last worked out, good until anything kept in the store changes. */
  private lastMemo: { at: number; made: number; out: Dict } | null = null;

  /**
   * The saved queue as it is sent. The page and the car side all ask for it as the app opens, one
   * after the other on this one thread, so it is worked out once and each caller is given its own
   * copy. A minute at most, as for the lists: a look-up due to be tried again changes the answer
   * without changing the store.
   */
  private lastQueue(): Dict | null {
    const at = this.store.version;
    const made = unixNow();
    if (this.lastMemo?.at === at && made - this.lastMemo.made < 60) return structuredClone(this.lastMemo.out);
    const r = this.store.get<Dict>('last_result');
    if (!r) { this.lastMemo = null; return null; }
    const out = this.completed(this.withKnownGenres(r));
    this.lastMemo = { at, made, out };
    return structuredClone(out);
  }

  /** PLAYLIST-DELTA-001: the lists as last worked out, good until anything kept in the store changes. */
  private listsMemo: { at: number; made: number; lists: (Dict & { id: string; items: unknown[] })[] } | null = null;

  private playlists(held: Held | null = null): Dict {
    // Reading a large library takes several calls (playlist-delta.ts); they must not each work all of it out again.
    // A minute at most: a look-up that is due to be tried again changes the answer without changing the store.
    const at = this.store.version;
    const made = unixNow();
    if (this.listsMemo?.at === at && made - this.listsMemo.made < 60) return { lists: shapeLists(this.listsMemo.lists, held) };
    const full = this.playlistsNow();
    this.listsMemo = { at, made, lists: full };
    return { lists: shapeLists(full, held) };
  }

  private playlistsNow(): (Dict & { id: string; items: unknown[] })[] {
    const lists = this.storedPlaylists();
    const played = this.playedKeys();
    const byKey = this.knownTracks();
    // IMPORT-GENRES-001: imported songs still waiting for their genres are looked up in the background;
    // opening the app (which reads the lists) starts it, so nothing waits for a song to be queued.
    const wanting = new Set(this.importedWanting().map((t) => String(t['key'])));
    if (wanting.size) this.kickImportedGenres();
    // TAGS-ALWAYS-001 / RADIO-GENRES-001 (owner, 2026-11-19): a list's songs show genres like Saved's do:
    // their own tags, a fresher copy's, ones looked up for them, or what is known of them already.
    const found = this.store.get<Record<string, Tag[]>>(SAVED_TAGS_KEY) ?? {};
    const known = this.knownGenres();
    const withTags = (t: Dict | null): Dict | null => {
      if (!t || t['kind'] === 'radio-programme' || (t['provider'] === 'imported' && !t['catalogue_match'])) return t;
      if (statedTags(t).length) return this.withDate(t);
      const key = String(t['key']);
      const own = found[key]?.length ? found[key]! : known(t);
      return this.withDate(own.length ? { ...t, tags: own } : t);
    };
    if (lists.some((l) => l.entries.some((e) => { const t = withTags(byKey.get(e.key) ?? null); return t && t['kind'] !== 'radio-programme' && t['provider'] !== 'imported' && this.savedWants(t); }))) this.kickSavedGenres();
    return lists.map((l) => {
        const pending = l.entries.filter((e) => wanting.has(e.key)).length;
        const items = l.entries.map((e) => ({ key: e.key, added: e.added, track: withTags(byKey.get(e.key) ?? null), played: played.has(e.key) }));
        return {
          id: l.id,
          name: l.name,
          created: l.created,
          count: l.entries.length,
          unplayed: unplayedCount(l, played),
          discovery_ready: playlistFullyPlayed(l, played),
          album: l.album ?? null,
          items: this.importedCharacteristics(items),
          ...(pending ? { genre_pending: pending } : {}),
        };
      });
  }

  /**
   * IMPORT-GENRES-001 / GENRE-ALL-001: an imported song a confident match placed is shown like any
   * other row: its stated genres, then what genre-fill.ts estimates for what it still lacks (drawn as
   * an estimate). A song with no confident identity gets nothing, so it shows no genre at all.
   */
  private importedCharacteristics<T extends { track: Dict | null }>(items: T[]): T[] {
    // SAVED-GENRES-001: any saved song with stated tags is shown with its genres (GENRE-ALL-001); an
    // imported one only once a confident match confirmed who it is.
    // TAGS-ALWAYS-001: a list song with no stated genre is filled too (drawn as an estimate) once it is known who it is.
    const placed = (t: Dict | null): t is Dict => Boolean(t && t['kind'] !== 'radio-programme' && (t['provider'] !== 'imported' || t['catalogue_match']));
    if (!items.some((x) => placed(x.track))) return items;
    const fill = this.genreFiller(items.filter((x) => x.track) as unknown as Dict[]);
    return items.map((x) => (placed(x.track) ? { ...x, characteristics: fill(x.track, characteristicsOf(x.track, null)) } : x));
  }

  private async savePlaylists(lists: Playlist[]): Promise<void> {
    // The copies of songs held for lists are kept exactly as long as some list holds the song.
    const held = this.store.get<Record<string, Dict>>(LIST_TRACKS_KEY) ?? {};
    const wanted = new Set(lists.flatMap((l) => l.entries.map((e) => e.key)));
    const kept = Object.fromEntries(Object.entries(held).filter(([k]) => wanted.has(k)));
    // Membership and its original Tracks commit together; neither API nor car sees a speculative save.
    await this.store.putBatch([['playlists', lists], [LIST_TRACKS_KEY, kept]]);
    // Only discard our saved browser copy after the final playlist reference is gone.
    for (const key of Object.keys(held)) {
      if (isBrowserSong(key) && !wanted.has(key)) await removeBrowserSong(key).catch(() => {});
    }
    // IMPORT-GENRES-001: a list just saved with imported songs starts their lookup in the background.
    if (this.importedWanting().length) this.kickImportedGenres();
    this.playlistsChanged();
  }

  /** ALBUM-SAVE-001: the saved albums as album-taste keys (primary artist and title, folded). */
  private savedAlbumKeys(): { key: string; name: string }[] {
    return this.storedPlaylists().flatMap((l) => {
      const key = l.album ? albumKeyOf({ album: l.name, artists: [l.album.artist], title: '' }) : null;
      return key ? [{ key, name: l.name }] : [];
    });
  }

  /** The songs a list was made with, newest kept when the store would grow past its bound. */
  private async rememberListTracks(tracks: Dict[]): Promise<void> {
    const held = { ...(this.store.get<Record<string, Dict>>(LIST_TRACKS_KEY) ?? {}) };
    for (const t of tracks) {
      const k = String(t['key']);
      const before = held[k];
      delete held[k];
      const clean = cleanTrack(t);
      // IMPORT-GENRES-001: the file's own genre word, kept only to use once the song's identity is confirmed.
      if (t['provider'] === 'imported' && typeof t['file_genre'] === 'string' && t['file_genre']) clean['file_genre'] = t['file_genre'].slice(0, 100);
      held[k] = withImportFactsOf(clean, before);
    }
    await this.store.put(LIST_TRACKS_KEY, held);
  }

  /** One POST for every list edit, so the engine keeps its flat exact-path routing. */
  /**
   * KEEP-SIGNAL-001: putting a song in one of the listener's own playlists is a deliberate statement about it, and
   * used to teach the ranking nothing at all. One event per (song, list) — adding the same song to the same list
   * again is the same statement — and never a star: Saved and the star read `like`/`save` only.
   */
  private async keptForList(listId: string, key: string, body: Dict): Promise<void> {
    if (!listId || !key) return;
    const snapshot = (Array.isArray(body['tracks']) ? body['tracks'] : [])
      .find((t): t is Dict => Boolean(t) && typeof t === 'object' && (t as Dict)['key'] === key)
      ?? (this.store.feedback().reverse().find((r) => r.key === key && r.track)?.track as Dict | undefined)
      ?? null;
    const artist = String((Array.isArray(snapshot?.['artists']) ? (snapshot!['artists'] as unknown[])[0] : snapshot?.['artist']) ?? '');
    await this.store.addFeedback(`keep:${listId}:${key}`, key, 'keep', artist, snapshot, null, undefined, { origin: 'playlist' });
  }

  private async playlistAction(body: Dict): Promise<LocalResponse> {
    const action = String(body['action'] ?? '');
    const ids = (Array.isArray(body['ids']) ? body['ids'] : body['id'] ? [body['id']] : []).map(String);
    const key = String(body['key'] ?? '');
    let lists = this.storedPlaylists();
    try {
      if (action === 'create') {
        lists = createPlaylist(lists, body['name'], unixNow(), newId());
        // Creating a list straight from the like menu puts the song in it in the same step.
        if (key) {
          lists = addToPlaylists(lists, [lists[lists.length - 1]!.id], key, unixNow());
          await this.keptForList(lists[lists.length - 1]!.id, key, body);
        }
        // ALBUM-OPEN-001: a list made from an album brings its songs, kept so the list can show and
        // play every one of them, not only the songs the listener has already played.
        const tracks = (Array.isArray(body['tracks']) ? (body['tracks'] as unknown[]) : [])
          .filter((t): t is Dict => Boolean(t) && typeof t === 'object' && typeof (t as Dict)['key'] === 'string' && Boolean((t as Dict)['key']))
          .slice(0, PLAYLIST_TRACKS_MAX);
        if (tracks.length) {
          const id = lists[lists.length - 1]!.id;
          for (const t of tracks) lists = addToPlaylists(lists, [id], String(t['key']), unixNow());
          await this.rememberListTracks(tracks);
        }
      } else if (action === 'import_local') {
        // One serialized edit per selection. Keep the existing playlist ID, order and plays.
        const files = (Array.isArray(body.tracks) ? body.tracks : []).filter((t): t is Dict =>
          !!t && t.provider === 'imported' && typeof t.key === 'string' && !!t.key &&
          typeof t.url === 'string' && t.url.startsWith('imported:') && t.url.length <= 2000 && !!t.title);
        if (!files.length) return fail(400, 'Choose at least one audio file.');
        const name = 'My Music';
        if (!findByName(lists, name)) lists = createPlaylist(lists, name, unixNow(), newId());
        const list = findByName(lists, name)!;
        const keys = new Set(list.entries.map(e => e.key));
        const accepted = new Map<string, Dict>();
        for (const t of files) {
          const key = String(t.key);
          if (!keys.has(key) && keys.size >= PLAYLIST_TRACKS_MAX) continue;
          keys.add(key);
          accepted.set(key, t);
        }
        if (!accepted.size) return fail(400, 'My Music is full. Remove a song before adding more.');
        const now = unixNow();
        for (const key of accepted.keys()) lists = addToPlaylists(lists, [list.id], key, now);
        await this.rememberListTracks([...accepted.values()]);
      } else if (action === 'save_album') {
        // ALBUM-SAVE-001: keep a whole album in Saved, its songs in album order, found again by its id.
        const a = (body['album'] && typeof body['album'] === 'object' ? body['album'] : {}) as Dict;
        const tracks = (Array.isArray(a['tracks']) ? (a['tracks'] as unknown[]) : [])
          .filter((t): t is Dict => Boolean(t) && typeof t === 'object' && typeof (t as Dict)['key'] === 'string' && Boolean((t as Dict)['key']))
          .slice(0, PLAYLIST_TRACKS_MAX);
        const id = typeof a['id'] === 'string' ? a['id'].slice(0, 80) : '';
        if (!id) return fail(400, 'Which album?');
        if (!tracks.length) return fail(400, 'None of this album\u2019s songs can be saved.');
        const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
        lists = saveAlbum(lists, {
          id, title: a['title'], provider: str(a['provider'], 20) ?? 'deezer', artist: str(a['artist'], 200) ?? '',
          artwork: str(a['artwork'], 500), year: str(a['year'], 10), kind: str(a['kind'], 20) ?? 'album', url: str(a['url'], 500) ?? '',
        }, tracks.map((t) => String(t['key'])), unixNow(), newId());
        await this.rememberListTracks(tracks);
      } else if (action === 'rename') {
        lists = renamePlaylist(lists, ids[0] ?? '', body['name']);
      } else if (action === 'delete') {
        lists = deletePlaylist(lists, ids[0] ?? '');
      } else if (action === 'add') {
        if (!key) return fail(400, 'Which song?');
        lists = addToPlaylists(lists, ids, key, unixNow());
        for (const id of ids) await this.keptForList(id, key, body);
        // Radio/programme bookmarks may never have been liked or heard to completion. Retain the
        // actual selected entry so its station and metadata still resolve after reopening the app.
        const snapshot = (Array.isArray(body['tracks']) ? body['tracks'] : [])
          .find((t): t is Dict => Boolean(t) && typeof t === 'object' && (t as Dict)['key'] === key);
        if (snapshot) await this.rememberListTracks([snapshot]);
      } else if (action === 'remove') {
        if (!key) return fail(400, 'Which song?');
        lists = removeFromPlaylists(lists, ids, key);
      } else if (action === 'set') {
        // The like menu sends the whole ticked set, so unticking removes in the same call.
        if (!key) return fail(400, 'Which song?');
        const wanted = new Set(ids);
        const holding = playlistsHolding(lists, key);
        lists = addToPlaylists(lists, [...wanted], key, unixNow());
        lists = removeFromPlaylists(lists, holding.filter((id) => !wanted.has(id)), key);
        // Only the lists the song was newly put in are a new statement; unticking is not a judgement against it.
        for (const id of [...wanted].filter((x) => !holding.includes(x))) await this.keptForList(id, key, body);
      } else {
        return fail(400, `Unknown list action “${action}”.`);
      }
    } catch (e) {
      if (e instanceof PlaylistError) return fail(400, e.message);
      throw e;
    }
    await this.savePlaylists(lists);
    return ok(this.playlists(parseHeld(body['have'])));
  }

  // ---- playback ------------------------------------------------------------------------
  private async previewUrl(tid: string): Promise<LocalResponse> {
    try {
      const hit = this.store.cacheGet(`dz:track:${tid}`);
      const url = await this.dz.freshPreview(tid, ((hit?.value as Dict | undefined)?.['preview'] as string | undefined) ?? null, { meter: this.playbackMeter() });
      return url ? ok({ url }) : fail(404, 'Deezer offers no preview for this track');
    } catch (e) {
      return fail(502, `Deezer did not answer: ${(e as Error).message}`);
    }
  }

  /**
   * Embed the complete song the shell already holds for this track (FULL-SONG-EMBED-001).
   *
   * The audio model has only ever analysed Deezer's 30-second preview, so a song with no Deezer
   * match was scored with no audio at all. The queue cache holds the whole track, which is both a
   * better description and the only one those songs can have.
   *
   * The bytes come off the device's own disk through the shell, so this is deliberately not metered:
   * the daily allowance is about network transfer and none happens here. Already-embedded songs are
   * reported rather than re-run, so playing a song twice costs nothing.
   */
  /** RADIO-001: a bounded acoustic SAMPLE, never labelled a complete song. No raw audio leaves
   * this device. A full-song vector already held is never overwritten by a radio clip. */
  private async radioAnalyse(body: Dict): Promise<LocalResponse> {
    let raw = String(body['pcm'] ?? ''); const t = body['track'] as Dict | undefined;
    const sessionId = String(body['sessionId'] ?? '');
    if (/^[a-f0-9-]{36}$/i.test(sessionId)) {
      const sample = typeof window !== 'undefined' && window.AirwaveNative?.docker
        ? await dockerRadio<{ pcm?: string }>({ op: 'sample', id: sessionId })
        : await fetch('/radio-native?q=' + encodeURIComponent(JSON.stringify({ op: 'sample', id: sessionId }))).then(r => r.json()) as { pcm?: string };
      raw = sample.pcm || '';
    }
    if (!t?.['key'] || !raw || raw.length > 600000 || !/^[A-Za-z0-9+/=]+$/.test(raw)) return fail(400, 'A recognised track and a bounded PCM sample are required.');
    if (!this.encoder) return ok({ embedded: false, bpm: null, note: 'Acoustic model unavailable on this device' });
    const bytes = atob(raw); if (bytes.length % 2 || bytes.length < 16000 * 2 * 4) return fail(400, 'At least four seconds of 16 kHz PCM are required.');
    const n = bytes.length / 2, y = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { let v = bytes.charCodeAt(i * 2) | bytes.charCodeAt(i * 2 + 1) << 8; if (v >= 32768) v -= 65536; let next = i + 1 < n ? bytes.charCodeAt((i + 1) * 2) | bytes.charCodeAt((i + 1) * 2 + 1) << 8 : v; if (next >= 32768) next -= 65536; for (let k = 0; k < 3; k++) y[i * 3 + k] = (v + (next - v) * k / 3) / 32768; }
    const r = await this.encoder.analyse(y, true, 2); const rec = songVectorKey(String(t['key']));
    if (r.tooShort) return ok({ embedded: false, bpm: r.bpm, note: 'Not enough usable broadcast audio' });
    if (r.vector && !this.store.vectorSource(rec, A.MODEL_ID, A.PREPROCESS_ID)) await this.store.vectorPut(rec, A.MODEL_ID, A.PREPROCESS_ID, r.vector, 'radio-clip-12s');
    if (r.bpm) await this.store.put(`bpm:${rec}`, r.bpm);
    return ok({ embedded: !!r.vector, bpm: r.bpm, note: 'Measured from a short live broadcast sample' });
  }

  /**
   * SIMILAR-FULL-001: the starting song's sound from its full recording, for a song Deezer has no preview of.
   *
   * The recording is the one the player would play (fullSong: the song's own YouTube id, else the matched full
   * recording on YouTube Music or SoundCloud). A file the shell already holds is read at once; otherwise it is
   * downloaded into the queue cache — so pressing Play on it afterwards is instant — and analysed when it lands.
   * The vector is stored under the song's own key, the same one a played song gets (FULL-SONG-EMBED-001).
   * Every outcome is written to `job.audio.seed_full`, so a run that still compared nothing says why.
   */
  private async seedFromFullSong(job: Job, sv: Dict): Promise<Float64Array | null> {
    const key = String(sv['key'] ?? '');
    const shell = this.shellAudio;
    const note = (why: string): null => { job.audio['seed_full'] = why; return null; };
    if (!key) return null;
    if (!shell.available()) return note('no downloader in this app');
    const seconds = Number(sv['duration']);
    if (Number.isFinite(seconds) && seconds > FULL_SONG_MAX_SECONDS) return note('song too long to analyse');
    job.phase = 'listening'; job.progress = 'No Deezer preview of this song, so finding its full recording';
    let url: string | null = null;
    try {
      const found = await this.fullSong({ track: sv });
      const b = (found.body ?? {}) as Dict;
      if (found.status === 200) url = typeof b['url'] === 'string' && b['url'].startsWith('https://') ? b['url'] : sourceUrlFor(typeof b['id'] === 'string' ? b['id'] : null);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
    }
    job.token.check();
    if (!url || !urlAllowedFor('yt-dlp', url)) return note('no full recording found');
    const label = `${(sv['artists'] as string[] | undefined)?.[0] ?? sv['artist'] ?? ''} - ${sv['title'] ?? ''}`.replace(/^ - /, '');
    try {
      let state = await shell.local(url);
      if (!state.held && !state.running) {
        job.progress = 'Downloading the full song to listen to it';
        await shell.start(url, label);
        state = await shell.local(url);
      }
      const until = Date.now() + SIMILAR_FULL_WAIT_MS;
      while (!state.held && state.running && Date.now() < until) {
        job.token.check();
        job.progress = 'Downloading the full song to listen to it';
        await new Promise((r) => setTimeout(r, shell.pollMs));
        state = await shell.local(url);
      }
      job.token.check();
      if (!state.held) return note(state.running ? 'full song download did not finish in time' : `full song download failed${state.error ? `: ${String(state.error).slice(0, 120)}` : ''}`);
      job.progress = 'Listening to the full song';
      const res = await shell.read(url);
      if (!res.ok) return note(`full song could not be read (HTTP ${res.status})`);
      const data = await readAtMost(res, FULL_SONG_MAX_BYTES);
      if (!data) return note('full song file too large to analyse');
      const r = await this.pipeline.embedFullSong(job, songVectorKey(key), data);
      if (!r) return note('full song could not be analysed');
      job.audio['seed_full'] = r.source;
      return r.vector;
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      return note(`full song unavailable: ${String((e as Error).message).slice(0, 120)}`);
    }
  }

  private async embedLocal(body: Dict): Promise<LocalResponse> {
    if (!this.encoder) return fail(409, 'The audio model is not available on this device.');
    const t = body['track'] as Dict | undefined;
    const url = String(body['source_url'] ?? '');
    const key = String(t?.['key'] ?? '');
    if (!t || !url || !key) return fail(400, 'A track with its key and its local source link are both needed.');
    const rec = songVectorKey(key);
    const had = this.store.vectorSource(rec, A.MODEL_ID, A.PREPROCESS_ID);
    if (had && !had.startsWith('radio-clip')) return ok({ embedded: false, already: true, source: had, segments: null, seconds: null });
    // TASTE-FULL-BOUND-001: the whole file is decoded to raw audio in the page (~0.8 MB a second of
    // song) before its few segments are picked, so a long song is left out rather than risk the page.
    const seconds = Number(t['duration']);
    if (Number.isFinite(seconds) && seconds > FULL_SONG_MAX_SECONDS) {
      return ok({ embedded: false, already: false, skipped: 'long', source: null, segments: null, seconds: null });
    }
    let data: Uint8Array | null;
    try {
      const res = await fetch(localAudioUrl(url));
      if (!res.ok) return fail(404, `That song is not in the queue cache yet (HTTP ${res.status}).`);
      data = await readAtMost(res, FULL_SONG_MAX_BYTES);
    } catch (e) {
      return fail(502, `The queue cache could not be read: ${(e as Error).message}`);
    }
    if (data === null) return ok({ embedded: false, already: false, skipped: 'large', source: null, segments: null, seconds: null });
    const job = new Job('embed-local');
    const r = await this.pipeline.embedFullSong(job, rec, data);
    if (!r) return fail(422, 'That song could not be analysed.', { audio: job.audio });
    return ok({ embedded: true, already: false, source: r.source, segments: r.segments, seconds: Math.round(r.seconds), bytes: data.length });
  }

  // A warm-up, an automatic preload and a Play tap may all arrive while
  // providers are matching the same recording. Only share identical policies.
  private readonly matching = new Map<string, { work: Promise<FullSongResult>; refresh: boolean; meter: Meter }>();

  private async fullSong(body: Dict): Promise<LocalResponse> {
    const raw: Dict | undefined = body['track'];
    if (!raw || typeof raw !== 'object' || !raw['title'] || !Array.isArray(raw['artists'] ?? [])) return fail(400, 'A track with a title is needed.');
    const t: Dict = { ...raw, artists: ((raw['artists'] as unknown[]) ?? []).map(String).slice(0, 6), title: String(raw['title']).slice(0, 200) };
    if (!t['artists'].some((name:string) => name.trim()) && typeof t['artist'] === 'string' && t['artist'].trim() && t['provider'] !== 'imported') {
      t['artists'] = [t['artist'].trim()];
    }
    // Old saved SC rows retain display handles that newer provider mapping correctly strips.
    if (t['provider'] === 'soundcloud') {
      t['artists'] = (t['artists'] as string[]).map(stripHandle);
      if (typeof t['artist'] === 'string') t['artist'] = stripHandle(t['artist']);
    }
    const exclude = (Array.isArray(body['exclude']) ? (body['exclude'] as unknown[]).map(String) : []).slice(0, 8);
    const failed = new Set(exclude.map(sourceIdentity));
    const rejected = (url:string) => failed.size > 0 && failed.has(sourceIdentity(url));
    // FOLDER-IMPORT-PLAY-001: an imported file is its own full song. Answer from the track itself,
    // before the cache key (whose duration part differs between import and saved-list copies).
    if (t['provider'] === 'imported' && typeof t['url'] === 'string' && t['url'].startsWith('imported:') && t['url'].length <= 2000) {
      return ok({ id: null, url: t['url'], source: 'imported' });
    }
    const own = t['provider'] === 'ytmusic' && t['platform_id'] ? String(t['platform_id']) : null;
    // EXPLICIT-PREFER-001: the preference picks a different recording, so it keeps answers of its own.
    const preferExplicit = this.settings()['prefer_explicit'] === true;
    // A catalog correction must not reuse the old miss or seed a different release.
    const credit = soundCloudCredit(t as never);
    const key = `fullsong:${credit ? credit.apple + ':' + credit.soundcloud + ':' : ''}${t['title']}|${(t['artists'] as string[]).join('|')}|${t['duration']}${preferExplicit ? '|explicit' : ''}`;
    const hit = this.store.cacheGet(key);
    const cached = hit?.value as Dict | undefined;
    // A fresh match can outlive its source. A new press has no dead-link list
    // yet, so carry the linked library's confirmed refusal into this search.
    const prior = typeof cached?.['url'] === 'string' ? cached['url'] :
      cached?.['id'] ? `https://music.youtube.com/watch?v=${cached['id']}` : null;
    const refused = !!prior && !!this.rejectedSource?.(prior);
    if (prior && refused && !rejected(prior) && exclude.length < 8) {
      failed.add(sourceIdentity(prior));
      exclude.push(prior);
    }
    const ctx = { meter: this.playbackMeter(), refresh: refused || body['retry'] === true };
    ctx.meter.foreground = body['foreground'] === true;
    const startedAt = Date.now();
    let directTimeout = false;
    // A provider may never complete its direct URL check. Release the
    // caller to the other recording matches and cancel any pending retry.
    async function checkLink<T>(read:(token:CancelToken)=>Promise<T>):Promise<T|undefined> {
      const token = new CancelToken();
      let timer:ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([read(token), new Promise<undefined>(resolve => {
          timer = setTimeout(() => {
            directTimeout = true;
            resolve(undefined);
            token.cancel('Direct source deadline');
          }, 3200);
        })]);
      } finally { clearTimeout(timer); }
    }
    // A selected SoundCloud upload is already a source, not a request to substitute a YouTube recording.
    // Re-read its public policy/identity; SNIP, BLOCK and mismatched edits never become full audio.
    const scUrl = t['provider'] === 'soundcloud' ? t['url'] : t['links']?.soundcloud?.url ??
      (Array.isArray(t['also_on']) ? t['also_on'].find((link: Dict) => link?.provider === 'soundcloud')?.url : null);
    if (typeof scUrl === 'string' && scUrl && !rejected(scUrl) && !this.rejectedSource?.(scUrl)) {
      const u = (() => { try { return new URL(scUrl); } catch { return null; } })();
      if (u?.protocol === 'https:' && !u.username && !u.password && !u.port && ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com'].includes(u.hostname)) {
        try {
          const direct = await checkLink(token => this.sc.resolveLink(scUrl, { ...ctx, token }));
          if (direct?.url && !rejected(direct.url) && !this.rejectedSource?.(direct.url) &&
              (t['provider'] === 'soundcloud' || !preferExplicit || explicitness(direct) === true) && matchRecordings(t as never, direct).verdict === 'same') {
            const out = { id: null, url: direct.url, source: 'soundcloud' };
            await this.store.cachePut(key, 'meta', out, 7 * 86400);
            return ok(out);
          }
        } catch (e) { if (e instanceof Cancelled || e instanceof BudgetExceeded) throw e; }
      }
    }
    // PASSIVE-CACHE-001: retry a miss against the provider, not the six-hour negative cache.
    // Positive matches are reusable; passive retry must not discard working source identities.
    const retry = body['retry'] === true;
    // After YouTube itself refused this song, fail over across other public platforms instead of
    // spending seconds opening the same gate on each YouTube mirror. This miss is deliberately not
    // cached: a later normal search can still try every provider.
    const avoidYouTube = body['avoid_youtube'] === true;
    // Older builds cached uncertain `close` matches for seven days. Never resurrect them as full
    // songs even when their link once downloaded; refresh the source chain instead.
    // SC-NOLINK-001: a site match is fetched by its link; one cached without a link cannot play.
    const siteWithoutLink = ['soundcloud', 'bandcamp', 'audius', 'hearthis', 'archive'].includes(String(cached?.['source'])) && !cached?.['url'];
    const cachedPlayable = cached?.['source'] !== 'close' && !siteWithoutLink &&
      !(cached?.['source'] === 'soundcloud' && cached['url'] === scUrl);
    // SOURCE-HEARTHIS-002: a cached HearThis link is permission that can be withdrawn. Re-read the
    // creator's own public JSON and re-gate license/download/identity before reusing the link.
    if (!avoidYouTube && cachedPlayable && !exclude.length && hit && cached?.['source'] === 'hearthis' && typeof cached['url'] === 'string') {
      const still = await checkLink(token => this.hearthis.revalidate(String(cached['url']), { meter: ctx.meter, token }));
      if (directTimeout) return ok({id:null,source:'none',timedOut:true});
      if (!still || matchRecordings(t as never, still).verdict !== 'same') {
        const out: FullSongResult = { id: null, source: 'none' };
        await this.store.cachePut(key, 'meta', out, NO_SOURCE_TTL);
        return ok(out);
      }
      return ok(hit.value);
    }
    // SOURCE-SWAP-001: a caller naming dead links already knows the cached answer does not work,
    // so the cache is skipped entirely rather than handing back the link that just failed.
    if (!avoidYouTube && own && !rejected(`https://music.youtube.com/watch?v=${own}`)) {
      // Keep the working alternate learned after a terminal refusal across app restarts — unless a YouTube sign-in now
      // opens the song itself (YT-SIGNIN-FAST-001): then its own link streams at once, with no public copy to download.
      const ageAlternate = cached?.['source'] !== 'match' && cached?.['source'] !== 'video' && cached?.['source'] !== 'own';
      if (cachedPlayable && !exclude.length && hit && (cached?.['id'] || cached?.['url']) && !(ageAlternate && ytSignedIn())) return ok(hit.value);
      // EXPLICIT-PREFER-001: YouTube Music marks this very song clean. Look for its explicit version once; keep the
      // song's own id only when none exists (remembered for a day, so the question is not asked on every play).
      if (preferExplicit && explicitness(t as never) === false) {
        const none = `${key}|no-explicit`;
        if (this.store.cacheGet(none)) return ok({ id: own, source: 'own' });
        let found: FullSongResult = { id: null, source: 'none' };
        try {
          found = await findFullSong(t as never, { ytm: this.ytm as never, sc: null, videos: { search: (q: string, limit: number, c: unknown) => this.ytm.searchVideos(q, limit, c as never) } as never },
            { ctx, exclude, preferExplicit: true, explicitOnly: true });
        } catch (e) { if (e instanceof Cancelled || e instanceof BudgetExceeded) throw e; }
        if (found.id || found.url) { await this.store.cachePut(key, 'meta', found, 7 * 86400); return ok(found); }
        await this.store.cachePut(none, 'meta', { own }, 86400);
        return ok({ id: own, source: 'own' });
      }
      return ok({ id: own, source: 'own' });
    }
    const cachedIsYouTube = cached?.['source'] === 'ytmusic' || cached?.['source'] === 'video';
    if (!avoidYouTube && cachedPlayable && !exclude.length && hit && (!retry || cached?.['id'] || cached?.['url'])) return ok(hit.value);
    if (avoidYouTube && !exclude.length && cachedPlayable && !cachedIsYouTube && hit && (cached?.['id'] || cached?.['url'])) return ok(hit.value);
    // SOURCE-CHAIN-001: ask every source that can produce a downloadable link, in order of
    // confidence, rather than recording "no source" after one YouTube Music query.
    let out: FullSongResult;
    try {
      const request = JSON.stringify([key, t['key'], t['provider'], t['platform_id'], t['url'], t['artist'],
        t['album'], t['isrc'], t['explicit'], exclude, avoidYouTube, ytSignedIn()]);
      const pending = this.matching.get(request);
      if (pending) {
        if (ctx.meter.foreground) pending.meter.foreground = true;
        const shared = await pending.work;
        // A press may share a positive warm result, but must still bypass provider
        // caches if it requested a fresh attempt and the warm lookup missed.
        if (!ctx.refresh || pending.refresh || shared.timedOut || shared.id || shared.url) return ok(shared);
        return this.fullSong(body);
      }
      const work = findFullSong(t as never, {
        ytm: this.ytm as never,
        ...(this.workerCatalog ? {timeoutCatalog: {
          search: async (q: string, limit: number, c?: unknown) => {
            const token = (c as {token?: CancelToken})?.token;
            const rows = await this.catalog.tracks(q, true, true, ctx.meter, token);
            return rows.slice(0, limit) as unknown as QueueTrack[];
          },
        }} : {}),
        sc: this.sc as never,
        videos: { search: (q: string, limit: number, c: unknown) => this.ytm.searchVideos(q, limit, c as never) } as never,
        bandcamp: this.bandcamp as never,
        audius: this.audius as never,
        hearthis: this.hearthis as never,
        archive: this.archive as never,
        // PREVIEW-FALLBACK-001: catalogue searches used only for a public preview clip when no
        // platform holds the full recording (Apple iTunes first — it answers with no key at all).
        apple: this.apple as never,
        deezer: this.dz as never,
      }, { ctx, startedAt, exclude, avoidYouTube, preferExplicit, foreground:ctx.meter.foreground, musicSearchPaused:this.ytm.searchPaused() });
      this.matching.set(request, { work, refresh: ctx.refresh, meter: ctx.meter });
      try { out = await work; }
      finally { this.matching.delete(request); }
    } catch (e) {
      if (e instanceof FetchError || e instanceof ProviderError) return fail(502, `No source answered: ${e.message}`);
      throw e;
    }
    const got = out.id || out.url;
    if (!got && directTimeout) return ok({...out, timedOut:true});
    // A miss expires quickly: uploads appear over time, and the owner wants the list to fill in.
    if (!avoidYouTube && !out.timedOut && (got || !exclude.length)) await this.store.cachePut(key, 'meta', out, got ? 7 * 86400 : NO_SOURCE_TTL);
    return ok(out);
  }

  /**
   * FOLDER-IMPORT-001: register imported local songs with the source chain. Each one is written
   * into the full-song cache as its own answer ({ url: 'imported:<path>' }), under EXACTLY the key
   * fullSong() builds for the track, so playing an imported song resolves to its own file without
   * ever searching the music services. Idempotent: the settings page re-registers on each import
   * and whenever it opens, which also heals an entry the LRU cache evicted.
   */
  private async importLocal(body: Dict): Promise<LocalResponse> {
    const songs = Array.isArray(body['songs']) ? (body['songs'] as unknown[]).slice(0, 2000) : [];
    let registered = 0;
    for (const raw of songs) {
      if (!raw || typeof raw !== 'object') continue;
      const s = raw as Dict;
      const url = typeof s['url'] === 'string' ? s['url'] : '';
      if (!url.startsWith('imported:') || url.length > 2000 || !s['title']) continue;
      // The same normalisation fullSong() applies to the track it is asked about.
      const t: Dict = { ...s, artists: ((s['artists'] as unknown[]) ?? []).map(String).slice(0, 6), title: String(s['title']).slice(0, 200) };
      const key = `fullsong:${t['title']}|${(t['artists'] as string[]).join('|')}|${t['duration']}`;
      await this.store.cachePut(key, 'meta', { id: null, url, source: 'imported' }, IMPORTED_SOURCE_TTL);
      registered++;
    }
    return ok({ registered });
  }

  // ---- status / reset / self-test --------------------------------------------------------
  private async status(): Promise<Dict> {
    const settings = this.settings();
    await this.syncNetwork();
    let free = 0;
    let quota = 0;
    let usage = 0;
    try {
      const est = await navigator.storage?.estimate?.();
      usage = est?.usage ?? 0;
      quota = est?.quota ?? 0;
      free = Math.max(0, quota - usage);
    } catch {
      /* storage estimates are optional */
    }
    const cache = this.store.cacheBytes();
    // STORAGE-TRUTH-001: `navigator.storage.estimate()` only sees this origin's own data. The full
    // songs the app downloads live in the native shell's private audio cache, so the honest answer
    // has to be asked for over the bridge, and it is what the owner's size limit actually governs.
    let queueAudio: { bytes: number; limit: number } | null = null;
    if (downloadsAvailable()) {
      try {
        const h = await dl.health();
        if (Number.isFinite(h.cache_bytes) && Number.isFinite(h.cache_limit_bytes)) queueAudio = { bytes: Number(h.cache_bytes), limit: Number(h.cache_limit_bytes) };
      } catch {
        /* an older shell has no cache figures; report app data alone rather than inventing one */
      }
    }
    return {
      storage: { areas: { cache, other: Math.max(0, usage - cache) }, queue_audio: queueAudio, app_data: usage, limits: { cache: 150_000_000 }, total: usage + (queueAudio?.bytes ?? 0), hard_cap: quota, target: quota, free_disk: free, not_counted: 'Songs you Download are copied to your music folder and are not counted here.' },
      allowance: this.budget.state(),
      transfer_today: this.store.transferToday(), transfer_daily_cap: Math.trunc(Number(settings['daily_mb']) * 1e6), transfer_request_cap: Math.trunc(Number(settings['request_mb']) * 1e6),
      transfer_note: 'Network the page itself read today. Songs fetched by the built-in downloader do not pass through the page and are not counted here.',
      cache: { hits: this.store.cacheHits, misses: this.store.cacheMisses, bytes: cache, vectors: this.store.vectorCount() },
      startup_ms: Math.round(this.started), memory: { rss: null, peak: null }, audio: this.audioState(), health_checked_at: this.healthAt, telemetry: 'none',
    };
  }

  private reset(clearCache: boolean): LocalResponse {
    if (this.finding) return fail(409, 'Press Stop before resetting the app.');
    this.store.reset(!clearCache);
    this.playlistsChanged();
    this.pool = null;
    return ok({ ok: true, cache_kept: !clearCache });
  }

  /** Forget the learned taste only: plays, likes, dislikes, skips and impressions. Starting songs, settings and cache stay. */
  private resetTaste(): LocalResponse {
    this.store.resetTaste();
    return ok({ ok: true });
  }

  /** Empty the song list: starting songs and the remembered queue. Taste, history and settings stay. */
  private async clearQueue(hold=false,linked?:string): Promise<LocalResponse> {
    // Clearing is an explicit replacement: stop the current discovery immediately.
    // The following refill starts a fresh job; a pending job can never write its
    // results into the cleared queue because cancelJob marks its token cancelled.
    if (this.finding) {
      const running=this.currentJob;
      if(running)this.cancelJob(running);
    }
    // QUEUE-CLEAR-REFILL-001: what was on the list, so the refill that follows finds new songs rather than these.
    const was = (this.store.get<Dict>('last_result')?.['items'] ?? []) as { track?: Dict }[];
    this.lastCleared = new Set([...was.map((x) => String(x?.track?.['key'] ?? '')), ...(this.store.seeds() as Dict[]).map((t) => String(t['key'] ?? ''))].filter(Boolean));
    await this.store.setSeeds([]);
    // Forget the pool too, or the next batch would compare against a list that no longer exists
    // and a re-rank could bring the cleared songs back.
    this.dropDiscoveries();
    // A cleared queue is no longer a saved list's, and there is nothing to go back to.
    this.store.drop(QUEUE_PLAYLIST_KEY);
    this.store.drop(QUEUE_SAVED_KEY);
    const library=linked||this.store.peek<{library:string}>('hub_cursor_v1')?.library;
    if(library){
      await this.store.put('hub_queue_clear',{library});
      if(hold)await this.store.put('hub_queue_empty',library);
      else this.store.drop('hub_queue_empty');
      await this.store.flush();
    }
    return ok({ ok: true });
  }

  async installModel(): Promise<LocalResponse> {
    if (this.encoder) return ok({ installed: true, downloaded: 0 });
    if (!this.loadEncoder) return fail(503, 'This engine has no audio model installer. Install the complete jPlay build, which includes the model.');
    this.installingModel ??= (async () => {
      const encoder = await this.loadEncoder!();
      if (!encoder) return fail(503, 'The bundled audio model is missing. Reinstall the complete jPlay APK or Windows build; no settings or saved music need to be deleted.');
      this.encoder = encoder;
      this.pipeline.setEncoder(encoder);
      this.healthAt = 0;
      this.health = {};
      return ok({ installed: true, downloaded: 0 });
    })().finally(() => { this.installingModel = null; });
    return await this.installingModel;
  }

  private async selftest(): Promise<LocalResponse> {
    if (!this.encoder) return fail(409, 'Audio model is not available on this device.');
    const job = new Job('selftest');
    job.meter = this.budget.meter('interactive', 5_000_000);
    const t0 = performance.now();
    try {
      const pairs: [string, Float64Array][] = [];
      for (const q of ['daft punk around the world', 'chopin nocturne op 9 no 2 rubinstein']) {
        const res = await this.dz.search(q, 3, { meter: job.meter });
        const t = res.find((x) => x.preview);
        if (!t) throw new ProviderError(`Deezer returned no preview for “${q}”`);
        const v = await this.pipeline.vectorFor(job, t.platform_id, t.preview);
        if (!v) throw new ProviderError(`could not embed “${t.title}”: ${JSON.stringify(job.audio)}`);
        pairs.push([`${t.title} — ${t.artist}`, v]);
      }
      const [[na, va], [nb, vb]] = pairs as [[string, Float64Array], [string, Float64Array]];
      this.audioCheck = {
        state: 'working', detail: `Compared two real previews: ${na} vs ${nb}`, cosine: round(A.cosine(va, vb), 3), self: round(A.cosine(va, va), 3),
        infer_ms: job.audio['infer_ms'], bytes: { ...job.meter.counts }, ms: Math.round(performance.now() - t0), checked: unixNow(),
      };
    } catch (e) {
      if (e instanceof BudgetExceeded) {
        const prev = this.audioCheck['state'] === 'working' ? this.audioCheck : { state: 'not_tested' };
        const real = prev['real_detail'] ?? prev['detail'];
        this.audioCheck = { ...prev, real_detail: real, checked: unixNow(), detail: "Not tested now: today's download allowance is nearly used (Settings → Daily download allowance)." + (real ? ` Last real test: ${real}` : '') };
      } else {
        this.audioCheck = { state: 'unavailable', detail: `${(e as Error).name}: ${String((e as Error).message).slice(0, 160)}`, checked: unixNow() };
      }
    }
    return ok(this.audioCheck);
  }
}

export { fold };
