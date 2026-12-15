/** MOOD-SET-001 through the real engine routes, persistent Store and feedback rows; no provider calls. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';
import { FAMILIES, SUBS } from './genre-table';
import { MOOD } from './mood-queue';
import type { MoodManualState } from '../api';

const NOW = new Date('2026-12-05T18:00:00Z');
const tag = (name: string) => ({ name, label: name, source: 'test', scope: 'track', confidence: 1, inferred: false });
const song = (key: string, genre: string) => ({ key, title: key, artists: [`${key} artist`], provider: 'local', platform_id: key, tags: [tag(genre)], bpm: 120, release: null, duration: 200 });
const rap1 = song('rap-one', 'rap'), rap2 = song('rap-two', 'hip hop'), rapNext = song('rap-next', 'rap');
const jazzA = song('jazz-a', 'smooth jazz'), jazzB = song('jazz-b', 'smooth jazz'), elecNext = song('elec-next', 'electronic');
const upcoming = [rapNext, elecNext, jazzA, jazzB];
const JAZZ = `family:${FAMILIES.find((f) => /jazz/i.test(f.name))!.slug}`;
const SMOOTH = `sub:${SUBS.find((s) => s.key === 'nu-jazz')!.key}`;

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

async function open(backend = new MemoryBackend(), settings: Record<string, unknown> = {}) {
  const store = await Store.open(backend);
  if (!store.get('settings')) await store.put('settings', { adventurous: 0.3, ...settings });
  const api = new LocalApi({ store, port: { request: async () => { throw new Error('offline'); } } as HttpPort, encoder: null });
  return { store, api, backend };
}
async function listen(api: LocalApi, t: ReturnType<typeof song>, kind = 'complete', n = 0) {
  expect((await api.handle('POST', '/api/feedback', { kind, event_id: `${kind}:${t.key}:${n}`, track: t, listened: 200, duration: 200 })).status).toBe(200);
}
type Plan = { order: string[]; leading: string[]; confidence: number; manual: MoodManualState };
const ask = async (api: LocalApi) => (await api.handle('POST', '/api/mood', { upcoming: upcoming.map((track) => ({ track })), current: { track: rap2 } })).body as Plan;
const set = async (api: LocalApi, body: Record<string, unknown>) => (await api.handle('POST', '/api/mood/manual', body)).body as MoodManualState;
const get = async (api: LocalApi) => (await api.handle('GET', '/api/mood/manual')).body as MoodManualState;

describe('the listening mood, set by hand', () => {
  it('starts automatic: it follows listening and says what it leans on', async () => {
    const { api } = await open();
    expect(await get(api)).toMatchObject({ mode: 'auto', locked: false, blank: false, genres: [], leading: [], following: true });
    await listen(api, rap1); await listen(api, rap2);
    const s = await get(api);
    expect(s.mode).toBe('auto');
    expect(s.leading.length).toBeGreaterThan(0);
  });

  it('locked to smooth jazz, the queue leads with smooth jazz however much rap is heard', async () => {
    const { api } = await open();
    await listen(api, rap1); await listen(api, rap2);
    expect((await ask(api)).order[0]).toBe('rap-next');
    const s = await set(api, { genres: [SMOOTH], locked: true });
    expect(s).toMatchObject({ mode: 'locked', locked: true, blank: false });
    expect(s.genres.map((g) => g.key)).toEqual([SMOOTH]);
    expect(s.genres[0]!.label).toMatch(/jazz/i);
    await listen(api, rap1, 'like', 1); await listen(api, rapNext, 'complete', 2);
    vi.setSystemTime(new Date(NOW.getTime() + 3 * MOOD.maxAgeS * 1000)); // long after anything heard has faded
    await listen(api, rap2, 'like', 3);
    const plan = await ask(api);
    expect(plan.order.slice(0, 2).sort()).toEqual(['jazz-a', 'jazz-b']);
    expect(plan.manual.mode).toBe('locked');
    expect(plan.confidence).toBe(1);
  });

  it('unlocked, the chosen genres lead now and listening moves the mood on', async () => {
    const { api } = await open();
    await set(api, { genres: [JAZZ] });
    expect((await ask(api)).order.slice(0, 2).sort()).toEqual(['jazz-a', 'jazz-b']);
    expect((await get(api)).mode).toBe('set');
    vi.setSystemTime(new Date(NOW.getTime() + (MOOD.maxAgeS + 60) * 1000));
    await listen(api, rap1, 'like'); await listen(api, rap2, 'complete');
    const later = await ask(api);
    expect(later.order[0]).toBe('rap-next');
    expect(later.manual.mode).toBe('auto'); // the choice has faded with everything else that old
  });

  it('a blank locked mood leaves the queue in the order it was given, whatever is heard', async () => {
    const { api } = await open();
    await listen(api, jazzA, 'like'); await listen(api, jazzB, 'like');
    expect((await ask(api)).order[0]).toMatch(/^jazz/);
    const s = await set(api, { blank: true, locked: true });
    expect(s).toMatchObject({ mode: 'locked', blank: true, genres: [], leading: [], confidence: 0 });
    await listen(api, jazzA, 'replay', 1);
    const plan = await ask(api);
    expect(plan.order).toEqual(upcoming.map((t) => t.key));
    expect(plan.leading).toEqual([]);
  });

  it('Lock with nothing chosen keeps the mood as it stands', async () => {
    const { api } = await open();
    await listen(api, jazzA, 'like'); await listen(api, jazzB);
    const s = await set(api, { locked: true });
    expect(s).toMatchObject({ mode: 'locked', blank: false, genres: [] });
    expect(s.leading.length).toBeGreaterThan(0);
    vi.setSystemTime(new Date(NOW.getTime() + 2 * MOOD.maxAgeS * 1000));
    await listen(api, rap1, 'like'); await listen(api, rap2, 'like');
    expect((await ask(api)).order.slice(0, 2).sort()).toEqual(['jazz-a', 'jazz-b']);
    expect(await set(api, { locked: false })).toMatchObject({ mode: 'auto', locked: false });
    expect((await ask(api)).order[0]).toBe('rap-next');
  });

  it('survives a restart, and "follow my listening" clears it', async () => {
    const first = await open();
    await set(first.api, { genres: [JAZZ, SMOOTH], locked: true });
    const again = await open(first.backend);
    const s = await get(again.api);
    expect(s).toMatchObject({ mode: 'locked', locked: true });
    expect(s.genres.map((g) => g.key)).toEqual([JAZZ, SMOOTH]); // both choices survive a restart
    expect(await set(again.api, { auto: true })).toMatchObject({ mode: 'auto', genres: [] });
    expect((await get((await open(first.backend)).api)).mode).toBe('auto');
  });

  it('a dislike still counts under a lock: it is said out loud, not passive listening', async () => {
    const { api } = await open();
    await set(api, { genres: [JAZZ], locked: true });
    await listen(api, jazzA, 'dislike');
    const order = (await ask(api)).order;
    expect(order.indexOf('jazz-b')).toBeLessThan(order.indexOf('rap-next'));
  });
});

describe('discovery uses the mood that was set', () => {
  const spy = (api: LocalApi) => vi.spyOn(api as unknown as { runJob: (...a: unknown[]) => Promise<void> }, 'runJob').mockResolvedValue(undefined);
  const colours = (api: LocalApi) => (api as unknown as { moodColours: (c: { name: string; label: string; score: number }[]) => { name: string; score: number }[] }).moodColours([{ name: 'rap', label: 'Rap', score: 0.9 }]);

  it('chosen genres lead the colours the services are asked for; off in Settings they do not', async () => {
    const { api } = await open();
    expect(colours(api).map((c) => c.name)).toEqual(['rap']);
    await set(api, { genres: [JAZZ], locked: true });
    const c = colours(api);
    expect(c[0]!.name).toBe(JAZZ.slice(7));
    expect(c[0]!.score).toBeGreaterThan(0.9);
    await api.handle('PUT', '/api/settings', { mood_queue: false });
    expect(colours(api).map((x) => x.name)).toEqual(['rap']);
  });

  it('a Discover run under a locked mood starts with no song the mood does not fit', async () => {
    const { api } = await open();
    await listen(api, rap1, 'like'); await listen(api, rap2, 'like');
    await set(api, { genres: [JAZZ], locked: true });
    const run = spy(api);
    const res = await api.handle('POST', '/api/recommend', {});
    expect(res.status).toBe(200);
    const from = ((run.mock.calls[0]?.[1] as { key: string }[]) ?? []).map((s) => s.key);
    expect(from).not.toContain('rap-one');
    expect(from).not.toContain('rap-two');
  });

  it('a blank locked mood starts a Discover run from no mood songs at all', async () => {
    const { api } = await open();
    await listen(api, rap1, 'like'); await listen(api, rap2, 'like');
    await set(api, { blank: true, locked: true });
    const run = spy(api);
    const res = await api.handle('POST', '/api/recommend', {});
    expect((res.body as { mood?: string[] }).mood).toBeUndefined();
    if (res.status === 200) expect(((run.mock.calls[0]?.[1] as { key: string }[]) ?? []).map((s) => s.key)).toEqual([]);
  });
});

it('ranks tied candidates with the locked mood, preserves missing evidence, and respects opt-out', async () => {
  const { store, api } = await open();
  const seed = song('reference', 'rock');
  const neutral = { ...song('neutral', 'pop'), tags: [] };
  const tracks = [rapNext, neutral, jazzA].map(t => ({ ...t, provenance: [{ seed: seed.key, relation: 'radio', rank: 0 }] }));
  await store.put('last_pool', { cands: tracks, seeds: [seed], related: [], settings: { adventurous: 0.3 } });
  const rank = async () => {
    const result = await api.handle('POST', '/api/rerank', {});
    const rows = (result.body as { items: { track: { key: string }; score: number; factors: Record<string, number> }[] }).items;
    return new Map(rows.map(r => [r.track.key, r]));
  };
  const before = await rank();
  await set(api, { genres: [JAZZ], locked: true });
  const after = await rank();
  expect(after.get(jazzA.key)!.score).toBeGreaterThan(before.get(jazzA.key)!.score);
  expect(after.get(rapNext.key)!.score).toBeLessThan(before.get(rapNext.key)!.score);
  expect(after.get(neutral.key)!.score).toBe(before.get(neutral.key)!.score);
  expect(after.get(jazzA.key)!.factors.mood).toBe(1);
  await api.handle('PUT', '/api/settings', { mood_queue: false });
  expect(await rank()).toEqual(before);
});

it('uses current listening during Discover but forgets it on stop and never persists it as feedback', async () => {
  const { api, store } = await open();
  await store.put('last_pool', { cands: [jazzA, rapNext], seeds: [elecNext], related: [], settings: {} });
  const rank = async () => {
    const data = (await api.handle('POST', '/api/rerank', {})).body as { items: { factors: Record<string, number> }[] };
    return data.items.some(x => x.factors.mood === 1);
  };
  const sample = (heard: number) => api.handle('POST', '/api/mood', { upcoming: [], current: { track: rap1, heard } });
  await sample(0);
  expect(await rank()).toBe(false);
  await sample(45);
  expect(await rank()).toBe(true);
  await api.handle('POST', '/api/mood', { upcoming: [] });
  expect(await rank()).toBe(false);
  expect(store.feedback()).toHaveLength(0);
});
