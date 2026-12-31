/**
 * Candidate generation, enrichment and audio refinement for one recommendation request. TypeScript
 * port of server/airwave_discovery/candidates.py; the Python file is the reference for behaviour.
 *
 * Python's thread pools become bounded-concurrency maps. Order of results is kept, so the merge and the
 * round-robin across seeds give the same candidates as the server would.
 */
import * as A from './audio';
import { tasteAsks, tasteWideAsk, deezerGenreTerms, TASTE_ASKS_PER_RUN, TASTE_RELATION, type Colour } from './taste-gather';
import { type EngineConfig, LEAN_DEADBAND, TRANSFER } from './config';
import { decodeToMono48k } from './decode';
import { type Ctx, type Deezer, ProviderError, cached } from './deezer';
import { albumKeyOf } from './album-key';
import { fold, matchRecordings } from './identity';
import { recommendationGuard } from './recommendation-guard';
import { preferExplicitRow } from './explicit-pref';
import { artistTagsFit, needsSub, tagsFromMusicBrainz } from './infer';
import { ARTIST_SUBS_KEY, MUSICBRAINZ_UA, artistName, artistsToAsk, lookupArtistSubs, mergeTags, type ArtistSubsMap } from './artist-subs';
import { BudgetExceeded, CancelToken, Cancelled, type Http, Meter } from './net';
import type { SoundCloud } from './soundcloud';
import type { AppleMusic } from './apple';
import type { Track } from './track';
import { publicTracks, type PublicYouTubeSearch } from './public-youtube';
import type { Store } from './store';
import type { YouTubeMusic } from './ytmusic';
import type { Dict } from './shape';
import type { Tag } from './genres';
import * as G from './genres';
import { cheapestFirst } from './queue-data-flow';

import { walkCollaborators, collabSeedBudget, COLLAB_RUN_BUDGET } from './collab-walk';
import { unofficialQueries, unofficialArtistQueries, isUnofficialCandidate, isUnofficialChannelUpload, catalogVariant, MASHUP_CHANNELS, UNOFFICIAL_SEED_BUDGET, UNOFFICIAL_PER_QUERY } from './unofficial';
export interface Embedder {
  /** Trim, tempo and optionally the embedding for one decoded clip; may run on another thread. */
  analyse(
    y: Float32Array,
    embed: boolean,
    maxSegments?: number,
  ): Promise<{ tooShort: boolean; bpm: number | null; vector: Float32Array | null; inferMs: number; segments?: number; seconds?: number }>;
}

/**
 * How many windows to run for a complete song. Eight reaches cosine 0.9997 against embedding every
 * hop of a four-section test signal, where its first 30 seconds reach only 0.976 — so this buys
 * nearly all of the accuracy of the whole song for about the cost of a preview (FULL-SONG-EMBED-001).
 */
export const FULL_SONG_SEGMENTS = 8;

export class Job {
  token = new CancelToken();
  // DISCOVER-FAST-001: enrichment is paced at one MusicBrainz call per second.
  // Share the artist allowance and negative answers across the entire press.
  readonly artistTags = new Map<string, Tag[]>();
  phase = 'starting';
  progress = '';
  /**
   * PRESS-PROGRESS-001: a press reports how many of the songs it owes are in, which pass it is on and how long the
   * rest should take — what the bar under the button draws. Null for every other run.
   */
  found: Dict | null = null;
  /** PRESS-PROGRESS-001: per-pass wall time, so a status poll can age the ETA while a pass is still in flight. */
  pressTiming: { visibleThisPass: number; passSecs: number[] } | null = null;
  result: Dict | null = null;
  error: string | null = null;
  started = Date.now() / 1000;
  timings: Dict = {};
  sources: Record<string, Dict> = {};
  audio: Dict = {};
  meter: Meter | null = null;
  done = false;
  constructor(readonly id: string) {}
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
export async function pmap<T, R>(items: readonly T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length || failed) return;
      try {
        out[i] = await fn(items[i] as T, i);
      } catch (e) {
        failed = true; // a stop (cancel, budget) must not leave the other lanes downloading
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

type Rel = [Dict, string, string | null]; // track, relation, via


/**
 * WP8 / A7: how many catalogue-search rows one seed may keep. Apple's and Spotify's searches for the
 * seed's own "artist title" answer from the same catalogue the seed came from - mostly versions of
 * that very recording - and the relation does not count as relatedness, so a full 40 rows each only
 * crowds out the lists that do. Ten per seed is plenty to pick up the other platforms' copies.
 */
export const SEARCH_MATCH_PER_SEED = 10;
/** matchRecordings' verdict for an exact title and artist where one side has no duration (identity.ts). */
const NO_LENGTH = 'no duration to compare';
/** Whether a provider or a listener, rather than a guess of ours, has named this song's genre. */
const hasRealTag = (t: Dict): boolean => ((t['tags'] as Tag[] | undefined) ?? []).some((g) => g && !g.inferred);
const NO_MATCH: { match: Track | null; uncertain: Track[] } = { match: null, uncertain: [] };
const DAY_MS = 86_400_000;
export { LEAN_DEADBAND };
/** The Underground lane reads this many related acts, keeps the least-followed, and opens this many of them. */
export const UNDERGROUND_RELATED_READ = 20;
export const UNDERGROUND_ARTISTS = 3;
/** Past this lean (slider at or below 0.25) the Underground lane walks a second hop of related acts. */
export const UNDERGROUND_HOP2_LEAN = 0.5;
/** Deep cuts: how far the starting artist's listing is read (Deezer's page cap), and how many low-listen songs are kept. */
export const DEEP_CUT_LISTING = 100;
export const DEEP_CUTS = 3;
/** A deep cut's listen rank: at most this, and at most this share of the artist's biggest song's rank. */
export const DEEP_CUT_RANK_CEILING = 200_000;
export const DEEP_CUT_SHARE_OF_BIGGEST = 0.25;
/** Follower ceiling for a "less-followed" act: 300k at the deadband, 40k at full Underground, log-interpolated. */
export function undergroundFanCeiling(lean: number): number {
  const t = Math.min(1, Math.max(0, (Math.abs(lean) - LEAN_DEADBAND) / (1 - LEAN_DEADBAND)));
  return Math.round(10 ** (Math.log10(300_000) + t * (Math.log10(40_000) - Math.log10(300_000))));
}
/** The era lane: the starting artist plus this many related acts, this many albums listed per act. */
export const ERA_RELATED = 2;
export const ERA_ALBUMS_READ = 60;

export class Pipeline {
  constructor(
    private readonly store: Store,
    private readonly http: Http,
    private readonly dz: Deezer,
    private readonly ytm: YouTubeMusic,
    private readonly sc: SoundCloud,
    private readonly apple: AppleMusic,
    private readonly spotifySearch: ((q: string, limit: number) => Promise<Dict[]>) | null,
    private encoder: Embedder | null,
    readonly catalogVariantsOnly = false,
    private readonly publicYouTube?: PublicYouTubeSearch,
  ) {}

  // Keep a single run from consuming the entire shared service allowance.
  // A weak key also releases its queries as soon as the discovery job leaves.
  private readonly publicQueries = new WeakMap<Job, Map<string, Promise<Track[]>>>();

  async searchVariants(job: Job, query: string, c: Ctx): Promise<Track[]> {
    job.token.check();
    if (!this.catalogVariantsOnly) return this.ytm.searchYouTube(query, UNOFFICIAL_PER_QUERY, c);
    const catalog = this.ytm.search(query, UNOFFICIAL_PER_QUERY, c);
    if (!this.publicYouTube || !/\b(?:remix|mashup)$/i.test(query)) return catalog;
    let queries = this.publicQueries.get(job);
    if (!queries) this.publicQueries.set(job, queries = new Map());
    let extra = queries.get(query);
    if (!extra) {
      if (queries.size >= 4) return catalog;
      const search = this.publicYouTube;
      extra = Promise.resolve().then(() => search(query, UNOFFICIAL_PER_QUERY)).then(publicTracks);
      queries.set(query, extra);
    }
    const [main, supplemental] = await Promise.allSettled([catalog,extra]);
    job.token.check();
    for (const result of [main, supplemental]) {
      if (result.status === 'rejected' && (result.reason instanceof Cancelled || result.reason instanceof BudgetExceeded))
        throw result.reason;
    }
    const more = supplemental.status === 'fulfilled' ? supplemental.value : [];
    if (main.status === 'rejected') {
      if (!more.length) throw main.reason;
      return more;
    }
    const existing = new Set(main.value.map(t => t.platform_id));
    return [...main.value, ...more.filter(t => !existing.has(t.platform_id))];
  }

  setEncoder(encoder: Embedder): void { this.encoder = encoder; }

  installed(): boolean {
    return this.encoder !== null;
  }

  meter(settings: Dict): Meter {
    const daily = Math.trunc(Number(settings['daily_mb'] ?? TRANSFER.daily / 1e6) * 1e6);
    const perReq = Math.trunc(Number(settings['request_mb'] ?? TRANSFER.perRequest / 1e6) * 1e6);
    const used = Object.values(this.store.transferToday()).reduce((a, b) => a + b, 0);
    return new Meter(perReq, Math.max(0, daily - used), (c, n) => this.store.addTransfer(c, n));
  }

  private ctx(job: Job): Ctx {
    const c: Ctx = { token: job.token };
    if (job.meter) c.meter = job.meter;
    return c;
  }

  /** Run one source: degrade to `dflt` on any failure, record how it went, never fabricate. */
  async call<T>(job: Job, label: string, fn: () => Promise<T>, dflt: T): Promise<T> {
    job.token.check();
    const t = performance.now();
    const ms = () => Math.trunc(performance.now() - t);
    try {
      const out = await fn();
      job.sources[label] = { state: 'ok', count: Array.isArray(out) ? out.length : null, ms: ms() };
      return out;
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      if (e instanceof BudgetExceeded) {
        job.sources[label] = { state: 'budget', detail: e.message, ms: ms() };
        return dflt;
      }
      const err = e as Error;
      job.sources[label] = { state: 'failed', detail: `${err.name}: ${String(err.message).slice(0, 140)}`, ms: ms() };
      return dflt;
    }
  }

  // ---------------------------------------------------------------------------------------
  /** Find the seed on Deezer (preview, ISRC, BPM, album genres) and YouTube Music (radio). */
  async profileSeed(job: Job, seed: Dict): Promise<Dict> {
    const hit = this.store.cacheGet(`seedprofile:${seed['id']}`);
    if (hit) return hit.value as Dict;
    const c = this.ctx(job);
    const prof: Dict = { dz: null, ytm_vid: null, dz_uncertain: [] };
    const detail = (id: string) => this.call<Dict | null>(job, `seed-deezer:${seed['title']}`, async () => this.dz.withGenres(await this.dz.track(id, c), c) as Dict, null);
    // DISCOVER-FAST-001: neither service needs the other's match. Keep the same
    // cancellation token and meter, and publish only the combined profile.
    await Promise.all([
      (async () => {
        if (seed['provider'] === 'deezer') {
          prof['dz'] = await detail(String(seed['platform_id']));
        } else {
          const res = await this.call(job, `seed-deezer-match:${seed['title']}`, () => this.dz.findMatch(seed as never, c), NO_MATCH);
          if (res.match) {
            const full = await detail(String(res.match.platform_id));
            prof['dz'] = full ?? res.match;
          }
          prof['dz_uncertain'] = res.uncertain.map((u) => u['title']);
        }
      })(),
      (async () => {
        if (seed['provider'] === 'ytmusic') {
          prof['ytm_vid'] = seed['platform_id'];
        } else {
          const res = await this.call(job, `seed-ytm-match:${seed['title']}`, () => this.ytm.findMatch(seed as never, c), NO_MATCH);
          if (res.match) prof['ytm_vid'] = res.match.platform_id;
        }
      })(),
    ]);
    await this.store.cachePut(`seedprofile:${seed['id']}`, 'seed', prof, 86400);
    return prof;
  }

  /** The seed as the engine sees it: its own identity with Deezer's tags/BPM when matched. */
  seedView(seed: Dict, prof: Dict): Dict {
    const s: Dict = { ...seed };
    const dz = prof['dz'] as Dict | null;
    if (dz) {
      s['tags'] = (s['tags']?.length ? s['tags'] : null) || dz['tags'] || [];
      s['bpm'] = s['bpm'] || dz['bpm'];
      s['isrc'] = s['isrc'] || dz['isrc'];
      s['dz_preview_id'] = dz['platform_id'];
    }
    return s;
  }

  // ---------------------------------------------------------------------------------------
  async gather(
    job: Job,
    seeds: Dict[],
    profiles: Record<string, Dict>,
    cfg: EngineConfig,
    fresh: boolean,
    /** Called at most once, as soon as enough candidates exist for a provisional first wave. */
    onPartial?: (cands: Dict[], related: Map<string, Set<string>>) => void,
    /** ALBUM-TASTE-001: album keys the listener keeps playing; a starting song on one fetches the rest of it. */
    deepAlbums: ReadonlySet<string> = new Set(),
    /** COLOR-DISCOVERY-001: the listener's colours and how far previous runs read into them. */
    colour: { colours: Colour[]; cursor: number } = { colours: [], cursor: 0 },
    /** ARTIST-SIZE-001: an underground listener's run skips the genre charts, which list the biggest acts. */
    /** QUEUE-DATA-FLOW-001: `cheapFirst` asks the small sources before YouTube Music (a top-up on mobile data). */
    /** DISCOVER-LEAN-001: the Underground↔Mainstream and Older↔Newer dials (0..1), which add lanes of their own. */
    opts: { allowCandidate?: (track: Dict) => boolean; skipCharts?: boolean; cheapFirst?: boolean; preferExplicit?: boolean; includeUnofficial?: boolean; lean?: { popularity: number; newness: number } } = {},
  ): Promise<{ cands: Dict[]; related: Map<string, Set<string>> }> {
    const n = Math.max(1, seeds.length);
    const allowCandidate = opts.allowCandidate ?? recommendationGuard(seeds);
    const perSeed = Math.max(6, Math.ceil(cfg.perSourceCap / n));
    const c = this.ctx(job);
    const tasks: { source: string; seedKey: string; fn: () => Promise<Rel[]> }[] = [];
    const relatedNames = new Map<string, Set<string>>(seeds.map((s) => [String(s['key']), new Set<string>()]));
    const add = (source: string, seed: Dict, fn: () => Promise<Rel[]>) => tasks.push({ source, seedKey: String(seed['key']), fn });
    const collabShared = { left: COLLAB_RUN_BUDGET, perSeed: collabSeedBudget(seeds.length) };
    const rel = (ts: Dict[], relation: string, via: string | null = null): Rel[] => ts.map((t) => [t, relation, via]);
    // Rounded to the slider's own step so 0.4 reads as a lean of exactly -0.2, not -0.19999.
    const leanOf = (v: number | undefined) => Math.round((2 * Math.min(1, Math.max(0, v ?? 0.5)) - 1) * 100) / 100;
    const popLean = leanOf(opts.lean?.popularity);
    const ageLean = leanOf(opts.lean?.newness);

    let scBridges = 0;
    for (const s of seeds) {
      const prof = profiles[String(s['key'])] as Dict;
      const vid = prof['ytm_vid'] as string | null;
      const dz = prof['dz'] as Dict | null;
      if (vid) {
        add('ytmusic-related', s, async () => rel((await this.ytm.related(vid, c)).songs, 'related_song'));
        add('ytmusic-radio', s, async () => rel(await this.ytm.radio(vid, perSeed + 1, c), 'radio'));
      }
      // Apple's catalogue is searched by the seed's own title and artist (the iTunes search is keyless and cached).
      // WP8 / A7: asked for no more than the seed may keep, so the bytes are not fetched to be dropped.
      const searchWant = Math.min(perSeed, SEARCH_MATCH_PER_SEED);
      const term = [s['artists']?.[0], s['title']].filter(Boolean).join(' ');
      if (term.trim()) add('apple-search', s, async () => rel(await this.apple.search(term, searchWant, c), 'search_match'));
      // Spotify, through the anonymous web-player search on every platform (spotDL as the Windows
      // fallback). A failure just leaves this source empty.
      const spotify = this.spotifySearch;
      if (term.trim() && spotify) add('spotify-search', s, async () => rel(await spotify(term, searchWant), 'search_match'));
      if (s['provider'] === 'soundcloud') {
        add('soundcloud-recommended', s, async () => rel(await this.sc.related(s as never, Math.min(perSeed, 20), c), 'sc_recommended'));
      } else if (!s['fav_artist'] && this.sc && scBridges < 3) {
        scBridges++;
        add('soundcloud-recommended', s, async () => {
          const bridge = await this.sc.recordingBridge(s as never, c);
          return bridge ? rel(await this.sc.related(bridge, Math.min(perSeed, 20), c), 'sc_recommended') : [];
        });
      }
      // Starred artists contribute verified uploads alongside, not instead of, catalogue sources.
      const uploads = prof['soundcloud_artist_candidates'] as Dict[] | undefined;
      if (uploads?.length) add('soundcloud-artist', s, async () => rel(uploads, 'seed_artist_top'));
      const dzAlbum = dz?.['album_id'] ? String(dz['album_id']) : '';
      if (/^\d{1,15}$/.test(dzAlbum) && deepAlbums.has(albumKeyOf(dz as never) ?? '')) {
        add('deezer-album', s, async () => {
          const alb = await this.dz.album(dzAlbum, c);
          return rel(((alb['tracks'] as Dict[] | undefined) ?? []).filter((t) => t['readable'] ?? true).map((t) => this.dz.toTrack(t, alb)), 'same_album');
        });
      }
      const dzArtist = (dz?.['artist_ids'] as Dict | undefined)?.['deezer'] as string | undefined;
      if (dzArtist) {
        add('deezer-artist-radio', s, async () => rel(await this.dz.artistRadio(dzArtist, perSeed, c), 'artist_radio'));
        add('deezer-artist-top', s, async () => rel(await this.dz.artistTop(dzArtist, 5, c), 'seed_artist_top'));
        const k = fresh ? 6 : 4;
        add('deezer-related-artists', s, () => this.relatedArtistTracks(dzArtist, k, job));
        add('deezer-recent', s, () => this.recent(dzArtist, fresh ? 6 : 3, cfg, job));
        add('deezer-collaborators', s, () => this.collaborators(dzArtist, job, collabShared));
        // DISCOVER-LEAN-001: the dials add music the relatedness lanes never reach. Every lane above lists the
        // starting artist's radio, top songs, related acts and collaborators, which is the mainstream of that
        // scene by construction; measured at full Underground the pool held no artist under ~400k Deezer rank.
        // Two sources, not one: a source's rows share one per-source cap taken a row at a time across the seeds, and
        // five seeds' nine related-act rows fill it before any later row of the same list is reached.
        if (popLean <= -LEAN_DEADBAND) {
          add('deezer-underground', s, () => this.undergroundTracks(dzArtist, -popLean, job));
          add('deezer-deep-cuts', s, () => this.deepCuts(dzArtist, job));
        }
        if (Math.abs(ageLean) >= LEAN_DEADBAND) add('deezer-era', s, () => this.eraTracks(dzArtist, ageLean, cfg, job));
      }
    }

    // UNOFFICIAL-SONGS-001: only when the listener turns on "Include unreleased songs, remixes and
    // mashups" do we ask YouTube's videos listing for uploads related to their starting songs. The
    // work is bounded (a few seeds, two questions each, a small page) and, off, adds no task at all,
    // so a default run makes exactly the requests it made before. The filter keeps only uploads that
    // are recognisably one of the starting songs, so no unrelated video joins the queue.
    if (opts.includeUnofficial) {
      const keepVariant = this.catalogVariantsOnly ? catalogVariant : isUnofficialCandidate;
      for (const s of seeds.slice(0, UNOFFICIAL_SEED_BUDGET)) {
        for (const q of unofficialQueries(s as never)) {
          add('ytmusic-unofficial', s, async () => {
            job.token.check();
            // UNOFFICIAL-YT-001: youtube.com's own search, where the fan uploads are.
            const found = await this.searchVariants(job, q, c);
            // A user upload is not the catalogue's song, so it is asked for as a song deliberately:
            // the queue and the player would drop a `video`. Its own id is kept, so selecting it
            // plays that exact upload and never the original it was made from.
            const keep = found
              .filter((t) => keepVariant(t, seeds as never))
              .map((t) => ({ ...t, kind: 'song', unofficial: true }));
            return rel(keep, 'unofficial', q);
          });
        }
      }
      // UNOFFICIAL-SONGS-001 (rule A): one "<artist> unreleased" question per distinct lead artist,
      // on top of the per-song ones — the ask that finds a leak titled after the artist but no
      // starting song. Bounded by artist (not by seed) so the run's request count stays small.
      for (const ask of unofficialArtistQueries(seeds as never, this.catalogVariantsOnly)) {
        add('ytmusic-unofficial', ask.seed as Dict, async () => {
          job.token.check();
          const found = await this.searchVariants(job, ask.query, c);
          const keep = found
            .filter((t) => keepVariant(t, seeds as never))
            .map((t) => ({ ...t, kind: 'song', unofficial: true }));
          return rel(keep, 'unofficial', ask.query);
        });
      }
      // UNOFFICIAL-SONGS-001: the mashup producers' own channels, read one browse each. A producer
      // names the acts they mix in the title, so their uploads are kept when they name a starting
      // artist or repeat a starting song — even though no starting song names the producer.
      if (seeds.length && !this.catalogVariantsOnly) {
        for (const ch of MASHUP_CHANNELS) {
          add('ytmusic-mashup-channel', seeds[0]!, async () => {
            job.token.check();
            const found = (await this.ytm.channelUploads(ch.id, c)) as unknown as Dict[];
            const keep = found
              .filter((t) => isUnofficialChannelUpload(t, seeds as never))
              .map((t) => ({ ...t, kind: 'song', unofficial: true }));
            return rel(keep, 'unofficial', ch.name);
          });
        }
      }
    }

    // exploration pool from the seeds' own platform-stated genres. The Python builds this list by
    // appending (name, seed) pairs after testing a bare name against it, so it never de-duplicates;
    // the same is kept here so the candidates match.
    const tagNames: { name: string; s: Dict }[] = [];
    for (const s of seeds) {
      const dz = (profiles[String(s['key'])] as Dict)['dz'] as Dict | null;
      for (const g of (dz?.['tags'] as Dict[] | undefined) ?? []) tagNames.push({ name: g['name'], s });
    }
    // DISCOVER-LEAN-001: an explicit Mainstream lean keeps the charts even for a small-scene listener.
    if (tagNames.length && !(opts.skipCharts && popLean < LEAN_DEADBAND)) {
      const ids = await this.call<Record<string, number>>(job, 'deezer-genre-ids', () => this.dz.genreIds(c), {});
      for (const { name, s } of tagNames.slice(0, 2)) {
        // genreIds is keyed by our canonical genre (normalize), not by Deezer's display name: asking
        // for ids['Rap/Hip Hop'] never matched, so this source quietly never fired (GENRE-WORD-001).
        const gid = ids[G.normalize(name) ?? ''] ?? ids[fold(name)] ?? ids[name];
        if (gid) add('deezer-genre-chart', s, async () => rel(await this.dz.genreChart(gid, 10, c), 'genre_chart', name));
      }
    }

    // COLOR-DISCOVERY-001: the listener's colours ask for music of their own. These are the only
    // asks that do not come from a starting song, which is exactly why discovery can keep going
    // after every seed's own sources are spent. Each ask is pinned to a starting song so the merge
    // and the reason still name one, and the relation says a colour found it.
    const asks = tasteAsks(colour.colours, colour.cursor, TASTE_ASKS_PER_RUN);
    asks.forEach((ask, i) => {
      const owner = seeds[i % seeds.length] as Dict | undefined;
      if (!owner) return;
      if (ask.kind === 'artist') {
        // Deezer's artist search can return a song whose title contains
        // the name, or a different act such as Future Islands for Future.
        add('taste-artist', owner, async () => {
          const requested = fold(ask.term);
          const credited = (t: Dict) => (t.artists as string[]).some(name => fold(name) === requested);
          const hits = await this.dz.search(`artist:"${ask.term}"`, 12, c, ask.page);
          const exact = hits.filter(credited);
          if (exact.length) return rel(exact, TASTE_RELATION, ask.label);
          const artist = await this.dz.artistByName(ask.term, c);
          if (!artist) return [];
          const top = await this.dz.artistTop(artist.id, 12, c);
          return rel(top.filter(credited), TASTE_RELATION, ask.label);
        });
        return;
      }
      // GENRE-WORD-001: a colour with no reference artists is asked for by Deezer's own genre id, so the
      // answer is music Deezer files under that genre - not songs with the word in the title.
      add('taste-genre', owner, async () => {
        const ids = await this.call<Record<string, number>>(job, 'deezer-genre-ids', () => this.dz.genreIds(c), {});
        let gid: number | undefined;
        for (const name of deezerGenreTerms(ask.genre, ask.term)) {
          gid = ids[G.normalize(name) ?? ''] ?? ids[fold(name)];
          if (gid) break;
        }
        if (!gid) return [];
        // A genre chart is about a hundred rows, so the run's page wraps rather than walking off the end.
        const page = Math.max(0, ask.page) % 8;
        const want = Math.min(100, 12 * (page + 1));
        const hits = (await this.dz.genreChart(gid, want, c)).slice(page * 12);
        return rel(hits, TASTE_RELATION, ask.label);
      });
    });

    // Widening: one colour per run is followed out to the artists Deezer puts beside its reference
    // artist, so a colour is never limited to the three names the catalogue happens to list.
    const wide = tasteWideAsk(colour.colours, colour.cursor);
    if (wide && seeds.length) {
      add('taste-wide', seeds[0] as Dict, async () => {
        const aid = (await this.dz.artistByName(wide.term, c))?.id;
        if (!aid || !/^\d{1,15}$/.test(aid)) return [];
        const out: Rel[] = [];
        const skip = (wide.depth % 3) * 4;
        const similar = await this.dz.relatedArtists(aid, skip + 4, c);
        for (const a of (similar.length > skip ? similar.slice(skip) : similar).slice(0, 4)) {
          job.token.check();
          for (const t of await this.dz.artistTop(a.id, 3, c)) out.push([t, TASTE_RELATION, wide.label]);
        }
        return out;
      });
    }

    // similar-artist names from YT Music feed the artist factor
    const similar: { seedKey: string; fn: () => Promise<string[]> }[] = [];
    for (const s of seeds) {
      const vid = (profiles[String(s['key'])] as Dict)['ytm_vid'] as string | null;
      if (vid) similar.push({ seedKey: String(s['key']), fn: async () => (await this.ytm.related(vid, c)).artists.map((a) => a.name) });
    }

    const results = new Map<string, Map<string, Rel[]>>();
    const addTo = (map: Map<string, Map<string, Rel[]>>, r: { source: string; seedKey: string; out: Rel[] }) => {
      const bySeed = map.get(r.source) ?? new Map<string, Rel[]>();
      map.set(r.source, bySeed);
      bySeed.set(r.seedKey, [...(bySeed.get(r.seedKey) ?? []), ...r.out]);
    };
    /**
     * Round-robin merge of a result map; builds fresh copies, so it is safe to run on partial state.
     *
     * WP8 / A6: the cut down to `mergedCap` goes round-robin across the sources, not down the task
     * list. Merging one source at a time and slicing the tail off afterwards let the handful of
     * sources asked first (YouTube Music's two lists and the keyless catalogue searches for the
     * seed's own "artist title") fill the whole cap, so Deezer's related artists, its recent
     * releases, the genre charts and the listener's own colour sources were cut away whole. Each
     * source now gives up its rows one round at a time, so no source is silenced by its position.
     */
    /** WP8 / A7: whether a row is one of this run's starting songs under another title or catalogue. */
    const isSeedRecording = (t: Dict): boolean => seeds.some((sd) => matchRecordings(sd as never, t as never).verdict === 'same');
    const mergeFrom = (res: Map<string, Map<string, Rel[]>>): Dict[] => {
      const merged = new Map<string, Dict>();
      const order: string[] = [];
      // Per source: the rows that survive the per-source cap, already round-robin across the seeds.
      const bySource: { rows: { t: Dict; prov: Dict }[] }[] = [];
      for (const [source, bySeed] of res) {
        const lists = seeds.map((s) => bySeed.get(String(s['key'])) ?? []);
        const rows: { t: Dict; prov: Dict }[] = [];
        // WP8 / A7: the catalogue search for a seed's own "artist title" mostly turns up the same
        // recording again and is not relatedness, so it keeps a fixed share per seed and no more.
        const searchTaken = seeds.map(() => 0);
        let taken = 0;
        for (let i = 0; taken < cfg.perSourceCap && lists.some((l) => i < l.length); i++) {
          lists.forEach((lst, si) => {
            if (i >= lst.length || taken >= cfg.perSourceCap) return;
            const [t, relation, via] = lst[i] as Rel;
            // WP8 / A7: a row matchRecordings calls the same recording as a starting song is that song
            // again (a remaster title, another catalogue's copy), not a find: it is dropped here, before
            // it can take a per-source, per-seed search or mergedCap slot. An uncertain verdict is kept.
            if (!allowCandidate(t) || isSeedRecording(t)) return;
            if (relation === 'search_match') {
              if ((searchTaken[si] as number) >= SEARCH_MATCH_PER_SEED) return;
              searchTaken[si] = (searchTaken[si] as number) + 1;
            }
            if (relation === 'related_artist_top' || relation === 'underground_artist_top') relatedNames.get(String((seeds[si] as Dict)['key']))?.add(fold(String((t['artists'] as string[])[0] ?? '')));
            rows.push({ t, prov: { seed: (seeds[si] as Dict)['key'], relation, rank: i, source, via } });
            taken += 1;
          });
        }
        bySource.push({ rows });
      }
      // The cap itself, taken a round at a time across the sources. A row that merges into a song
      // already held costs nothing; only a song kept in the queue counts against the cap.
      let kept = 0;
      for (let i = 0; kept < cfg.mergedCap && bySource.some((s) => i < s.rows.length); i++) {
        for (const s of bySource) {
          const r = s.rows[i];
          if (!r || kept >= cfg.mergedCap) continue;
          const before = order.length;
          this.merge(merged, order, r.t, r.prov, opts.preferExplicit === true);
          if (order.length > before && r.t['kind'] !== 'video') kept += 1;
        }
      }
      // user uploads / mixes are not songs
      return order.map((k) => merged.get(k) as Dict).filter((x) => x['kind'] !== 'video');
    };

    // The live map fills in completion order and only feeds the provisional first wave; the final
    // merge below uses task order, so the finished queue stays deterministic however the network raced.
    const live = new Map<string, Map<string, Rel[]>>();
    let partialFired = false;
    let tasksDone = 0;
    // QUEUE-DATA-FLOW-001: only the order of asking changes; the merge below still reads the answers in task order.
    const asking = opts.cheapFirst ? cheapestFirst(tasks) : tasks;
    const answered = await pmap(asking, 4, async (t) => {
      const r = { ...t, out: await this.call(job, `${t.source}:${(t.seedKey.split('|')[1] ?? '').slice(0, 30)}`, t.fn, [] as Rel[]) };
      addTo(live, r);
      tasksDone += 1;
      if (!partialFired && onPartial && tasksDone >= Math.min(4, tasks.length)) {
        const quick = mergeFrom(live);
        if (quick.length >= 8) {
          partialFired = true;
          onPartial(quick.slice(0, cfg.mergedCap), relatedNames);
        }
      }
      return r;
    });
    const done = opts.cheapFirst ? tasks.map((t) => answered[asking.indexOf(t)]!) : answered;
    for (const t of done) addTo(results, t);
    const sims = await pmap(similar, 4, async (t) => ({ ...t, out: await this.call(job, `ytmusic-similar-artists:${(t.seedKey.split('|')[1] ?? '').slice(0, 30)}`, t.fn, [] as string[]) }));
    for (const t of sims) for (const name of t.out) relatedNames.get(t.seedKey)?.add(fold(name));

    const cands = mergeFrom(results);
    return { cands: cands.slice(0, cfg.mergedCap), related: relatedNames };
  }

  /** DISCOVER-BREADTH-001: songs by artists who share a verified Deezer credit with this artist, up to three steps out. */
  private async collaborators(artistId: string, job: Job, shared: { left: number; perSeed: number }): Promise<Rel[]> {
    const c = this.ctx(job);
    const hits = await walkCollaborators({ id: artistId, name: artistId }, (id) => this.dz.artistTopCredits(id, 25, c), { check: () => job.token.check(), shared, budget: shared.perSeed });
    return hits.map((h) => [h.track, `collab_${h.hop}`, h.via] as Rel);
  }

  private async relatedArtistTracks(artistId: string, k: number, job: Job): Promise<Rel[]> {
    const c = this.ctx(job);
    const out: Rel[] = [];
    for (const a of (await this.dz.relatedArtists(artistId, k, c)).slice(0, k)) {
      job.token.check();
      for (const t of await this.dz.artistTop(a.id, 3, c)) out.push([t, 'related_artist_top', a.name]);
    }
    return out;
  }

  /**
   * DISCOVER-LEAN-001 (owner, 2026-12-16: "a slider for underground to mainstream songs / artist in that genre, so
   * a user can pick to either hear songs / artist that have amount listens or low amount of listens"). Two reads
   * the relatedness lanes never make:
   *  - LESS-FOLLOWED ARTISTS: Deezer's related list for the starting artist, sorted by followers ascending (the
   *    relatedness lanes take the first, most popular acts). Measured: a pop star's 20 related acts all have over a
   *    million fans, so past half lean the walk goes one hop further, to the related acts of the three least-followed,
   *    where 55k-90k-fan artists appear. The ceiling tightens with the lean (300k at the deadband, 40k at full); when
   *    nobody fits, the least-followed stand in, so the lane always widens the pool downward.
   *  - DEEP CUTS: the starting artist's own catalogue listing runs to a hundred songs sorted by listens; its tail
   *    (rank ~20k-100k against 500k-1M for the hits) is the low-listen music of an artist the listener already likes.
   */
  private async undergroundTracks(artistId: string, lean: number, job: Job): Promise<Rel[]> {
    const c = this.ctx(job);
    const out: Rel[] = [];
    const hop1 = (await this.dz.relatedArtists(artistId, UNDERGROUND_RELATED_READ, c)).filter((a) => typeof a.fans === 'number');
    const ceiling = undergroundFanCeiling(lean);
    const byFans = (xs: typeof hop1) => [...xs].sort((a, b) => (a.fans ?? 0) - (b.fans ?? 0));
    let acts = byFans(hop1);
    if (acts.length && lean >= UNDERGROUND_HOP2_LEAN) {
      const seen = new Set<string>([artistId, ...acts.map((a) => a.id)]);
      const further: typeof hop1 = [];
      for (const a of acts.slice(0, UNDERGROUND_ARTISTS)) {
        job.token.check();
        for (const b of await this.dz.relatedArtists(a.id, UNDERGROUND_RELATED_READ, c)) {
          if (typeof b.fans !== 'number' || seen.has(b.id)) continue;
          seen.add(b.id);
          further.push(b);
        }
      }
      acts = byFans([...acts, ...further]);
    }
    const under = acts.filter((a) => (a.fans ?? Infinity) <= ceiling);
    for (const a of (under.length ? under : acts).slice(0, UNDERGROUND_ARTISTS)) {
      job.token.check();
      for (const t of await this.dz.artistTop(a.id, 3, c)) out.push([t, 'underground_artist_top', a.name]);
    }
    return out;
  }

  /** DISCOVER-LEAN-001: the starting artist's own least-listened songs (see undergroundTracks). */
  private async deepCuts(artistId: string, job: Job): Promise<Rel[]> {
    const c = this.ctx(job);
    const listens = (t: Dict): number => { const r = Number(t['popularity']); return Number.isFinite(r) && r > 0 ? r : Number.POSITIVE_INFINITY; };
    const catalogue = ((await this.dz.artistTop(artistId, DEEP_CUT_LISTING, c)) as unknown as Dict[]).filter((t) => Number.isFinite(listens(t)));
    // A deep cut is low-listen in its own right: well under the artist's biggest song AND under an absolute ceiling,
    // so a four-song catalogue does not hand its second hit over as a "rarity".
    const biggest = Math.max(0, ...catalogue.map(listens));
    return catalogue.filter((t) => listens(t) <= Math.min(DEEP_CUT_RANK_CEILING, biggest * DEEP_CUT_SHARE_OF_BIGGEST))
      .sort((a, b) => listens(a) - listens(b)).slice(0, DEEP_CUTS)
      .map((t) => [t, 'deep_cut', null] as Rel);
  }

  /**
   * DISCOVER-LEAN-001: the Older↔Newer lean reads the starting artist's and two related artists' album listings
   * (one call each, every album dated) and opens the albums at the asked end of each catalogue: the earliest for
   * Older, the latest outside the new-release window for Newer (`recent` already covers that window). Three songs
   * per album, each carrying the album's release date, so the age factor has a year to read at the first ranking:
   * Deezer's radio and top-song listings carry no date at all, which left Older↔Newer blind to nine rows in ten.
   */
  private async eraTracks(artistId: string, lean: number, cfg: EngineConfig, job: Job): Promise<Rel[]> {
    const c = this.ctx(job);
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const artists: { id: string; name: string | null }[] = [{ id: artistId, name: null }, ...(await this.dz.relatedArtists(artistId, ERA_RELATED, c)).slice(0, ERA_RELATED)];
    const perArtist = Math.abs(lean) >= 0.75 ? 2 : 1;
    const out: Rel[] = [];
    for (const a of artists) {
      job.token.check();
      const dated = (await this.dz.recentAlbums(a.id, ERA_ALBUMS_READ, c))
        .map((alb) => ({ alb, when: Date.parse(`${String(alb['release_date'] ?? '')}T00:00:00Z`) }))
        .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x.alb['release_date'] ?? '')) && !Number.isNaN(x.when) && String(x.alb['record_type'] ?? 'album') !== 'single');
      if (!dated.length) continue;
      const chosen = lean < 0
        ? dated.sort((x, y) => x.when - y.when).slice(0, perArtist)
        : dated.filter((x) => (today - x.when) / DAY_MS > cfg.newReleaseDays).sort((x, y) => y.when - x.when).slice(0, perArtist);
      for (const { alb } of chosen) {
        job.token.check();
        const full = await this.dz.album(String(alb['id']), c);
        for (const t of ((full['tracks'] as Dict[]) ?? []).slice(0, 3)) {
          if (t['readable'] === false) continue;
          out.push([this.dz.toTrack(t, full) as Dict, 'era_album', a.name]);
        }
      }
    }
    return out;
  }

  /** Albums released inside the rolling window by the seed artist and its related artists. */
  private async recent(artistId: string, k: number, cfg: EngineConfig, job: Job): Promise<Rel[]> {
    const c = this.ctx(job);
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const artists: { id: string; name: string | null }[] = [{ id: artistId, name: null }, ...(await this.dz.relatedArtists(artistId, k, c)).slice(0, k)];
    const out: Rel[] = [];
    for (const a of artists) {
      job.token.check();
      for (const alb of await this.dz.recentAlbums(a.id, 5, c)) {
        const rd = String(alb['release_date'] ?? '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(rd)) continue;
        const when = Date.parse(`${rd}T00:00:00Z`);
        if (Number.isNaN(when)) continue;
        const age = Math.floor((today - when) / DAY_MS);
        if (!(age >= -7 && age <= cfg.newReleaseDays)) continue;
        const full = await this.dz.album(String(alb['id']), c);
        for (const t of ((full['tracks'] as Dict[]) ?? []).slice(0, 3)) {
          if (t['readable'] === false) continue;
          out.push([this.dz.toTrack(t, full) as Dict, 'recent', a.name]);
        }
      }
    }
    return out;
  }

  private merge(merged: Map<string, Dict>, order: string[], t: Dict, prov: Dict, preferExplicit = false): void {
    let key = String(t['key']);
    let existing = merged.get(key);
    if (existing && matchRecordings(existing as never, t as never).verdict === 'different') {
      key = `${key}#${t['provider']}:${t['platform_id']}`;
      existing = merged.get(key);
    }
    if (!existing) {
      merged.set(key, { ...t, key, provenance: [prov], links: { [t['provider']]: { url: t['url'], id: t['platform_id'] } } });
      order.push(key);
      return;
    }
    if (preferExplicit) preferExplicitRow(existing, t);
    const provs = existing['provenance'] as Dict[];
    if (!provs.some((p) => p['seed'] === prov['seed'] && p['relation'] === prov['relation'])) provs.push(prov);
    const links = existing['links'] as Dict;
    links[t['provider']] ??= { url: t['url'], id: t['platform_id'] };
    for (const f of ['preview', 'bpm', 'isrc', 'duration', 'artwork', 'album']) if (!existing[f] && t[f]) existing[f] = t[f];
    if (!(existing['tags'] as unknown[] | undefined)?.length && (t['tags'] as unknown[] | undefined)?.length) existing['tags'] = t['tags'];
    const rNew = t['release'] as Dict | null;
    const rOld = existing['release'] as Dict | null;
    const rank: Record<string, number> = { day: 3, month: 2, year: 1 };
    if (rNew && (!rOld || (rank[rNew['precision']] ?? 0) > (rank[rOld['precision']] ?? 0))) existing['release'] = rNew;
    if (t['provider'] === 'deezer' && existing['dz_id'] === undefined) existing['dz_id'] = t['platform_id'];
  }

  // ---------------------------------------------------------------------------------------
  /** Deezer details for the leading candidates: confident match, BPM, ISRC, album genres. */
  async enrich(job: Job, cands: Dict[], limit = 40): Promise<void> {
    const c = this.ctx(job);
    await pmap(cands.slice(0, limit), 3, (cand) => this.detail(job, cand, c));
    await this.genresFromMusicBrainz(job, cands.slice(0, limit));
    await this.subgenresFromMusicBrainz(job, cands.slice(0, limit));
  }

  /** One candidate's Deezer details. What Deezer says of its genre replaces a guess, never real metadata. */
  private async detail(job: Job, cand: Dict, c: Ctx, genreOnly = false): Promise<void> {
    if (job.token.cancelled) return;
    const links = ((cand['links'] as Dict | undefined) ?? (cand['links'] = {})) as Dict;
    if (!links['deezer']) {
      const res = await this.call(job, `match:${String(cand['title']).slice(0, 24)}`, () => this.dz.findMatch(cand as never, c), NO_MATCH);
      if (!res.match) {
        // GENRE-LOAD-001: a song with no length cannot be proved the same recording, so nothing of
        // the other song's is copied. Its genre is still read: the same title by the same artist is
        // the same kind of music.
        const alike = genreOnly ? res.uncertain.find((u) => (u as Dict)['match_note'] === NO_LENGTH) : undefined;
        if (!alike || hasRealTag(cand)) return;
        const read = await this.call<Dict | null>(job, `detail:${String(cand['title']).slice(0, 24)}`, async () => this.dz.withGenres(await this.dz.track(String(alike.platform_id), c), c) as Dict, null);
        if ((read?.['tags'] as unknown[] | undefined)?.length) cand['tags'] = read!['tags'];
        return;
      }
      links['deezer'] = { url: res.match.url, id: res.match.platform_id };
    }
    const did = String(links['deezer'].id);
    const full = await this.call<Dict | null>(job, `detail:${String(cand['title']).slice(0, 24)}`, async () => this.dz.withGenres(await this.dz.track(did, c), c) as Dict, null);
    if (!full) return;
    for (const f of ['preview', 'bpm', 'isrc', 'artwork']) if (!cand[f] && full[f]) cand[f] = full[f];
    if (!hasRealTag(cand) && (full['tags'] as unknown[] | undefined)?.length) cand['tags'] = full['tags'];
    const fr = full['release'] as Dict | null;
    const cr = cand['release'] as Dict | null;
    if (fr && (!cr || cr['precision'] !== 'day')) cand['release'] = fr;
    cand['dz_id'] = did;
  }

  /**
   * GENRE-LOAD-001: `enrich` reads the 40 leading songs of an early ranking, but the songs finally
   * shown are chosen later, so one of them could reach the list with no genre (or only a guess)
   * although one small read would have named it. This reads those, in the order they are shown.
   * Like the artist lookup below it has its own small allowance: by now the run's cap is usually spent.
   */
  async genresForShown(job: Job, shown: Dict[], limit = 24): Promise<void> {
    const meter = job.meter ? job.meter.reserve(800_000) : null;
    const c: Ctx = { token: job.token, ...(meter ? { meter } : {}) };
    const todo = shown.filter((cand) => !hasRealTag(cand) && cand['dz_id'] === undefined).slice(0, limit);
    await pmap(todo, 3, (cand) => this.detail(job, cand, c, true));
  }

  /**
   * Deezer names a rap song's album 'Rap/Hip Hop' and nothing finer. The artist's MusicBrainz tags say
   * which kind of hip-hop it is, so a song with only the family asks once per artist (capped per run,
   * cached for a month). The subgenre is added beside the family tag, never in place of it.
   *
   * GENRE-LOAD-001: a song with no genre of its own (none at all, or only a guess) asks too. It used
   * to be skipped, so Sade or Michael Jackson could show no genre while MusicBrainz had one. What the
   * listeners say then stands in place of the guess.
   */
  async subgenresFromMusicBrainz(job: Job, cands: Dict[], cap = 4): Promise<void> {
    const MONTH = 30 * 24 * 3600;
    const done = job.artistTags ?? new Map<string, Tag[]>();
    // By now the heavy sources have usually spent this request's cap, and these answers are a few KB:
    // they get their own small allowance (still inside the day's) so the subgenre is not starved.
    const meter = job.meter ? job.meter.reserve(300_000) : null;
    const remembered = this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY);
    const ask = (artist: string, k: string): Promise<Tag[]> =>
      this.call<Tag[]>(job, `mba:${k}`, () =>
        lookupArtistSubs(this.store, this.http, artist, { ...(meter ? { meter } : {}), token: job.token },
          (key, fn) => cached(this.store, key, 'metadata', MONTH, fn) as Promise<never>, Math.floor(Date.now() / 1000)), []);
    let asked = 0;
    for (const cand of cands) {
      const tags = (cand['tags'] as Tag[] | undefined) ?? [];
      const bare = !hasRealTag(cand);
      if (!bare && !needsSub(tags)) continue;
      const artist = artistName(cand);
      if (!artist || artist.length > 80) continue;
      const k = fold(artist);
      let subs = done.get(k) ?? (remembered?.[k]?.tags.length ? remembered[k]!.tags : undefined);
      if (!subs) {
        if (asked >= cap || (job.pressTiming && done.size >= 12)) continue;
        asked += 1;
        subs = await ask(artist, k);
        done.set(k, subs);
      }
      if (subs.length && (bare || artistTagsFit(tags, subs))) {
        cand['tags'] = bare ? mergeTags(subs) : mergeTags(tags, subs);
        job.sources['musicbrainz_artist'] = { labeled: Number((job.sources['musicbrainz_artist'] as Dict | undefined)?.['labeled'] ?? 0) + 1 };
      }
    }
    // The same answer, for the listening history: the taste card reads each saved play through this map.
    for (const name of artistsToAsk(this.store.feedback(), this.store.get<ArtistSubsMap>(ARTIST_SUBS_KEY), Math.floor(Date.now() / 1000)).slice(0, 6)) {
      if (done.has(fold(name))) continue;
      if (job.pressTiming && done.size >= 12) break;
      done.set(fold(name), await ask(name, fold(name)));
    }
  }

  /**
   * Last metadata rung: songs Deezer could not label but that carry an ISRC ask MusicBrainz, whose
   * listeners tag recordings. Capped per run and cached for a month; a failure labels nothing.
   */
  private async genresFromMusicBrainz(job: Job, cands: Dict[], cap = 5): Promise<void> {
    const MONTH = 30 * 24 * 3600;
    let asked = 0;
    for (const cand of cands) {
      if ((cand['tags'] as unknown[] | undefined)?.length || !cand['isrc'] || asked >= cap) continue;
      const isrc = String(cand['isrc']).replace(/[^A-Za-z0-9]/g, '').slice(0, 15);
      if (!isrc) continue;
      asked += 1;
      const url = `https://musicbrainz.org/ws/2/recording?query=isrc:${isrc}&fmt=json&limit=1`;
      const body = await this.call<Dict | null>(job, `mb:${isrc}`, () =>
        cached(this.store, `mb:isrc:${isrc}`, 'metadata', MONTH, () => this.http.getJson<Dict>(url, { maxBytes: 200_000, ...(job.meter ? { meter: job.meter } : {}), category: 'metadata', headers: { 'user-agent': MUSICBRAINZ_UA, accept: 'application/json' }, token: job.token })), null);
      const tags = body ? tagsFromMusicBrainz(body) : [];
      if (tags.length) {
        cand['tags'] = tags;
        job.sources['musicbrainz'] = { labeled: Number((job.sources['musicbrainz'] as Dict | undefined)?.['labeled'] ?? 0) + 1 };
      }
    }
  }

  // ---------------------------------------------------------------------------------------
  async vectorFor(job: Job, dzId: string | null, preview: string | null): Promise<Float64Array | null> {
    if (!dzId) return null;
    const vkey = `deezer:${dzId}`;
    const v = this.store.vectorGet(vkey, A.MODEL_ID, A.PREPROCESS_ID);
    if (v) {
      job.audio['cached'] = (job.audio['cached'] ?? 0) + 1;
      return Float64Array.from(v);
    }
    if (!preview) return null;
    return this.embedPreview(job, vkey, dzId, preview);
  }

  /**
   * Tempo only, for a song the embedding budget did not reach (or a device without the model):
   * download the preview, decode, measure, remember. The embedding path measures tempo as a side
   * effect; this one exists so a song can still be placed by tempo when no vector will ever come.
   */
  async tempoFor(job: Job, dzId: string, preview: string): Promise<number | null> {
    const known = this.store.get<number>(`bpm:${dzId}`);
    if (typeof known === 'number') return known;
    const c = this.ctx(job);
    try {
      const url = await this.dz.freshPreview(dzId, preview, c);
      if (!url) return null;
      const { response } = await this.http.get(url, { maxBytes: TRANSFER.perAudioFile, ...(job.meter ? { meter: job.meter } : {}), category: 'audio', token: job.token, retries: 0 });
      const decoded = await decodeToMono48k(response.body);
      const r = this.encoder
        ? await this.encoder.analyse(decoded, false)
        : (() => {
            const y = A.trimSilence(decoded);
            const tooShort = y.length < A.SR * 5;
            return { tooShort, bpm: tooShort ? null : A.estimateBpm(y) };
          })();
      if (r.tooShort) return null;
      const bpm = r.bpm;
      if (bpm) {
        await this.store.put(`bpm:${dzId}`, bpm);
        job.audio['tempo'] = (job.audio['tempo'] ?? 0) + 1;
      }
      return bpm;
    } catch (e) {
      if (e instanceof Cancelled || e instanceof BudgetExceeded) throw e;
      return null;
    }
  }

  /**
   * Embed the complete song the shell already holds, instead of Deezer's 30 seconds
   * (FULL-SONG-EMBED-001).
   *
   * Measured against a four-section test signal: the first 30 seconds sit at cosine 0.976 to the
   * whole song's embedding, while eight windows spread across it reach 0.9997 — for eight ONNX runs
   * against the preview path's five. These are local bytes off the device's own disk, so nothing is
   * metered: the daily transfer allowance is about the network, and no network was used.
   *
   * The vector is stored under the caller's key with its provenance, so `vectorSource` can later
   * tell a full-song vector from a preview one and an upgrade is not repeated.
   */
  async embedFullSong(job: Job, rec: string, data: Uint8Array, maxSegments = FULL_SONG_SEGMENTS): Promise<{ vector: Float64Array; segments: number; seconds: number; source: string } | null> {
    job.token.check();
    if (!this.encoder) return null;
    const t0 = performance.now();
    try {
      const decoded = await decodeToMono48k(data);
      job.token.check();
      const r = await this.encoder.analyse(decoded, true, maxSegments);
      if (r.tooShort) {
        job.audio['too_short'] = (job.audio['too_short'] ?? 0) + 1;
        return null;
      }
      if (!r.vector) throw new Error('the audio worker returned no embedding');
      const segments = r.segments ?? 0;
      const source = `local-full-song-${segments}seg`;
      await this.store.vectorPut(rec, A.MODEL_ID, A.PREPROCESS_ID, r.vector, source);
      if (r.bpm) await this.store.put(`bpm:${rec}`, r.bpm);
      job.audio['embedded_full'] = (job.audio['embedded_full'] ?? 0) + 1;
      (job.audio['infer_ms'] ??= []).push(Math.round(r.inferMs));
      return { vector: Float64Array.from(r.vector), segments, seconds: r.seconds ?? 0, source };
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      job.audio['failed'] = (job.audio['failed'] ?? 0) + 1;
      (job.audio['errors'] ??= []).push(`${(e as Error).name}: ${String((e as Error).message).slice(0, 100)}`);
      return null;
    } finally {
      (job.audio['full_song_ms'] ??= []).push(Math.round(performance.now() - t0));
    }
  }

  private async embedPreview(job: Job, vkey: string, dzId: string, preview: string): Promise<Float64Array | null> {
    job.token.check();
    if (!this.encoder) return null;
    const c = this.ctx(job);
    const t0 = performance.now();
    let data: Uint8Array;
    try {
      // Preview URLs are signed for ~15 minutes but track metadata is cached for days: re-sign first.
      const url = await this.dz.freshPreview(dzId, preview, c);
      if (!url) throw new ProviderError('Deezer no longer offers a preview for this track');
      const { response } = await this.http.get(url, { maxBytes: TRANSFER.perAudioFile, ...(job.meter ? { meter: job.meter } : {}), category: 'audio', token: job.token, retries: 1 });
      // an expired or refused signature answers with a small HTML page; never decode that as audio
      if (response.status >= 400) throw new ProviderError(`preview HTTP ${response.status}`);
      data = response.body;
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      if (e instanceof BudgetExceeded) {
        job.audio['budget_stops'] = (job.audio['budget_stops'] ?? 0) + 1;
        job.audio['last_budget'] = e.message;
        throw e;
      }
      job.audio['failed'] = (job.audio['failed'] ?? 0) + 1;
      (job.audio['errors'] ??= []).push(String((e as Error).message).slice(0, 120));
      return null;
    }
    const dlMs = performance.now() - t0;
    try {
      const decoded = await decodeToMono48k(data);
      job.token.check();
      const r = await this.encoder.analyse(decoded, true);
      if (r.tooShort) {
        job.audio['too_short'] = (job.audio['too_short'] ?? 0) + 1;
        return null;
      }
      // Deezer reports 0 BPM for many songs; the decoded preview is already here, so it was measured.
      if (r.bpm) {
        await this.store.put(`bpm:${dzId}`, r.bpm);
        job.audio['tempo'] = (job.audio['tempo'] ?? 0) + 1;
      }
      if (!r.vector) throw new Error('the audio worker returned no embedding');
      await this.store.vectorPut(vkey, A.MODEL_ID, A.PREPROCESS_ID, r.vector, 'deezer-preview-30s');
      job.audio['embedded'] = (job.audio['embedded'] ?? 0) + 1;
      (job.audio['infer_ms'] ??= []).push(Math.round(r.inferMs));
      (job.audio['download_ms'] ??= []).push(Math.round(dlMs));
      return Float64Array.from(r.vector);
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      job.audio['failed'] = (job.audio['failed'] ?? 0) + 1;
      (job.audio['errors'] ??= []).push(`${(e as Error).name}: ${String((e as Error).message).slice(0, 100)}`);
      return null;
    }
  }
}
