import { phoneTimer } from './native-http';
import type { Track } from '../api';
import { cacheStateOf, streamingCard, preloadPlan, NEXT_TRACKS, type CardCache, type PreloadSetting } from './queue-controls';
import type { LocalStatus } from './local-audio';
import { youtubeAgeRefusal } from './source-failure';

/** WHOLE-QUEUE-001: disk prefetch, NOT a second bank of audio elements/Blobs. */
export interface QueueCacheStatus {
  total: number; ready: number; active: number; failed: number; blocked: boolean; queued: number;
  parallel: number; bulkActive: boolean;
  /**
   * Songs that failed and have another attempt booked (RETRY-SPIN-001).
   *
   * Owner: "i dont see a spinning arrow indicating active retrying." A song serving its
   * 5s/30s/2min/5min backoff is neither downloading nor given up on, and counting it only as
   * `failed` left the interface looking idle while the app was still working. A song parked for
   * want of cache space is NOT retrying — it is waiting for room, which the blocked flag says.
   */
  retrying: number;
}
interface Library {
  checkHeld?(urls: readonly string[]): Promise<void>;
  status(url: string): string;
  observe?(urls: readonly string[]): void;
  /** Ask the shell about one link now, without starting a download. */
  refresh?(url: string): Promise<void>;
  error(url: string): string | null;
  retryAt?(url: string): number;
  ensure(url: string, label: string, retry: boolean, background: boolean, offline?: boolean): Promise<void>;
  subscribe(fn: () => void): () => void;
}
interface Backend {
  /**
   * The link to download for this song. `exclude` names links that already failed, so a resolver
   * can offer a different source instead of repeating one that cannot work (SOURCE-SWAP-001).
   */
  resolve(track: Track, retry?: boolean, exclude?: readonly string[], avoidYouTube?: boolean): Promise<string | null>;
  /** A terminal refusal of this upload means the rest of signed-out YouTube is not a fallback. */
  avoidYouTube?(track: Track, url: string, error: string | null): boolean;
  repairOnRejection?: boolean;
  /** Linked Docker views share the server's file set. */
  linkedSession?: boolean;
  forget?(track: Track, url: string): void;
  known?(track: Track): string | null;
  /** Read-only alternatives. Never pass a candidate to resolve, ensure or cache-config. */
  aliases?(track: Track): readonly string[];
  heldCopy?(track: Track): string | null;
  probeCopy?(track: Track): Promise<string | null>;
  /** A linked cache is playable, but never counts as a completed local download. */
  linked?(track: Track): string | null;
  streamable?(key: string): boolean;
  serverPriority?(key:string, now:number): 'wait' | 'backup' | undefined;
  onLinkedChange?(fn: (before: ReadonlyMap<string,string>) => void): () => void;
  /** Previously expired discovery keys, scoped to recent failed searches, not owner-kept files. */
  expiredKeys?(): readonly string[];
  rememberExpired?(key: string, expired: boolean): void;
  /** A hint may be persisted only once native storage confirms a complete file. */
  remember?(track: Track, url: string): void;
  rememberMany?(pairs: { key: string; url: string }[]): void;
  /** Native evictable cache usage in bytes; omit to retain manual-only refill. */
  capacity?(): Promise<{ bytes: number; limit: number }>;
  library: Library;
  configure(gb: number, protectedUrls: string[], wanted: string[], parallel: number, manualOnly?: boolean): Promise<unknown>;
}
interface Entry {
  track: Track; url?: string; phase: 'waiting' | 'preparing' | 'downloading' | 'ready' | 'failed' | 'expired';
  attempts: number; skippedQuickRetry?: boolean; after: number; space?: number; probedSpace?: boolean;
  /** Links that failed for this song, so the resolver can be asked for a different source. */
  dead?: string[];
  /** Try a different match first, but don't permanently lose the only link after a timeout. */
  recover?: { url: string; at: number };
  /** Only one automatic recovery after eviction per listing. */
  repairedEviction?: boolean;
  /** Set only by an explicit age refusal for a YouTube URL, and retained for this selection's recovery. */
  avoidYouTube?: boolean;
  /** When this song was first attempted, so the give-up clock survives list updates. */
  firstTry?: number;
  // A missing deadline on a preparing row means its link is ready for dispatch.
  resolvingUntil?: number;
}
/** Beyond the preload target: still listed and playable on demand, just not fetched ahead. */
export interface PreloadLimits { parallel: number; preload: PreloadSetting }
const quotaError = (error: string | null) => /cache.*(limit|size)|protected.*exceed|larger than.*cache/i.test(error ?? '');
/**
 * ROLLING-CACHE-002: the cache is maintained on a steady beat, not only when something happens.
 *
 * Owner: songs must keep loading, missing ones must keep being retried, and listened ones must be
 * unloaded "continuously every 2-3 seconds". The loader used to be purely event-driven - a library
 * notification, or a list change - so with a quiet library nothing reconsidered the cache at all,
 * and the shell only ever pruned as a side effect of an insert. This tick re-pumps the queue and
 * re-states the wanted order (which is what makes the shell unload what the listener has passed).
 */
const MAINTENANCE_INTERVAL = 2500;
/**
 * Deliberately NOT the maintenance interval. A capacity check stats every file in the cache, and
 * refilling after an eviction is gated on watermarks to avoid a fill/evict loop; asking the disk
 * every couple of seconds buys nothing and churns. The beat still runs at MAINTENANCE_INTERVAL -
 * it just finds this probe already satisfied most times round.
 */
const CAPACITY_INTERVAL = 30_000;
const ORDER_WAIT_MS = 4000;
const MATCH_TIMEOUT_MS = 20_000;
const MIN_HEADROOM = 16 * 1024 * 1024;
// PRELOAD-FAIR-001: only a transient download failure deserves an immediate retry.
const RETRY_DELAYS = [0, 5000, 30_000, 120_000, 300_000];
/**
 * A link the source will refuse however many times it is asked, so the loader stops asking and goes
 * looking for another upload of the song (SOURCE-SWAP-001).
 *
 * AGE-FALLBACK-001: "Sign in to confirm your age" belongs here. YouTube refuses an age-gated song to
 * every signed-out player client, so retrying is certain to fail and the listener would simply never
 * hear the song. Treated as a rejection, the gated link is dropped at once and the chain reaches a
 * public upload of the same recording instead, with nothing to sign into and nothing to configure.
 */
export const rejectedLink = (error: string | null) => /^(?:Source unavailable|Source denied access \(403\)|Background retry deferred)\.$|requested format.*not available|video unavailable|video has been removed|private video|not available in your country|confirm your age|inappropriate for some users/i.test(error ?? '');
/**
 * Failed attempts on one link before the loader asks for a different source (SOURCE-SWAP-001).
 * Two, so a single flaky download does not throw away a good source, but a dead one is not retried
 * for the rest of the session.
 */
export const SWAP_SOURCE_AFTER = 2;
/**
 * SEAMLESS-002: how long a song may fail before the list quietly stops showing it.
 *
 * Owner: "the music list should silently remove songs it cant find for more than 10 minutes".
 * Retrying for ever is what left the dashboard at 95 of 97 with a spinner running all day over two
 * songs no source has. The clock starts at the FIRST attempt and survives the queue being
 * re-stated, and a song parked for cache room is exempt — a full cache is not the song's fault.
 */
const GIVE_UP_AFTER = 10 * 60_000;
/**
 * SHUFFLE-START-001: how long one look() may keep asking the shell what it holds. A whole-list Play
 * waits on it, so a very long list gets a partial answer in time rather than a full one too late;
 * the next look carries on with what is still unknown.
 */
export const LOOK_BUDGET_MS = 800;

export class QueuePreloader {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private timer: (() => void) | undefined;
  private timerAt = Infinity;
  private beat: (() => void) | undefined;
  private capacityAfter = 0;
  private checkingCapacity = false;
  private stopped = false;
  private gb = 1;
  private parallel = 2;
  private lastWasRetry = false;
  private dispatching = false;
  private preload: PreloadSetting = { target: 'count', count: 100 };
  private wantedKeys = new Set<string>();
  private automaticKeys = new Set<string>();
  private optOut = false;
  private discoveryStopped = false;
  private get manualOnly(): boolean { return this.optOut || this.discoveryStopped; }

  /** Stop only speculative work. Keep hand-selected downloads and live decks. */
  stopDiscovery(stop: boolean): void {
    if (this.discoveryStopped === stop) return;
    this.discoveryStopped = stop;
    this.mergeLists();
    void this.configure().catch(() => undefined);
  }
  private background: readonly Track[] = [];
  private playbackKeys: string[] = [];
  private lastList: readonly Track[] = [];
  /** Songs given up on after GIVE_UP_AFTER, so the list can quietly stop showing them. */
  private expired: Set<string>;
  /** One-shot requests survive automatic queue updates, but stop overriding count once ready. */
  // Both taps and offline requests have priority. Only the latter need bytes
  // on the phone when the server confirms a cache hit during a lookup.
  private manualKeys = new Map<string, 'play' | 'offline'>();
  /** DL-KEEP-RUNNING-001: songs no longer listed whose transfer is still running; kept until it ends. */
  private finishing = new Set<string>();
  private resolvedUrls = new Map<string, string>();
  private protectedUrls: string[] = [];
  private blocked = false;
  private config: Promise<unknown> = Promise.resolve();
  private queuedConfig?: Promise<unknown>;
  private unsubscribe: () => void;
  private unsubscribeLinked?: () => void;
  constructor(private readonly backend: Backend) {
    this.expired = new Set(backend.expiredKeys?.() ?? []);
    this.unsubscribe = backend.library.subscribe(() => this.schedule());
    this.unsubscribeLinked = backend.onLinkedChange?.(before => {
      for (const [key,e] of this.entries) {
        const linked = backend.linked?.(e.track);
        if (linked === before.get(key) || (!linked && !before.has(key))) continue;
        const replacement = backend.linkedSession && linked && backend.library.status(linked) === 'ready';
        if (!replacement && e.url && backend.library.status(e.url) === 'ready') continue;
        if (before.get(key) === this.resolvedUrls.get(key)) this.resolvedUrls.delete(key);
        if (linked && this.manualKeys.get(key)==='play' && backend.streamable?.(key)) this.manualKeys.delete(key);
        // A verified replacement wins even if the old job never reports completion.
        if (e.phase === 'downloading' && (!linked || backend.library.status(linked) !== 'ready')) continue;
        if (!linked && e.url !== before.get(key)) continue;
        // Replace the entry so a stale in-flight lookup cannot undo the new hint.
        const url = linked ?? this.resolvedUrls.get(key) ?? backend.known?.(e.track);
        this.entries.set(key,{ track:e.track, url:url ?? undefined, phase:'waiting', attempts:0, after:0 });
        if (linked) this.setExpired(key,false);
      }
      this.schedule();
      this.emit();
    });
  }
  /**
   * One beat: reconsider every entry, then re-state the wanted set so the shell can unload songs
   * the listener has moved past.
   */
  private maintain(): void {
    if (this.stopped || !this.entries.size) return;
    this.pump();
    void this.configure().catch(() => undefined);
  }
  private served(key:string):boolean {
    const e = this.entries.get(key);
    if (e && this.backend.heldCopy?.(e.track)) return true;
    return this.manualKeys.get(key)!=='offline' && !!this.backend.streamable?.(key);
  }
  /**
   * The beat only runs while a wanted song is not yet ready - downloading, waiting, retrying after a
   * failure, or parked for space. A loader with nothing left to do holds NO timer at all, which is
   * what keeps an idle app from waking the disk every couple of seconds (and what the
   * "does not retry once removed / outside COUNT" guards assert).
   */
  private syncBeat(): void {
    const work = !this.stopped && [...this.entries].some(([key, e]) =>
      this.wantedKeys.has(key) && !this.served(key) && e.phase !== 'ready' && e.phase !== 'expired');
    if (work && this.beat === undefined) {
      this.beat = phoneTimer(() => {
        this.beat = undefined;
        this.maintain();
      }, MAINTENANCE_INTERVAL);
    } else if (!work && this.beat !== undefined) {
      this.beat?.();
      this.beat = undefined;
    }
  }
  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  /**
   * The playable local link for a song, or null when the shell does not hold its bytes.
   *
   * SEAMLESS-001: answered from what the loader already resolved, so starting a song the app has
   * already downloaded costs no network round trip. Readiness is always re-read from the library,
   * never cached, because eviction can take a file away between the question and the answer.
   */
  /** Last native-verified link; a hint for direct on-demand storage checks, NOT proof of readiness. */
  sourceHint(track: Track): string | null {
    const e = this.entries.get(track.key);
    const url = e?.url ?? this.resolvedUrls.get(track.key) ?? this.backend.known?.(track) ?? null;
    const linked = this.backend.linked?.(track);
    if (linked && !e?.dead?.includes(linked) && (!url || this.backend.library.status(url) !== 'ready')) return linked;
    return url && !e?.dead?.includes(url) ? url : null;
  }
  readyUrl(track: Track): string | null {
    const copy = this.backend.heldCopy?.(track);
    if (copy) return copy;
    const url = this.sourceHint(track);
    return url && this.backend.library.status(url) === 'ready' ? url : null;
  }
  private setExpired(key: string, expired: boolean): void {
    const changed = expired ? !this.expired.has(key) : this.expired.has(key);
    if (!changed) return;
    if (expired) this.expired.add(key); else this.expired.delete(key);
    this.backend.rememberExpired?.(key, expired);
  }
  /** Whether this song can start playing from local disk right now. */
  isReady(track: Track): boolean { return this.readyUrl(track) !== null; }
  /**
   * SHUFFLE-START-001: find out which of these songs the shell already holds. A list the loader was
   * never given reads as "nothing held" until someone asks, so a shuffled start fell on a song still
   * to be loaded while finished files waited. This only asks: it downloads nothing, queues nothing
   * and leaves the wanted set alone. Check known URLs in order, using one batch per 100
   * rows when supported. Each look resumes at the first unknown link.
   */
  async look(tracks: readonly Track[]): Promise<void> {
    const library = this.backend.library;
    if (!library.refresh && !library.checkHeld) return;
    const until = Date.now() + LOOK_BUDGET_MS;
    const urls = new Set<string>();
    for (const track of tracks) {
      const hint = this.sourceHint(track);
      const first = track === tracks[0] && this.backend.aliases && !this.isReady(track);
      if (hint && (first || library.status(hint) === 'unknown')) urls.add(hint);
      if (first) for (const alias of this.backend.aliases!(track)) urls.add(alias);
    }
    if (!urls.size) return;
    const links = [...urls];
    let next = 0;
    const scan = async () => {
      if (library.checkHeld) {
        while (next < links.length && Date.now() < until) {
          const batch = links.slice(next, next + 100);
          await library.checkHeld(batch);
          // A legacy bridge without batch support leaves the links unknown.
          if (batch.every(url => library.status(url) === 'unknown')) break;
          next += batch.length;
        }
      }
      if (library.refresh) await Promise.all(Array.from({ length: Math.min(4, links.length - next) }, async () => {
        while (next < links.length && Date.now() < until) await library.refresh!(links[next++]!).catch(() => undefined);
      }));
    };
    let timer: (() => void) | undefined;
    try {
      await Promise.race([scan(), new Promise<void>(resolve => { timer = phoneTimer(resolve, LOOK_BUDGET_MS); })]);
    } finally {
      timer?.();
      this.emit();
    }
  }
  /** Songs no source could supply within GIVE_UP_AFTER; the list drops these silently. */
  expiredKeys(): ReadonlySet<string> { return this.expired; }
  /** A full cache or an evicted file is idle until a fresh instruction or capacity change. */
  hasWork(): boolean {
    if (this.stopped) return false;
    for (const [key, e] of this.entries) {
      // DL-KEEP-RUNNING-001: a transfer finishing for a song no longer listed is still work the service must stay up for.
      if (this.finishing.has(key) && e.phase === 'downloading') return true;
      if (!this.wantedKeys.has(key) || this.served(key)) continue;
      if (e.phase === 'preparing' || e.phase === 'downloading') return true;
      if (!this.blocked && (e.phase === 'waiting' || e.phase === 'failed') && Number.isFinite(e.after)) return true;
    }
    return false;
  }

  snapshot(): QueueCacheStatus {
    // DL-KEEP-RUNNING-001: a transfer finishing for a song no longer listed is not part of the list's count.
    return this.snapshotFor(this.listed().map(e => e.track));
  }
  private listed(): Entry[] { return [...this.entries.values()].filter(e => !this.finishing.has(e.track.key)); }
  /** Unique songs in this list, not the global queue. Readiness always comes from the library. */
  snapshotFor(tracks: readonly Track[], onActive?: (key:string)=>void): QueueCacheStatus {
    const result: QueueCacheStatus = { total: 0, ready: 0, active: 0, failed: 0, blocked: false, queued: 0, parallel: this.parallel, bulkActive: false, retrying: 0 };
    const observe: string[] = [];
    for (const track of new Map(tracks.map(t => [t.key, t])).values()) {
      result.total++;
      const e = this.entries.get(track.key);
      // Count a completed local file even if an earlier failed attempt put
      // its URL on the resolver's temporary exclusion list.
      const url = this.backend.heldCopy?.(track) ?? e?.url ?? this.resolvedUrls.get(track.key) ?? this.sourceHint(track);
      if (this.backend.aliases) observe.push(...this.backend.aliases(track));
      if (url) observe.push(url);
      const state = url ? this.backend.library.status(url) : 'unknown';
      if (!this.blocked && this.manualKeys.has(track.key) && state !== 'ready' && e?.phase !== 'failed') result.bulkActive = true;
      if (state === 'ready' || this.served(track.key)) result.ready++;
      else if (state === 'running' || e?.phase === 'preparing' || e?.phase === 'downloading') { result.active++; onActive?.(track.key); }
      // Given up on: it reads as unavailable, and nothing is booked for it, so nothing may spin.
      else if (e?.phase === 'expired') result.failed++;
      else if (e?.phase === 'failed') {
        if (this.blocked && url && quotaError(this.backend.library.error(url))) result.blocked = true;
        else {
          result.failed++;
          // Another attempt is booked for this one: work is pending, not abandoned.
          if (Number.isFinite(e.after)) result.retrying++;
        }
      } else result.queued++;
    }
    // A global quota stop also prevents other requested songs from starting.
    if (this.blocked && result.ready < result.total && tracks.some(t => this.wantedKeys.has(t.key))) result.blocked = true;
    this.backend.library.observe?.(observe);
    return result;
  }
  /** Download once into evictable queue storage; never changes preload settings or keeps a copy. */
  downloadAll(tracks: readonly Track[], forPlayback = false): void {
    for (const track of tracks) {
      if (forPlayback && this.backend.streamable?.(track.key)) continue;
      let e = this.entries.get(track.key);
      if (!e) {
        e = { track, url: this.sourceHint(track) ?? undefined, phase: 'waiting', attempts: 0, after: 0 };
        this.entries.set(track.key, e);
      }
      if (!forPlayback || !this.manualKeys.has(track.key)) this.manualKeys.set(track.key,forPlayback?'play':'offline');
      // An explicit request is a new instruction: a song the list gave up on gets another go.
      if (e.phase === 'expired') { e.dead = undefined; e.recover = undefined; e.phase = 'waiting'; e.attempts = 0; e.after = 0; e.firstTry = undefined; }
      this.setExpired(track.key, false);
      if (e.phase === 'waiting' || (e.phase === 'ready' && e.url && this.backend.library.status(e.url) !== 'ready')) {
        e.phase = 'waiting'; e.after = 0; e.attempts = 0;
      }
      if (e.phase === 'failed' && !quotaError(e.url ? this.backend.library.error(e.url) : null)) {
        e.phase = 'waiting'; e.attempts = Math.max(1, e.attempts); e.after = 0;
      }
    }
    this.recomputeTarget();
    void this.configure().catch(() => undefined);
    this.schedule(); this.emit();
  }
  /** Retain the committed Discover order when the app is closed. A car context, an
   * unmount cleanup or an empty first paint must not cancel these transfers. */
  backgroundQueue(tracks: readonly Track[]): void {
    this.background = tracks;
    this.mergeLists();
  }

  update(tracks: readonly Track[], options?: { stopAutomatic: boolean }): void {
    // An ordinary clear or unmount preserves in-flight work. An explicit
    // opt-out removes automatic requests, including already running ones.
    const previous = this.manualOnly;
    if (options || tracks.length) this.optOut = options?.stopAutomatic === true;
    this.lastList = tracks;
    this.mergeLists();
    if (previous !== this.manualOnly) void this.configure().catch(() => undefined);
  }

  /** Native playback can outrun the UI and change its shuffle while the page
   * sleeps. Rank only tracks already admitted by the active library. */
  playbackWindow(keys: readonly string[]): void {
    const next = [...new Set(keys)].slice(0, NEXT_TRACKS + 1);
    if (next.length === this.playbackKeys.length && next.every((k,i) => k === this.playbackKeys[i])) return;
    // A play request belongs to the selected song. After rapid skips the old
    // requests must yield to the new window. Leave explicit saves alone and
    // let mergeLists retain any transfer that has already started.
    if (next.length) for (const [key, reason] of this.manualKeys) {
      if (reason === 'play' && key !== next[0]) this.manualKeys.delete(key);
    }
    this.playbackKeys = next;
    this.mergeLists();
  }

  private mergeLists(): void {
    let tracks = this.manualOnly ? [] : this.background.length ? [...this.background, ...this.lastList] : this.lastList;
    if (this.playbackKeys.length && tracks.length) {
      const byKey = new Map(tracks.map(t => [t.key,t]));
      const first = this.playbackKeys.map(k => byKey.get(k)).filter((t): t is Track => !!t);
      tracks = [...first, ...tracks];
    }
    this.automaticKeys = new Set(tracks.map(t => t.key));
    const next = new Map<string, Entry>();
    for (const track of tracks) {
      if (next.has(track.key)) continue;
      let entry = this.entries.get(track.key);
      if (entry && entry.track !== track && this.backend.linkedSession) {
        // Android can supply better source data without changing a row key.
        // Never let an in-flight search for the old metadata win the race.
        const prior = entry.track;
        if (!this.isReady(track) && entry.phase !== 'downloading' &&
            JSON.stringify([prior.provider,prior.platform_id,prior.url,prior.isrc,prior.title,prior.artist,prior.artists,prior.duration]) !==
            JSON.stringify([track.provider,track.platform_id,track.url,track.isrc,track.title,track.artist,track.artists,track.duration])) {
          this.resolvedUrls.delete(track.key);
          this.setExpired(track.key, false);
          entry = {track, url:this.backend.linked?.(track) ?? undefined, phase:'waiting', attempts:0, after:0};
        } else entry.track = track;
      }
      next.set(track.key, entry ?? { track, url: this.sourceHint(track) ?? undefined, phase: this.expired.has(track.key) && !this.backend.linked?.(track) ? 'expired' : 'waiting', attempts: 0, after: 0 });
    }
    for (const key of this.manualKeys.keys()) {
      const e = this.entries.get(key);
      if (e && !next.has(key)) next.set(key, e);
    }
    // DL-KEEP-RUNNING-001 (owner, 2026-12-17): "ensure the queue can't cancel when downloading music". A song whose
    // bytes are already arriving stays known to the shell until the transfer ends, whatever the list does meanwhile
    // (a Clear, a refresh, the radio taking the page, a later phase dropping a heard row). Before this the entry was
    // dropped here, the next cache-config went out without its URL, and the shell cancelled the running job: the
    // listener watched a ring at 80% snap back to grey. The entry leaves in pump() once it is ready or failed.
    for (const [key, e] of this.entries) {
      if (!this.manualOnly && !next.has(key) && e.phase === 'downloading') { next.set(key, e); this.finishing.add(key); }
    }
    for (const key of this.finishing) if (!next.has(key) || this.automaticKeys.has(key) || this.manualKeys.has(key)) this.finishing.delete(key);
    // Order affects native eviction priority even when a manual edit kept the same songs.
    const before = [...this.entries.keys()];
    const after = [...next.keys()];
    const changed = after.length !== before.length || after.some((k, i) => before[i] !== k);
    this.entries = next;
    this.recomputeTarget();
    // Slot availability and a previous failed lookup must never block the
    // head's disk check. Leave the remaining hydration work in its own batch.
    const head = tracks[0];
    if (head && before[0] !== head.key && this.backend.aliases && !this.isReady(head)) {
      if (this.backend.aliases(head).length && this.backend.probeCopy) {
        void this.backend.probeCopy(head).catch(() => null);
      } else {
        const hint = this.sourceHint(head);
        if (hint) void this.backend.library.checkHeld?.([hint]).catch(() => undefined);
      }
    }
    if (changed) { if (!this.backend.capacity) this.unblock(); void this.configure().catch(() => undefined); }
    this.schedule(); this.emit();
  }
  /** All cache-config calls go through one serial writer; an old response cannot cancel a newer list. */
  /**
   * The cache size, and — when they are named — the live decks the shell must never evict.
   *
   * QUEUE-CACHE-LIMIT-001 (owner, 2026-12-09): "fix the queue cache problem". The size the listener sets in
   * Settings must reach the shell as soon as the app knows it, NOT only while a song plays. Measured on Windows
   * before this change: the slider was raised to 20 GB while the queue preloaded and the shell's own limit stayed
   * at 1 GB, so every song past the old size was refused ("Cache full · Raise the cache limit") long after it had
   * been raised. `urls` is optional for that reason — a size arriving with nothing playing must not clear the
   * decks the player is protecting.
   */
  protect(gb: number, urls?: readonly string[]): Promise<unknown> {
    if (gb !== this.gb) this.unblock();
    this.gb = gb;
    if (urls) this.protectedUrls = [...new Set(urls)].slice(0, 3);
    this.schedule();
    return this.configure();
  }
  /** Parallelism and preload target. A raise starts more work at once; a cut only stops new starts. */
  limits(o: Partial<PreloadLimits>): Promise<unknown> {
    const parallel = o.parallel === undefined ? this.parallel : Math.max(1, Math.floor(o.parallel));
    const changed = parallel !== this.parallel || !!o.preload &&
      (o.preload.count !== this.preload.count || o.preload.target !== this.preload.target || o.preload.shared !== this.preload.shared);
    this.parallel = parallel;
    if (o.preload) this.preload = o.preload;
    this.recomputeTarget();
    this.schedule();
    // PARALLEL-STATE-001: an explicit parallel is stated to the shell every time, not only when it moves.
    // This loader's own default (2) need not be the shell's (one on a phone), so a value that "did not
    // change" here could still be one the shell has never been told — leaving the phone preloading one song
    // at a time behind a Settings slider that reads 2.
    return o.parallel !== undefined || changed ? this.configure() : Promise.resolve();
  }
  /** What one card should say about its own audio: provenance plus live progress. */
  cardOf(key: string, o: { kept: boolean; percent: number | null }): CardCache {
    return streamingCard(cacheStateOf({ ...this.cardFacts(key), kept: o.kept, percent: o.percent }),this.served(key));
  }
  /** The loader's own half of a card (everything but the kept copy and job percent). */
  cardFacts(key: string): { status: LocalStatus; blocked: boolean; inTarget: boolean; error: string | null; givenUp: boolean } {
    const e = this.entries.get(key);
    if (e && this.backend.heldCopy?.(e.track)) return {
      status: 'ready', blocked: false, inTarget: this.wantedKeys.has(key), error: null, givenUp: false,
    };
    const url = e?.url;
    return {
      status: e?.phase==='preparing' && (!url || this.backend.library.status(url)!=='ready')
        ? 'running' : url ? (this.backend.library.status(url) as LocalStatus) : 'unknown',
      blocked: this.blocked && e?.phase === 'failed',
      inTarget: this.wantedKeys.has(key), error: url ? this.backend.library.error(url) : null,
      givenUp: e?.phase === 'failed' || e?.phase === 'expired',
    };
  }
  /** Keep alternate-source retries while filling the holes they leave from later rows.
   * A space limit or a first transient failure is not evidence of a missing recording. */
  unavailable(key: string): boolean {
    if (this.expired.has(key)) return true;
    const e = this.entries.get(key);
    return !!e && e.attempts >= 2 && e.phase === 'failed' && Number.isFinite(e.after);
  }

  private recomputeTarget(): void {
    const order = [...this.automaticKeys];
    // A linked window names exact positions. A failed transfer is a hole
    // in this window, never an invitation to prepare a different song.
    if (this.preload.shared) {
      this.wantedKeys = new Set([...order.slice(0, this.preload.count), ...this.manualKeys.keys()]);
      return;
    }
    const wanted = preloadPlan(order, this.playbackKeys.length && this.preload.target === 'count'
      ? {target:'count', count:Math.max(NEXT_TRACKS + 1, this.preload.count)} : this.preload);
    // Keep retrying a missing source, but fill its slot immediately in
    // the playback reserve. Quota stops and smaller opt-in limits still win.
    const gap = (key: string) => {
      const e = this.entries.get(key);
      return this.unavailable(key) || (wanted.length >= NEXT_TRACKS && e?.phase === 'failed' &&
        !e.url && Number.isFinite(e.after));
    };
    let holes = 0;
    for (const key of wanted) if (gap(key)) holes++;
    for (let i = wanted.length; holes && i < order.length; i++) {
      const key = order[i]!;
      wanted.push(key);
      if (!gap(key)) holes--;
    }
    this.wantedKeys = new Set([...wanted, ...this.manualKeys.keys()]);
  }

  /** Only discover additional candidates after the existing ones have had a chance.
   * Do not spend data to work around an explicit lower limit or a full cache. */
  needsMoreCandidates(tracks: readonly Track[], minimum: number): boolean {
    if (!this.mayFill(minimum) || !tracks.length) return false;
    const seen = new Set<string>();
    let ready = 0;
    for (const t of tracks) {
      if (seen.has(t.key) || this.unavailable(t.key)) continue;
      seen.add(t.key);
      if (seen.size >= minimum) return false;
      if (this.isReady(t) || this.served(t.key)) ready++;
      else {
        const e = this.entries.get(t.key);
        if (!e || e.phase === 'waiting' || e.phase === 'preparing' || e.phase === 'downloading') return false;
      }
    }
    return ready > 0 || !seen.size;
  }
  /** QUEUE-RUNWAY-001: whether a fill may be asked for at all (not stopped, cache not full, count not set below the minimum). */
  mayFill(minimum: number): boolean {
    // The server clips a shared count to the remaining distinct recordings.
    // A short queue still needs discovery, including after the last song.
    return !this.manualOnly && !this.stopped && !this.blocked &&
      (this.preload.shared || this.preload.target !== 'count' || this.preload.count >= minimum);
  }
  /**
   * Failed songs try again. YT-COOKIES-001: with `signIn` (a YouTube sign-in was saved or removed), songs that YouTube
   * refused for age ask YouTube again too, including ones parked waiting for another source.
   */
  retryFailed(opts: { signIn?: boolean } = {}): void {
    for (const e of this.entries.values()) {
      const refusedForAge = opts.signIn === true && e.avoidYouTube === true;
      if (refusedForAge) { e.avoidYouTube = false; e.dead = undefined; }
      if ((e.phase === 'failed' || (refusedForAge && e.phase === 'waiting')) && !quotaError(e.url ? this.backend.library.error(e.url) : null)) {
        e.phase = 'waiting'; e.attempts = Math.max(1, e.attempts); e.after = 0;
        if (refusedForAge) { e.firstTry = undefined; this.setExpired(e.track.key, false); }
      }
      // YT-SIGNIN-FAST-001: a sign-in can open a song given up on earlier (an age gate looks like "no source"), so every
      // song the list stopped showing gets one more try, not only the ones this session saw refused.
      if (opts.signIn === true && e.phase === 'expired') { e.phase = 'waiting'; e.attempts = 1; e.after = 0; e.firstTry = undefined; e.dead = undefined; this.setExpired(e.track.key, false); }
    }
    this.schedule();
  }
  private unblock(): void {
    this.blocked = false;
    for (const e of this.entries.values()) {
      // A quota failure or a song parked after eviction: both only waited on space, which now exists.
      const parked = e.phase === 'waiting' && !Number.isFinite(e.after);
      if (parked || (e.phase === 'failed' && e.url && quotaError(this.backend.library.error(e.url)))) {
        e.phase = 'waiting'; e.attempts = 0; e.after = 0;
      }
    }
  }
  private configure(): Promise<unknown> {
    // One write in flight and at most one queued. A suspended browser can
    // accumulate many maintenance ticks before Docker answers. Each extra
    // write used to hold the downloader behind another full timeout.
    if (this.queuedConfig) return this.queuedConfig;
    const work = this.config.catch(() => undefined).then(() => {
      this.queuedConfig = undefined;
      const urls = [...new Set([...this.entries.values()].flatMap(e => {
        if (this.preload.shared && !this.wantedKeys.has(e.track.key) && e.phase !== 'downloading') return [];
        const held = this.backend.heldCopy?.(e.track);
        return held ? [held] : e.url ? [e.url] : [];
      }))];
      return this.manualOnly
        ? this.backend.configure(this.gb, this.protectedUrls, urls, this.parallel, true)
        : this.backend.configure(this.gb, this.protectedUrls, urls, this.parallel);
    });
    this.config = this.queuedConfig = work;
    return work;
  }
  private emit(): void { for (const f of this.listeners) f(); }
  private schedule(delay = 0): void {
    const at = Date.now() + delay;
    if (this.stopped || (this.timer !== undefined && this.timerAt <= at)) return;
    this.timer?.();
    this.timerAt = at;
    this.timer = phoneTimer(() => { this.timer = undefined; this.timerAt = Infinity; this.pump(); }, delay);
  }
  private allowRecovery(e: Entry, url: string, error: string | null): void {
    const retryAt = this.backend.library.retryAt?.(url) ?? 0;
    const transient = /timed? ?out|ETIMEDOUT|ECONNRESET|network|connection reset|HTTP (?:Error )?50[0234]|temporarily unavailable/i.test(error ?? '');
    const uncertain = error === 'Source unavailable.' && /^https:\/\/(?:www\.|m\.)?soundcloud\.com\//i.test(url);
    if (retryAt > Date.now() || transient || uncertain) {
      e.recover = { url, at:retryAt > Date.now() ? retryAt :
        Math.max(e.after, Date.now() + (uncertain ? 30_000 : 5000)) };
    }
  }
  private fail(e: Entry, error: string | null): void {
    e.phase = 'failed';
    if (quotaError(error)) { this.blocked = true; e.after = Infinity; }
    else {
      // SEAMLESS-002: ten minutes of real failure is enough. Stop, publish the key so the list can
      // drop it, and book nothing — a song still waiting for cache room never reaches here.
      if (e.firstTry !== undefined && Date.now() - e.firstTry >= GIVE_UP_AFTER) {
        e.phase = 'expired'; e.after = Infinity;
        this.setExpired(e.track.key, true);
        return;
      }
      if (e.attempts === 1) {
        // Spend the first immediate retry on a fresh match, never the rejected
        // link. Quota stops and background cooldowns keep their normal delays.
        const repair = this.backend.repairOnRejection && rejectedLink(error) && error !== 'Background retry deferred.';
        e.skippedQuickRetry = !e.url || (rejectedLink(error) && !repair);
      }
      e.after = Date.now() + RETRY_DELAYS[Math.min(RETRY_DELAYS.length - 1, e.attempts - (e.skippedQuickRetry ? 0 : 1))]!;
      // Explicit rejection skips the link immediately; a transient error gets one quick retry.
      // Remember the failed link so the resolver actually tries a different upload/source.
      const terminalAge = e.url ? youtubeAgeRefusal(e.url, error) : false;
      if (e.url && (rejectedLink(error) || e.attempts >= SWAP_SOURCE_AFTER)) {
        if (!terminalAge) this.allowRecovery(e,e.url,error);
        if (!e.dead?.includes(e.url)) (e.dead ??= []).push(e.url);
        this.backend.forget?.(e.track,e.url);
        this.resolvedUrls.delete(e.track.key);
        e.url = undefined;
      }
      if (terminalAge) { e.avoidYouTube = true; e.recover = undefined; e.attempts = 1; }
      if (e.recover && e.recover.at > Date.now()) e.after = Math.min(e.after, e.recover.at);
    }
  }
  private parked(e: Entry): boolean {
    return (e.phase === 'waiting' || e.phase === 'failed') && e.after === Infinity;
  }
  private pollCapacity(): void {
    if (!this.backend.capacity || this.checkingCapacity) return;
    const parked = [...this.entries.values()].filter(e => this.wantedKeys.has(e.track.key) && this.parked(e));
    if (!parked.length) return;
    const now = Date.now();
    if (!this.capacityAfter) this.capacityAfter = now + CAPACITY_INTERVAL;
    if (now < this.capacityAfter) { this.schedule(this.capacityAfter - now); return; }
    this.capacityAfter = now + CAPACITY_INTERVAL;
    this.checkingCapacity = true;
    void (async () => {
      try {
        const { bytes, limit } = await this.backend.capacity!();
        if (this.stopped || !Number.isFinite(bytes) || !Number.isFinite(limit) || bytes < 0 || limit <= 0) return;
        const free = Math.max(0, limit - bytes);
        for (const e of parked) {
          if (this.entries.get(e.track.key) !== e || !this.wantedKeys.has(e.track.key) || !this.parked(e)) continue;
          // Headroom grants one probe. Keep its watermark even after ready/eviction,
          // so identical health reports cannot repeatedly download the same file.
          const room = (!e.probedSpace && free >= Math.max(MIN_HEADROOM, limit * 0.2)) || (e.space !== undefined && free - e.space >= MIN_HEADROOM);
          if (room) { e.phase = 'waiting'; e.after = 0; e.space = free; e.probedSpace = true; }
          else e.space = Math.min(e.space ?? free, free);
        }
        this.blocked = [...this.entries.values()].some(e => this.wantedKeys.has(e.track.key) && e.phase === 'failed' && e.after === Infinity);
      } catch {
        // Unknown capacity is not permission to refill; try health again later.
      } finally {
        this.checkingCapacity = false;
        this.schedule();
      }
    })();
  }
  private pump(): void {
    if (this.stopped) return;
    // A refused download says nothing about a copy later supplied by another
    // device. Replace the entry to invalidate any unresolved alternate lookup.
    for (const [key, e] of this.entries) {
      if (!e.dead?.length || e.phase === 'downloading' || e.phase === 'ready') continue;
      const url = e.dead.find(link => this.backend.library.status(link) === 'ready');
      if (!url) continue;
      this.entries.set(key, { ...e, url, phase: 'ready', dead: e.dead.filter(link => link !== url),
        resolvingUntil: undefined });
      this.resolvedUrls.set(key, url);
    }
    if (this.backend.heldCopy) for (const [key,e] of this.entries) {
      if (!this.backend.heldCopy(e.track)) continue;
      this.manualKeys.delete(key);
      this.setExpired(key,false);
      if (e.phase === 'expired' || e.phase === 'failed') {
        e.phase='waiting'; e.after=0; e.attempts=0; e.firstTry=undefined;
      }
    }
    // A deadline must not wait for another failed attempt: busy download slots can starve a due
    // retry indefinitely. The live APK kept Plant Island failed for 16 minutes with this bug.
    const now = Date.now();
    for (const e of this.entries.values()) {
      if ((e.phase !== 'failed' && !(e.phase === 'waiting' && e.attempts > 0)) ||
          e.firstTry === undefined || now - e.firstTry < GIVE_UP_AFTER ||
          (e.url && ['ready', 'running'].includes(this.backend.library.status(e.url))) ||
          quotaError(e.url ? this.backend.library.error(e.url) : null)) continue;
      e.phase = 'expired'; e.after = Infinity;
      this.setExpired(e.track.key, true);
      this.manualKeys.delete(e.track.key);
    }
    const confirmed: { key: string; url: string }[] = [];
    for (const e of this.entries.values()) {
      if (!e.url || e.phase === 'preparing') continue;
      const state = this.backend.library.status(e.url);
      if (state === 'ready') {
        e.phase = 'ready'; e.attempts = 0; e.after = 0; e.firstTry = undefined;
        this.manualKeys.delete(e.track.key); this.setExpired(e.track.key, false);
        if (this.backend.rememberMany) confirmed.push({key:e.track.key, url:e.url});
        else this.backend.remember?.(e.track, e.url);
      }
      else if (e.phase === 'downloading' && state === 'missing') this.fail(e, this.backend.library.error(e.url));
      // DL-KEEP-RUNNING-001: the shell has no record of a transfer we believed running (a reset library, a
      // forgotten job): the song is asked for again rather than waited on forever. ensure() is idempotent.
      else if (e.phase === 'downloading' && state === 'unknown') { e.phase = 'waiting'; e.after = 0; }
      else if (e.phase === 'ready') {
        // A linked file can disappear independently of the browser. Drop
        // that hint and look up the row again once. A second eviction parks
        // the entry until explicit demand or new evidence from the server.
        const repair = this.backend.linkedSession && !e.repairedEviction && state === 'missing';
        if (this.backend.linkedSession) {
          this.backend.forget?.(e.track,e.url);
          this.resolvedUrls.delete(e.track.key);
          e.url = this.backend.linked?.(e.track) ?? undefined;
        }
        if (repair) e.repairedEviction = true;
        e.phase = 'waiting'; e.attempts = 0; e.after = repair ? 0 : Infinity;
      }
    }
    if (confirmed.length) this.backend.rememberMany?.(confirmed);
    // DL-KEEP-RUNNING-001: a song kept only for its transfer leaves once the transfer has ended, either way.
    let finished = false;
    for (const key of this.finishing) {
      const e = this.entries.get(key);
      if (!e || e.phase !== 'downloading') { this.finishing.delete(key); this.entries.delete(key); finished = true; }
    }
    if (finished) void this.configure().catch(() => undefined);
    this.recomputeTarget();
    if (this.backend.capacity && this.blocked) {
      this.blocked = [...this.entries.values()].some(e => this.wantedKeys.has(e.track.key) && e.phase === 'failed' && e.after === Infinity);
    }
    // DL-KEEP-RUNNING-001: transfers finishing for songs no longer listed do not hold this list's slots; the shell
    // runs its own lanes (a pressed song goes in the foreground lane), so the next listed song is admitted now.
    // A skip can leave older rows listed but outside the new playback window.
    // Keep those downloads alive without charging their slots to the new head.
    // The native download manager still enforces the actual transfer limit.
    const windowKeys = new Set([...this.automaticKeys].slice(0,NEXT_TRACKS+1));
    const urgent = (e: Entry) => this.wantedKeys.has(e.track.key) &&
      (windowKeys.has(e.track.key) || this.manualKeys.has(e.track.key));
    let headActive = 0;
    let active = this.snapshotFor(this.listed().map(e=>e.track), key=>{
      const entry=this.entries.get(key);
      if(entry && urgent(entry))headActive++;
    }).active;
    // A lowered limit never cancels work in flight; it just stops new starts until active drops.
    // PRELOAD-FAIR-001: keep listening order within each group. Reserve a lane for
    // new songs while any are waiting. A single lane alternates after a retry.
    const pending = [...this.entries.values()].filter(e =>
      (e.phase === 'waiting' || e.phase === 'failed') && e.after <= Date.now() && this.wantedKeys.has(e.track.key) && !this.served(e.track.key));
    if (this.manualKeys.size) pending.sort((a, b) =>
      Number(this.manualKeys.has(b.track.key)) - Number(this.manualKeys.has(a.track.key)));
    let fresh = pending.filter(e => !e.attempts).length;
    let retries = 0;
    for (const e of this.entries.values()) {
      if (this.wantedKeys.has(e.track.key) && (e.phase === 'preparing' || e.phase === 'downloading') && e.attempts > 1) retries++;
    }
    // Give the server the bulk of an agreed queue. After a bounded grace
    // period a single phone lane can fill gaps. A tap or Save bypasses it.
    let backupBusy = false;
    if (this.backend.serverPriority && active) for (const [key,e] of this.entries) {
      if ((e.phase === 'preparing' || e.phase === 'downloading') && !this.manualKeys.has(key)
          && this.backend.serverPriority(key,now)) { backupBusy = true; break; }
    }
    if (!this.blocked) for (const e of pending) {
      // A single configured lane is explicitly serial, including across skips.
      if (active >= this.parallel && (this.parallel === 1 || !urgent(e) || headActive >= this.parallel)) continue;
      const priority = this.manualKeys.has(e.track.key) ? undefined : this.backend.serverPriority?.(e.track.key,now);
      if (priority === 'wait' || (priority === 'backup' && backupBusy)) continue;
      const retry = e.attempts > 0;
      if (retry && fresh && (this.parallel === 1 ? this.lastWasRetry : retries >= this.parallel - 1)) continue;
      if (retry) retries++;
      else fresh--;
      if (priority) backupBusy = true;
      this.lastWasRetry = retry;
      if (urgent(e)) headActive++;
      e.phase = 'preparing'; e.attempts++; active++;
      e.firstTry ??= Date.now();
      e.resolvingUntil = Date.now() + ORDER_WAIT_MS;
      void this.prepare(e);
    }
    void this.dispatch();
    this.emit();
    if (!this.blocked) for (const [key, e] of this.entries) {
      if (this.wantedKeys.has(key) && (e.phase === 'waiting' || e.phase === 'failed') && Number.isFinite(e.after) && e.after > Date.now()) this.schedule(e.after - Date.now());
    }
    this.pollCapacity();
    this.syncBeat();
  }
  private async prepare(e: Entry): Promise<void> {
    const live = () => !this.stopped && this.entries.get(e.track.key) === e;
    let timer: (() => void) | undefined;
    try {
      // The normal batch scan may have answered already. Do not send a
      // second probe per row for aliases confirmed absent from this library.
      if (this.backend.probeCopy && this.backend.aliases?.(e.track).some(url =>
          this.backend.library.status(url) !== 'missing')) {
        const copy = await this.backend.probeCopy(e.track);
        if (!live()) return;
        if (copy || !this.wantedKeys.has(e.track.key)) { e.phase='waiting'; return; }
      }
      // A valid remembered link is already the one dispatch would use. Do
      // not let an unrelated catalog lookup hold its place in the queue.
      if (e.url && e.attempts === 1 && !e.dead?.includes(e.url) && !this.backend.library.error(e.url)) {
        this.resolvedUrls.set(e.track.key,e.url);
        return;
      }
      const recovery = e.recover;
      if (!e.url && recovery && recovery.at <= Date.now() &&
          !(e.avoidYouTube && /(?:youtube\.com|youtu\.be)\//i.test(recovery.url))) {
        e.recover = undefined;
        e.dead = e.dead?.filter(url => url !== recovery.url);
        e.url = recovery.url;
        this.resolvedUrls.set(e.track.key,e.url);
        return;
      }
      const deadUrl = e.url ?? e.dead?.at(-1) ?? null;
      const failureText = deadUrl ? this.backend.library.error(deadUrl) : null;
      if (deadUrl && this.backend.avoidYouTube?.(e.track, deadUrl, failureText)) e.avoidYouTube = true;
      // A remembered failure can predate this loader. Never let that hint
      // override a new match or retry a terminal rejection on cold start.
      if (e.url && rejectedLink(failureText)) {
        this.allowRecovery(e,e.url,failureText);
        (e.dead ??= []).push(e.url);
        this.resolvedUrls.delete(e.track.key);
        e.url = undefined;
      }
      const match = e.avoidYouTube
        ? this.backend.resolve(e.track, e.attempts > 1, e.dead, true)
        : this.backend.resolve(e.track, e.attempts > 1, e.dead);
      // Even with just one slot a hung provider must eventually release it for the next row.
      const resolved = await Promise.race([match, new Promise<never>((_, reject) => {
        timer = phoneTimer(() => reject(new Error('Song lookup timed out')), MATCH_TIMEOUT_MS);
      })]);
      if (!live()) return;
      if (!this.wantedKeys.has(e.track.key)) { e.phase = 'waiting'; return; }
      // The backend can return the same stale match from a second catalog.
      if (resolved && e.dead?.includes(resolved) && (resolved === e.recover?.url || rejectedLink(this.backend.library.error(resolved))) &&
          this.backend.library.status(resolved) !== 'ready') {
        this.fail(e, null);
        return;
      }
      e.url = resolved ?? e.url;
      if (!e.url) { this.fail(e, null); return; }
      this.resolvedUrls.set(e.track.key, e.url);
    } catch (error) {
      if (live()) this.fail(e, error instanceof Error ? error.message : String(error));
    } finally {
      timer?.();
      e.resolvingUntil = undefined;
      this.schedule();
    }
  }

  // Match sources concurrently. Serialize only the short admission to the
  // native downloader, never the transfers. Read the current order after
  // every await. A stalled lookup keeps its slot but cannot strand the rest.
  private nextAdmission(): Entry | undefined {
    for (const e of this.entries.values()) {
      if (e.phase !== 'preparing') continue;
      if (!this.wantedKeys.has(e.track.key) || this.served(e.track.key)) {
        if (!e.resolvingUntil) e.phase = 'waiting';
        continue;
      }
      if (e.resolvingUntil !== undefined) {
        const wait = e.resolvingUntil - Date.now();
        if (wait <= 0) continue;
        this.schedule(wait);
        return;
      }
      if (e.url) return e;
    }
    return undefined;
  }

  private async dispatch(): Promise<void> {
    if (this.dispatching || this.stopped || this.blocked) return;
    const e = this.nextAdmission();
    if (!e?.url) return;
    this.dispatching = true;
    const live = () => !this.stopped && this.entries.get(e.track.key) === e;
    try {
      await this.configure();
      if (!live()) return;
      if (!this.wantedKeys.has(e.track.key)) { e.phase = 'waiting'; return; }
      if (this.blocked || this.nextAdmission() !== e) return;
      await this.backend.library.ensure(e.url, `${e.track.title} — ${e.track.artist}`, true, true, this.manualKeys.get(e.track.key)==='offline');
      if (!live()) return;
      const state = this.backend.library.status(e.url);
      if (state === 'ready') { e.phase = 'ready'; e.attempts = 0; e.after = 0; e.firstTry = undefined; this.manualKeys.delete(e.track.key); this.setExpired(e.track.key, false); this.backend.remember?.(e.track, e.url); }
      else if (state === 'running') e.phase = 'downloading';
      else this.fail(e, this.backend.library.error(e.url));
    } catch (error) {
      if (live()) this.fail(e, error instanceof Error ? error.message : String(error));
    } finally {
      this.dispatching = false;
      this.schedule();
    }
  }
  dispose(): void {
    this.stopped = true; this.unsubscribe(); this.unsubscribeLinked?.(); this.timer?.();
    this.beat?.(); this.beat = undefined;
    this.listeners.clear();
  }
}
