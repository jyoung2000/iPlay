// PRESS-MIN-50-001 (owner, 2026-12-09): "the find my favorite button should get atleast 50 songs each time".
//
// A press of Find my next favorite runs one discovery sized by the Settings slider ("New songs per discovery"), whose
// default is 30 — so pressing it gave thirty songs. A press is an explicit ask, so it now targets at least fifty while
// still honouring a larger slider (up to its maximum) and never more than that maximum.
import { describe, expect, it, vi } from 'vitest';
import { LocalApi, QUEUE_SIZE_MAX } from './local-api';
import { PRESS_MIN_SONGS } from './discovery';
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';

type Dict = Record<string, unknown>;
const port = { request: async () => { throw new Error('no network'); } } as never;
const t = (i: number): Track => ({ ...makeTrack({ provider: 'deezer', platformId: String(1000 + i), title: `Song ${i}`, artists: [`Artist ${i}`], url: `https://x/${i}`, duration: 200 }), preview: `https://cdn.example/${i}.mp3` }) as Track;
const SEED = t(-1);

/** One press of the button (POST /api/recommend with no trigger) over a rich pool, every network step stubbed. */
async function onePress(queueSize: number): Promise<{ added: number; asked: number }> {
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
  let asked = 0;
  for (let i = 0; i < 400; i++) {
    const s = (await api.handle('GET', `/api/jobs/${id}`)).body as Dict;
    asked = Number((s['result'] as Dict | undefined)?.['asked'] ?? 0) || asked;
    if (s['done']) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const items = (((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as unknown[]).length;
  return { added: items, asked };
}

describe('what one press of Find my next favorite brings (PRESS-MIN-50-001)', () => {
  it('is at least fifty songs, even with the slider on its default thirty', async () => {
    expect(PRESS_MIN_SONGS).toBe(50);
    const r = await onePress(30);
    expect(r.added).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
    expect(r.asked).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
  });

  it('follows a slider set above fifty', async () => {
    const r = await onePress(80);
    expect(r.added).toBeGreaterThanOrEqual(80);
  });

  it('never asks for more than the slider maximum', async () => {
    const r = await onePress(QUEUE_SIZE_MAX);
    expect(r.asked).toBeLessThanOrEqual(QUEUE_SIZE_MAX);
    expect(r.added).toBeLessThanOrEqual(QUEUE_SIZE_MAX);
  });
});
