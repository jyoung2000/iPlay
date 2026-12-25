import type { Track } from '../api';
import { hubRequest } from './downloads';
import { activeSources, hubSource, shareable } from './hub-sources';
import { localLibrary, sourceUrlFor } from './local-audio';
import { readySources } from './ready-source';

export type QueueAudioPlan = { enabled: boolean; songs: number };
type Pair = [string, string];
const OFFER_MS = 20_000;
const LEASE_MS = 75_000;

// The service and foreground page share a single LocalApi owner. It offers
// identities, never file paths. Native code rechecks ownership, disk, network
// and opt-in before reading bytes. An offer does not make a row streamable.
export class PhoneQueueAudio {
  private library = '';
  private checkedAt = 0;
  private offeredAt?: number;
  private pending = false;
  private cursor = '';
  private firstSeen = new Map<string,number>();

  reset() {
    this.library = this.cursor = '';
    this.firstSeen.clear();
    this.offeredAt = undefined;
    this.checkedAt = 0;
  }

  priority(key: string, now: number): 'wait' | 'backup' | undefined {
    if (!this.library || !activeSources(this.library) || now < this.checkedAt ||
        now-this.checkedAt >= LEASE_MS || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const since = this.firstSeen.get(key);
    if (since !== undefined) return now-since < 45_000 ? 'wait' : 'backup';
  }

  update(library: string, plan: QueueAudioPlan | undefined, rows: () => readonly Track[], now = Date.now()) {
    if (!library || !activeSources(library) || plan?.enabled !== true ||
        !Number.isSafeInteger(plan.songs) || plan.songs < 1) { this.reset(); return; }
    if (library !== this.library || now < this.checkedAt || now-this.checkedAt >= LEASE_MS) this.reset();
    this.library = library;
    this.checkedAt = now;
    if (this.pending || (this.offeredAt !== undefined && now-this.offeredAt < OFFER_MS)) return;
    this.offeredAt = now;
    const current = new Map<string, number>();
    const choices: Pair[] = [];
    for (const t of rows()) {
      if (!t?.key || t.key.length > 512 || current.has(t.key) || String(t.provider) === 'imported') continue;
      if (current.size >= Math.min(10_000, plan.songs)) break;
      current.set(t.key, this.firstSeen.get(t.key) ?? now);
      if (hubSource(t.key)) continue;
      const direct = t.provider === 'ytmusic' ? sourceUrlFor(t.platform_id) : t.url;
      const url = [readySources.get(t.key), direct].find(u => shareable(u) && localLibrary.status(u) === 'ready');
      if (url) choices.push([t.key,url]);
    }
    this.firstSeen = current;
    if (!choices.length) { this.cursor=''; return; }
    // Skip past a previous batch even if its first files vanished. Unsupported
    // or kept-only files at the front must never starve the rest of the queue.
    const offset = Math.max(0,choices.findIndex(([key])=>key===this.cursor));
    const pairs = choices.slice(offset,offset+100);
    this.cursor = choices[offset+pairs.length]?.[0] ?? '';
    this.pending = true;
    void hubRequest('queue-audio',{library,pairs}).catch(()=>undefined).finally(()=>{this.pending=false;});
  }
}

export const phoneQueueAudio = new PhoneQueueAudio();
