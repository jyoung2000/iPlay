/**
 * QUEUE-HEARD-001 (owner, 2026-11-20): "my discover queue is the same set of songs even though I listened to every
 * song". With the phone app closed (screen off, Android Auto) the phone's engine plays the Discover queue by itself.
 * The service's engine page now does for each song it finishes what the phone page does: records the listen (taste
 * learns from it) and asks the engine whether the queue needs topping up. New songs join the end of the engine's
 * queue (EnginePlayer.appendFound), as Find similar's do from the car.
 *
 * Only while the phone app is not open (`pageLive: false`): an open page records and tops up its own queue. Only for
 * the Discover queue (media ids without '/'); a saved list or an album has its own rules. The listen id is the one the
 * phone page builds for the same engine event when it wakes, so the store keeps one copy and one top-up.
 */
import type { Track } from '../api';
import { listenFromEvent, type EngineEvent } from './native-engine';
import { ActiveDiscoveryTicker } from './active-discovery';

export interface ListeningDeps<S extends { id: string } = { id: string; [k: string]: unknown }> {
  findTrack(key: string): Promise<Track | null> | Track | null;
  feedback(kind: 'complete' | 'skip' | 'partial', track: Track, extra: { event_id: string; listened: number; duration?: number; coverage: number; medium: string; origin: string; at?: number }): Promise<unknown>;
  recommend(o: { event_id: string; exclude: string[] }): Promise<{ job: string | null; reason?: string }>;
  /**
   * AA-TOPUP-60-002: asked on every change of song, a 0-second skip included: tops the queue up once 60% of it has
   * been in the player ([played]: every song the engine has had this session).
   */
  queueRecommend?: (o: { played: string[]; current_key: string }) => Promise<{ job: string | null; reason?: string }>;
  job(id: string): Promise<{ done: boolean; error?: string | null; result?: { discovery?: { added?: number } } | null }>;
  last(): Promise<{ items: { track: Track }[] } | null>;
  song(t: Track): S;
  append(songs: S[]): void;
  /** AA-TOPUP-FETCH-001: the tracks just appended, so the queue cache downloads them. */
  onAppended?: (tracks: Track[]) => void;
  /** Append results from a job the page started before it closed. */
  pendingJob?: () => Promise<{ job: string | null; done: boolean; reason?: string; error?: string | null; result?: { items?: { track: Track }[]; discovery?: { added?: number } } | null }>;
  resumePending?: () => Promise<{ job: string | null; done?: boolean; reason?: string; error?: string | null; result?: { items?: { track: Track }[]; discovery?: { added?: number } } | null }>;
  acknowledgePending?: () => Promise<unknown>;
  activeRecommend?: (currentKey: string) => Promise<{ job: string | null }>;
  cancelJob?: (id: string) => Promise<unknown>;
  /**
   * FIND-OFFSCREEN-001: hold the CPU awake while a run the page handed off is finishing here. With the screen off
   * and nothing playing, nothing else keeps the device from sleeping, and a sleeping device runs no timers.
   */
  discoveryWake?: (on: boolean) => void;
  wait(ms: number): Promise<void>;
}

type Event = EngineEvent & { at?: number };

/** The id of a listen the engine reported; the phone page and this page build the same one for the same event. */
export function engineEventId(kind: string, key: string, ev: { seq: number; at?: number }): string {
  return `${kind}:${key.slice(0, 40)}:${engineInstance(ev)}`.slice(0, 80);
}
/** `engine-<seq>-<when>`; an engine too old to say when falls back to now (one copy per page, as before). */
export function engineInstance(ev: { seq: number; at?: number }): string {
  return `engine-${ev.seq}-${typeof ev.at === 'number' && Number.isFinite(ev.at) ? ev.at : Date.now().toString(36)}`;
}

const POLL_MS = 1500;
/** A top-up is a discovery run (30-60 s); past this it is left to finish on its own and its songs wait for the page. */
const JOB_WAIT_MS = 240_000;

export class ServiceListening<S extends { id: string } = { id: string; [k: string]: unknown }> {
  private readonly seen = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private topping = false;
  private adopting = false;
  private pendingPoll = false;
  private adoptedJob: string | null = null;
  private latestState: Record<string, unknown> | null = null;
  private readonly ticker = new ActiveDiscoveryTicker((currentKey, isCurrent, signal) => this.activeTopUp(currentKey, isCurrent, signal));

  constructor(private readonly d: ListeningDeps<S>) {}

  /** One native player state (`window.__awServiceState`). */
  onState(json: unknown): void {
    let o: Record<string, unknown>;
    try {
      o = (typeof json === 'string' ? JSON.parse(json) : json) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!o || typeof o !== 'object') return;
    this.latestState = o;
    this.ticker.update(o);
    if (o['pageLive'] !== false) {
      // The page is back and can drive its own run again; nothing here needs the CPU kept awake.
      this.d.discoveryWake?.(false);
      return;
    }
    const playing = o['playing'] === true;
    const mediaId = typeof o['mediaId'] === 'string' ? (o['mediaId'] as string) : '';
    // FIND-OFFSCREEN-001 (owner, 2026-12-09): a Find the page started is the service's the moment the page is
    // gone, whether or not a song is playing. The listening top-up below still needs playback; this does not.
    if (this.adoptable()) this.adoptPending();
    else if (playing && !mediaId.includes('/') && !mediaId.startsWith('radio:')) this.adoptPending();
    const ev = o['event'] as Event | undefined;
    if (!ev || typeof ev.seq !== 'number' || !ev.from || typeof ev.from.id !== 'string' || !ev.from.id) return;
    if (mediaId.includes('/') || ev.from.id.includes('/')) return;
    const mark = `${ev.seq}:${ev.at ?? ''}:${ev.from.id}`;
    if (this.seen.has(mark)) return;
    this.seen.add(mark);
    if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value as string);
    const played = Array.isArray(o['played']) ? (o['played'] as unknown[]).filter((k): k is string => typeof k === 'string') : [];
    const current = typeof o['id'] === 'string' ? (o['id'] as string) : '';
    this.chain = this.chain.then(() => this.handle(ev, played, current)).catch(() => undefined);
  }

  /** Resolves once every event seen so far has been handled (tests, and nothing else waits on it). */
  idle(): Promise<void> {
    return this.chain;
  }

  dispose(): void { this.ticker.dispose(); this.d.discoveryWake?.(false); }

  private async handle(ev: Event, played: string[], current: string): Promise<void> {
    const listen = listenFromEvent(ev);
    const track = listen ? await this.d.findTrack(ev.from.id) : null;
    const eventId = listen && track ? engineEventId(listen.kind, track.key, ev) : null;
    if (listen && track && eventId) await this.d.feedback(listen.kind, track, {
      event_id: eventId,
      listened: Math.round(listen.listened * 10) / 10,
      ...(listen.duration !== null ? { duration: listen.duration } : {}),
      coverage: Math.round(listen.coverage * 10) / 10,
      medium: 'full',
      origin: 'queue',
      // LISTEN-TIME-001: the engine reports when the song finished; the store would otherwise stamp the moment the
      // app woke up, collapsing an evening of car listening into one day.
      ...(typeof ev.at === 'number' && Number.isFinite(ev.at) && ev.at > 0 ? { at: Math.round(ev.at / 1000) } : {}),
    });
    if (this.topping) return;
    this.topping = true;
    try {
      const before = new Set(((await this.d.last())?.items ?? []).map((x) => x.track.key));
      let job = eventId ? (await this.d.recommend({ event_id: eventId, exclude: [] })).job : null;
      // AA-TOPUP-60-002 (owner, 2026-12-04): "even if a song was played for a second or 0 seconds if 60% of the current
      // songs in the queue have been in the player ... the discovery engine should find more songs". A skip under
      // two seconds is no listen, so it was never asked; every change of song asks now.
      if (!job && this.d.queueRecommend && played.length) job = (await this.d.queueRecommend({ played, current_key: current })).job;
      if (!job) return;
      const until = Date.now() + JOB_WAIT_MS;
      for (;;) {
        const st = await this.d.job(job);
        if (st.done) {
          if (st.error) return;
          break;
        }
        if (Date.now() > until) return;
        await this.d.wait(POLL_MS);
      }
      const fresh = ((await this.d.last())?.items ?? []).map((x) => x.track).filter((t) => t?.key && !before.has(t.key));
      if (fresh.length) { this.d.onAppended?.(fresh); this.d.append(fresh.map((t) => this.d.song(t))); }
    } finally {
      this.topping = false;
    }
  }

  private adoptPending(): void {
    if (!this.d.pendingJob || this.adopting || this.topping) return;
    this.adopting = true;
    this.chain = this.chain.then(async () => {
      const current = await this.d.pendingJob?.();
      if (!this.adoptable() || !current) { this.d.discoveryWake?.(false); return; }
      if (!current.job) {
        const resumed = await this.d.resumePending?.();
        if (resumed?.job || resumed?.reason) { this.d.discoveryWake?.(true); this.schedulePendingPoll(); }
        else this.d.discoveryWake?.(false);
        return;
      }
      if (current.job === this.adoptedJob) return;
      if (!current.done) { this.d.discoveryWake?.(true); this.schedulePendingPoll(); return; }
      this.adoptedJob = current.job;
      try {
        if (current.error || !current.result?.items) return;
        const addedRaw = Number(current.result.discovery?.added);
        const added = Number.isFinite(addedRaw) ? Math.max(0, Math.min(current.result.items.length, Math.trunc(addedRaw))) : 0;
        const fresh = current.result.items.slice(-added).map((item) => item.track).filter((track) => track?.key);
        if (fresh.length && this.adoptable()) { this.d.onAppended?.(fresh); this.d.append(fresh.map((track) => this.d.song(track))); }
      } finally {
        await this.d.acknowledgePending?.();
        this.d.discoveryWake?.(false);
      }
    }).catch(() => undefined).finally(() => { this.adopting = false; });
  }

  private schedulePendingPoll(): void {
    if (this.pendingPoll || !this.adoptable()) return;
    this.pendingPoll = true;
    void this.d.wait(POLL_MS).then(async () => {
      this.pendingPoll = false;
      if (!this.adoptable()) return;
      const current = await this.d.pendingJob?.();
      if (current?.job && current.done) this.adoptPending();
      else if (!current?.job) {
        const resumed = await this.d.resumePending?.();
        if (resumed?.job || resumed?.reason) this.schedulePendingPoll();
      } else this.schedulePendingPoll();
    }).catch(() => { this.pendingPoll = false; });
  }

  /** FIND-OFFSCREEN-001: the phone page is gone (app closed, backgrounded, or the screen off), so a run it
   * started is the service's to finish. Unlike [isLiveDiscover] this does not require a song to be playing. */
  private pageGone(): boolean {
    return this.latestState?.['pageLive'] === false;
  }

  /** The Discover queue, or nothing at all: saved lists use "list/track" ids and radio has its own. */
  private onDiscoverQueue(): boolean {
    const id = this.latestState?.['mediaId'];
    return typeof id === 'string' && !id.includes('/') && !id.startsWith('radio:');
  }

  /**
   * A handed-off Find is taken over whenever the page is gone and the engine is not playing a saved list or a radio
   * station — those have their own queues, and a Discover find must never be appended into them. Nothing playing
   * (the phone put down, the screen off) is the ordinary case this exists for.
   */
  private adoptable(): boolean {
    return this.pageGone() && this.onDiscoverQueue();
  }

  private isLiveDiscover(): boolean {
    return this.latestState?.['pageLive'] === false && this.latestState?.['playing'] === true && typeof this.latestState?.['mediaId'] === 'string' &&
      !(this.latestState['mediaId'] as string).includes('/') && !(this.latestState['mediaId'] as string).startsWith('radio:');
  }

  private async activeTopUp(currentKey: string, isCurrent: () => boolean, signal: AbortSignal): Promise<void> {
    if (!this.isLiveDiscover() || !isCurrent() || !this.d.activeRecommend) return;
    const started = await this.d.activeRecommend(currentKey);
    if (!started.job) return;
    const cancel = () => { void this.d.cancelJob?.(started.job!); };
    signal.addEventListener('abort', cancel, { once: true });
    const before = new Set(((await this.d.last())?.items ?? []).map((item) => item.track.key));
    const until = Date.now() + JOB_WAIT_MS;
    try {
      for (;;) {
        if (!isCurrent() || !this.isLiveDiscover()) { cancel(); return; }
        const status = await this.d.job(started.job);
        if (status.done) {
          if (status.error) return;
          const last = await this.d.last();
          const added = Math.max(0, Math.min(last?.items.length ?? 0, Math.trunc(Number(status.result?.discovery?.added ?? 0))));
          const fresh = (last?.items ?? []).slice(-added).map((item) => item.track).filter((track) => track?.key && !before.has(track.key));
          if (fresh.length && isCurrent() && this.isLiveDiscover()) { this.d.onAppended?.(fresh); this.d.append(fresh.map((track) => this.d.song(track))); }
          return;
        }
        if (Date.now() > until) return;
        await this.d.wait(POLL_MS);
      }
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
}
