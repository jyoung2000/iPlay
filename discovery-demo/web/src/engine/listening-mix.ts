import { classify } from './classify';
import type { Tag } from './genres';
import type { TasteRow } from './taste';

export interface ListeningMix {
  count: number;
  genres: { name: string; label: string; plays: number }[];
  recent: { ts: number; genres: number[] }[];
}

/** One classified listen has one vote, even with aliases or multiple tags.
 * Use the synced event time, never the time this screen was opened. */
export function listeningMix(rows: TasteRow[]): ListeningMix {
  const genres: ListeningMix['genres'] = [];
  const recent: ListeningMix['recent'] = [];
  const tags = new Map<string, number>();
  const ids = new Map<string, number>();
  let count = 0;
  for (const row of rows) {
    if (!['complete', 'qualified', 'partial', 'replay'].includes(row.kind)) continue;
    const raw = row.track?.['tags'];
    if (!Array.isArray(raw)) continue;
    const found = new Set<number>();
    for (const g of raw as Tag[]) {
      if (!g || typeof g.name !== 'string') continue;
      let id = tags.get(g.name);
      if (id == null) {
        const c = classify([{ ...g, confidence: 1 }], null);
        const key = c && (c.key || c.familySlug);
        id = key ? (ids.get(key) ?? genres.length) : -1;
        if (key && !ids.has(key)) {
          ids.set(key, id);
          genres.push({ name: g.name, label: g.label || g.name, plays: 0 });
        }
        tags.set(g.name, id);
      }
      if (id >= 0) found.add(id);
    }
    if (!found.size) continue;
    count++;
    for (const id of found) genres[id]!.plays += 1 / found.size;
    if (Number.isFinite(row.ts) && row.ts > 0 && (recent.length < 16 || row.ts >= recent[0]!.ts)) {
      recent.push({ ts: row.ts, genres: [...found] });
      recent.sort((a, b) => a.ts - b.ts);
      if (recent.length > 16) recent.shift();
    }
  }
  return { count, genres, recent };
}
