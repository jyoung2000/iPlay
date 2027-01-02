import type { Track } from '../api';
import type { QueuePreloader } from './queue-preload';
import { phoneTimer } from './native-http';
import { preloadOrder } from './runway';
import { plannedTracks, serviceWindow } from './shared-preload';

type Loader = Pick<QueuePreloader, 'subscribe' | 'backgroundQueue' | 'hasWork' | 'needsMoreCandidates'> & Partial<Pick<QueuePreloader, 'mayFill'>>;

// A provider outage must not permanently disable discovery. Retry slowly while the service's own work budget permits.
const RETRY_DELAYS = [3000, 15_000, 30_000, 60_000, 300_000] as const;

/** The service, not the phone screen, owns a refresh until downloads drain.
 * Only an existing Discover queue can ask for replacements. Don't launch periodic
 * searches for an empty account, a full cache or an explicitly stopped search. */
export class BackgroundFill {
  private tracks: readonly Track[] = [];
  private hidden = false;
  private finding = false;
  private stopped = false;
  private rounds = 0;
  private cancel?: () => void;
  private lastSignal = '';
  private readonly unsubscribe: () => void;
  private reserveCheckAt = 0;

  constructor(private readonly queue: Loader, private readonly minimum: number,
    private readonly refill: () => Promise<unknown>,
    private readonly report: (finding: boolean, downloading: boolean) => void,
    /**
     * QUEUE-RUNWAY-001: the songs already heard. They are not candidates — the minimum is a minimum of UNHEARD songs —
     * and they go to the back of the hidden loader's list so the download window follows the listener. Measured before
     * this: with the phone closed the fill judged a queue of 100 rows "full" with 90 of them heard, and never asked.
     */
    private readonly heard: () => ReadonlySet<string> = () => new Set(),
    private readonly reserveDue?: () => boolean) {
    this.unsubscribe = queue.subscribe(() => this.check());
  }

  /** The queue as the hidden loader should want it: unheard first, heard last. */
  private ordered(): readonly Track[] {
    const shared = plannedTracks(serviceWindow(), this.tracks);
    if (shared) {
      const head = new Set(shared.map(t => t.key));
      return [...shared, ...this.tracks.filter(t => !head.has(t.key))];
    }
    const heard = this.heard();
    return heard.size ? preloadOrder(this.tracks, (t) => t.key, { currentKey: null, heard }) : this.tracks;
  }

  /** Something that is not the queue changed (a song was heard): judge the runway again. */
  poke(): void {
    if (this.hidden) this.queue.backgroundQueue(this.ordered());
    this.check();
  }

  commit(tracks: readonly Track[]): void {
    this.reserveCheckAt = 0;
    // A new candidate is progress, not another failed round. Restart the short retry cadence even after four outages;
    // unchanged scoring phases do not count as progress.
    const before = new Set(this.tracks.map(t => t.key));
    if (!tracks.length || tracks.some(t => !before.has(t.key))) {
      this.rounds = 0;
      this.cancelRetry();
    }
    this.tracks = tracks;
    if (this.hidden) this.queue.backgroundQueue(this.ordered());
    this.check();
  }

  visibility(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (!hidden) this.cancelRetry();
    this.queue.backgroundQueue(hidden ? this.ordered() : []);
    this.check();
  }

  discovery(running: boolean, cancelled = false): void {
    this.finding = running;
    this.stopped = cancelled;
    if (running) this.cancelRetry();
    this.check();
  }

  private cancelRetry(): void {
    this.cancel?.();
    delete this.cancel;
  }

  private needsRefill(): boolean {
    if (!this.hidden || this.finding || this.stopped) return false;
    // A small cache can already be full while Discover is short of songs.
    // Leave the decoder and download window alone and request candidates.
    if (this.tracks.length && this.queue.mayFill?.(1) && this.reserveDue && Date.now() >= this.reserveCheckAt) {
      if (this.reserveDue()) return true;
      // Position and download progress events can arrive several times a second.
      this.reserveCheckAt = Date.now() + 15_000;
    }
    // QUEUE-RUNWAY-001: heard songs are not candidates.
    const heard = this.heard();
    const unheard = heard.size ? this.tracks.filter((t) => !heard.has(t.key)) : this.tracks;
    // A queue heard to the end is the clearest case of all: nothing unheard is left to have "had a chance".
    if (!unheard.length) return this.tracks.length > 0 && (this.queue.mayFill?.(this.minimum) ?? true);
    return this.queue.needsMoreCandidates(unheard, this.minimum);
  }

  private check(): void {
    if (!this.cancel && this.needsRefill()) {
      // Coalesce failures and allow handoff acknowledgement before starting another job.
      this.cancel = phoneTimer(() => {
        delete this.cancel;
        if (!this.needsRefill()) { this.check(); return; }
        this.rounds = Math.min(this.rounds + 1, RETRY_DELAYS.length - 1);
        // openFill checks the budget, ranking, previous list, exclusions and active job again.
        void this.refill().catch(() => undefined).finally(() => this.check());
      }, RETRY_DELAYS[this.rounds]!);
    }
    const preparing = this.queue.hasWork() || !!this.cancel;
    const signal = String(this.finding) + '/' + String(preparing);
    if (this.lastSignal !== signal) {
      this.lastSignal = signal;
      this.report(this.finding, preparing);
    }
  }

  dispose(): void {
    this.unsubscribe();
    this.cancelRetry();
  }
}
