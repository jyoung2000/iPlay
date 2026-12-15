// PRESS-PROGRESS-001 (owner, 2026-12-10): the bar and the estimate must come from the run itself, not be guessed in the
// page — so a press reports, while it runs: how many of the target are in, which pass it is on, and seconds left.
import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { PRESS_DATA_BYTES, PRESS_MIN_SONGS } from './discovery';
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';
import { Meter } from './net';

type Dict = Record<string, unknown>;
const port = { request: async () => { throw new Error('no network'); } } as never;
const mk = (i: number): Track => ({ ...makeTrack({ provider: 'deezer', platformId: String(50_000 + i), title: `Song ${i}`, artists: [`Artist ${300 + i}`], url: `https://x/${i}`, duration: 200 }), preview: `https://cdn.example/${i}.mp3` }) as Track;
const SEED = mk(-1);

async function watchPress({ songsPerCall, gatherDelayMs = 60 }: { songsPerCall: number; gatherDelayMs?: number }) {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { queue_size: 30, cache_gb: 2 });
  await store.setSeeds([SEED as unknown as Dict]);
  const held = Array.from({ length: 60 }, (_, i) => ({ track: mk(900_000 + i), rank: i + 1 }));
  await store.put('last_result', { phase: 'final', items: held, count: held.length });

  const api = new LocalApi({ store, port, encoder: null });
  let call = 0;
  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null } as never);
  vi.spyOn(api.pipeline, 'seedView').mockImplementation((x) => x);
  vi.spyOn(api.pipeline, 'gather').mockImplementation((async (job: { meter?: Meter | null }) => {
    job.meter?.add('gather', 1_000_000);
    // Each pass takes a beat, so the estimate has a real pass time to work from.
    await new Promise((r) => setTimeout(r, gatherDelayMs));
    const from = 7000 + call++ * 1000;
    return { cands: Array.from({ length: songsPerCall }, (_, i) => mk(from + i)), related: new Map() };
  }) as never);
  const during: { added: number; visible: number; eta: unknown }[] = [];
  vi.spyOn(api.pipeline, 'enrich').mockImplementation(async (job) => {
    const state = (await api.handle('GET', '/api/jobs/' + job.id)).body as Dict;
    const visible = ((state['result'] as Dict)['items'] as unknown[]).length - held.length;
    during.push({ added: Number((state['found'] as Dict)['added']), visible, eta: (state['found'] as Dict)['eta_s'] });
  });
  vi.spyOn(api.pipeline, 'vectorFor').mockResolvedValue(null as never);
  vi.spyOn(api.pipeline, 'subgenresFromMusicBrainz').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'genresForShown').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'tempoFor').mockResolvedValue(null as never);
  Object.assign(api, { syncNetwork: async () => undefined });

  const body = (await api.handle('POST', '/api/recommend', {})).body as Dict;
  const id = String(body['job']);
  const seen: Dict[] = [];
  let state: Dict = {};
  for (let i = 0; i < 900; i++) {
    state = (await api.handle('GET', `/api/jobs/${id}`)).body as Dict;
    const found = state['found'] as Dict | null | undefined;
    if (found) seen.push({ ...found });
    if (state['done']) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  return { seen, during, final: (state['found'] ?? null) as Dict | null };
}

describe('what a running press reports for the bar (PRESS-PROGRESS-001)', () => {
  it('includes visible songs during enrichment without counting the previous pass twice', async () => {
    const { during } = await watchPress({ songsPerCall: 20 });
    expect(during.length).toBeGreaterThan(1);
    expect(during[0]!.visible).toBeGreaterThan(0);
    expect(during[0]!.eta).toBeNull();
    for (const { added, visible } of during) expect(added).toBe(Math.min(PRESS_MIN_SONGS, visible));
  });

  it('counts the songs of its own target, pass by pass', { timeout: 120_000 }, async () => {
    const r = await watchPress({ songsPerCall: 20 });
    expect(r.seen.length).toBeGreaterThan(2);
    for (const f of r.seen) {
      expect(f['target']).toBe(PRESS_MIN_SONGS);
      expect(f['passes']).toBeGreaterThanOrEqual(1);
      expect(Number(f['pass'])).toBeGreaterThanOrEqual(1);
      expect(Number(f['pass'])).toBeLessThanOrEqual(Number(f['passes']));
      expect(Number(f['added'])).toBeGreaterThanOrEqual(0);
    }
    // It moves: the last report is further along than the first.
    const last = r.seen[r.seen.length - 1] as Dict;
    const first = r.seen[0] as Dict;
    expect(Number(last['added'])).toBeGreaterThan(Number(first['added']));
  });

  it('gives an estimate once a pass is behind it, and stops estimating when it ends', { timeout: 120_000 }, async () => {
    const r = await watchPress({ songsPerCall: 20 });
    const withEta = r.seen.filter((f) => typeof f['eta_s'] === 'number');
    expect(withEta.length).toBeGreaterThan(0);
    expect(Number((withEta[0] as Dict)['eta_s'])).toBeGreaterThan(0);
    // Finished: either the fifty are in (0) or the run stopped estimating (null) — never a countdown still ticking.
    const final = r.final;
    expect(final === null || final['eta_s'] === null || final['eta_s'] === 0).toBe(true);
  });

  it('uses the observed phone wall-time rate to estimate through provider wait, and ages it on status polls', { timeout: 120_000 }, async () => {
    const r = await watchPress({ songsPerCall: 20, gatherDelayMs: 300 });
    const timed = r.seen.filter((f) => typeof f['eta_s'] === 'number');
    const pairs = new Map<string, number[]>();
    for (const f of timed) {
      const key = `${f['added']}:${f['pass']}`;
      const values = pairs.get(key) ?? [];
      values.push(Number(f['eta_s']));
      pairs.set(key, values);
    }
    const stalled = [...pairs.values()].find((values) => values.length > 1 && values.at(-1)! > values[0]!);
    expect(stalled, 'when the same count/pass remains visible, ETA should grow with elapsed wall time').toBeTruthy();
    expect(Math.max(...timed.map((f) => Number(f['eta_s'])))).toBeGreaterThan(4);
  });

  it('never claims a target it cannot pay for: the press keeps its own data budget', { timeout: 120_000 }, async () => {
    const r = await watchPress({ songsPerCall: 20 });
    expect(Number((r.seen[0] as Dict)['passes'])).toBeLessThanOrEqual(8);
    expect(PRESS_DATA_BYTES).toBeGreaterThan(0);
  });
});
