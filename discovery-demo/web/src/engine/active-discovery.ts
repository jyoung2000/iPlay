export const ACTIVE_DISCOVERY_INTERVAL_MS = 5 * 60_000;


export type PlaybackState = {
  playing?: unknown;
  pageLive?: unknown;
  mediaId?: unknown;
  id?: unknown;
};

/**
 * Runs taste-based discovery only during uninterrupted playback of the ordinary Discover queue.
 * A paused player, another page owning playback, radio or a saved playlist resets the full interval.
 */
export class ActiveDiscoveryTicker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = false;
  private busy = false;
  private due = false;
  private generation = 0;
  private currentKey = '';
  private activeAbort: (() => void) | null = null;

  constructor(private readonly run: (currentKey: string, isCurrent: () => boolean, signal: AbortSignal) => Promise<void> | void, private readonly intervalMs = ACTIVE_DISCOVERY_INTERVAL_MS) {}

  update(state: PlaybackState): void {
    const id = typeof state.mediaId === 'string' ? state.mediaId : typeof state.id === 'string' ? state.id : '';
    const eligible = state.playing === true && state.pageLive === false && Boolean(id) && !id.includes('/') && !id.startsWith('radio:');
    if (!eligible) {
      this.stop();
      return;
    }
    this.currentKey = id;
    if (!this.active) {
      this.active = true;
      this.generation++;
      this.schedule(this.generation);
    }
  }

  dispose(): void {
    this.stop();
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.activeAbort?.();
    this.activeAbort = null;
    if (this.active) this.generation++;
    this.active = false;
  }

  private schedule(generation: number): void {
    if (!this.active || this.timer !== null || generation !== this.generation) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.active || generation !== this.generation) return;
      if (this.busy) { this.due = true; return; }
      this.busy = true;
      this.due = false;
      const controller = new AbortController();
      this.activeAbort = () => controller.abort();
      const isCurrent = () => this.active && generation === this.generation && !controller.signal.aborted;
      Promise.resolve(this.run(this.currentKey, isCurrent, controller.signal)).catch(() => undefined).finally(() => {
        this.activeAbort = null;
        this.busy = false;
        if (!this.active) return;
        if (this.due) {
          this.due = false;
          const resumedGeneration = this.generation;
          this.schedule(resumedGeneration);
        } else if (isCurrent()) this.schedule(generation);
      });
    }, this.intervalMs);
  }
}
