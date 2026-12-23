import type { Track } from '../api';
import type { CarContext } from './service-actor';

// A virtual playlist keeps Android Auto's Next and Previous scoped to History.
export const HISTORY_LIST = 'jplay-history-7d';
export class CarHistory {
  private tracks: Track[] = [];
  private ids: string[] = [];

  replace(keys: unknown[], lookup: (key: string) => Track | undefined) {
    const tracks: Track[] = [];
    const seen = new Set<string>();
    for (const key of keys.slice(0, 5000)) {
      if (typeof key !== 'string' || !key || seen.has(key)) continue;
      seen.add(key);
      const t = lookup(key);
      if (t?.key === key && t.title) tracks.push(t);
      if (tracks.length === 500) break;
    }
    this.tracks = tracks;
    this.ids = tracks.map(t => `playlist/${HISTORY_LIST}/track/${encodeURIComponent(t.key)}`);
    return tracks;
  }

  contextOf(id: string): CarContext | null {
    if (!id.startsWith('playlist/' + HISTORY_LIST + '/track/')) return null;
    const index = this.ids.indexOf(id);
    return index < 0 ? null : { tracks: this.tracks, ids: this.ids, index };
  }
}
