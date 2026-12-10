// PRESS-DATA-001 (owner, 2026-12-10): "ensure the fix works on mobile and on data".
//
// A press is never refused by the day's mobile-data allowance (it is work asked for by hand), but each pass used to
// carry its own per-request cap — so a four-pass press could read four times that on cellular, and any one pass could
// be clipped at the cap and end the press short. The press now holds one budget for every pass: enough for fifty
// songs, bounded so a press on data costs no more, and a run that hits it says so instead of failing.
import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { PRESS_DATA_BYTES, PRESS_MIN_SONGS } from './discovery';
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';
import { Meter } from './net';

type Dict = Record<string, unknown>;
const port = { request: async () => { throw new Error('no network'); } } as never;
const mk = (i: number): Track => ({ ...makeTrack({ provider: 'deezer', platformId: String(40_000 + i), title: `Song ${i}`, artists: [`Artist ${100 + i}`], url: `https://x/${i}`, duration: 200 }), preview: `https://cdn.example/${i}.mp3` }) as Track;
const SEED = mk(-1);

/** A press over a queue that already holds the neighbourhood, reading `bytesPerCall` per pass. */
async function pressOnData({ bytesPerCall, songsPerCall }: { bytesPerCall: number; songsPerCall: number }) {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { queue_size: 30, cache_gb: 2 });
  await store.setSeeds([SEED as unknown as Dict]);
  const held = Array.from({ length: 60 }, (_, i) => ({ track: mk(900_000 + i), rank: i + 1 }));
  await store.put('last_result', { phase: 'final', items: held, count: held.length });

  const api = new LocalApi({ store, port, encoder: null });
  let call = 0;
  const meters: Meter[] = [];
  const budget = (api as unknown as { budget: { meter: (lane: string, cap: number) => Meter } }).budget;
  const realMeter = budget.meter.bind(budget);
  vi.spyOn(budget, 'meter').mockImplementation((lane, cap) => {
    const m = realMeter(lane, cap);
    meters.push(m);
    return m;
  });
  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null } as never);
  vi.spyOn(api.pipeline, 'seedView').mockImplementation((x) => x);
  // Reading costs what the phone would pay on cellular, and it counts against the press's own budget.
  vi.spyOn(api.pipeline, 'gather').mockImplementation((async (job: { meter?: Meter | null }) => {
    job.meter?.add('gather', bytesPerCall);
    const from = 5000 + call++ * 1000;
    return { cands: Array.from({ length: songsPerCall }, (_, i) => mk(from + i)), related: new Map() };
  }) as never);
  vi.spyOn(api.pipeline, 'enrich').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'vectorFor').mockResolvedValue(null as never);
  vi.spyOn(api.pipeline, 'subgenresFromMusicBrainz').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'genresForShown').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'tempoFor').mockResolvedValue(null as never);
  Object.assign(api, { syncNetwork: async () => undefined });

  const body = (await api.handle('POST', '/api/recommend', {})).body as Dict;
  const id = String(body['job']);
  let state: Dict = {};
  for (let i = 0; i < 600; i++) {
    state = (await api.handle('GET', `/api/jobs/${id}`)).body as Dict;
    if (state['done']) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const items = ((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as unknown[];
  return {
    added: items.length - 60,
    progress: String(state['progress'] ?? ''),
    error: state['error'] ?? null,
    passes: call,
    // The press's own budget: the last meter created is the one the passes share.
    spent: meters.length ? (meters[meters.length - 1] as Meter).total : 0,
    caps: meters.map((m) => m.cap),
  };
}

describe('a press on mobile data (PRESS-DATA-001)', () => {
  it('reaches fifty within one bounded budget rather than paying a fresh cap per pass', { timeout: 180_000 }, async () => {
    const r = await pressOnData({ bytesPerCall: 8 * 1024 * 1024, songsPerCall: 40 });
    expect(r.added).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
    expect(r.error).toBeNull();
    // One meter for the press, sized by the press's own constant — not one per pass at the per-request cap.
    expect(r.caps.filter((c) => c === PRESS_DATA_BYTES).length).toBeGreaterThanOrEqual(1);
    expect(r.spent).toBeLessThanOrEqual(PRESS_DATA_BYTES);
  });

  it('says data stopped it instead of failing, and keeps what it found', { timeout: 180_000 }, async () => {
    const r = await pressOnData({ bytesPerCall: 25 * 1024 * 1024, songsPerCall: 3 });
    expect(r.added).toBeGreaterThan(0);
    expect(r.added).toBeLessThan(PRESS_MIN_SONGS);
    expect(r.error).toBeNull();
    expect(r.progress).toMatch(/data limit for this press ran out/);
    expect(r.spent).toBeLessThanOrEqual(PRESS_DATA_BYTES);
  });
});
