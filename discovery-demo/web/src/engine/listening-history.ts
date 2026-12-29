import { dl } from './downloads';
import { engineAvailable } from './native-engine';

export type HistoryRow = { title: string; artist: string; at: number; id?: string; artwork?: string; imported?: boolean };
const week = 7 * 86400000;
export function recentPlays(rows: HistoryRow[], now = Date.now()): HistoryRow[] {
  return rows.filter(r => r.at >= now - week && r.at <= now).sort((a, b) => b.at - a.at);
}
const storageKey = 'jplay.play-log.v1';
export const historyChanged = 'jplay-history-changed';

function localHistory(): HistoryRow[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(rows) ? rows.filter(r => typeof r?.title === 'string' && typeof r.artist === 'string' && Number.isFinite(r.at) && Math.abs(r.at) <= 8.64e15) : [];
  } catch { return []; }
}

// Called by a sounding deck. No media links, cookies, file paths or search terms.
export function recordPlayback(title: string, artist: string, id?: string): void {
  try {
    const row = { title: title.slice(0, 240), artist: artist.slice(0, 240), at: Date.now(), id: id?.slice(0, 256) };
    // Keep the existing Settings log even for occasional listeners. Bound rapid skips.
    const rows = [row, ...localHistory().filter((r, i) => i < 499 || r.at >= row.at - week).slice(0, 4999)];
    try { localStorage.setItem(storageKey, JSON.stringify(rows)); }
    catch { localStorage.setItem(storageKey, JSON.stringify(rows.slice(0, 500))); }
    window.dispatchEvent(new Event(historyChanged));
  } catch { /* storage pressure must never interrupt playback */ }
}

export async function listeningHistory(clear = false): Promise<HistoryRow[]> {
  if (engineAvailable()) return (await dl.listeningHistory(clear)).plays;
  if (clear) localStorage.removeItem(storageKey);
  return localHistory();
}
