import { clampSlider, djPlan, MIN_USEFUL_SECONDS, requestedSeconds } from './crossfade';
import type { AudioBus, DeckId } from './audio-bus';
import { trackCues, type CueLibrary } from './track-cues';

export interface MixCandidate { key: string; preview?: string | null }
const what = (url: string): 'full song' | 'preview' =>
  url.startsWith('/local-audio') || url.startsWith('blob:') ? 'full song' : 'preview';

/** Fallback when overlap isn't safe (previews, short songs, unknown duration). */
export const entranceSeconds = (slider: number, duration: number): number =>
  Math.min(2, requestedSeconds(clampSlider(slider)), Number.isFinite(duration) && duration > 0 ? duration * 0.1 : 2);

/** Keep the current identity until ended. DJ may open the prepared deck
 * under it, but a pause, seek, queue change or failed start always restores
 * the current deck. No second lookup or source reload during promotion. */
export class PreviewMixer {
  active: DeckId = 'a';
  private generation = 0;
  private candidate: MixCandidate | null = null;
  private ready = false;
  private pending = false;
  private local = false;
  private joined = false;
  private attempted = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private measured = '';
  private settleAt: number | null = null;

  constructor(
    private readonly decks: Record<DeckId, HTMLAudioElement>,
    private readonly bus: () => AudioBus | null,
    private readonly resolve: (url: string) => Promise<string>,
    private readonly status: (text: string) => void,
    private readonly cues: CueLibrary = trackCues,
  ) {}
  get other(): DeckId { return this.active === 'a' ? 'b' : 'a'; }
  get overlapping(): boolean { return this.joined; }

  private disarm(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  // While a manual skip buffers, the other deck still owns the sound.
  // Further presses replace only the silent target, never the audible file.
  private holding = false;
  get waitingForSkip(): boolean { return this.holding; }

  stageSkip(): DeckId | null {
    if (this.holding) return this.active;
    const outgoing = this.decks[this.active];
    if (outgoing.paused || outgoing.ended || outgoing.error || outgoing.readyState < 2) return null;
    this.clear(true);
    this.active = this.other;
    this.holding = true;
    return this.active;
  }

  finishSkip(deck: DeckId): void {
    if (!this.holding || deck !== this.active) return;
    this.holding = false;
    this.clear(true);
  }

  private clear(restore: boolean): void {
    this.holding = false;
    this.generation += 1;
    this.disarm();
    const wasPending = this.pending || this.joined;
    this.pending = this.ready = this.joined = this.local = this.attempted = false;
    this.candidate = null;
    const spare = this.decks[this.other];
    spare.pause(); spare.removeAttribute('src'); spare.load();
    // Preloading the following song must not erase the current song's entrance automation.
    if (restore || wasPending) this.bus()?.cut(this.active);
  }
  cancel(): void { this.clear(true); }
  /** A browser can leave the spare deck in NETWORK_NO_SOURCE after a
   * disconnect. Retry only the current cue and only on network recovery. */
  retryPreload(): void {
    if (!this.ready || !this.local || !this.candidate || this.holding || this.pending || this.joined) return;
    const spare = this.decks[this.other];
    if (spare?.paused && spare.src && !spare.readyState && !spare.seeking) spare.load();
  }
  interrupt(): void {
    this.disarm();
    if (!this.joined && !this.pending) return;
    this.generation++;
    this.joined = this.pending = false;
    const spare = this.decks[this.other];
    spare.pause();
    spare.playbackRate = 1;
    if (!spare.error && spare.currentTime > 0) spare.currentTime = 0;
    this.bus()?.cut(this.active);
  }
  /** Keep a valid preload on a seek. */
  seeked(): void {
    this.interrupt();
    this.attempted = false;
    if (!this.holding) this.bus()?.cut(this.active);
  }

  /** Keep an exact full-song load in flight on a tap, even before the first frame arrives. */
  takePrepared(key: string, url: string): DeckId | null {
    const target = this.other, incoming = this.decks[target];
    const loading = this.local && incoming.networkState === 2; // HTMLMediaElement.NETWORK_LOADING
    if (this.pending || !this.ready || this.candidate?.key !== key || this.candidate.preview !== url ||
        incoming.error || incoming.ended || incoming.seeking || !incoming.paused || incoming.currentTime !== 0 ||
        (incoming.readyState < 2 && !loading)) return null;
    const outgoing = this.decks[this.active];
    if (loading && incoming.readyState < 2 && !outgoing.paused && !outgoing.ended && !outgoing.error) {
      this.generation++;
      this.disarm();
      this.candidate = null;
      this.ready = this.local = false;
      this.holding = true;
      this.active = target;
      return target;
    }
    this.active = target;
    this.clear(true); // stop the old deck and cut directly to the selected song
    return target;
  }

  async prepare(next: MixCandidate | null, local = false): Promise<void> {
    if (this.holding) return;
    if (next?.key === this.candidate?.key && next?.preview === this.candidate?.preview) return;
    this.clear(false);
    if (!next?.preview) { this.status('No next song queued.'); return; }
    this.candidate = next;
    this.local = local;
    const generation = this.generation, incoming = this.decks[this.other];
    this.status('Preparing the next song…');
    try {
      const url = await this.resolve(next.preview);
      if (generation !== this.generation) return;
      if (local) incoming.preload = 'auto';
      incoming.src = url; incoming.playbackRate = 1; incoming.preservesPitch = true;
      incoming.load(); this.ready = true;
      this.status(local ? 'Next full song ready for DJ crossfade.' : `Ready for the next ${what(url)} — after 100% of this song.`);
    } catch {
      if (generation === this.generation) this.status('Next song unavailable; current song continues.');
    }
  }

  /** Timeupdate is coarse. Arm a short timer near the cue, then recheck the
   * actual playhead so a buffering deck never crosses on a wall clock. */
  async tick(slider: number, _legacy?: number): Promise<void> {
    const a = this.decks[this.active], target = this.other, b = this.decks[target];
    if (this.settleAt !== null) {
      const delta = Math.max(0, a.currentTime - this.settleAt) * 0.016;
      a.playbackRate += Math.sign(1 - a.playbackRate) * Math.min(delta, Math.abs(1 - a.playbackRate));
      this.settleAt = a.playbackRate === 1 ? null : a.currentTime;
    }
    if (!slider || a.paused || a.seeking || a.error) { if (!a.ended) this.interrupt(); return; }
    const bus = this.bus();
    if (this.joined || this.pending || this.attempted || !this.ready || !this.local || !this.candidate ||
        !bus || a.ended || b.readyState < 3 || b.error || b.seeking || !b.paused || b.ended) return;
    const from = a.currentSrc || a.src, to = b.currentSrc || b.src;
    // On a hub these are two full extra transfers. A burst of Next
    // presses must not compete with those decodes on the foreground link.
    const analyse = !globalThis.window?.AirwaveNative?.docker || a.currentTime >= 6 || a.duration-a.currentTime <= 15;
    if (analyse && this.measured !== from + '\n' + to) {
      this.measured = from + '\n' + to;
      const generation = this.generation;
      void this.cues.get(from).then(() => { if (generation === this.generation) void this.cues.get(to); });
    }
    if (a.duration - a.currentTime > 10) return;
    const plan = djPlan(slider, a.duration, b.duration, this.cues.peek(from), this.cues.peek(to));
    if (!plan) return;
    const delay = plan.startAt - a.currentTime;
    this.disarm();
    if (delay > 0.012) {
      if (delay < 1) this.timer = setTimeout(() => { void this.tick(slider); }, Math.max(16, delay * 1000));
      return;
    }
    if (plan.endAt - a.currentTime < MIN_USEFUL_SECONDS) return;
    const generation = this.generation;
    this.pending = this.attempted = true;
    try {
      b.preservesPitch = true;
      b.playbackRate = plan.rate;
      if (plan.inStart > 0) b.currentTime = plan.inStart;
      await b.play();
      if (generation !== this.generation) return;
      const late = Math.max(0, a.currentTime - plan.startAt);
      if (a.paused || a.seeking || a.ended || b.paused || b.error || b.ended || plan.seconds - late < MIN_USEFUL_SECONDS) {
        this.interrupt();
        return;
      }
      bus.transitionTo(target, plan.seconds - late, plan.style, { ...plan, swapAt: plan.swapAt - late });
      this.joined = true;
      this.status('DJ crossfade in progress.');
    } catch {
      if (generation === this.generation) this.interrupt();
    } finally {
      if (generation === this.generation) this.pending = false;
    }
  }

  /** Natural end only; metadata promotion follows a successfully started source, never preloading. */
  async handoff(slider: number): Promise<{ key: string; deck: DeckId } | null> {
    const outgoing = this.decks[this.active], target = this.other, incoming = this.decks[target];
    const bus = this.bus();
    if (!outgoing.ended || outgoing.seeking) return null;
    this.disarm();
    if (this.joined || this.pending) {
      if (!slider || !bus || !this.joined || !this.candidate || incoming.paused || incoming.ended || incoming.error) {
        this.interrupt();
        return null;
      }
      const key = this.candidate.key;
      this.settleAt = incoming.playbackRate === 1 ? null : incoming.currentTime;
      this.active = target;
      this.clear(false);
      return { key, deck: target };
    }
    if (!clampSlider(slider) || !bus ||
        !this.ready || !this.candidate || incoming.readyState < 3 || incoming.error) return null;
    const candidate = this.candidate, generation = this.generation;
    this.pending = true;
    bus.cut(this.active); // incoming must be silent before play, never dipped afterward
    incoming.currentTime = 0; incoming.playbackRate = 1; incoming.preservesPitch = true;
    try {
      await incoming.play();
      if (generation !== this.generation) return null; // cancel already stopped the obsolete deck
      if (incoming.paused || incoming.ended || incoming.error) { incoming.pause(); return null; }
      const seconds = entranceSeconds(slider, incoming.duration);
      if (seconds > 0) bus.transitionTo(target, seconds, 'blend'); else bus.cut(target);
      outgoing.pause(); this.active = target; this.generation += 1;
      this.candidate = null; this.ready = false;
      this.status(seconds > 0 ? `Full song completed · ${seconds.toFixed(1)}s entrance · ${what(incoming.currentSrc || incoming.src)}` : 'Full song completed · clean handoff.');
      return { key: candidate.key, deck: target };
    } catch {
      if (generation === this.generation) { incoming.pause(); bus.cut(this.active); this.status('Next song could not start.'); }
      return null;
    } finally {
      if (generation === this.generation || this.active === target) this.pending = false;
    }
  }
}
