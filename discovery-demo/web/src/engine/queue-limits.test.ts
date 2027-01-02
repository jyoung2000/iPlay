import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueuePreloader } from './queue-preload';
import type { Track } from '../api';

const tracks = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `t${i}`, title: `Song ${i}`, artist: 'Test' }) as Track);
function rig() {
  const states = new Map<string, string>();
  const listeners = new Set<() => void>();
  const started: string[] = [];
  const configure = vi.fn(async (_gb: number, _p: string[], _w: string[], _par: number) => undefined);
  const library = {
    status: (u: string) => states.get(u) ?? 'unknown',
    error: () => null,
    subscribe: (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; },
    ensure: vi.fn(async (u: string) => { started.push(u); states.set(u, 'running'); }),
  };
  const loader = new QueuePreloader({ resolve: async (t: Track) => `url:${t.key}`, library, configure });
  return { loader, states, started, configure, finish: (u: string) => { states.set(u, 'ready'); listeners.forEach(f => f()); } };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = () => vi.advanceTimersByTimeAsync(10);

it('raising the limit starts more downloads at once, without waiting for one to finish', async () => {
  const r = rig();
  r.loader.update(tracks(8)); await tick();
  expect(r.started).toHaveLength(2);
  await r.loader.limits({ parallel: 5 }); await tick();
  expect(r.started).toHaveLength(5);
  expect(r.loader.snapshot()).toMatchObject({ active: 5, parallel: 5 });
  // The native shells must be told, or their own lanes stay at the old cap.
  expect(r.configure.mock.calls.at(-1)?.[3]).toBe(5);
  r.loader.dispose();
});

it('lowering the limit never cancels work in flight; it only stops new starts', async () => {
  const r = rig();
  r.loader.update(tracks(8));
  await r.loader.limits({ parallel: 4 }); await tick();
  expect(r.started).toHaveLength(4);
  await r.loader.limits({ parallel: 1 }); await tick();
  // All four keep going — killing a download would throw away bytes already fetched.
  expect(r.loader.snapshot().active).toBe(4);
  expect(r.started).toHaveLength(4);
  r.finish('url:t0'); r.finish('url:t1'); r.finish('url:t2'); await tick();
  expect(r.started).toHaveLength(4); // still one over the new limit
  r.finish('url:t3'); await tick();
  expect(r.started).toHaveLength(5); // now under it, so one more starts
  r.loader.dispose();
});

it('a preload count fetches only the first N ahead, and the rest say why they wait', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 1, preload: { target: 'count', count: 3 } });
  r.loader.update(tracks(10)); await tick();
  for (let i = 0; i < 3; i++) { r.finish(`url:t${i}`); await tick(); }
  expect(r.started).toEqual(['url:t0', 'url:t1', 'url:t2']);
  expect(r.loader.cardOf('t2', { kept: false, percent: null }).state).toBe('ready');
  expect(r.loader.cardOf('t7', { kept: false, percent: null }).text).toBe('Queued · Outside preload target');
  // Widening the target picks the rest up without a relaunch.
  await r.loader.limits({ preload: { target: 'all', count: 3 } }); await tick();
  expect(r.started).toContain('url:t3');
  r.loader.dispose();
});

it('uses the actual native deal ahead of the background list and refills the fiftieth slot', async () => {
  const r = rig();
  const list = tracks(774);
  await r.loader.limits({parallel:1,preload:{target:'count',count:2}});
  r.loader.backgroundQueue(list);
  const deal = ['t703','t120','t700','t1','t77','t222','t701','t702','t12','t300','t441',...list.slice(500,540).map(t=>t.key),'t200'];
  r.loader.playbackWindow(deal);
  await tick();
  for (const key of deal.slice(0,51)) { r.finish('url:'+key); await tick(); }
  expect(r.started).toEqual(deal.slice(0,51).map(k=>'url:'+k));
  r.loader.playbackWindow(deal.slice(1));
  await tick();
  expect(r.started.at(-1)).toBe('url:t200');
  r.loader.playbackWindow([]);
  expect(r.loader.cardFacts('t300').inTarget).toBe(false);
  expect(r.loader.cardFacts('t0').inTarget).toBe(true);
  expect(list[0]!.key).toBe('t0');
  r.loader.dispose();
});

it('drops superseded play requests after rapid skips while keeping running jobs and explicit saves', async () => {
  const r = rig();
  const list = tracks(774);
  await r.loader.limits({ parallel: 1, preload: { target: 'count', count: 2 } });
  r.loader.backgroundQueue(list);
  const select = (i: number) => {
    r.loader.playbackWindow(list.slice(i, i + 51).map(t => t.key));
    r.loader.downloadAll([list[i]!], true);
  };
  select(0);
  await tick();
  expect(r.started).toEqual(['url:t0']);
  r.loader.downloadAll([list[135]!]);
  for (let i = 1; i <= 16; i++) select(i);
  await tick();
  expect(r.started).toEqual(['url:t0']);
  expect(r.configure.mock.calls.at(-1)?.[2]).toContain('url:t0');
  r.finish('url:t0');
  await tick();
  expect(r.started.at(-1)).toBe('url:t16');
  r.finish('url:t16');
  await tick();
  expect(r.started.at(-1)).toBe('url:t135');
  r.finish('url:t135');
  await tick();
  for (let i = 17; i <= 66; i++) {
    expect(r.started.at(-1)).toBe('url:t' + i);
    r.finish('url:t' + i);
    await tick();
  }
  expect(r.started).toHaveLength(53);
  r.loader.dispose();
});

it('reports a card as downloading with the real job percent, and kept copies as ready', async () => {
  const r = rig();
  r.loader.update(tracks(2)); await tick();
  expect(r.loader.cardOf('t0', { kept: false, percent: 37 })).toMatchObject({ state: 'downloading', text: 'Caching · 37%', progress: 37 });
  r.finish('url:t0'); await tick();
  expect(r.loader.cardOf('t0', { kept: false, percent: null })).toMatchObject({ state: 'ready', progress: 100 });
  // A kept copy is permanent and outside the cache, so it reads differently.
  expect(r.loader.cardOf('t0', { kept: true, percent: null }).keptText).toBe('Kept in Music folder');
  expect(r.loader.cardOf('unknown-key', { kept: false, percent: null }).state).toBe('queued');
  r.loader.dispose();
});
