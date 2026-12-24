/** MOOD-DEFAULT-001: an ordinary Discover run (POST /api/recommend with no trigger) starts from the current mood. No provider calls. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { PRESS_MIN_SONGS } from './discovery';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';

const NOW = new Date('2026-11-25T18:00:00Z');
const tag = (name: string) => ({ name, label: name, source: 'test', scope: 'track', confidence: 1, inferred: false });
const song = (key: string, genre: string) => ({ key, title: key, artists: [`${key} artist`], provider: 'local', platform_id: key, tags: [tag(genre)], bpm: 120, release: null, duration: 200 });
const rap1 = song('rap-one', 'rap'), elec1 = song('elec-one', 'electronic');

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

async function open(settings: Record<string, unknown> = {}) {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { adventurous: 0.3, ...settings });
  const api = new LocalApi({ store, port: { request: async () => { throw new Error('offline'); } } as HttpPort, encoder: null });
  // The run itself needs providers; these tests only inspect what it was started from.
  const run = vi.spyOn(api as unknown as { runJob: (...a: unknown[]) => Promise<void> }, 'runJob').mockResolvedValue(undefined);
  return { store, api, run };
}
async function listen(api: LocalApi, t: ReturnType<typeof song>, n = 0) {
  const res = await api.handle('POST', '/api/feedback', { kind: 'complete', event_id: `complete:${t.key}:${n}`, track: t, listened: 200, duration: 200 });
  expect(res.status).toBe(200);
}
const discover = (api: LocalApi) => api.handle('POST', '/api/recommend', {});
const startedFrom = (run: ReturnType<typeof vi.spyOn>) => (run.mock.calls[0]?.[1] as { key: string }[]).map((s) => s.key);

describe('POST /api/recommend with no trigger (ordinary Discover)', () => {
  it('mood present: starts from the listener\'s mood songs and reports the mood lead', async () => {
    const { api, run } = await open();
    await listen(api, rap1); await listen(api, elec1);
    const res = await discover(api);
    expect(res.status).toBe(200);
    const body = res.body as { job: string | null; mood?: string[] };
    expect(body.job).toBeTruthy();
    expect(body.mood?.length ?? 0).toBeGreaterThan(0);
    expect(startedFrom(run)).toEqual(expect.arrayContaining(['rap-one', 'elec-one']));
  });

  it('a first press with no listening evidence starts one popular-chart job without a mood lead', async () => {
    const { api, run, store } = await open({queue_size:10});
    const popular = vi.spyOn(api as unknown as { runPopularFallback: (...args: unknown[]) => Promise<void> },
      'runPopularFallback').mockResolvedValue(undefined);
    const res = await discover(api);
    expect(res.status).toBe(200);
    const {job} = res.body as {job:string};
    expect(job).toBeTruthy();
    expect(popular).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({id:job}),
      expect.objectContaining({queue_size:10,adventurous:0.3}), PRESS_MIN_SONGS, 'press');
    expect(run).not.toHaveBeenCalled();
    expect((res.body as { mood?: unknown }).mood).toBeUndefined();
    expect(store.feedback()).toEqual([]);
    expect(store.seeds()).toEqual([]);
  });

  it('opt-out: mood_queue=false keeps mood out of an ordinary Discover run', async () => {
    const { api, run } = await open({ mood_queue: false });
    await listen(api, rap1); await listen(api, elec1);
    const res = await discover(api);
    expect((res.body as { mood?: unknown }).mood).toBeUndefined();
    expect(startedFrom(run)).not.toEqual(expect.arrayContaining(['rap-one']));
  });
});

it('a previous like cannot seed new discoveries after the song is removed', async () => {
  const { api, run } = await open();
  await listen(api, rap1);
  await api.handle('POST', '/api/feedback', { kind: 'hide', event_id: 'hide1', track: rap1 });
  await api.handle('POST', '/api/feedback', { kind: 'like', event_id: 'star2', track: elec1 });
  await discover(api);
  expect(startedFrom(run)).toContain(elec1.key);
  expect(startedFrom(run)).not.toContain(rap1.key);
});

it('can discover from a broad locked genre on a new profile with no starting songs', async () => {
  const { api, run } = await open();
  expect((await api.handle('POST', '/api/mood/manual', { genres: ['family:rock'], locked: true })).status).toBe(200);
  const result = await discover(api);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(run).toHaveBeenCalled();
});
