// PRELOAD-ORDER-001 (owner, 2026-12-10): "ensure songs in now playing queue load / preload in order, right now some
// songs in the list skipped getting preloaded and they shouldnt".
//
// The wanted set was already the first N songs in listening order, and the shell is told that order. What broke the
// loading order was the scheduler: pending work was sorted by *fewest attempts first*, so a song that failed once was
// pushed behind every song that had never been tried. On a long queue that is a permanent demotion — the song waits
// behind hundreds of fresh ones and never catches up, which is exactly a song "skipping" its preload.
//
// A retry must hold its place in the queue. Its own backoff (0 s once, then 2.5 s, 5 s, 15 s, 30 s) spaces its attempts.
// The owner's 590-song queue is now tested under "All songs" (Settings → Preload target): the default is 100, not all.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueuePreloader } from './queue-preload';
import type { Track } from '../api';

const tracks = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `t${i}`, title: `Song ${i}`, artist: 'Test' }) as Track);

function rig() {
  const states = new Map<string, string>();
  const errors = new Map<string, string>();
  const started: string[] = [];
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((f) => f());
  const library = {
    status: (u: string) => states.get(u) ?? 'unknown',
    error: (u: string) => errors.get(u) ?? null,
    subscribe: (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; },
    ensure: async (u: string) => { if (states.get(u) !== 'ready') { started.push(u); states.set(u, 'running'); } },
  };
  const loader = new QueuePreloader({
    resolve: async (t: Track) => `url:${t.key}`,
    remember: () => {},
    library,
    configure: async () => undefined,
  });
  return {
    loader, started,
    finish: (u: string) => { states.set(u, 'ready'); emit(); },
    fail: (u: string, e: string) => { states.set(u, 'missing'); errors.set(u, e); emit(); },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = () => vi.advanceTimersByTimeAsync(10);

it('keeps a failed song in its place in the queue, ahead of the songs after it (PRELOAD-ORDER-001)', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 1 });
  r.loader.update(tracks(6));
  await tick();
  expect(r.started).toEqual(['url:t0']); // one slot, so the order is unambiguous

  r.finish('url:t0'); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1']);

  // t1 hiccups. A first failure gets one quick retry (RETRY_DELAYS starts at 0), and that retry holds t1's place in the
  // queue: with the old "fewest attempts first" sort the free slot went to t2 instead, which is how a song that stumbled
  // once fell behind the rest of the list for good.
  r.fail('url:t1', 'temporary network error'); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1', 'url:t1']);

  // When it finally lands, the queue carries on in order.
  r.finish('url:t1'); await tick();
  expect(r.started.at(-1)).toBe('url:t2');
  r.loader.dispose();
});

it('retries and preloads every one of a long all-songs queue without skipping entries', { timeout: 180_000 }, async () => {
  const r = rig();
  const list = tracks(590);
  await r.loader.limits({ parallel: 1, preload: { target: 'all', count: 100 } });
  r.loader.update(list);
  await tick();
  expect(r.started).toEqual(['url:t0']);

  // A transient failure on song 1 must not demote it behind the 588 songs which are still fresh.
  r.finish('url:t0'); await tick();
  expect(r.started.at(-1)).toBe('url:t1');
  r.fail('url:t1', 'temporary network error'); await tick();
  expect(r.started.slice(-1)[0]).toBe('url:t1');
  expect(r.started.slice(-2)).toEqual(['url:t1', 'url:t1']);
  r.finish('url:t1'); await tick();

  for (let i = 2; i < list.length; i++) {
    expect(r.started.at(-1)).toBe(`url:t${i}`);
    r.finish(`url:t${i}`);
    await tick();
  }
  expect(r.started).toHaveLength(list.length + 1); // the one deliberate retry, then every queue entry once
  expect(r.started.slice(0, 4)).toEqual(['url:t0', 'url:t1', 'url:t1', 'url:t2']);
  expect(r.started.at(-1)).toBe('url:t589');
  r.loader.dispose();
});

it('loads the whole list strictly in queue order when nothing fails (PRELOAD-ORDER-001)', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 1 });
  r.loader.update(tracks(6));
  await tick();
  for (let i = 0; i < 5; i++) {
    const url = `url:t${i}`;
    r.finish(url);
    await vi.advanceTimersByTimeAsync(20);
  }
  expect(r.started).toEqual(['url:t0', 'url:t1', 'url:t2', 'url:t3', 'url:t4', 'url:t5']);
  r.loader.dispose();
});

it('a song the listener pressed still jumps the queue, because they asked for it (PRELOAD-ORDER-001)', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 1 });
  r.loader.update(tracks(6));
  await tick();
  expect(r.started).toEqual(['url:t0']);
  // Pressing a song far down the list asks for that one now: it goes in front of t1, which was next in the queue.
  r.loader.downloadAll([tracks(6)[4] as Track]);
  await tick();
  r.finish('url:t0'); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t4']);
  // The queue then resumes from its own beginning, not from the pressed song.
  r.finish('url:t4'); await tick();
  expect(r.started.at(-1)).toBe('url:t1');
  r.loader.dispose();
});
