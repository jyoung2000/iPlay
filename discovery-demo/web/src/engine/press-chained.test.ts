// PRESS-MIN-50-001, second round (owner, 2026-12-09): "The find my next favorite button only found 3 songs in my
// last run, not 50".
//
// Raising the ask was not enough. One pass over the services adds only what is genuinely new, and a listener whose
// queue already holds that neighbourhood gets a handful — three, in his case. A press is now driven in chained
// batches on one job, each excluding what the queue already holds, until it owes nothing, two batches add nothing, or
// the shared data budget stops the work.
import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { PRESS_BATCHES, PRESS_MIN_SONGS } from './discovery';
import { makeTrack, type Track } from './track';
import { MemoryBackend, Store } from './store';

type Dict = Record<string, unknown>;
const port = { request: async () => { throw new Error('no network'); } } as never;
const t = (i: number): Track => ({ ...makeTrack({ provider: 'deezer', platformId: String(10_000 + i), title: `Song ${i}`, artists: [`Artist ${i}`], url: `https://x/${i}`, duration: 200 }), preview: `https://cdn.example/${i}.mp3` }) as Track;
const SEED = t(-1);

/**
 * A press where each pass over the services returns the next batch: a rich pool answers everything at once, a heard
 * neighbourhood answers a trickle per pass, and a dry one answers a trickle and then nothing.
 */
async function pressOver(batches: number[], queueSize = 30, prefill = 60) {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { queue_size: queueSize, cache_gb: 2 });
  await store.setSeeds([SEED as unknown as Dict]);
  // PRESS-MIN-50-001: the chain exists for a queue that already holds the neighbourhood, so these scenarios start
  // from one. The songs are by their own artists, so nothing here overlaps what gather returns.
  if (prefill) {
    const held = Array.from({ length: prefill }, (_, i) => ({ track: t(900_000 + i), rank: i + 1 }));
    await store.put('last_result', { phase: 'final', items: held, count: held.length });
  }
  const api = new LocalApi({ store, port, encoder: null });
  let next = 0;
  let cursor = 0;
  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null } as never);
  vi.spyOn(api.pipeline, 'seedView').mockImplementation((x) => x);
  vi.spyOn(api.pipeline, 'gather').mockImplementation(async () => {
    const want = batches[Math.min(next++, batches.length - 1)] ?? 0;
    const slice = Array.from({ length: want }, () => t(cursor++));
    return { cands: slice as never, related: new Map() } as never;
  });
  vi.spyOn(api.pipeline, 'enrich').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'vectorFor').mockResolvedValue(null as never);
  vi.spyOn(api.pipeline, 'subgenresFromMusicBrainz').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'genresForShown').mockResolvedValue(undefined as never);
  vi.spyOn(api.pipeline, 'tempoFor').mockResolvedValue(null as never);
  Object.assign(api, { syncNetwork: async () => undefined });

  const body = (await api.handle('POST', '/api/recommend', {})).body as Dict;
  const id = String(body['job']);
  let progress: string[] = [];
  for (let i = 0; i < 800; i++) {
    const s = (await api.handle('GET', `/api/jobs/${id}`)).body as Dict;
    if (typeof s['progress'] === 'string') progress.push(s['progress'] as string);
    if (s['done']) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const items = ((store.get('last_result') as Dict | undefined)?.['items'] ?? []) as unknown[];
  return { added: items.length - prefill, passes: next, progress };
}

describe('one press reaches fifty (PRESS-MIN-50-001)', () => {
  it('a pool that answers in one pass still gives fifty', { timeout: 120_000 }, async () => {
    const r = await pressOver([400], 30, 0);
    expect(r.added).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
    expect(r.passes).toBe(1);
  });

  it('a neighbourhood that yields a trickle per pass keeps asking until it has fifty', { timeout: 180_000 }, async () => {
    // Twenty new songs per pass: one pass is exactly the "only found 3" failure the listener reported.
    const r = await pressOver([20, 20, 20, 20, 20]);
    expect(r.added).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
    expect(r.passes).toBeGreaterThanOrEqual(3);
    expect(r.progress[r.progress.length - 1]).toMatch(/songs found/);
  });

  it('a dry neighbourhood stops after the pass that added nothing', { timeout: 120_000 }, async () => {
    const r = await pressOver([20, 0, 0, 0]);
    // One of the twenty is filtered by the scoring rules, so a batch yields nineteen; what matters is that the press
    // stopped after the pass that added nothing rather than spending the listener's data again.
    expect(r.added).toBeGreaterThan(0);
    expect(r.added).toBeLessThan(PRESS_MIN_SONGS);
    // One silent batch is not proof: the next run asks about different colours and related artists, so the press
    // gives the services a second chance before calling it dry.
    expect(r.passes).toBe(3);
    expect(r.progress[r.progress.length - 1]).toMatch(/no more like these right now/);
  });

  it('a press on an empty queue chains passes until the target is reached', { timeout: 240_000 }, async () => {
    const r = await pressOver([15, 15, 15, 15], 30, 0);
    expect(r.added).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
    expect(r.passes).toBeGreaterThan(1);
  });

  it('keeps going when a slow-returning service pool can still reach fifty beyond the old four-pass cap', { timeout: 240_000 }, async () => {
    // The phone added nine songs in pass four and then stopped. At this rate it needs six passes; stopping at four
    // returns 36 of 50 and falsely calls the neighbourhood dry although every later pass still has new songs.
    const r = await pressOver(Array.from({ length: 9 }, () => 10));
    expect(r.added).toBeGreaterThanOrEqual(PRESS_MIN_SONGS);
    expect(r.passes).toBeGreaterThan(4);
  });

  it('never runs more than the batch cap', { timeout: 180_000 }, async () => {
    const r = await pressOver([10, 10, 10, 10, 10, 10]);
    expect(r.passes).toBeLessThanOrEqual(PRESS_BATCHES);
    expect(r.added).toBeLessThanOrEqual(PRESS_MIN_SONGS);
  });
});
