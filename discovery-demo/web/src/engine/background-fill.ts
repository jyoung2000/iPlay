import type { Track } from '../api';
import type { QueuePreloader } from './queue-preload';
import { phoneTimer } from './native-http';

type Loader = Pick<QueuePreloader, 'subscribe' | 'backgroundQueue' | 'hasWork' | 'needsMoreCandidates'>;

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

  constructor(private readonly queue: Loader, private readonly minimum: number,
    private readonly refill: () => Promise<unknown>,
    private readonly report: (finding: boolean, downloading: boolean) => void) {
    this.unsubscribe = queue.subscribe(() => this.check());
  }

  commit(tracks: readonly Track[]): void {
    if (!tracks.length) {
      this.rounds = 0;
      this.cancelRetry();
    }
    this.tracks = tracks;
    if (this.hidden) this.queue.backgroundQueue(tracks);
    this.check();
  }

  visibility(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    if (!hidden) this.cancelRetry();
    this.queue.backgroundQueue(hidden ? this.tracks : []);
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
    return this.hidden && !this.finding && !this.stopped && this.rounds < 4 &&
      this.queue.needsMoreCandidates(this.tracks, this.minimum);
  }

  private check(): void {
    if (!this.cancel && this.needsRefill()) {
      // Coalesce failures and allow handoff acknowledgement before starting another job.
      this.cancel = phoneTimer(() => {
        delete this.cancel;
        if (!this.needsRefill()) { this.check(); return; }
        this.rounds++;
        // openFill checks the budget, ranking, previous list, exclusions and active job again.
        void this.refill().catch(() => undefined).finally(() => this.check());
      }, [3000, 15_000, 30_000, 60_000][this.rounds]!);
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
