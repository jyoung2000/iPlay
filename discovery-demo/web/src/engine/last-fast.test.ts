import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import { ARTIST_SUBS_KEY } from './artist-subs';
import type { Dict } from './shape';

/**
 * START-FAST-001 — owner: "the android app has a really slow start up speed".
 *
 * Measured on the owner's phone (0.20.60, two cold starts): the page's first question for its queue,
 * GET /api/last, held the engine for 1,247 ms and 1,391 ms, and everything behind it waited. A profile
 * of the same request on a 480-row queue: 988 of 1,188 ms was `structuredClone`. Every row asked the
 * store for the whole remembered-artists map two or three times, and the store hands out a fresh copy
 * of it each time, so the cost grew with rows × artists.
 */
const TAG = (name: string, label = name) => ({ name, label, source: 'Deezer album genre', scope: 'album', confidence: 0.8, inferred: false });
const row = (i: number): Dict => ({
  rank: i + 1, score: 0, coverage: 0, tier: 'related', evidence: 'thin', best_seed: null, reasons: [], uncertainty: [], new_release: false, factors: {}, weights: {}, sources: [],
  playback: { open: [], preview: null, embed: null },
  track: { key: `k${i}`, id: `yt:k${i}`, provider: 'ytmusic', platform_id: `k${i}`, title: `Song ${i}`, artists: [`Artist ${i}`], artist: `Artist ${i}`, duration: 200, tags: i % 3 ? [TAG('rock', 'Rock')] : [], url: `https://music.youtube.com/watch?v=k${i}` },
});

async function open(rows: number) {
  const store = await Store.open(new MemoryBackend());
  const items = Array.from({ length: rows }, (_, i) => row(i));
  await store.put('last_result', { phase: 'final', items, count: rows, asked: rows, sources: {}, audio: {}, timings: {}, transfer: {}, saved_at: 1 });
  await store.put(ARTIST_SUBS_KEY, Object.fromEntries(items.map((_, i) => [`artist ${i}`, { at: 1, tags: i % 2 ? [TAG('rock', 'garage rock')] : [], styles: ['garage rock'] }])));
  await store.put('artist_genres', Object.fromEntries(items.map((_, i) => [`artist ${i}`, { rock: 2 }])));
  const api = new LocalApi({ store, port: { request: async () => ({ status: 404, headers: {}, body: new Uint8Array() }) } as never, encoder: null, spotifySearch: () => async () => [] });
  return { api, store };
}

/** How many times the request took a copy of one of the two artist maps. */
async function mapCopies(rows: number): Promise<number> {
  const { api, store } = await open(rows);
  const get = vi.spyOn(store, 'get');
  const r = await api.handle('GET', '/api/last');
  expect(r.status).toBe(200);
  expect(((r.body as Dict)['items'] as Dict[]).length).toBe(rows);
  return get.mock.calls.filter(([k]) => k === ARTIST_SUBS_KEY || k === 'artist_genres').length;
}

describe('the saved queue is sent without copying the artist maps for every row (START-FAST-001)', () => {
  it('takes no more copies for 120 rows than for 6', async () => {
    const few = await mapCopies(6);
    const many = await mapCopies(120);
    expect(many).toBe(few);
    expect(many).toBeLessThanOrEqual(2);
  });

  // A guard, true before the change as well: reading the maps in place must not change what a row is given.
  it('still names a row with no tags of its own from its artist, and says where that came from', async () => {
    const { api } = await open(6);
    const items = ((await api.handle('GET', '/api/last')).body as Dict)['items'] as Dict[];
    const c = items[0]!['characteristics'] as Dict;
    expect(c['family']).toBe('Rock');
    expect(c['genre_inferred']).toBe(true);
    expect(c['genre_source']).toBe("The artist's other songs");
  });

  it('leaves the remembered maps as they were', async () => {
    const { api, store } = await open(12);
    const before = JSON.stringify([store.get(ARTIST_SUBS_KEY), store.get('artist_genres'), store.get('last_result')]);
    await api.handle('GET', '/api/last');
    expect(JSON.stringify([store.get(ARTIST_SUBS_KEY), store.get('artist_genres'), store.get('last_result')])).toBe(before);
  });
});

/**
 * Three callers ask for the queue as the app opens (the page twice, the car side once). Measured on the
 * phone after the fix above: 386 ms and 342 ms each, one after the other on the engine's one thread.
 */
describe('the saved queue is worked out once while nothing kept has changed (START-FAST-001)', () => {
  const genreWork = (api: unknown) => vi.spyOn(api as { completed: (r: Dict) => Dict }, 'completed');

  it('answers a second question from the first answer', async () => {
    const { api } = await open(12);
    const work = genreWork(api);
    const a = await api.handle('GET', '/api/last');
    const b = await api.handle('GET', '/api/last');
    expect(work).toHaveBeenCalledTimes(1);
    expect(b.body).toEqual(a.body);
  });

  it('hands each caller its own copy, so one cannot change what the next is given', async () => {
    const { api } = await open(3);
    const a = (await api.handle('GET', '/api/last')).body as Dict;
    (a['items'] as Dict[]).length = 0;
    const b = (await api.handle('GET', '/api/last')).body as Dict;
    expect((b['items'] as Dict[]).length).toBe(3);
    expect(b).not.toBe(a);
  });

  it('works it out again once anything kept changes', async () => {
    const { api, store } = await open(3);
    const work = genreWork(api);
    await api.handle('GET', '/api/last');
    const kept = store.get<Dict>('last_result')!;
    await store.put('last_result', { ...kept, items: (kept['items'] as Dict[]).slice(0, 2), count: 2 });
    const b = (await api.handle('GET', '/api/last')).body as Dict;
    expect(work).toHaveBeenCalledTimes(2);
    expect((b['items'] as Dict[]).length).toBe(2);
  });

  it('still says there is none when nothing was ever saved', async () => {
    const { api, store } = await open(1);
    store.drop('last_result');
    expect((await api.handle('GET', '/api/last')).status).toBe(404);
  });
});

describe('Store.peek reads a value in place (START-FAST-001)', () => {
  it('returns the stored value itself, while get still hands out a copy', async () => {
    const store = await Store.open(new MemoryBackend());
    await store.put('m', { a: { n: 1 } });
    expect(store.peek('m')).toBe(store.peek('m'));
    expect(store.get('m')).not.toBe(store.peek('m'));
    expect(store.get('m')).toEqual(store.peek('m'));
    expect(store.peek('missing')).toBeUndefined();
  });
});
