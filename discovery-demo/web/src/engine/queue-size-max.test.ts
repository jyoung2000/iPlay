// DISCOVERY-MAX-001 (owner, 2026-12-09): "ensure user can do max amount of songs for discovery".
//
// The engine fills exactly the number of songs a discovery is asked for (measured: 30/60/100 over a pool of 400), so
// the ceiling the listener can reach is the Settings slider's own maximum. It was 60 while the app itself fills its
// queue to START_QUEUE_TARGET (100), so the listener could not ask for the queue the app fills on its own.
import { describe, expect, it, vi } from 'vitest';
import { LocalApi, QUEUE_SIZE_MAX, QUEUE_SIZE_MIN } from './local-api';
import { PRESS_MIN_SONGS } from './discovery';
import { QUEUE_SIZE_MAX as QUEUE_SIZE_MAX_UI } from '../util';
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';

type Dict = Record<string, unknown>;
const port = { request: async () => { throw new Error('no network'); } } as never;
const t = (i: number): Track => ({ ...makeTrack({ provider: 'deezer', platformId: String(1000 + i), title: `Song ${i}`, artists: [`Artist ${i}`], url: `https://x/${i}`, duration: 200 }), preview: `https://cdn.example/${i}.mp3` }) as Track;
const SEED = t(-1);

/** One discovery over a rich pool, with every network step stubbed: how many songs did it put in the queue? */
async function oneDiscovery(queueSize: number): Promise<number> {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { queue_size: queueSize, cache_gb: 1 });
  await store.setSeeds([SEED as unknown as Dict]);
  const api = new LocalApi({ store, port, encoder: null });
  const cands = Array.from({ length: 400 }, (_, i) => t(i));
  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null } as never);
  vi.spyOn(api.pipeline, 'seedView').mockImplementation((s) => s);
  vi.spyOn(api.pipeline, 'gather').mockResolvedValue({ cands: cands as never, related: new Map() } as never);
  vi.spyOn(api.pipeline, 'enrich').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'vectorFor').mockResolvedValue(null as never);
  vi.spyOn(api.pipeline, 'subgenresFromMusicBrainz').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'genresForShown').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'tempoFor').mockResolvedValue(null as never);
  Object.assign(api, { syncNetwork: async () => undefined });
  const body = (await api.handle('POST', '/api/recommend', {})).body as Dict;
  const id = String(body['job']);
  for (let i = 0; i < 400; i++) {
    const s = (await api.handle('GET', `/api/jobs/${id}`)).body as Dict;
    if (s['done']) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return (((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as unknown[]).length;
}

describe('the most songs a listener can ask one discovery for (DISCOVERY-MAX-001)', () => {
  it('is the queue the app fills on its own, not less', () => {
    // The opening fill aims at 100 songs; the slider must reach that ceiling.
    expect(QUEUE_SIZE_MAX).toBe(100);
    expect(QUEUE_SIZE_MAX_UI).toBe(QUEUE_SIZE_MAX);
    expect(QUEUE_SIZE_MIN).toBe(5);
  });

  it('the API accepts the maximum and refuses one more', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({ store, port, encoder: null });
    // PUT is the save route the Settings slider uses; GET reads back.
    const ok = await api.handle('PUT', '/api/settings', { queue_size: QUEUE_SIZE_MAX });
    expect(ok.status).toBe(200);
    expect(((await api.handle('GET', '/api/settings')).body as Dict)['queue_size']).toBe(QUEUE_SIZE_MAX);
    const over = await api.handle('PUT', '/api/settings', { queue_size: QUEUE_SIZE_MAX + 1 });
    expect(over.status).toBe(400);
    expect((over.body as Dict)['message']).toBe(`queue_size must be between ${QUEUE_SIZE_MIN} and ${QUEUE_SIZE_MAX}`);
    const under = await api.handle('PUT', '/api/settings', { queue_size: QUEUE_SIZE_MIN - 1 });
    expect(under.status).toBe(400);
    expect(((await api.handle('GET', '/api/settings')).body as Dict)['queue_size']).toBe(QUEUE_SIZE_MAX);
  });

  it('one discovery at the maximum really fills that many songs', { timeout: 60_000 }, async () => {
    expect(await oneDiscovery(QUEUE_SIZE_MAX)).toBe(QUEUE_SIZE_MAX);
  });

  // PRESS-MIN-50-001 (owner, 2026-12-09): "the find my favorite button should get atleast 50 songs each time". A press
  // is an explicit ask, so it no longer fills only the slider's thirty — while a top-up still sizes itself by the
  // slider, and the ceiling is unchanged.
  it('a press at the default thirty brings the fifty it promises', { timeout: 60_000 }, async () => {
    expect(await oneDiscovery(30)).toBe(PRESS_MIN_SONGS);
  });

});

  // QUEUE-CACHE-LIMIT-001: a fresh install must be able to HOLD the queue it fills. The queue cache is the only
  // thing standing between a 100-song list and "Cache full · Raise the cache limit", and the Android shell ships a
  // 2 GB default of its own, so the app must not start below what the phone already allows.
  it('a fresh install has room for the whole queue', async () => {
    const store = await Store.open(new MemoryBackend());
    const api = new LocalApi({ store, port, encoder: null });
    const settings = (await api.handle('GET', '/api/settings')).body as Dict;
    const gb = Number(settings['cache_gb']);
    expect(gb).toBe(2);
    // 100 songs at a generous 8 MB each still leave the default half empty.
    expect(QUEUE_SIZE_MAX * 8e6).toBeLessThan(gb * 1024 ** 3 * 0.5);
  });
