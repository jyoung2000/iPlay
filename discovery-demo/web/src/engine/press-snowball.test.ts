// PRESS-MIN-50-001, third round (owner, 2026-12-10): "I pressed the find button manually and it only did 16 songs,
// that was a full press nothing interrupted, fix this to ensure it can find the guarantee'd 50".
//
// Why sixteen: every pass asked the SAME starting points, so passes after the first re-found the same songs — already
// in the queue, or by artists the queue has already taken its fill of (perArtist starts from the songs already
// waiting). The press now starts each pass from the songs the last one found, whose artists are new to the run.
//
// This models his phone: one starting point whose neighbourhood is mostly already queued, and new artists reachable
// only through the songs a pass finds.
import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { PRESS_MIN_SONGS } from './discovery';
import { DEFAULT_ENGINE } from './config';

const DEFAULT_ENGINE_PER_SOURCE_CAP = DEFAULT_ENGINE.perSourceCap;
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';

type Dict = Record<string, unknown>;
const port = { request: async () => { throw new Error('no network'); } } as never;
const mk = (i: number, artistBase = 0): Track => ({ ...makeTrack({ provider: 'deezer', platformId: String(20_000 + i), title: `Song ${i}`, artists: [`Artist ${artistBase + (i % 40)}`], url: `https://x/${i}`, duration: 200 }), preview: `https://cdn.example/${i}.mp3` }) as Track;
const SEED = mk(-1);

/** His queue: a neighbourhood already taken. Songs 0..69 are waiting; the press can only reach past them. */
async function phoneLikePress() {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { queue_size: 30, cache_gb: 2 });
  await store.setSeeds([SEED as unknown as Dict]);
  const alreadyQueued = Array.from({ length: 70 }, (_, i) => ({ track: mk(i), rank: i + 1 }));
  await store.put('last_result', { phase: 'final', items: alreadyQueued, count: alreadyQueued.length });

  const api = new LocalApi({ store, port, encoder: null });
  const seedCalls: string[][] = [];
  const NEAR = Array.from({ length: 40 }, (_, i) => mk(60 + i)); // near songs: all by artists already filled
  // Reachable only through what a pass finds — and by artists this queue has nothing from yet, which is the whole
  // point: the songs next to a starting point are already held, the songs next to those are not.
  const FAR = Array.from({ length: 120 }, (_, i) => mk(200 + i, 100));

  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null } as never);
  vi.spyOn(api.pipeline, 'seedView').mockImplementation((x) => x);
  const caps: number[] = [];
  vi.spyOn(api.pipeline, 'gather').mockImplementation(async (_job, seeds: unknown[], _profiles, cfg: { perSourceCap?: number }) => {
    const keys = (seeds as Dict[]).map((x) => String(x['key']));
    seedCalls.push(keys);
    caps.push(Number(cfg?.['perSourceCap'] ?? 0));
    // The original starting point reaches only the neighbourhood already queued; anything else is a song a pass found,
    // and its neighbours are where new music is.
    const fromFind = keys.some((k) => k !== String(SEED.key));
    return { cands: (fromFind ? FAR : NEAR) as never, related: new Map() } as never;
  });
  vi.spyOn(api.pipeline, 'enrich').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'vectorFor').mockResolvedValue(null as never);
  vi.spyOn(api.pipeline, 'subgenresFromMusicBrainz').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'genresForShown').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'tempoFor').mockResolvedValue(null as never);
  Object.assign(api, { syncNetwork: async () => undefined });

  const body = (await api.handle('POST', '/api/recommend', {})).body as Dict;
  const id = String(body['job']);
  for (let i = 0; i < 600; i++) {
    const st = (await api.handle('GET', `/api/jobs/${id}`)).body as Dict;
    if (st['done']) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const items = ((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as unknown[];
  return { added: items.length - 70, passes: seedCalls.length, seedCalls, caps, addedKeys: items.slice(70).map((x) => String((x as Dict)['track'] && ((x as Dict)['track'] as Dict)['key'])), foundKeys: new Set(FAR.map((t) => String(t.key))) };
}

describe('a press over a neighbourhood the queue already holds (PRESS-MIN-50-001)', () => {
  it('reaches fifty by starting each pass from what the last one found', { timeout: 180_000 }, async () => {
    const r = await phoneLikePress();
    expect(r.added).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
    // Proof it snowballed rather than re-asking: a later pass was given a starting point that is not the seed.
    const original = String(SEED.key);
    expect(r.seedCalls.some((keys, i) => i > 0 && keys.some((k) => k !== original))).toBe(true);
  });

  it('starts follow-on passes from new findings, not songs the queue already holds', { timeout: 180_000 }, async () => {
    const r = await phoneLikePress();
    const original = String(SEED.key);
    const alreadyQueued = new Set(Array.from({ length: 70 }, (_, i) => String(mk(i).key)));
    const followOn = r.seedCalls.slice(1).flat().filter((k) => k !== original);
    expect(followOn.length).toBeGreaterThan(0);
    expect(followOn.every((key) => r.addedKeys.includes(key))).toBe(true);
    expect(followOn.some((key) => !alreadyQueued.has(key))).toBe(true);
  });

  it('asks a follow-on pass wider than the first, or the pool is clipped before it can reach fifty', { timeout: 180_000 }, async () => {
    const r = await phoneLikePress();
    // The first pass asks exactly what every run asks (forty per starting point), so a press that lands its target
    // changes nothing else. Only the follow-on pass — the one that exists because fifty was not reached — asks wider.
    expect(r.caps[0]).toBe(DEFAULT_ENGINE_PER_SOURCE_CAP);
    expect(Math.max(...r.caps.slice(1))).toBeGreaterThan(DEFAULT_ENGINE_PER_SOURCE_CAP);
  });

  it('never re-asks the very same starting points pass after pass', { timeout: 180_000 }, async () => {
    const r = await phoneLikePress();
    const first = r.seedCalls[0]?.join(',') ?? '';
    for (const keys of r.seedCalls.slice(1)) expect(keys.join(',')).not.toBe(first);
  });
});
