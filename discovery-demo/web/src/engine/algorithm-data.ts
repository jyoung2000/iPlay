/**
 * PROFILE-DATA-001 (owner, 2026-12-06): "Ensure importing and exporting data exports and imports all music data in the
 * profile tab for that algorithm profile". An algorithm file (v2) carries, beside the algorithm and its starred
 * artists, everything the Profile tab is built from: the starting songs, every recorded event (plays, part listens,
 * replays, skips, likes, saves, dislikes, hidden), the songs shown in lists, and what the app learned about artists
 * (subgenres, inferred genres, the background import look-ups). Importing merges: nothing on the device is removed,
 * an event already recorded (same event id) is skipped, a starting song already present is kept once.
 */
import type { FeedbackRow, Store } from './store';

type Dict = Record<string, unknown>;

/** The remembered-knowledge keys that travel with the data (not settings, not caches, not session state). */
export const ALGORITHM_DATA_KV = ['import_meta', 'artist_subs', 'artist_genres'] as const;

export interface AlgorithmData {
  seeds: Dict[];
  feedback: FeedbackRow[];
  impressions: { key: string; ts: number }[];
  kv: Partial<Record<(typeof ALGORITHM_DATA_KV)[number], unknown>>;
}

export interface ImportCounts {
  events: number;
  duplicates: number;
  seeds: number;
  impressions: number;
  skipped: number;
}

export const MAX_DATA_EVENTS = 200_000;
export const MAX_DATA_SEEDS = 500;
export const MAX_DATA_IMPRESSIONS = 200_000;

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** What the device holds, as the file carries it. */
export function collectAlgorithmData(store: Store): AlgorithmData {
  const kv: AlgorithmData['kv'] = {};
  for (const k of ALGORITHM_DATA_KV) {
    const v = store.get(k);
    if (v !== undefined && v !== null) kv[k] = v;
  }
  return { seeds: store.seeds(), feedback: store.feedback(), impressions: store.impressionRows(), kv };
}

/** Strict shape check of a file's `data`; bounded, with a plain message when it is not ours. */
export function validateAlgorithmData(raw: unknown): AlgorithmData {
  if (!isObj(raw)) throw new Error('The file’s data is not an object.');
  const unknown = Object.keys(raw).filter((k) => !['seeds', 'feedback', 'impressions', 'kv'].includes(k));
  if (unknown.length) throw new Error(`The file’s data has fields this app does not know: ${unknown.join(', ')}.`);
  const seedsRaw = raw['seeds'] ?? [];
  const fbRaw = raw['feedback'] ?? [];
  const impRaw = raw['impressions'] ?? [];
  const kvRaw = raw['kv'] ?? {};
  if (!Array.isArray(seedsRaw) || !Array.isArray(fbRaw) || !Array.isArray(impRaw) || !isObj(kvRaw)) throw new Error('The file’s data is not in jPlay’s shape.');
  if (seedsRaw.length > MAX_DATA_SEEDS) throw new Error(`Too many starting songs in the file (${MAX_DATA_SEEDS} at most).`);
  if (fbRaw.length > MAX_DATA_EVENTS) throw new Error(`Too many events in the file (${MAX_DATA_EVENTS.toLocaleString()} at most).`);
  if (impRaw.length > MAX_DATA_IMPRESSIONS) throw new Error(`Too many list impressions in the file (${MAX_DATA_IMPRESSIONS.toLocaleString()} at most).`);
  const seeds = seedsRaw.filter((s): s is Dict => isObj(s) && typeof s['key'] === 'string' && s['key'].length > 0 && s['key'].length <= 512);
  const feedback: FeedbackRow[] = [];
  for (const r of fbRaw) {
    if (!isObj(r)) continue;
    const event_id = str(r['event_id'], 120);
    const key = str(r['key'], 512);
    const kind = str(r['kind'], 24);
    const ts = num(r['ts']);
    if (!event_id || !key || !/^[a-z_]+$/.test(kind) || ts === null || ts <= 0) continue;
    const row: FeedbackRow = {
      event_id, key, kind, ts,
      artist: str(r['artist'], 300),
      track: isObj(r['track']) ? r['track'] : null,
      listened: num(r['listened']),
    };
    if (r['schema'] !== undefined) {
      row.schema = num(r['schema']) ?? undefined;
      row.duration = num(r['duration']);
      row.coverage = num(r['coverage']);
      row.medium = r['medium'] == null ? null : str(r['medium'], 40);
      row.session = r['session'] == null ? null : str(r['session'], 80);
      row.origin = r['origin'] == null ? null : str(r['origin'], 80);
      row.confidence = num(r['confidence']);
    }
    feedback.push(row);
  }
  const impressions: AlgorithmData['impressions'] = [];
  for (const r of impRaw) {
    if (!isObj(r)) continue;
    const key = str(r['key'], 512);
    const ts = num(r['ts']);
    if (key && ts !== null && ts > 0) impressions.push({ key, ts });
  }
  const kv: AlgorithmData['kv'] = {};
  for (const k of ALGORITHM_DATA_KV) if (kvRaw[k] !== undefined && kvRaw[k] !== null) kv[k] = kvRaw[k];
  return { seeds, feedback, impressions, kv };
}

/** Merge a file's data into the device: add what is missing, never remove or overwrite what is already here. */
export async function mergeAlgorithmData(store: Store, data: AlgorithmData): Promise<ImportCounts> {
  const counts: ImportCounts = { events: 0, duplicates: 0, seeds: 0, impressions: 0, skipped: 0 };
  for (const r of data.feedback) {
    const { event_id, key, kind, artist, track, listened, ts, schema: _s, ...meta } = r;
    const added = await store.addFeedback(event_id, key, kind, artist, track, listened, ts, r.schema ? { duration: meta.duration ?? null, coverage: meta.coverage ?? null, medium: meta.medium ?? null, session: meta.session ?? null, origin: meta.origin ?? null, confidence: meta.confidence ?? null } : undefined);
    if (added) counts.events += 1; else counts.duplicates += 1;
  }
  if (data.seeds.length) {
    const have = store.seeds();
    const keys = new Set(have.map((s) => String(s['key'])));
    const fresh = data.seeds.filter((s) => !keys.has(String(s['key'])));
    const room = Math.max(0, MAX_DATA_SEEDS - have.length);
    const take = fresh.slice(0, room);
    counts.skipped += fresh.length - take.length;
    if (take.length) await store.setSeeds([...have, ...take]);
    counts.seeds = take.length;
  }
  counts.impressions = await store.addImpressionRows(data.impressions);
  for (const k of ALGORITHM_DATA_KV) {
    const v = data.kv[k];
    if (v === undefined) continue;
    const cur = store.get<unknown>(k);
    // Maps of artist -> remembered facts merge key by key, the device's own entry winning; anything else fills a gap only.
    if (isObj(v) && (cur === undefined || cur === null)) await store.put(k, v);
    else if (isObj(v) && isObj(cur)) await store.put(k, { ...v, ...cur });
  }
  return counts;
}

/** One sentence for the import message: "1,041 events, 12 starting songs". */
export function describeCounts(c: ImportCounts): string {
  const parts: string[] = [];
  if (c.events) parts.push(`${c.events.toLocaleString()} ${c.events === 1 ? 'event' : 'events'}`);
  if (c.seeds) parts.push(`${c.seeds} starting ${c.seeds === 1 ? 'song' : 'songs'}`);
  if (c.impressions) parts.push(`${c.impressions.toLocaleString()} list ${c.impressions === 1 ? 'impression' : 'impressions'}`);
  if (!parts.length) return c.duplicates ? 'no new data (everything in the file was already here)' : 'no listening data';
  const s = parts.join(', ');
  return c.duplicates ? `${s} (${c.duplicates.toLocaleString()} already here)` : s;
}
