import { phoneTimer } from './native-http';
import { browserSong, isBrowserSong } from './browser-music';
import { appleBrowser, guestAudioPass } from './apple-touch';
import { loadAudioFile, PreparedAudio } from './prepared-audio';
/**
 * Full songs the decks can play.
 *
 * The equaliser and crossfader are Web Audio, and Web Audio can only touch audio the page itself
 * plays. A full song normally plays in YouTube's iframe, which no page script can reach — so with
 * the owner's rule that the full song always wins, the mixer reached almost nothing. The way to
 * have both is a full song the page plays itself: the bundled yt-dlp downloads it (to the same
 * Music folder the Downloads tab uses), the shell serves the file at the app's own origin, and the
 * player puts it on a deck like a preview — except it is the whole song.
 *
 * Same origin on purpose: a cross-origin element without CORS routed through Web Audio is silent.
 *
 * Both shells index finished downloads by the link they were fetched from, so the page never
 * learns a file path; it asks "do you have this link?" and, if so, plays `/local-audio?u=<link>`.
 */

import { dl, matchTarget, type DlFile } from './downloads';
import { ReadyMemo, readyMemo } from './ready-memo';

export const LOCAL_AUDIO_PATH = '/local-audio';

/** The link yt-dlp would be given for a YouTube video id — and the key the shells index on. */
export const sourceUrlFor = (videoId: string | null | undefined): string | null => (videoId ? matchTarget(videoId)?.url ?? null : null);

/** Where the shell serves a finished download, at the page's own origin. */
export const localAudioUrl = (sourceUrl: string): string => `${LOCAL_AUDIO_PATH}?u=${encodeURIComponent(sourceUrl)}`;

function rangeUrl(url: string) {
  const apple = window.AirwaveNative?.docker && appleBrowser();
  const pass = apple && guestAudioPass();
  return localAudioUrl(url) + (pass ? '&jp_guest=' + pass : '') + (apple ? '&apple=1' : '');
}

export const browserAudio = new PreparedAudio((url, signal) => loadAudioFile(rangeUrl(url), signal), () => {
  const bridge = typeof window !== 'undefined' && window.AirwaveNative;
  return bridge && bridge.docker && !bridge.changingSession ? bridge.hubMode || 'web' : '';
});

export type LocalStatus = 'unknown' | 'ready' | 'running' | 'missing';

/**
 * How many songs' bytes are kept as Blobs: the one playing, the one cued for a blend, and one
 * spare for a quick back. A song is a few megabytes, so the ceiling matters on a phone.
 */
export const BLOB_CACHE = 3;

/** How often a running download is asked about. A song is a few megabytes; seconds, not minutes. */
export const POLL_MS = 3000;
const EVENT_FALLBACK_MS = 10_000;

export interface LocalApi {
  /** What the shell holds for a link: a finished file, or whether a download for it is in flight. */
  local: (url: string) => Promise<{ file: DlFile | null; running: boolean; kept?: boolean; error?: string | null }>;
  /** Read-only file facts, at most 100 URLs. Older shells may reject this operation. */
  localBatch?: (urls: string[]) => Promise<{ items: Record<string, { cached: boolean; kept: boolean }> }>;
  start: (url: string, label: string, background?: boolean, offline?:boolean) => Promise<unknown>;
  /** STREAM-DL-001: whether the shell serves /stream-audio. Absent: it does not. */
  streams?: () => Promise<boolean>;
}

const shellApi: LocalApi = {
  local: (url) => dl.local(url),
  localBatch: (urls) => dl.localBatch(urls),
  // 'original' keeps the source bytes (Opus from YouTube Music) — the only format that cannot lose quality.
  start: (url, label, background, offline) => dl.start(url, 'yt-dlp', 'original', label, true, background, offline),
  streams: () => dl.health().then((h) => h.stream === true),
};

/**
 * The page's picture of which songs the shell holds. Nothing here is believed until the shell has
 * answered: `unknown` means "ask first", and the player holds the song back for that moment rather
 * than starting it in YouTube's player and having to yank it over.
 */
export class LocalLibrary {
  private readonly entries = new Map<string, { status: LocalStatus; error: string | null; kept?: boolean }>();
  private readonly listeners = new Set<() => void>();
  private readonly inFlight = new Map<string, Promise<void>>();
  // Newer foreground checks outrank an older hydration or poll, even if the
  // newer answer happens to confirm the same status the row already had.
  private readonly checking = new Map<string, symbol>();
  // A deferral belongs to the URL, not a particular recommendation key.
  // Other rows can still find alternate copies or observe a completed file.
  private readonly deferred = new Map<string, number>();
  private readonly starting = new Map<string, Promise<void>>();
  private protectedUrls = new Set<string>();
  /** Source link to Blob URL, oldest first (a Map keeps insertion order), capped at BLOB_CACHE. */
  private readonly blobs = new Map<string, string>();
  private readonly blobbing = new Map<string,symbol>();
  private timer: (() => void) | null = null;

  constructor(private readonly api: LocalApi = shellApi, private readonly memo: ReadyMemo = readyMemo,
    /** DOCKER-PLAY-LIVE-001: Docker's shared/server worker can finish a song the page never started, so a
     * 'missing' answer has to be revalidated too; otherwise its Play button stays white until a reload. */
    private readonly dockerWatch = api === shellApi && typeof window !== 'undefined' &&
      !!(window as unknown as { AirwaveNative?: { docker?: boolean } }).AirwaveNative?.docker) {}

  private generation = 0;
  // Previous sessions give us a list of links to check, never file ownership.
  private seeded = false;
  private seed(): void {
    // Docker's old download list can contain thousands of URLs belonging to
    // other sessions. Only hydrate links the current queue / active lists ask for.
    if (this.dockerWatch || this.seeded) return;
    // An empty memory is not a seeded one: the page's stored links may not have been read yet (the module that
    // first asks can be built before storage is up), and seeding then would freeze an empty picture for the session.
    if (!this.memo.size()) return;
    this.seeded = true;
    for (const url of this.memo.keys()) {
      // Anything this session already has an answer for keeps it: the shell's word beats the memory.
      if (this.entries.has(url)) continue;
      this.entries.set(url, { status: 'unknown', error: null });
      if (this.api.localBatch && !this.batchDisabled) this.unhydrated.add(url);
    }
  }

  /** Poll jobs plus a rotating slice of known files; never fan out a whole large playlist. */
  private backgroundJobs = new Set<string>();
  private polling = false;
  private revalidateCursor = 0;

  // QUEUE-HYDRATE-001: initial file discovery is not periodic eviction revalidation.
  // Drain new URLs in serial, read-only batches, yielding to the page between replies.
  private readonly unhydrated = new Set<string>();
  private hydrationTimer: ReturnType<typeof setTimeout> | null = null;
  private hydrating = false;
  private batchDisabled = false;

  private scheduleHydration(): void {
    if (!this.api.localBatch || this.batchDisabled || this.hydrating || this.hydrationTimer !== null ||
      !this.listeners.size || !this.unhydrated.size) return;
    this.hydrationTimer = setTimeout(() => {
      this.hydrationTimer = null;
      if (!this.listeners.size) return;
      this.hydrating = true;
      void this.hydrate().finally(() => {
        this.hydrating = false;
        this.scheduleHydration();
        this.schedule();
      });
    }, 0);
  }

  private async hydrate(): Promise<void> {
    const urls = [...this.unhydrated].slice(0, 100);
    for (const url of urls) this.unhydrated.delete(url);
    const batch = urls.filter(url => !this.inFlight.has(url) && this.status(url) === 'unknown');
    if (!batch.length) return;
    await this.checkBatch(batch);
  }

  private async checkBatch(batch: string[]): Promise<void> {
    const request = Symbol();
    for (const url of batch) this.checking.set(url, request);
    const before = new Map(batch.map(url => [url, this.entries.get(url)]));
    const mode = typeof window !== 'undefined' ? window.AirwaveNative?.hubMode : undefined;
    try {
      const { items } = await this.api.localBatch!(batch);
      if (this.sessionChanged(mode)) return;
      if (!items || typeof items !== 'object') throw new Error('Invalid local-batch response');
      let changed = false;
      for (const url of batch) {
        // An explicit refresh/download wins over this older badge-only answer.
        if (this.checking.get(url) !== request || this.entries.get(url) !== before.get(url) || this.inFlight.has(url)) continue;
        const answer = items[url];
        if (!answer || typeof answer.cached !== 'boolean' || typeof answer.kept !== 'boolean') continue;
        const here = answer.cached || answer.kept;
        const previous = this.entries.get(url);
        // Batch presence has no running-job field. Only the job lookup can end a running attempt.
        if (!here && previous?.status === 'running') continue;
        const status = here ? 'ready' : 'missing';
        const kept = this.dockerWatch && answer.kept;
        if (previous?.status === status && !!previous.kept === kept) continue;
        this.entries.set(url, { status, error: null, kept });
        if (!here && this.dockerWatch) browserAudio.invalidate(url);
        if (here) this.deferred.delete(url);
        if (!this.dockerWatch) {
          if (here) this.memo.remember(url); else this.memo.forget(url);
        }
        changed = true;
      }
      // One publication per batch, not 100 full-queue recalculations.
      if (changed) {
        if (!this.dockerWatch) this.memo.save();
        for (const listener of [...this.listeners]) listener();
      }
    } catch {
      // Docker always supports local-batch. A suspended tablet or a busy
      // proxy mustn't permanently fan out into 40 separate calls per poll.
      // The next rotating poll will recheck these entries.
      if (this.dockerWatch) return;
      // Legacy shells may have no batch operation at all.
      this.batchDisabled = true;
      this.unhydrated.clear();
    } finally {
      for (const url of batch) if (this.checking.get(url) === request) this.checking.delete(url);
    }
  }

  private sessionChanged(mode: string | undefined): boolean {
    return typeof window !== 'undefined' && (window.AirwaveNative?.hubMode !== mode ||
      (this.dockerWatch && !!window.AirwaveNative?.changingSession));
  }

  private schedule(): void {
    if (this.timer || this.polling) return;
    const needsPoll = [...this.entries].some(([url,e]) => !isBrowserSong(url) && (e.status === 'running' ||
      (this.listeners.size > 0 && (e.status === 'ready' || e.status === 'unknown' || (this.dockerWatch && e.status === 'missing')))));
    if (!needsPoll) return;
    this.timer = phoneTimer(() => {
      this.timer = null;
      this.polling = true;
      void this.poll().finally(() => { this.polling = false; this.schedule(); });
    }, this.api === shellApi && typeof window !== 'undefined' && (window as unknown as { AirwaveNative?: { jobEvents?: unknown } }).AirwaveNative?.jobEvents ? EVENT_FALLBACK_MS : POLL_MS);
  }

  private async poll(): Promise<void> {
    const running = [...this.entries].filter(([, e]) => e.status === 'running').map(([url]) => url);
    // Keep the current and next song in the bounded sweep, including when a
    // long queue has accumulated hundreds of other recording aliases.
    const batch: string[] = [];
    const candidates: string[] = [];
    if (this.listeners.size) for (const [url, entry] of this.entries) {
      if (isBrowserSong(url)) continue;
      if (entry.status === 'running' || (!this.dockerWatch && entry.status === 'missing')) continue;
      if (this.unhydrated.has(url) || this.checking.has(url) || this.inFlight.has(url)) continue;
      if (this.protectedUrls.has(url) && batch.length < 2) batch.push(url);
      else candidates.push(url);
    }
    const take = Math.min((this.dockerWatch ? 40 : 12) - batch.length, candidates.length);
    for (let i = 0; i < take; i++) batch.push(candidates[(this.revalidateCursor + i) % candidates.length]!);
    this.revalidateCursor = candidates.length ? (this.revalidateCursor + take) % candidates.length : 0;
    // A local-batch answer only covers presence. Running and imported songs still
    // need the individual operation (job error or external folder lookup).
    const urls = [...running];
    if (typeof document === 'undefined' || !document.hidden) {
      if (this.api.localBatch && !this.batchDisabled) {
        const normal = batch.filter(u => !u.startsWith('imported:'));
        if (normal.length) await this.checkBatch(normal);
        urls.push(...batch.filter(u => u.startsWith('imported:')));
      } else urls.push(...batch);
    }
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, urls.length) }, async () => {
      while (next < urls.length) await this.refresh(urls[next++]!);
    }));
  }

  /** Discover held files without downloads; later sweeps stay bounded. */
  observe(urls: readonly string[]): void {
    this.seed();
    for (const url of urls) if (!this.entries.has(url)) {
      if (isBrowserSong(url)) continue;
      if (!url || (this.dockerWatch && url.startsWith('imported:'))) continue;
      this.entries.set(url, { status: 'unknown', error: null });
      if (this.api.localBatch && !this.batchDisabled) this.unhydrated.add(url);
    }
    this.scheduleHydration();
    this.schedule();
  }

  status(url: string): LocalStatus {
    this.seed();
    return this.entries.get(url)?.status ?? 'unknown';
  }

  /** An old browser memo alone is never proof of access to an alternate file. */
  verified(url: string): boolean {
    return this.status(url) === 'ready' && !(this.dockerWatch && typeof window !== 'undefined' && window.AirwaveNative?.changingSession);
  }

  /** Cancel ownership across a sign-out or same-mode library switch. */
  resetServerFiles(): void {
    if (!this.dockerWatch) return;
    this.generation++;
    this.checking.clear();
    this.unhydrated.clear();
    this.inFlight.clear();
    this.starting.clear();
    this.backgroundJobs.clear();
    this.deferred.clear();
    for (const url of this.entries.keys()) if (!isBrowserSong(url)) this.entries.delete(url);
    browserAudio.plan([], 0);
    this.publishChange();
  }

  /** A media-element error alone does not prove eviction. Recheck the
   * current session, leaving the player to validate its selection before
   * committing the result. Never turn a network error into a missing file. */
  async confirmMissing(url: string): Promise<boolean> {
    if (!url) return false;
    const before = this.entries.get(url);
    const mode = typeof window !== 'undefined' ? window.AirwaveNative?.hubMode : undefined;
    try {
      const answer = await this.api.local(url);
      return !this.sessionChanged(mode) && before === this.entries.get(url) &&
        answer.file === null && answer.running === false;
    } catch {
      return false;
    }
  }

  /** A confirmed 404 supersedes cached badges and status probes already in flight. */
  invalidate(url: string): void {
    if (!url) return;
    this.unhydrated.delete(url);
    this.checking.delete(url);
    this.inFlight.delete(url);
    this.starting.delete(url);
    this.blobbing.delete(url);
    const previous = this.entries.get(url);
    this.entries.set(url, { status: 'missing', error: null });
    if (this.dockerWatch) browserAudio.invalidate(url);
    else { this.memo.forget(url); this.memo.save(); }
    const blob = this.blobs.get(url);
    if (blob) {
      this.blobs.delete(url);
      URL.revokeObjectURL(blob);
    }
    if (previous?.status !== 'missing' || previous.error) {
      for (const listener of [...this.listeners]) listener();
      this.schedule();
    }
  }

  /** Docker reports both permanent and evictable copies in the same file lookup. */
  isKept(url: string): boolean {
    return this.verified(url) && !!this.entries.get(url)?.kept;
  }

  /** A foreground, read-only batch. Missing aliases never reach ensure/start. */
  async checkHeld(urls: readonly string[]): Promise<void> {
    if (!this.api.localBatch || !urls.length || urls.length > 100) return;
    this.seed();
    const batch = [...new Set(urls)].filter(url => url && !isBrowserSong(url) && !(this.dockerWatch && url.startsWith('imported:')));
    if (!batch.length) return;
    for (const url of batch) {
      this.unhydrated.delete(url);
      // Reserve the entry before awaiting the bridge. Rendering the same
      // row during this request must not supersede it with an unknown badge.
      if (!this.entries.has(url)) this.entries.set(url, { status: 'unknown', error: null });
    }
    await this.checkBatch(batch);
    if (this.dockerWatch) this.schedule();
  }

  error(url: string): string | null {
    return this.entries.get(url)?.error ?? null;
  }

  retryAt(url: string): number {
    return this.deferred.get(url) ?? 0;
  }

  /**
   * READY-FIRST-001: another shell component (the Android service's own loader) has said this link's file is
   * on the device. Trusting it here is what lets the next launch paint the row blue from the memory at once.
   */
  markReady(url: string): void { this.markReadyMany([url]); }

  /** A service report is atomic to the UI. Never store session-only grants. */
  markReadyMany(urls: readonly string[]): void {
    if (!urls.length) return;
    const held: string[] = [];
    for (const url of urls) if (url && !isBrowserSong(url)) held.push(url);
    if (held.length) {
      this.seed();
      if (!this.dockerWatch) {
        this.memo.rememberMany(held);
        this.memo.save();
      }
    }
    let changed = false;
    for (const url of urls) {
      if (!url) continue;
      this.checking.delete(url);
      // A repeated positive report also supersedes an older negative probe.
      if (this.replaceEntry(url, 'ready', null, isBrowserSong(url) || undefined)) changed = true;
      else if (this.inFlight.has(url) || this.starting.has(url)) this.entries.set(url, {...this.entries.get(url)!});
    }
    if (changed) this.publishChange();
  }

  /** Publish files confirmed for this Docker session without persisting temporary grants. */
  acceptServerFiles(urls: Iterable<string>): void {
    this.seed();
    let changed = false;
    for (const url of urls) {
      if (!url || (this.dockerWatch && url.startsWith('imported:'))) continue;
      this.deferred.delete(url);
      this.unhydrated.delete(url);
      if (this.entries.get(url)?.status !== 'ready') changed = true;
      // Even a repeated confirmation supersedes an older lookup in flight.
      // Both refresh and checkBatch compare this entry's identity.
      this.entries.set(url, { status: 'ready', error: null, kept: !!this.entries.get(url)?.kept });
    }
    if (changed) {
      for (const listener of [...this.listeners]) listener();
      this.schedule();
    }
  }

  /** One notification for the whole local index, even when importing a large playlist. */
  acceptBrowserFiles(urls: Iterable<string>): void {
    let changed = false;
    for (const url of urls) {
      if (!isBrowserSong(url) || this.entries.get(url)?.status === 'ready') continue;
      this.entries.set(url, { status: 'ready', error: null, kept: true });
      changed = true;
    }
    if (changed) for (const listener of [...this.listeners]) listener();
  }

  acceptGuestFiles(urls: Iterable<string>): void {
    this.acceptServerFiles(urls);
  }

  /**
   * The playable address, once the shell has said it holds the file: a Blob URL (LOCAL-AUDIO-002).
   *
   * Not the `/local-audio` address itself. Android's WebView answers a Range request with 200 and
   * no Content-Range, so Chromium calls the stream non-seekable: duration stays Infinity, the
   * progress bar never fills and there is no total time. The file is a few megabytes on local
   * disk, so it is fetched once in full (19ms, measured) and the deck gets the whole thing.
   *
   * Returns null on the first call for a song and notifies subscribers when the blob is ready.
   */
  src(url: string): string | null {
    if (!this.verified(url)) return null;
    // WIN-LOCAL-DIRECT-001: Chromium can seek the packaged Windows range endpoint.
    if (!isBrowserSong(url) && this.api === shellApi && typeof window !== 'undefined' && window.AirwaveNative?.localRanges) {
      return browserAudio.get(url) ?? rangeUrl(url);
    }
    const have = this.blobs.get(url);
    if (have) {
      // Freshen its place in the queue: the song being asked for is the one to keep.
      this.blobs.delete(url);
      this.blobs.set(url, have);
      return have;
    }
    if (!this.blobbing.has(url)) void this.fetchBlob(url);
    return null;
  }

  private async fetchBlob(url: string): Promise<void> {
    const token = Symbol();
    this.blobbing.set(url, token);
    try {
      let blob: Blob;
      if (isBrowserSong(url)) {
        blob = await browserSong(url);
      } else {
        const r = await fetch(localAudioUrl(url));
        if (!r.ok) throw new Error(`the song could not be read (${r.status})`);
        blob = await r.blob();
      }
      if (this.blobbing.get(url) !== token) return;
      if (!blob.size) throw Error('Empty audio file');
      const blobUrl = URL.createObjectURL(blob);
      this.blobs.set(url, blobUrl);
      while (this.blobs.size > BLOB_CACHE) {
        const oldest = [...this.blobs.keys()].find((candidate) => !this.protectedUrls.has(candidate));
        if (!oldest) break; // both playing decks and the cued song must keep their live URLs
        const gone = this.blobs.get(oldest)!;
        this.blobs.delete(oldest);
        URL.revokeObjectURL(gone);
      }
      if (isBrowserSong(url) && this.status(url) !== 'ready') this.set(url, 'ready', null, true);
      else for (const l of [...this.listeners]) l();
    } catch (e) {
      if (this.blobbing.get(url) === token) this.set(url, 'missing', e instanceof Error ? e.message : String(e));
    } finally {
      if (this.blobbing.get(url) === token) this.blobbing.delete(url);
    }
  }

  private streamAnswer: boolean | null = null;
  private streamAsked = false;
  /**
   * STREAM-DL-001: whether a song may play from its source while it downloads. False until the
   * shell has answered; listeners hear when it does.
   */
  canStream(): boolean {
    if (!this.streamAsked) {
      this.streamAsked = true;
      const ask = this.api.streams;
      if (ask) {
        void ask().then(
          (yes) => {
            this.streamAnswer = yes;
            for (const l of [...this.listeners]) l();
          },
          () => { this.streamAsked = false; },
        );
      }
    }
    return this.streamAnswer === true;
  }

  subscribe(fn: () => void): () => void {
    this.seed();
    this.listeners.add(fn);
    this.scheduleHydration();
    this.schedule();
    return () => this.listeners.delete(fn);
  }

  // FILE-LANDED-001: a start reply or a lookup already in flight can report
  // 'running' after the event. Wait for those before requesting fresh facts.
  async jobEnded(url: string): Promise<void> {
    await this.starting.get(url);
    await this.inFlight.get(url);
    await this.refresh(url);
  }

  /** Ask the shell about one link. Concurrent asks for the same link share one answer. */
  refresh(url: string): Promise<void> {
    const pending = this.inFlight.get(url);
    if (pending) return pending;
    if (isBrowserSong(url)) {
      if (this.blobs.has(url) || this.blobbing.has(url)) return Promise.resolve();
      const load = this.fetchBlob(url).finally(() => { if (this.inFlight.get(url) === load) this.inFlight.delete(url); });
      this.inFlight.set(url, load);
      return load;
    }
    if (this.dockerWatch && url.startsWith('imported:')) {
      this.set(url, 'missing', 'Import this file on this device to play it.');
      return Promise.resolve();
    }
    if (!this.entries.has(url)) this.entries.set(url, { status: 'unknown', error: null });
    const before = this.entries.get(url);
    const mode = typeof window !== 'undefined' ? window.AirwaveNative?.hubMode : undefined;
    this.checking.delete(url);
    const stale = () => before !== this.entries.get(url) || this.sessionChanged(mode);
    const p = this.api
      .local(url)
      .then((r) => {
        // A guest snapshot or job completion may have landed while the
        // older status request was in flight. Keep the newer file ready.
        if (stale()) return;
        if (this.dockerWatch && (r.file === null ? typeof r.running !== 'boolean' : !Number.isFinite(r.file?.bytes))) {
          throw new Error('Invalid local file response');
        }
        const here = r.file && r.file.bytes > 0;
        const status: LocalStatus = here ? 'ready' : r.running ? 'running' : 'missing';
        // The shell's own answer about a link is what the memory is for; an error is not one (see catch).
        if (!this.dockerWatch) {
          if (status === 'ready') this.memo.remember(url); else if (status === 'missing') this.memo.forget(url);
          this.memo.save();
        }
        this.set(url, status, r.error || null, r.kept);
      })
      .catch((e: unknown) => {
        // A lost status reply isn't a confirmed eviction. Keep the verified
        // range URL available until Docker says the file is gone. Access is
        // checked by the server on every request, including after wake.
        if (stale() || this.verified(url)) return;
        this.set(url, 'missing', e instanceof Error ? e.message : String(e));
      })
      .finally(() => { if (this.inFlight.get(url) === p) this.inFlight.delete(url); });
    this.inFlight.set(url, p);
    return p;
  }

  /** Make sure a link is held or on its way: ask, and start a download only if the shell has nothing. */
  async ensure(url: string, label: string, retry = false, background = false, offline = false): Promise<void> {
    const generation = this.generation;
    if (url.startsWith('imported:')) return this.refresh(url);
    const current = this.starting.get(url);
    if (current) {
      await current;
      if (generation !== this.generation) return;
      if (!background && this.backgroundJobs.has(url)) return this.ensure(url, label, retry, false);
      return;
    }
    const mode = typeof window !== 'undefined' ? window.AirwaveNative?.hubMode : undefined;
    const work = (async () => {
      await this.refresh(url);
      if (generation !== this.generation || this.sessionChanged(mode)) return;
      if (!background && this.backgroundJobs.delete(url) && this.status(url) === 'running') {
        // A selected song can promote an already-queued background request. Native dedupes by URL.
        await this.api.start(url, label, false).catch(() => undefined);
        return;
      }
      if (this.status(url) !== 'missing' || (this.error(url) && !retry)) return;
      if (background && (this.deferred.get(url) ?? 0) > Date.now()) {
        this.set(url,'missing','Background retry deferred.');
        return;
      }
      this.deferred.delete(url);
      const before = this.entries.get(url);
      const superseded = () => this.sessionChanged(mode) || this.entries.get(url) !== before;
      try {
        if (background) this.backgroundJobs.add(url);
        const reply = offline ? await this.api.start(url,label,background,true)
          : await this.api.start(url,label,background);
        if (superseded()) return;
        // A file may arrive between local and start, leaving no job to poll.
        const result = reply as {job?: unknown; cached?: boolean; kept?: boolean; file?: DlFile} | null;
        if (result?.job === null && (result.cached === true || result.kept === true) &&
            result.file && result.file.bytes > 0) {
          if (this.dockerWatch) this.acceptServerFiles([url]);
          else this.markReady(url);
          return;
        }
        this.set(url, 'running');
      } catch (e) {
        if (superseded()) return;
        const retryAt=(e as {retryAt?:number} | null)?.retryAt;
        if (this.dockerWatch && typeof retryAt==='number' && Number.isSafeInteger(retryAt) && retryAt>Date.now()) {
          this.deferred.set(url,Math.min(retryAt,Date.now()+6*3600_000));
          if(this.deferred.size>2048) this.deferred.delete(this.deferred.keys().next().value!);
        }
        this.set(url, 'missing', e instanceof Error ? e.message : String(e));
      }
    })().finally(() => { if (this.starting.get(url) === work) this.starting.delete(url); });
    this.starting.set(url, work);
    return work;
  }

  protect(urls: readonly string[]): void { this.protectedUrls = new Set(urls); }

  /** Explicit retry after an unavailable source/downloader; never silently loop on permanent errors. */
  async retry(url: string, label: string): Promise<void> {
    this.set(url, 'unknown');
    await this.ensure(url, label, true);
  }

  private set(url: string, status: LocalStatus, error: string | null = null, saved?: boolean): void {
    if (this.replaceEntry(url, status, error, saved)) this.publishChange();
  }

  private replaceEntry(url: string, status: LocalStatus, error: string | null, saved?: boolean): boolean {
    if (status === 'ready') this.deferred.delete(url);
    const before = this.entries.get(url);
    const kept = this.dockerWatch && status === 'ready' && (saved ?? !!before?.kept);
    if (before?.status === status && before.error === error && !!before.kept === kept) return false;
    this.entries.set(url, { status, error, kept });
    if (this.dockerWatch && status !== 'ready') browserAudio.invalidate(url);
    return true;
  }

  private publishChange(): void {
    for (const l of [...this.listeners]) l();
    this.schedule();
  }
}

/** The one library the app shares; tests build their own. */
export const localLibrary = new LocalLibrary();


if (typeof window !== 'undefined') window.__awDlEvent = json => {
  try {
    const { url, state } = JSON.parse(json);
    if (typeof url === 'string' && (state === 'ready' || state === 'failed' || state === 'changed')) {
      if (state === 'changed') localLibrary.invalidate(url);
      void localLibrary.jobEnded(url);
    }
  } catch { /* malformed events leave the fallback poll in charge */ }
};
