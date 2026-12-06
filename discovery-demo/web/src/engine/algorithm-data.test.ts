/**
 * PROFILE-DATA-001 (owner, 2026-12-06): "Ensure importing and exporting data exports and imports all music data in the
 * profile tab for that algorithm profile". The algorithm file carries the listener's data; importing it on another
 * device gives that device the same Profile.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';
import { BUILT_IN_ALGORITHM, EXPORT_VERSION, MAX_IMPORT_CHARS, createFrom, parseAlgorithmFile, serializeAlgorithm } from './algorithms';
import { collectAlgorithmData, describeCounts, mergeAlgorithmData, validateAlgorithmData } from './algorithm-data';

const port = { request: async () => { throw new Error('no network in this test'); } } as HttpPort;
const call = (api: LocalApi) => async (m: string, p: string, b?: unknown) => {
  const r = await api.handle(m, p, b as Record<string, unknown> | undefined);
  if (r.status >= 400) throw new Error(String((r.body as { detail?: string }).detail ?? r.status));
  return r.body as Record<string, unknown>;
};

async function device() {
  const store = await Store.open(new MemoryBackend());
  const api = new LocalApi({ store, port, encoder: null });
  return { store, api, call: call(api) };
}

const NOW = Math.floor(Date.now() / 1000) - 3600;
const song = (n: number) => ({ key: `dz:${n}`, title: `Song ${n}`, artists: [`Artist ${n % 3}`], genres: ['Rap/Hip Hop'] });

async function listenedDevice() {
  const d = await device();
  await d.store.setSeeds([song(1), song(2)]);
  for (let i = 0; i < 5; i++) await d.store.addFeedback(`ev-${i}`, `dz:${10 + i}`, i % 2 ? 'skip' : 'complete', `artist ${i % 3}`, song(10 + i), 120 + i, NOW + i * 60, { duration: 200, coverage: 0.9, medium: 'stream', session: 's1', origin: 'queue', confidence: 1 });
  await d.store.addFeedback('ev-like', 'dz:10', 'like', 'artist 1', song(10), null, NOW + 900);
  await d.store.addImpressions(['dz:10', 'dz:11', 'dz:12'], NOW);
  await d.store.put('artist_subs', { 'artist 1': { subs: ['Trap'], at: 1 } });
  await d.store.put('import_meta', { 'dz:99': { title: 'Found', genres: ['Pop'] } });
  return d;
}

describe('the algorithm file carries the listener’s data (PROFILE-DATA-001)', () => {
  it('collects starting songs, every event, impressions and remembered artist facts', async () => {
    const d = await listenedDevice();
    const data = collectAlgorithmData(d.store);
    expect(data.seeds.map((s) => s['key'])).toEqual(['dz:1', 'dz:2']);
    expect(data.feedback).toHaveLength(6);
    expect(data.feedback.map((r) => r.kind).sort()).toEqual(['complete', 'complete', 'complete', 'like', 'skip', 'skip']);
    expect(data.feedback.find((r) => r.event_id === 'ev-0')).toMatchObject({ schema: 2, duration: 200, coverage: 0.9, origin: 'queue' });
    expect(data.impressions).toHaveLength(3);
    expect(Object.keys(data.kv).sort()).toEqual(['artist_subs', 'import_meta']);
  });

  it('GET /api/algorithm-data answers the same, and the file is version 2 with a data block', async () => {
    const d = await listenedDevice();
    const data = await d.call('GET', '/api/algorithm-data');
    expect((data['feedback'] as unknown[]).length).toBe(6);
    const text = serializeAlgorithm(createFrom(BUILT_IN_ALGORITHM, 'Mine', 'user-mine'), [], data);
    const file = JSON.parse(text);
    expect(file.version).toBe(EXPORT_VERSION);
    expect(EXPORT_VERSION).toBe(2);
    expect(file.data.feedback).toHaveLength(6);
    const parsed = parseAlgorithmFile(text, 'new-id');
    expect(parsed.algorithm.name).toBe('Mine');
    expect((parsed.data as { seeds: unknown[] }).seeds).toHaveLength(2);
  });

  it('a second device that imports the file has the same Profile: counts, taste, seeds', async () => {
    const a = await listenedDevice();
    const text = serializeAlgorithm(createFrom(BUILT_IN_ALGORITHM, 'Mine', 'user-mine'), [], await a.call('GET', '/api/algorithm-data'));
    const b = await device();
    const { data } = parseAlgorithmFile(text);
    const counts = await b.call('POST', '/api/import/algorithm-data', data);
    expect(counts).toEqual({ events: 6, duplicates: 0, seeds: 2, impressions: 3, skipped: 0 });
    const pa = await a.call('GET', '/api/profile');
    const pb = await b.call('GET', '/api/profile');
    expect(pb['tracked']).toEqual(pa['tracked']);
    expect(pb['taste']).toEqual(pa['taste']);
    expect(pb['seeds']).toEqual(pa['seeds']);
    expect(b.store.get('artist_subs')).toEqual({ 'artist 1': { subs: ['Trap'], at: 1 } });
    // Importing the same file again adds nothing and removes nothing.
    const again = await b.call('POST', '/api/import/algorithm-data', data);
    expect(again).toMatchObject({ events: 0, duplicates: 6, seeds: 0, impressions: 0 });
    expect(b.store.feedback()).toHaveLength(6);
    expect(b.store.seeds()).toHaveLength(2);
  });

  it('merging keeps what the device already has: its own events, seeds and artist facts stay', async () => {
    const a = await listenedDevice();
    const b = await device();
    await b.store.setSeeds([song(2), song(3)]);
    await b.store.addFeedback('mine-1', 'dz:50', 'complete', 'artist 0', song(50), 200, NOW + 5000);
    await b.store.put('artist_subs', { 'artist 1': { subs: ['Drill'], at: 2 }, 'artist 2': { subs: ['Plugg'], at: 3 } });
    const counts = await mergeAlgorithmData(b.store, collectAlgorithmData(a.store));
    expect(counts).toMatchObject({ events: 6, seeds: 1 });
    expect(b.store.seeds().map((s) => s['key'])).toEqual(['dz:2', 'dz:3', 'dz:1']);
    expect(b.store.feedback()).toHaveLength(7);
    expect(b.store.get('artist_subs')).toEqual({ 'artist 1': { subs: ['Drill'], at: 2 }, 'artist 2': { subs: ['Plugg'], at: 3 } });
  });

  it('a version 1 file (algorithm and artists only) still reads, with no data', () => {
    const v1 = JSON.stringify({ format: 'airwave-algorithm', version: 1, algorithm: { name: 'Old', params: BUILT_IN_ALGORITHM.params, finalFormula: BUILT_IN_ALGORITHM.finalFormula } });
    const parsed = parseAlgorithmFile(v1);
    expect(parsed.algorithm.name).toBe('Old');
    expect(parsed.data).toBeUndefined();
    expect(() => parseAlgorithmFile(JSON.stringify({ format: 'airwave-algorithm', version: 3, algorithm: {} }))).toThrow(/version 3/);
  });

  it('refuses data that is not jPlay’s, drops malformed rows and bounds the size', async () => {
    expect(() => validateAlgorithmData([])).toThrow(/not an object/);
    expect(() => validateAlgorithmData({ feedback: [], extra: 1 })).toThrow(/does not know: extra/);
    const ok = validateAlgorithmData({ feedback: [{ event_id: 'x', key: 'k', kind: 'like', ts: 5 }, { event_id: '', key: 'k', kind: 'like', ts: 5 }, 'junk', { event_id: 'y', key: 'k', kind: 'Like!', ts: 5 }], seeds: [{ key: 'a' }, { nokey: 1 }], impressions: [{ key: 'k', ts: 1 }, { key: 'k' }] });
    expect(ok.feedback).toHaveLength(1);
    expect(ok.seeds).toHaveLength(1);
    expect(ok.impressions).toHaveLength(1);
    // An impression older than the 28-day keep window is not brought in (it would only be expired again).
    const d0 = await device();
    expect(await d0.store.addImpressionRows([{ key: 'k', ts: 1_700_000_000 }, { key: 'k', ts: NOW }])).toBe(1);
    const d = await device();
    const r = await d.api.handle('POST', '/api/import/algorithm-data', { feedback: 'no' } as never);
    expect(r.status).toBe(400);
    expect(MAX_IMPORT_CHARS).toBeGreaterThanOrEqual(64 * 1024 * 1024);
  });

  it('describes what an import brought in', () => {
    expect(describeCounts({ events: 1041, duplicates: 0, seeds: 12, impressions: 0, skipped: 0 })).toBe('1,041 events, 12 starting songs');
    expect(describeCounts({ events: 0, duplicates: 6, seeds: 0, impressions: 0, skipped: 0 })).toBe('no new data (everything in the file was already here)');
    expect(describeCounts({ events: 1, duplicates: 2, seeds: 1, impressions: 3, skipped: 0 })).toBe('1 event, 1 starting song, 3 list impressions (2 already here)');
  });
});
