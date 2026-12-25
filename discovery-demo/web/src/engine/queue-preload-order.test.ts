// PRELOAD-ORDER-001 (owner, 2026-12-10): "ensure songs in now playing queue load / preload in order, right now some
// songs in the list skipped getting preloaded and they shouldnt".
//
// The wanted set was already the first N songs in listening order, and the shell is told that order. What broke the
// loading order was the scheduler: pending work was sorted by *fewest attempts first*, so a song that failed once was
// pushed behind every song that had never been tried. On a long queue that is a permanent demotion — the song waits
// behind hundreds of fresh ones and never catches up, which is exactly a song "skipping" its preload.
//
// A retry must hold its place in the queue. Its own backoff (one immediate hiccup retry, then 5 s, 30 s, 2 min, 5 min) spaces its attempts.
// The owner's 590-song queue is now tested under "All songs" (Settings → Preload target): the default is 100, not all.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueuePreloader } from './queue-preload';
import type { Track } from '../api';

const tracks = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `t${i}`, title: `Song ${i}`, artist: 'Test' }) as Track);

function rig(repairOnRejection = false, serverPriority?:()=> 'wait' | 'backup' | undefined) {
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
    repairOnRejection, serverPriority,
    resolve: async (t: Track, _retry, exclude) => repairOnRejection && exclude?.length ? 'replacement' : `url:${t.key}`,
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

it('gives a fresh server plan priority, permits taps, then allows one backup and releases on disconnect',async()=>{
  let priority: 'wait'|'backup'|undefined='wait';
  const {loader,started,finish}=rig(false,()=>priority);
  const rows=tracks(5);
  await loader.limits({parallel:3});
  loader.update(rows);
  await tick();
  expect(started).toEqual([]);
  loader.downloadAll([rows[2]!],true);
  await tick();
  expect(started).toEqual(['url:t2']);
  finish('url:t2');
  priority='backup';
  await tick();
  expect(started).toEqual(['url:t2','url:t0']);
  priority=undefined;
  finish('url:t0');
  await tick();
  expect(started).toEqual(['url:t2','url:t0','url:t1','url:t3','url:t4']);
  loader.dispose();
});

it('drops an evicted linked source, repairs it once and never loops on quota eviction',async()=>{
  const rows=tracks(1), files=new Set(['old']), started:string[]=[];
  let change!:()=>void;
  const forget=vi.fn();
  const loader=new QueuePreloader({linkedSession:true,forget,
    known:()=> 'old', resolve:async()=> 'new', configure:async()=>{},
    library:{
      status:u=>files.has(u)?'ready':'missing',error:()=>null,
      subscribe:fn=>{change=fn;return ()=>{};},
      ensure:async u=>{started.push(u);files.add(u);},
    }});
  loader.update(rows);await tick();
  expect(loader.snapshot().ready).toBe(1);
  files.clear();change();await tick();
  expect(forget).toHaveBeenCalledWith(rows[0],'old');
  expect(started).toEqual(['new']);
  expect(loader.readyUrl(rows[0]!)).toBe('new');
  files.clear();change();await vi.advanceTimersByTimeAsync(60_000);
  expect(started).toEqual(['new']);
  expect(loader.snapshot().ready).toBe(0);
  loader.dispose();
});

it('supersedes an old lookup when the same queue key gets fresh Android metadata',async()=>{
  let respond!:(value:string)=>void;
  const rows=tracks(1), started:string[]=[];
  const loader=new QueuePreloader({linkedSession:true,
    resolve:t=>t.platform_id?Promise.resolve('new'):new Promise(resolve=>{respond=resolve}),
    configure:async()=>{},
    library:{status:u=>started.includes(u)?'ready':'unknown', error:()=>null,
      subscribe:()=>()=>{},ensure:async u=>{started.push(u);}}});
  loader.update(rows);await tick();
  loader.update([{...rows[0]!,platform_id:'updated'}]);await tick();
  respond('old');await tick();
  expect(started).toEqual(['new']);
  expect(loader.readyUrl(rows[0]!)).toBe('new');
  loader.dispose();
});

it('repairs a rejected Docker source immediately and only counts the replacement after confirmation', async () => {
  const r=rig(true), rows=tracks(1);
  r.loader.update(rows);
  await tick();
  r.fail('url:t0','Source unavailable.');
  await tick();
  expect(r.started).toEqual(['url:t0','replacement']);
  expect(r.loader.snapshotFor(rows).ready).toBe(0);
  r.finish('replacement');
  await tick();
  expect(r.loader.readyUrl(rows[0]!)).toBe('replacement');
  expect(r.loader.snapshotFor(rows).ready).toBe(1);
  r.loader.dispose();
});

it.each(['Source unavailable.', 'Source denied access (403).', 'Background retry deferred.'])('releases a rejected Docker source before retrying %s',async error=>{
  const r=rig();
  await r.loader.limits({parallel:1});
  r.loader.update(tracks(3));
  await tick();
  r.fail('url:t0',error);
  await tick();
  expect(r.started).toEqual(['url:t0','url:t1']);
  r.loader.dispose();
});

it('does not re-admit a rejected match and recovers it in place when the library receives it', async () => {
  const r = rig();
  const rows = tracks(1);
  r.loader.update(rows);
  await tick();
  r.fail('url:t0','Source unavailable.');
  await vi.advanceTimersByTimeAsync(6_000);
  expect(r.started).toEqual(['url:t0']);
  expect(r.loader.isReady(rows[0]!)).toBe(false);
  r.finish('url:t0');
  await tick();
  expect(r.loader.readyUrl(rows[0]!)).toBe('url:t0');
  expect(r.loader.snapshotFor(rows).ready).toBe(1);
  expect(r.started).toEqual(['url:t0']);
  r.loader.dispose();
});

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

// PRELOAD-FAIR-001: measure actual dispatch with a deterministic clock, including retry time.
it.each([1, 2])('makes progress behind unavailable tracks with %i slots', async (parallel) => {
  const start = Date.now();
  const finished: number[] = [];
  const states = new Map<string, string>();
  const listeners = new Set<() => void>();
  const loader = new QueuePreloader({
    resolve: async (t) => {
      if (Number(t.key.slice(1)) >= 6) return t.key;
      await new Promise(resolve => setTimeout(resolve, 15_000));
      return null;
    },
    configure: async () => undefined,
    library: {
      error: () => null,
      status: u => states.get(u) ?? 'unknown',
      subscribe: f => { listeners.add(f); return () => { listeners.delete(f); }; },
      ensure: async u => {
        states.set(u, 'running');
        setTimeout(() => {
          finished.push(Date.now() - start);
          states.set(u, 'ready');
          listeners.forEach(f => f());
        }, 5000);
      },
    },
  });
  await loader.limits({ parallel });
  loader.update(tracks(14));
  await vi.advanceTimersByTimeAsync(210_000);
  loader.dispose();
  console.info('preload ready ms', parallel, finished);
  expect(finished[0] ?? Infinity).toBeLessThanOrEqual(parallel === 2 ? 75_000 : 200_000);
  if (parallel === 2) expect(finished[7] ?? Infinity).toBeLessThanOrEqual(120_000);
});

it('allows a third try while fresh tracks are still waiting', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 1 });
  r.loader.update(tracks(12));
  await tick();
  r.fail('url:t0', 'temporary network error'); await tick();
  r.fail('url:t0', 'temporary network error'); await tick();
  expect(r.started.at(-1)).toBe('url:t1');
  await vi.advanceTimersByTimeAsync(5100);
  r.finish('url:t1'); await tick();
  expect(r.started.at(-1)).toBe('url:t0');
  r.loader.dispose();
});

it('matches sources in parallel but starts downloads in row order even if later rows resolve first', async () => {
  const release = new Map<string, (url: string) => void>();
  const starts: string[] = [];
  const loader = new QueuePreloader({
    resolve: t => new Promise(done => { release.set(t.key, done); }),
    configure: async () => undefined,
    library: {
      error: () => null, subscribe: () => () => {},
      status: url => starts.includes(url) ? 'running' : 'unknown',
      ensure: async url => {
        if (url === 't0') await new Promise(r => setTimeout(r, 50));
        starts.push(url);
      },
    },
  });
  await loader.limits({ parallel: 3 });
  loader.update(tracks(4));
  await tick();
  expect([...release.keys()]).toEqual(['t0','t1','t2']);
  release.get('t2')!('t2');
  release.get('t1')!('t1');
  await tick();
  expect(starts).toEqual([]);
  release.get('t0')!('t0');
  await vi.advanceTimersByTimeAsync(100);
  expect(starts).toEqual(['t0','t1','t2']);
  loader.dispose();
});

it('never starts a removed row and does not leave a later row behind its unresolved lookup', async () => {
  const started: string[] = [];
  const loader = new QueuePreloader({
    resolve: t => t.key === 't0' ? new Promise(() => {}) : Promise.resolve(t.key),
    configure: async () => undefined,
    library: {
      error: () => null, subscribe: () => () => {},
      status: url => started.includes(url) ? 'running' : 'unknown',
      ensure: async url => { started.push(url); },
    },
  });
  const list = tracks(3);
  loader.update(list);
  await tick();
  loader.update(list.slice(1));
  await tick();
  expect(started).toEqual(['t1', 't2']);
  loader.dispose();
});

it('releases later rows after a stalled match and still admits the late song once', async () => {
  let first!: (url: string) => void;
  const started: string[] = [];
  const loader = new QueuePreloader({
    resolve: t => t.key === 't0' ? new Promise(done => { first = done; }) : Promise.resolve(t.key),
    configure: async () => undefined,
    library: {
      error: () => null, subscribe: () => () => {},
      status: url => started.includes(url) ? 'running' : 'unknown',
      ensure: async url => { started.push(url); },
    },
  });
  loader.update(tracks(3));
  await vi.advanceTimersByTimeAsync(3900);
  expect(started).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(started).toEqual(['t1']);
  first('t0');
  await tick();
  expect(started).toEqual(['t1','t0']);
  loader.dispose();
});

it('accepts 237 linked rows past the first 59 during a stalled lookup without downloading confirmed matches',async()=>{
  const list = tracks(237);
  const hints = new Map(list.slice(1,60).map(t=>[t.key,'url:'+t.key]));
  const started:string[]=[];
  let first!:(url:string)=>void;
  let notify!:(before:ReadonlyMap<string,string>)=>void;
  const loader = new QueuePreloader({
    linked:t=>hints.get(t.key)??null,
    streamable:k=>hints.has(k),
    onLinkedChange:fn=>{notify=fn;return ()=>{};},
    resolve:t=>t.key==='t0'?new Promise(done=>{first=done;}):Promise.resolve('url:'+t.key),
    configure:async()=>undefined,
    library:{
      subscribe:()=>()=>{}, error:()=>null,
      status:url=>started.includes(url)?'running':'unknown',
      ensure:async url=>{started.push(url);},
    },
  });
  await loader.limits({parallel:2,preload:{target:'all',count:100}});
  loader.update(list);
  await tick();
  expect(loader.snapshot().ready).toBe(59);
  expect(started).toEqual([]);
  // The next unheld row is admitted in queue order after the head's grace period.
  await vi.advanceTimersByTimeAsync(4100);
  expect(started).toEqual(['url:t60']);
  const before = new Map(hints);
  for(const t of list) hints.set(t.key,'url:'+t.key);
  notify(before);
  first('url:obsolete');
  await tick();
  expect(started).toEqual(['url:t60']);
  expect(loader.snapshot()).toMatchObject({total:237,ready:237,active:0,queued:0});
  expect(loader.sourceHint(list[0]!)).toBe('url:t0');
  expect(loader.hasWork()).toBe(false);
  loader.dispose();
});

it('checks the visible order again if a queue edit arrives during native configuration', async () => {
  let resume!: () => void;
  const started: string[] = [];
  let held = false;
  const loader = new QueuePreloader({
    resolve: async t => t.key,
    configure: async (_gb, _protected, wanted) => {
      if (!held && wanted.length) { held = true; await new Promise<void>(r => { resume = r; }); }
    },
    library: {
      error: () => null, subscribe: () => () => {},
      status: url => started.includes(url) ? 'running' : 'unknown',
      ensure: async url => { started.push(url); },
    },
  });
  const list = tracks(2);
  loader.update(list);
  await tick();
  loader.update([...list].reverse());
  resume();
  await tick();
  expect(started).toEqual(['t1', 't0']);
  loader.dispose();
});

it('releases a hung single slot and ignores its stale result after the deadline', async () => {
  let finish!: (url: string) => void;
  const started: string[] = [];
  const loader = new QueuePreloader({
    resolve: t => t.key === 't0' ? new Promise(r => { finish = r; }) : Promise.resolve(t.key),
    configure: async () => undefined,
    library: {
      error: () => null, subscribe: () => () => {},
      status: url => started.includes(url) ? 'running' : 'unknown',
      ensure: async url => { started.push(url); },
    },
  });
  await loader.limits({ parallel: 1 });
  loader.update(tracks(2));
  await vi.advanceTimersByTimeAsync(20_100);
  finish('stale');
  await tick();
  expect(started).toEqual(['t1']);
  expect(loader.sourceHint(tracks(1)[0]!)).toBeNull();
  loader.dispose();
});
