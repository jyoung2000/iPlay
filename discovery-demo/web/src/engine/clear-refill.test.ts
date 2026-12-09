// QUEUE-CLEAR-REFILL-001 (owner, 2026-12-08): "when the user presses the clear queue button it should automatically
// find and load 100 more songs for the user based on their current 3 slider settings, listening algorithm, and
// listening mood".
import { describe, expect, it } from 'vitest';
import { RESERVE_KEY } from './budget';
import { LocalApi, START_QUEUE_TARGET } from './local-api';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';

const port = { request: async () => { throw new Error('no network in this test'); } } as unknown as HttpPort;
const song = (n: number) => ({ key: `dz:${n}`, title: `Song ${n}`, artists: [`Artist ${n % 7}`], genres: ['Pop'], provider: 'deezer', platform_id: String(n), url: `https://www.deezer.com/track/${n}` });
const item = (n: number) => ({ track: song(n), playback: { open: [{ provider: 'deezer', url: song(n).url }], preview: `https://cdn.example/${n}.mp3`, embed: null } });
type Dict = Record<string, unknown>;
type RunArgs = { seeds: Dict[]; settings: Dict; trigger: string; lane: string; mood: boolean; finish: boolean };

/** A listener with a starting song, a queue, a recent play and their own slider positions. */
const listener = async (settings: Dict = {}) => {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { queue_size: 5, adventurous: 0.2, newness: 0.9, popularity: 0.1, ...settings });
  await store.setSeeds([song(1000)]);
  await store.put('last_result', { items: Array.from({ length: 30 }, (_, i) => item(i)) });
  await store.addFeedback('p1', 'dz:77', 'complete', 'Artist 0', song(77), null);
  const api = new LocalApi({ store, port, encoder: null });
  return { store, api };
};

/** Replace the search itself: each batch appends five new playable songs and records what it was asked with. */
const recordBatches = (api: LocalApi, store: Store) => {
  const runs: RunArgs[] = [];
  Object.assign(api, { runJob: async (job: { result: unknown }, seeds: Dict[], settings: Dict, trigger: string, lane: string, mood: boolean, finish: boolean) => {
    runs.push({ seeds, settings, trigger, lane, mood, finish });
    const before = ((store.get('last_result') as { items?: ReturnType<typeof item>[] } | null)?.items ?? []);
    const items = [...before, ...Array.from({ length: 5 }, (_, i) => item(5000 + before.length + i))];
    await store.put('last_result', { items });
    job.result = { phase: 'final', items };
  } });
  return runs;
};
const done = async (api: LocalApi, id: string) => {
  for (let i = 0; i < 400; i++) {
    const st = (await api.handle('GET', `/api/jobs/${id}`)).body as { done: boolean; error?: string | null };
    if (st.done) return st;
    await new Promise((r) => setTimeout(r, 1));
  }
  throw new Error('The refill did not finish');
};
const queueLength = (store: Store) => ((store.get('last_result') as { items?: unknown[] } | null)?.items ?? []).length;

describe('clearing the queue fills it again with 100 songs (QUEUE-CLEAR-REFILL-001)', () => {
  it('finds 100 new songs after a clear, in chained batches, as the listener\u2019s own act', async () => {
    const { api, store } = await listener();
    const runs = recordBatches(api, store);
    await api.handle('POST', '/api/queue/clear', {});
    expect(queueLength(store)).toBe(0);
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string | null };
    expect(r.job).toBeTruthy();
    const st = await done(api, r.job!);
    expect(st.error).toBeFalsy();
    expect(queueLength(store)).toBeGreaterThanOrEqual(START_QUEUE_TARGET);
    expect(START_QUEUE_TARGET).toBe(100);
    // The listener pressed the button, so it is interactive work, chained on one job the page follows.
    expect(runs.length).toBeGreaterThan(4);
    for (const run of runs) {
      expect(run.lane).toBe('interactive');
      expect(run.finish).toBe(false);
    }
  });

  it('every batch is searched with the three sliders exactly as the listener left them', async () => {
    const { api, store } = await listener();
    const runs = recordBatches(api, store);
    await api.handle('PUT', '/api/settings', { adventurous: 0.3, newness: 0.8, popularity: 0.15 });
    await api.handle('POST', '/api/queue/clear', {});
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string };
    await done(api, r.job);
    for (const run of runs) {
      expect(run.settings['adventurous']).toBe(0.3);
      expect(run.settings['newness']).toBe(0.8);
      expect(run.settings['popularity']).toBe(0.15);
    }
  });

  it('the listening mood leads, then the listener\u2019s own recent plays (the listening algorithm)', async () => {
    const { api, store } = await listener();
    const runs = recordBatches(api, store);
    Object.assign(api, { moodStartSeeds: () => ({ seeds: [song(500)], leading: ['chill'] }) });
    await api.handle('POST', '/api/queue/clear', {});
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string; mood?: string[] };
    expect(r.mood).toEqual(['chill']);
    await done(api, r.job);
    const keys = runs[0]!.seeds.map((s) => s['key']);
    expect(keys[0]).toBe('dz:500');
    expect(keys).toContain('dz:77');
    expect(runs[0]!.mood).toBe(true);
    // The cleared starting song is gone: a clear means a fresh queue, not the old one again.
    expect(keys).not.toContain('dz:1000');
  });

  it('with "Follow my listening mood" off, no mood leads and the plays start the queue', async () => {
    const { api, store } = await listener({ mood_queue: false });
    const runs = recordBatches(api, store);
    await api.handle('POST', '/api/queue/clear', {});
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string; mood?: string[] };
    expect(r.mood).toBeUndefined();
    await done(api, r.job);
    expect(runs[0]!.seeds[0]!['key']).toBe('dz:77');
    expect(runs[0]!.mood).toBe(false);
  });

  it('is never refused because an earlier fill was still running when the queue was cleared', async () => {
    const { api, store } = await listener();
    await store.put('last_result', { items: [item(0)] });
    // An opening fill that never finishes on its own.
    Object.assign(api, { runJob: () => new Promise(() => {}) });
    const open = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string | null };
    expect(open.job).toBeTruthy();
    await api.handle('POST', '/api/queue/clear', {});
    const runs = recordBatches(api, store);
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string | null; reason?: string };
    expect(r.reason).toBeUndefined();
    expect(r.job).toBeTruthy();
    expect(r.job).not.toBe(open.job);
    await done(api, r.job!);
    expect(runs.length).toBeGreaterThan(0);
    expect(queueLength(store)).toBeGreaterThanOrEqual(START_QUEUE_TARGET);
  });

  it('a listener with nothing at all yet still gets a queue, from the public catalog', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({ store, port, encoder: null });
    let bootstrapped = 0;
    Object.assign(api, { runBootstrapOpen: async (job: { done: boolean }) => { bootstrapped++; job.done = true; } });
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string | null };
    expect(r.job).toBeTruthy();
    expect(bootstrapped).toBe(1);
  });

  it('waits instead of spending data when the mobile allowance is paused', async () => {
    const store = await Store.open(new MemoryBackend());
    await store.setSeeds([song(1000)]);
    await store.put(RESERVE_KEY, { level: 0, at: Date.now() / 1000, capacity: 100_000_000, metered: true });
    let requests = 0;
    const api = new LocalApi({ store, port: { request: async () => { requests++; throw Error('unexpected'); }, metered: async () => true } as unknown as HttpPort, encoder: null });
    await api.handle('POST', '/api/queue/clear', {});
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string | null; reason?: string };
    expect(r.job).toBeNull();
    expect(r.reason).toMatch(/paused|data/i);
    expect(requests).toBe(0);
  });

  // Found on the rendered app: a refill from the same sliders and the same history asks the same sources and ranks
  // the same way, so without this it hands back the very songs that were just cleared. The owner asked for "100
  // more songs".
  it('the refill never offers back a song that was just cleared', async () => {
    const { api, store } = await listener();
    const cleared = [...((store.get('last_result') as { items: { track: { key: string } }[] }).items).map((x) => x.track.key), 'dz:1000'];
    recordBatches(api, store);
    await api.handle('POST', '/api/queue/clear', {});
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string };
    const avoid = (api as unknown as { refillAvoid: Map<string, Set<string>> }).refillAvoid.get(r.job);
    expect(avoid && [...avoid].sort()).toEqual([...cleared].sort());
    await done(api, r.job);
    // Only for that refill: it is not remembered for good.
    expect((api as unknown as { refillAvoid: Map<string, Set<string>> }).refillAvoid.has(r.job)).toBe(false);
  });

  it('the search’s own filter leaves the cleared songs out', async () => {
    const { api } = await listener();
    const keep = (api as unknown as { notCleared(job: string): (t: Record<string, unknown>) => boolean });
    (api as unknown as { refillAvoid: Map<string, Set<string>> }).refillAvoid.set('j1', new Set(['dz:3']));
    expect(keep.notCleared('j1')({ key: 'dz:3' })).toBe(false);
    expect(keep.notCleared('j1')({ key: 'dz:4' })).toBe(true);
    expect(keep.notCleared('other')({ key: 'dz:3' })).toBe(true);
  });

  it('a listener with no history gets other public charts instead of the chart they just cleared', async () => {
    const store = await Store.open(new MemoryBackend());
    const chart = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ ...song(from + i), preview: `https://cdn.example/${from + i}.mp3` }));
    await store.put('last_result', { items: chart(1, 100).map((t) => ({ track: t })) });
    const api = new LocalApi({ store, port, encoder: null });
    const dz = (api as unknown as { dz: Record<string, unknown> }).dz;
    dz['genreChart'] = async (genre: number) => (genre === 0 ? chart(1, 100) : chart(genre * 1000, 60));
    dz['genreIds'] = async () => ({ Pop: 132, Rock: 152 });
    await api.handle('POST', '/api/queue/clear', {});
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string };
    await done(api, r.job);
    const keys = ((store.get('last_result') as { items: { track: { key: string } }[] }).items).map((x) => x.track.key);
    expect(keys.length).toBeGreaterThanOrEqual(START_QUEUE_TARGET);
    expect(keys.filter((k) => Number(k.slice(3)) <= 100)).toEqual([]);
  });
});
