import { dl } from './downloads';
import { engineAvailable } from './native-engine';

export type HistoryRow = { title: string; artist: string; at: number };
const storageKey = 'jplay.play-log.v1';
export const historyChanged = 'jplay-history-changed';

function localHistory(): HistoryRow[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(rows) ? rows.filter(r => typeof r?.title === 'string' && typeof r.artist === 'string' && Number.isFinite(r.at)).slice(0, 500) : [];
  } catch { return []; }
}

// Called by a sounding deck. No media links, cookies, file paths or search terms.
export function recordPlayback(title: string, artist: string): void {
  try {
    const row = { title: title.slice(0, 240), artist: artist.slice(0, 240), at: Date.now() };
    localStorage.setItem(storageKey, JSON.stringify([row, ...localHistory().slice(0, 499)]));
    window.dispatchEvent(new Event(historyChanged));
  } catch { /* storage pressure must never interrupt playback */ }
}

export async function listeningHistory(clear = false): Promise<HistoryRow[]> {
  if (engineAvailable()) return (await dl.listeningHistory(clear)).plays;
  if (clear) localStorage.removeItem(storageKey);
  return localHistory();
}
