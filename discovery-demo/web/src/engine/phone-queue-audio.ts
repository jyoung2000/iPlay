import type { Track } from '../api';
import { hubRequest } from './downloads';
import { activeSources, hubSource, shareable } from './hub-sources';
import { localLibrary, sourceUrlFor } from './local-audio';
import { readySources } from './ready-source';

export type PreloadNetwork = {mbps:number;waiting:boolean;songs:number};
export type QueueAudioPlan = { enabled: boolean; songs: number; localFirst?:boolean; desktop?:boolean };
/** Compare the active, unmetered interface against the Docker host. Keep a
 * 20% margin for variable Wi-Fi estimates. Unknown rates retain the normal grace period. */
export function preferLocal(link:number|undefined, server?:PreloadNetwork) {
  const valid=(rate:number)=>Number.isSafeInteger(rate)&&rate>0&&rate<=1_000_000;
  if (link===undefined || !server || !valid(link) || !valid(server.mbps)) return false;
  return server.waiting===true || link>server.mbps*1.2;
}
type Pair = [string, string];
type Result = {queued:boolean; busy?:boolean; copied?:number};
const NEXT_BATCH_MS = 1_500;
const BACKOFF_MS = 20_000;
const LEASE_MS = 75_000;

// The service and foreground page share a single LocalApi owner. Offer
// identities, never file paths. Native code rechecks ownership, disk, network
// and opt-in before reading bytes. An offer does not make a row streamable.
export class PhoneQueueAudio {
  private library = '';
  private localFirst = false;
  private checkedAt = 0;
  private nextAt = 0;
  private pending = false;
  private cursor = '';
  private firstSeen = new Map<string,number>();
  private lastProgress = 0;
  private rows: Pair[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private unsubscribe?: () => void;
  private generation = 0;

  reset() {
    this.generation++;
    clearTimeout(this.expiry);
    clearTimeout(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.library = this.cursor = '';
    this.firstSeen.clear();
    this.lastProgress = 0;
    this.rows = [];
    this.pending = false;
    this.nextAt = this.checkedAt = 0;
  }

  private active(now: number) {
    return this.library && activeSources(this.library) && now >= this.checkedAt &&
      now-this.checkedAt < LEASE_MS && (typeof navigator === 'undefined' || navigator.onLine !== false);
  }

  priority(key: string, now: number): 'wait' | 'backup' | undefined {
    if (!this.active(now)) return;
    const since = this.firstSeen.get(key);
    if (since === undefined) return;
    // Even a faster link leaves a short opportunity for a server cache hit.
    if (this.localFirst) return now - since < 1500 ? 'wait' : 'backup';
    // Keep bulk work on Docker while it is actually filling this queue.
    // Heartbeats alone must never keep a stalled queue waiting indefinitely.
    const advancing = this.lastProgress > 0 && now - this.lastProgress < 45_000;
    return now - since < 45_000 || (advancing && now - since < 180_000) ? 'wait' : 'backup';
  }

  private schedule(delay: number) {
    if (!this.unsubscribe || this.pending || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.offer(Date.now());
    }, delay);
  }

  update(library: string, plan: QueueAudioPlan | undefined, rows: () => readonly Track[], now = Date.now()) {
    if (!library || !activeSources(library) || plan?.enabled !== true ||
        !Number.isSafeInteger(plan.songs) || plan.songs < 1) { this.reset(); return; }
    if (library !== this.library || now < this.checkedAt || now-this.checkedAt >= LEASE_MS) this.reset();
    this.library = library;
    this.localFirst = plan.localFirst===true;
    this.checkedAt = now;
    // Freeze only the authorized identities. A later cache event must never
    // offer an unsynced edit or a different library through a live callback.
    const current = new Map<string, number>();
    const previousMissing = this.rows;
    this.rows = [];
    const urls: string[] = [];
    const links = readySources.snapshot();
    for (const t of rows()) {
      if (!t?.key || t.key.length > 512 || current.has(t.key) || String(t.provider) === 'imported') continue;
      if (current.size >= Math.min(10_000, plan.songs)) break;
      current.set(t.key, this.firstSeen.get(t.key) ?? now);
      if (hubSource(t.key)) continue;
      const direct = t.provider === 'ytmusic' ? sourceUrlFor(t.platform_id) : t.url;
      this.rows.push([t.key,shareable(direct) ? direct : '']);
      if (shareable(direct)) urls.push(direct);
      const resolved = readySources.get(t.key,links);
      if (shareable(resolved)) urls.push(resolved);
    }
    if (!this.rows.some(([key]) => this.firstSeen.has(key))) this.lastProgress = 0;
    else if (previousMissing.some(([key]) => current.has(key) && hubSource(key))) this.lastProgress = now;
    this.firstSeen = current;
    if (!this.rows.length || plan.desktop) {
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      this.cursor = '';
      clearTimeout(this.timer);
      this.timer = undefined;
      return;
    }
    if (typeof window !== 'undefined' && window.AirwaveNative?.hubAvailable?.()) {
      clearTimeout(this.expiry);
      this.expiry = setTimeout(() => this.reset(),LEASE_MS);
      this.unsubscribe ??= localLibrary.subscribe(() => this.schedule(300));
      localLibrary.observe(urls);
    }
    this.offer(now);
  }

  private offer(now:number) {
    if (!this.active(now)) { this.reset(); return; }
    try {
      if (localStorage.getItem('jplay.auto-sync.'+this.library)==='off') { this.reset(); return; }
    } catch { /* Native still checks the pinned link and both opt-ins. */ }
    if (this.pending) return;
    if (this.nextAt > now) { this.schedule(this.nextAt-now); return; }
    const choices: Pair[] = [];
    const links = readySources.snapshot();
    for (const [key,direct] of this.rows) {
      if (hubSource(key)) continue;
      const url = [readySources.get(key,links), direct].find(u => shareable(u) && localLibrary.status(u) === 'ready');
      if (url) choices.push([key,url]);
    }
    if (!choices.length) { this.cursor=''; return; }
    // Rotate past kept-only or unsupported files. After progress, ask for
    // the next missing rows from the front again, in playback order.
    const offset = Math.max(0,choices.findIndex(([key])=>key===this.cursor));
    const pairs = choices.slice(offset,offset+100);
    const next = choices[offset+pairs.length]?.[0] ?? '';
    const generation = this.generation;
    this.pending = true;
    const finish = (result?:Result) => {
      if (generation !== this.generation) return;
      this.pending = false;
      const progress = result?.queued && (result.copied ?? 0) > 0;
      if (!result?.busy) this.cursor = progress ? '' : next;
      const delay = progress || result?.busy || (next && result?.queued) ? NEXT_BATCH_MS : BACKOFF_MS;
      this.nextAt = (this.unsubscribe ? Date.now() : now) + delay;
      this.schedule(delay);
    };
    void hubRequest<Result>('queue-audio',{library:this.library,pairs}).then(finish,()=>finish());
  }
}

export const phoneQueueAudio = new PhoneQueueAudio();
