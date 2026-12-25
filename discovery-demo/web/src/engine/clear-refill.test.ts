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

describe('Discover on return', () => {
  it('blocks unattended clear requests when disabled and still accepts a manual clear', async () => {
    const { api, store } = await listener({ queue_auto_clear: false });
    await store.put('last_result', { items: [item(1)] });
    expect((await api.handle('POST', '/api/queue/clear', { idle: true })).status).toBe(409);
    expect(queueLength(store)).toBe(1);
    expect((await api.handle('POST', '/api/queue/clear', {})).status).toBe(200);
    expect(queueLength(store)).toBe(0);
  });

  it('starts one small refresh even with 217 songs and keeps the queue intact on Stop', async () => {
    const { api, store } = await listener({ queue_size: 50 });
    const items = Array.from({ length: 217 }, (_, i) => item(i));
    await store.put('last_result', { items });
    const runs: Dict[] = [];
    Object.assign(api, { runJob: (_: unknown, __: unknown, settings: Dict) => {
      runs.push(settings);
      return new Promise(() => {});
    } });
    const open = () => api.handle('POST', '/api/recommend', { trigger: 'open', refresh: true });
    const { job } = (await open()).body as { job: string };
    expect(job).toBeTruthy();
    expect((await open()).body).toMatchObject({ job: null, active_job: job });
    await api.handle('DELETE', '/api/jobs/' + job);
    expect((await open()).body).toMatchObject({ job: null, skip: 'stopped' });
    expect(runs.map(s => s.queue_size)).toEqual([10]);
    expect(store.get('last_result')).toEqual({ items });
  });

  it('refreshes again after the interval and recovers from a device clock correction', async () => {
    for (const age of [301, -3600]) {
      const { api, store } = await listener();
      await store.put('last_result', { items: Array.from({ length: 217 }, (_, i) => item(i)) });
      await store.put('active_discovery_at', Math.floor(Date.now() / 1000) - age);
      Object.assign(api, { runJob: () => new Promise(() => {}) });
      const { job } = (await api.handle('POST', '/api/recommend', { trigger: 'open', refresh: true })).body as { job: string };
      expect(job).toBeTruthy();
      await api.handle('DELETE', '/api/jobs/' + job);
    }
  });

  it('respects the disabled automatic discovery setting with a full queue', async () => {
    const { api, store } = await listener({ discover_while_listening: false });
    await store.put('last_result', { items: Array.from({ length: 217 }, (_, i) => item(i)) });
    expect((await api.handle('POST', '/api/recommend', { trigger: 'open', refresh: true })).body)
      .toMatchObject({ job: null, skip: 'auto-off' });
  });
});

describe('clearing the queue fills it again with 100 songs (QUEUE-CLEAR-REFILL-001)', () => {
  it('skips an opening fill at 217 playable songs but still accepts Find and exposes the active job', async () => {
    const { api, store } = await listener();
    const items = Array.from({ length: 217 }, (_, i) => item(i));
    await store.put('last_result', { items });
    Object.assign(api, { runJob: () => new Promise(() => {}) });
    expect((await api.handle('POST', '/api/recommend', { trigger: 'open' })).body)
      .toMatchObject({ job: null, skip: 'queue-full' });
    const { job } = (await api.handle('POST', '/api/recommend', {})).body as { job: string };
    expect(job).toBeTruthy();
    expect((await api.handle('POST', '/api/recommend', {})).body)
      .toMatchObject({ job: null, active_job: job });
    await api.handle('DELETE', '/api/jobs/' + job);
    expect(store.get('last_result')).toEqual({ items });
  });
  it('can resolve a history key from feedback after a clear without restoring the old queue', async () => {
    const { api, store } = await listener();
    await api.handle('POST', '/api/queue/clear', {});
    expect((await api.handle('POST', '/api/history/track', { key: 'dz:77' })).body).toMatchObject({ track: { key: 'dz:77' } });
    expect((await api.handle('POST', '/api/history/track', { key: 'unknown' })).body).toEqual({ track: null });
    expect(queueLength(store)).toBe(0);
  });
  it('finds 100 new songs after a clear, in chained batches, as the listener\u2019s own act', async () => {
    const { api, store } = await listener();
    const runs = recordBatches(api, store);
    await api.handle('POST', '/api/queue/clear', {});
    expect(queueLength(store)).toBe(0);
    const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string | null };
    expect(r.job).toBeTruthy();
    const st = await done(api, r.job!);
    expect(st.error).toBeFalsy();
    expect(st).toMatchObject({ found: { added: 100, target: 100, pass: 20 } });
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

  it('requires explicit Stop before a clear, replacement or competing search, then accepts a fresh refill', async () => {
    const { api, store } = await listener();
    await store.put('last_result', { items: [item(0)] });
    // An opening fill that never finishes on its own.
    Object.assign(api, { runJob: () => new Promise(() => {}) });
    const open = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string | null };
    expect(open.job).toBeTruthy();
    expect((await api.handle('POST', '/api/queue/clear', { refill: true })).status).toBe(409);
    expect((await api.handle('POST', '/api/reset', {})).status).toBe(409);
    expect((await api.handle('POST', '/api/discover/custom', {})).status).toBe(409);
    for (const trigger of ['refill', 'open', 'listening', 'queue', 'manual']) {
      expect((await api.handle('POST', '/api/recommend', { trigger })).body).toMatchObject({ job: null });
    }
    const path = '/api/jobs/' + open.job;
    expect((await api.handle('GET', path)).body).toMatchObject({ done: false });
    await api.handle('DELETE', path);
    expect((await api.handle('GET', path)).body).toMatchObject({ done: true, error: 'cancelled', result: null });
    expect((await api.handle('POST', '/api/recommend', { trigger: 'open' })).body).toMatchObject({ job: null });
    expect((await api.handle('POST', '/api/queue/clear', {})).status).toBe(200);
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
    await store.put('last_result', { items: [item(30)] });
    await store.put('settings', {queue_auto_clear: true});
    const idle = await api.handle('POST', '/api/queue/clear', { idle: true, refill: true });
    expect(idle.status).toBe(409);
    expect(queueLength(store)).toBe(1);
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

  // Found on the rendered app (1 in 6 clears, real mouse): "Dracula" -> empty -> "Dracula". Every store write first
  // waits on an async free-disk check (Store.guard), so a fill that passed its cancel check before Clear could land
  // its write AFTER Clear had dropped the queue, putting the cleared songs back for the refill to build on. The
  // memory backend in the tests above has no disk check, which is why they could not see it.
  it('a fill still writing when Clear lands cannot put the cleared songs back (store writes wait on a disk check)', async () => {
    let seed = 7;
    const jitter = () => { seed = (seed * 48271) % 2147483647; return seed % 23; };
    const store = await Store.open(new MemoryBackend(), { freeFloor: 1, freeBytes: () => new Promise((r) => setTimeout(() => r(1e12), jitter())) });
    const api = new LocalApi({ store, port, encoder: null });
    const playable = (n: number) => ({ ...song(n), preview: `https://cdn.example/${n}.mp3` });
    // The public chart repeats one recording, so it gives 99 playable songs and the fill keeps going for the 100th.
    const top = [...Array.from({ length: 99 }, (_, i) => playable(1 + i)), playable(1)];
    const dz = (api as unknown as { dz: Record<string, unknown> }).dz;
    dz['genreChart'] = async (genre: number, limit: number) => {
      await new Promise((r) => setTimeout(r, jitter()));
      return genre === 0 ? top : Array.from({ length: limit }, (_, i) => playable(genre * 1000 + i));
    };
    dz['genreIds'] = async () => ({ Pop: 132, Rock: 152, Jazz: 129, Soul: 169, Rap: 116, Dance: 113 });
    const keys = () => ((store.get('last_result') as { items?: { track: { key: string } }[] } | null)?.items ?? []).map((x) => x.track.key);
    const open = (await api.handle('POST', '/api/recommend', { trigger: 'open' })).body as { job: string };
    for (let i = 0; i < 400 && keys().length < 99; i++) await new Promise((r) => setTimeout(r, 2));
    let previous = open.job;
    const comeBack: number[] = [];
    for (let round = 0; round < 12; round++) {
      // Clear as soon as the list looks full, as a listener would; the fill behind it may still be running.
      const cleared = new Set(keys());
      await api.handle('DELETE', '/api/jobs/' + previous);
      await api.handle('POST', '/api/queue/clear', {});
      const r = (await api.handle('POST', '/api/recommend', { trigger: 'refill' })).body as { job: string | null };
      expect(r.job).toBeTruthy();
      previous = r.job!;
      for (let i = 0; i < 600 && keys().length < 99; i++) await new Promise((res) => setTimeout(res, 2));
      comeBack.push(keys().filter((k) => cleared.has(k)).length);
    }
    expect(comeBack).toEqual(Array(12).fill(0));
  }, 30_000);

  // ROOT CAUSE of the rendered "Dracula -> empty -> Dracula": the genre look-up for the queue's rows read the queue,
  // spent seconds asking services, then wrote its old copy back over whatever the queue had become. The public
  // chart's rows arrive with no genres, so that look-up is nearly always running while they are on screen.
  describe('a genre look-up that finishes after the queue changed (QUEUE-GENRES-STALE-001)', () => {
    const slowGenres = (api: LocalApi) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      Object.assign(api, {
        lookUpGenres: async (track: Record<string, unknown>) => { await gate; return { tags: [{ name: 'Pop', weight: 1 }], track }; },
        askArtist: async () => undefined,
        deezerFacts: async () => ({}),
        wantsArtist: () => false,
        wantsYear: () => false,
      });
      return () => release();
    };
    const untagged = (n: number) => ({ track: { ...song(n), genres: [], tags: [] }, playback: item(n).playback });

    it('does not bring back a queue that was cleared while it was looking', async () => {
      const store = await Store.open(new MemoryBackend());
      await store.put('last_result', { items: Array.from({ length: 8 }, (_, i) => untagged(i)) });
      const api = new LocalApi({ store, port, encoder: null });
      const finish = slowGenres(api);
      const looking = api.handle('POST', '/api/queue/genres', {});
      await new Promise((r) => setTimeout(r, 5));
      await api.handle('POST', '/api/queue/clear', {});
      finish();
      await looking;
      expect(((store.get('last_result') as { items?: unknown[] } | null)?.items ?? []).length).toBe(0);
    });

    it('tags only the rows still in the queue, and keeps the songs that replaced the rest', async () => {
      const store = await Store.open(new MemoryBackend());
      await store.put('last_result', { items: Array.from({ length: 8 }, (_, i) => untagged(i)) });
      const api = new LocalApi({ store, port, encoder: null });
      const finish = slowGenres(api);
      const looking = api.handle('POST', '/api/queue/genres', {});
      await new Promise((r) => setTimeout(r, 5));
      // Meanwhile the queue became row 3 plus three new songs.
      await store.put('last_result', { items: [untagged(3), item(900), item(901), item(902)] });
      finish();
      await looking;
      const now = (store.get('last_result') as { items: { track: { key: string; tags?: { name: string }[] } }[] }).items;
      expect(now.map((x) => x.track.key)).toEqual(['dz:3', 'dz:900', 'dz:901', 'dz:902']);
      expect(now[0]!.track.tags?.map((t) => t.name)).toContain('Pop');
    });
  });

  // The same window in every job: a run that passed its cancel check, then waited on the disk check to write.
  it('a job cancelled while its write waits on the disk check does not write (runs, catalog fills, custom, similar)', async () => {
    let open!: () => void;
    const slow = new Promise<void>((r) => { open = r; });
    const store = await Store.open(new MemoryBackend(), { freeFloor: 1, freeBytes: async () => { await slow; return 1e12; } });
    const api = new LocalApi({ store, port, encoder: null });
    const { Job } = await import('./pipeline');
    const job = new Job('j-late');
    const putFor = (api as unknown as { putFor(j: unknown, k: string, v: unknown): Promise<boolean> }).putFor.bind(api);
    const writing = putFor(job, 'last_result', { items: [item(1)] });
    job.token.cancel('the list was cleared');
    open();
    expect(await writing).toBe(false);
    expect(store.get('last_result')).toBeUndefined();
    const live = new Job('j-live');
    expect(await putFor(live, 'last_result', { items: [item(2)] })).toBe(true);
    expect((store.get('last_result') as { items: unknown[] }).items).toHaveLength(1);
  });
});

it('starts the refill inside the service before the UI can acknowledge a clear', async () => {
  const { api, store } = await listener();
  const runs = recordBatches(api, store);
  const busy: boolean[] = [];
  api.onDiscoveryChange = active => busy.push(active);
  const cleared = await api.handle('POST', '/api/queue/clear', { refill: true });
  const id = (cleared.body as { refill: { job: string } }).refill.job;
  expect(id).toBeTruthy();
  expect(await api.handle('GET', '/api/jobs/pending/current')).toMatchObject({ body: { job: id } });
  await done(api, id);
  expect(queueLength(store)).toBeGreaterThanOrEqual(100);
  expect(runs[0]?.lane).toBe('interactive');
  expect(busy).toEqual([true, false]);
});

it('counts only usable candidates when 64 out of the original 100 have exhausted their sources', async () => {
  const { api, store } = await listener();
  await store.put('last_result', { items: Array.from({ length: 100 }, (_, i) => item(i)) });
  const broken = new Set(Array.from({ length: 64 }, (_, i) => 'dz:' + i));
  api.unavailableForPreload = key => broken.has(key);
  recordBatches(api, store);
  const start = await api.handle('POST', '/api/recommend', { trigger: 'open' });
  const id = (start.body as { job: string }).job;
  expect(id).toBeTruthy();
  await done(api, id);
  expect(queueLength(store) - broken.size).toBeGreaterThanOrEqual(100);
});
