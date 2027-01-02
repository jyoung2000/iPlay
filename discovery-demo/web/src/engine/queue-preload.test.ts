import { withGridPreloads } from './queue-context';
import { nativeHttpPort, phoneTimer } from './native-http';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LOOK_BUDGET_MS, QueuePreloader } from './queue-preload';
import { youtubeAgeRefusal } from './source-failure';
import type { Track } from '../api';

const tracks = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `t${i}`, title: `Song ${i}`, artist: 'Test' }) as Track);
function rig(capacity?: () => Promise<{ bytes: number; limit: number }>, savedExpired = new Set<string>(), ageFailover = false) {
  const states = new Map<string, string>();
  const errors = new Map<string, string>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(f => f());
  const started: string[] = [];
  const configure = vi.fn(async (_gb: number, _protected: string[], _wanted: string[], _parallel: number) => undefined);
  const resolve = vi.fn(async (t: Track, _retry?: boolean, _exclude?: readonly string[], avoidYouTube?: boolean): Promise<string | null> =>
    avoidYouTube ? 'https://soundcloud.com/artist/matching-track' : `url:${t.key}`);
  const remember = vi.fn();
  const library = {
    status: (u: string) => states.get(u) ?? 'unknown',
    error: (u: string) => errors.get(u) ?? null,
    subscribe: (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; },
    ensure: vi.fn(async (u: string, _label: string, _retry: boolean, background: boolean) => {
      expect(background).toBe(true);
      if (states.get(u) !== 'ready') { started.push(u); states.set(u, 'running'); }
    }),
  };
  const loader = new QueuePreloader({ resolve, remember, library, configure, capacity,
    ...(ageFailover ? { avoidYouTube: (_t, url, error) => youtubeAgeRefusal(url, error) } : {}),
    expiredKeys: () => [...savedExpired], rememberExpired: (key, expired) => { if (expired) savedExpired.add(key); else savedExpired.delete(key); } });
  return { loader, states, started, configure, resolve, remember, savedExpired, library, finish: (u: string) => { states.set(u, 'ready'); emit(); }, fail: (u: string, e: string) => { states.set(u, 'missing'); errors.set(u, e); emit(); } };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = () => vi.advanceTimersByTimeAsync(10);

it('keeps a shared target exact through a gap and never gives a later hit the missing slot',async()=>{
  const r=rig();
  const rows=tracks(8);
  await r.loader.limits({parallel:2,preload:{target:'count',count:3,shared:true}});
  r.loader.update(rows);
  r.loader.playbackWindow(['t1','t4','t2','t6']);
  r.finish('url:t6');
  await tick();
  r.fail('url:t1','No connection');
  await tick();
  r.fail('url:t1','No connection');
  await tick();
  expect(rows.filter(t=>r.loader.cardFacts(t.key).inTarget).map(t=>t.key)).toEqual(['t1','t2','t4']);
  expect(r.started.every(u=>['url:t1','url:t2','url:t4'].includes(u))).toBe(true);
  expect(r.configure.mock.calls.at(-1)?.[2]).not.toContain('url:t6');
  await r.loader.limits({preload:{target:'count',count:0,shared:true}});
  expect(r.loader.mayFill(50)).toBe(true);
  expect(rows.some(t => r.loader.cardFacts(t.key).inTarget)).toBe(false);
  await r.loader.limits({preload:{target:'count',count:2}});
  expect(r.loader.mayFill(50)).toBe(false);
  r.loader.dispose();
});

it.each(['queue','playlist'])('retries the only timed-out link after a temporary exclusion in a %s',async kind=>{
  const r=rig();
  r.resolve.mockImplementation(async (t,_retry,exclude)=>exclude?.includes('url:'+t.key)?null:'url:'+t.key);
  if(kind==='queue')r.loader.update(tracks(2));else r.loader.downloadAll(tracks(2));
  await tick();
  r.finish('url:t1');
  r.fail('url:t0','Network timeout.');await tick();
  r.fail('url:t0','Network timeout.');await tick();
  expect(r.started).toEqual(['url:t0','url:t1','url:t0']);
  await vi.advanceTimersByTimeAsync(5000);
  expect(r.started).toEqual(['url:t0','url:t1','url:t0','url:t0']);
  r.finish('url:t0');await tick();
  expect(r.loader.snapshotFor(tracks(2))).toMatchObject({ready:2,retrying:0});
  r.loader.dispose();
});

it('honors the server deadline while looking for a different upload and automatically resumes',async()=>{
  const r=rig(),url='https://soundcloud.com/example/one',until=Date.now()+45_000;
  const resolve=vi.fn(async (_t:Track,_retry?:boolean,exclude?:readonly string[])=>exclude?.includes(url)?null:url);
  const loader=new QueuePreloader({library:{...r.library,retryAt:()=>until},configure:r.configure,resolve});
  loader.downloadAll(tracks(1));await tick();
  r.fail(url,'Background retry deferred.');
  await vi.advanceTimersByTimeAsync(44_980);
  expect(r.started).toEqual([url]);
  expect(resolve.mock.calls.some(args=>args[2]?.includes(url))).toBe(true);
  await vi.advanceTimersByTimeAsync(20);
  expect(r.started).toEqual([url,url]);
  r.finish(url);await tick();
  expect(loader.snapshotFor(tracks(1)).ready).toBe(1);
  loader.dispose();r.loader.dispose();
});

it('streams verified phone matches without duplicate transfers and honors a manual download',async()=>{
  const r=rig();
  const loader=new QueuePreloader({resolve:r.resolve,library:r.library,configure:r.configure,
    linked:t=>'url:'+t.key,streamable:k=>k==='t0'});
  const songs=tracks(2);
  loader.update(songs);
  await tick();
  expect(r.started).toEqual(['url:t1']);
  expect(loader.snapshotFor(songs)).toMatchObject({ready:1,active:1});
  expect(loader.cardOf('t0',{kept:false,percent:null})).toMatchObject({state:'ready',text:'Ready to stream from jPlay'});
  expect(loader.isReady(songs[0]!)).toBe(false);
  loader.downloadAll([songs[0]!],true);
  await tick();
  expect(r.started).toEqual(['url:t1']);
  loader.downloadAll([songs[0]!]);
  await tick();
  expect(r.started).toContain('url:t0');
  expect(r.library.ensure).toHaveBeenCalledWith('url:t0',expect.any(String),true,true,true);
  loader.dispose(); r.loader.dispose();
});
it('a Docker hit while a tap waits for the download lane supersedes that playback request',async()=>{
  const r=rig();
  let match:string|null=null;
  let notify!:(before:ReadonlyMap<string,string>)=>void;
  const loader=new QueuePreloader({resolve:r.resolve,library:r.library,configure:r.configure,
    linked:()=>match,streamable:()=>!!match,onLinkedChange:fn=>{notify=fn;return ()=>{};}});
  const songs=tracks(1);
  loader.downloadAll(songs,true);
  match='url:t0';
  notify(new Map());
  await tick();
  expect(r.library.ensure).not.toHaveBeenCalled();
  expect(loader.snapshotFor(songs)).toMatchObject({ready:1,bulkActive:false});
  loader.dispose(); r.loader.dispose();
});

it.each(['Video unavailable','Temporary network failure'])('replaces a failed first-row hint on startup after %s', async error=>{
  const r=rig();
  r.fail('url:stale',error);
  const loader=new QueuePreloader({resolve:r.resolve,library:r.library,configure:r.configure,known:()=> 'url:stale'});
  loader.update(tracks(1));
  await tick();
  expect(r.started).toEqual(['url:t0']);
  if (error==='Video unavailable') expect(r.resolve.mock.calls[0]?.[2]).toContain('url:stale');
  loader.dispose(); r.loader.dispose();
});

it('dispatches remembered links in queue order without waiting on fresh source searches', async()=>{
  const r=rig();
  const loader=new QueuePreloader({resolve:r.resolve,library:r.library,configure:r.configure,known:t=>'url:'+t.key});
  loader.update(tracks(2));
  await tick();
  expect(r.started).toEqual(['url:t0','url:t1']);
  expect(r.resolve).not.toHaveBeenCalled();
  loader.dispose(); r.loader.dispose();
});
it('gets both grids ready before a tap and keeps cached tracks through a refresh',async()=>{
  const r=rig();
  const pool=tracks(170);
  const queue=pool.slice(0,150), quick=pool.slice(150,159), releases=pool.slice(159,168);
  await r.loader.limits({parallel:1,preload:{target:'count',count:68}});
  r.loader.update(withGridPreloads(queue,quick,releases));
  await tick();
  for(let i=0;i<68;i++){
    expect(r.started).toHaveLength(i+1);
    r.finish(r.started[i]!);
    await tick();
  }
  expect([...quick,...releases].every(t=>r.loader.isReady(t))).toBe(true);
  r.loader.update(withGridPreloads(queue,[pool[168]!,...quick.slice(1)],releases));
  await tick();
  expect(r.started.at(-1)).toBe('url:t168');
  expect(r.started).toHaveLength(69);
  expect(releases.every(t=>r.loader.isReady(t))).toBe(true);
  r.loader.dispose();
});

it('persists a timed-out discovery song across relaunch and allows an explicit retry', async () => {
  const saved = new Set<string>();
  const first = rig(undefined, saved);
  first.resolve.mockResolvedValue(null);
  first.loader.update(tracks(1)); await tick();
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 2500);
  expect(saved).toContain('t0');
  first.loader.dispose();
  const relaunched = rig(undefined, saved);
  expect(relaunched.loader.expiredKeys()).toContain('t0');
  relaunched.loader.update(tracks(1)); await tick();
  expect(relaunched.resolve).not.toHaveBeenCalled();
  relaunched.loader.downloadAll(tracks(1)); await tick();
  expect(saved).not.toContain('t0');
  expect(relaunched.resolve).toHaveBeenCalled();
  relaunched.loader.dispose();
});

it('backs off before retrying a missing source', async () => {
  const r = rig();
  r.resolve.mockResolvedValueOnce(null);
  r.loader.update(tracks(1)); await tick();
  expect(r.started).toEqual([]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(r.started).toEqual(['url:t0']);
  expect(r.resolve).toHaveBeenLastCalledWith(tracks(1)[0], true, undefined);
  r.loader.dispose();
});

it('backs off then replaces an explicitly unavailable link rather than downloading it twice', async () => {
  const r = rig();
  r.resolve.mockResolvedValueOnce('url:dead').mockResolvedValue('url:alternative');
  r.loader.update(tracks(1)); await tick();
  r.fail('url:dead', 'Requested format is not available'); await tick();
  expect(r.started).toEqual(['url:dead']);
  await vi.advanceTimersByTimeAsync(5000);
  expect(r.started).toEqual(['url:dead', 'url:alternative']);
  expect(r.resolve).toHaveBeenLastCalledWith(tracks(1)[0], true, ['url:dead']);
  r.loader.dispose();
});

it.each(['reconnect', 'download all'])('%s bypasses cached misses immediately without duplicating active work', async mode => {
  const r = rig(); r.resolve.mockResolvedValue(null);
  r.loader.update(tracks(1)); await tick();
  r.resolve.mockResolvedValue('url:recovered');
  if (mode === 'reconnect') r.loader.retryFailed();
  else r.loader.downloadAll(tracks(1));
  await tick();
  expect(r.resolve).toHaveBeenLastCalledWith(tracks(1)[0], true, undefined);
  expect(r.started).toEqual(['url:recovered']);
  r.loader.retryFailed(); await tick();
  expect(r.started).toEqual(['url:recovered']);
  r.loader.dispose();
});

it('limits fast failures to bounded attempts rather than spinning at zero delay', async () => {
  const r = rig(); r.resolve.mockResolvedValue(null);
  r.loader.update(tracks(1)); await tick();
  expect(r.resolve).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(r.resolve).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(58_000);
  expect(r.resolve).toHaveBeenCalledTimes(3); // 0, 5, 35 seconds
  r.loader.dispose();
});

it('keeps maintaining the cache every ~2-3s with no library event at all', async () => {
  // Owner: loading must retry and listened songs must be unloaded "continuously every 2-3 seconds".
  // Nothing here fires a library notification, so a purely event-driven loader goes silent.
  const r = rig(async () => ({ bytes: 10, limit: 1000 }));
  r.loader.update(tracks(3)); await tick();
  const configures = r.configure.mock.calls.length;
  await vi.advanceTimersByTimeAsync(3000);
  expect(r.configure.mock.calls.length).toBeGreaterThan(configures);
  // And it keeps going, rather than firing once.
  const second = r.configure.mock.calls.length;
  await vi.advanceTimersByTimeAsync(3000);
  expect(r.configure.mock.calls.length).toBeGreaterThan(second);
  r.loader.dispose();
});

it('starts a due source retry within ~2-3s of it coming due, with no library event', async () => {
  // The next short backoff must wake without a library event.
  const r = rig();
  r.resolve.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  r.loader.update(tracks(1)); await tick();
  expect(r.loader.snapshot()).toMatchObject({ failed: 1 });
  const before = r.resolve.mock.calls.length;
  // 5s backoff. Nothing notifies the library in this window.
  await vi.advanceTimersByTimeAsync(5000);
  expect(r.resolve.mock.calls.length).toBeGreaterThan(before);
  await vi.advanceTimersByTimeAsync(30000);
  expect(r.started).toContain('url:t0');
  r.loader.dispose();
});

it('applies Android startup limits and cache size in one write before the first preload', async () => {
  const r = rig();
  await Promise.all([
    r.loader.limits({ parallel: 1, preload: { target: 'count', count: 0 } }),
    r.loader.protect(4),
  ]);
  expect(r.configure).toHaveBeenCalledTimes(1);
  expect(r.configure).toHaveBeenCalledWith(4, [], [], 1);
  expect(r.started).toEqual([]);
  r.loader.dispose();
});

it('stops all maintenance once disposed', async () => {
  const r = rig(async () => ({ bytes: 10, limit: 1000 }));
  r.loader.update(tracks(2)); await tick();
  r.loader.dispose();
  const after = r.configure.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(r.configure.mock.calls.length).toBe(after);
});

it('tells the shell the new priority order when the listener advances within the same list', async () => {
  // Rolling cache: as the song advances, the songs still to come must outrank the ones already
  // played, or the shell evicts what is about to play to keep what just finished.
  const r = rig(); const list = tracks(6);
  r.loader.update(list); await tick();
  for (let i = 0; i < 6; i++) { r.finish(`url:t${i}`); await tick(); }
  const before = r.configure.mock.calls.length;
  // Same six songs, listener has moved to t3 — identical set, different order only.
  r.loader.update([list[3]!, list[4]!, list[5]!, list[0]!, list[1]!, list[2]!]); await tick();
  expect(r.configure.mock.calls.length).toBeGreaterThan(before);
  expect(r.configure.mock.calls.at(-1)?.[2]).toEqual(['url:t3', 'url:t4', 'url:t5', 'url:t0', 'url:t1', 'url:t2']);
  r.loader.dispose();
});

it('drains the ENTIRE list with two parallel background slots, without needing playback', async () => {
  const r = rig(); r.loader.update(tracks(11)); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1']);
  for (let i = 0; i < 11; i++) { r.finish(`url:t${i}`); await tick(); }
  expect(new Set(r.started).size).toBe(11);
  expect(r.loader.snapshot()).toMatchObject({ total: 11, ready: 11, active: 0 });
  r.loader.dispose();
});
it('states the chosen slot count to the shell even when it matches this loader own default (PARALLEL-STATE-001)', async () => {
  const r = rig();
  const before = r.configure.mock.calls.length;
  // This loader defaults to two slots and a phone's shell defaults to one, so an explicit two that "did not
  // change" the loader still has to reach the shell: otherwise the phone preloads one song at a time.
  await r.loader.limits({ parallel: 2 });
  expect(r.configure.mock.calls.length).toBe(before + 1);
  expect(r.configure.mock.calls.at(-1)?.[3]).toBe(2);
  r.loader.dispose();
});
it('gives the song the listener chose a freed slot ahead of the queue behind it (DL-FAST-002)', async () => {
  const r = rig(); r.loader.update(tracks(9)); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1']);
  // A press on the ninth row while both slots are busy: when one frees, that song starts, not the next in line.
  r.loader.downloadAll([tracks(9)[8]!]); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1']);
  r.finish('url:t0'); await tick();
  expect(r.started).toContain('url:t8');
  expect(r.started).not.toContain('url:t2');
  r.loader.dispose();
});
it('batches confirmed ready hints from one pump instead of one storage update per file', async () => {
  const r = rig();
  const batch = vi.fn();
  const loader = new QueuePreloader({library:r.library,resolve:r.resolve,configure:r.configure,remember:r.remember,rememberMany:batch});
  loader.update(tracks(3)); await tick();
  r.finish('url:t0'); r.finish('url:t1'); await tick();
  expect(batch).toHaveBeenCalledWith(expect.arrayContaining([{key:'t0',url:'url:t0'}, {key:'t1',url:'url:t1'}]));
  expect(r.remember).not.toHaveBeenCalled();
  loader.dispose(); r.loader.dispose();
});
it('records a source hint only after the native library reports a complete file', async () => {
  const r = rig();
  r.loader.update(tracks(1)); await tick();
  expect(r.remember).not.toHaveBeenCalled(); // resolving and downloading are not ready
  r.finish('url:t0'); await tick();
  expect(r.remember).toHaveBeenCalledWith(tracks(1)[0], 'url:t0');
  r.loader.dispose();
});
it('reuses ready files, deduplicates keys and never makes a blob for background tracks', async () => {
  const r = rig(); r.states.set('url:t0', 'ready');
  r.loader.update([...tracks(4), ...tracks(2)]); await tick();
  expect(r.started).not.toContain('url:t0');
  expect(r.loader.snapshot().total).toBe(4);
  expect(r.configure.mock.calls.at(-1)?.[2]).toContain('url:t0');
  r.loader.dispose();
});
it('removed items stop being scheduled; newly appended items are picked up', async () => {
  const r = rig(); r.loader.update(tracks(9)); await tick();
  r.loader.update([tracks(9)[8]!]); await tick();
  expect(r.started).toContain('url:t8');
  expect(r.started).not.toContain('url:t2');
  r.finish('url:t8'); await tick();
  expect(r.loader.snapshot()).toMatchObject({ total: 1, ready: 1 });
  r.loader.dispose();
});
it('configures the full wanted set separately from live deck protection', async () => {
  const r = rig(); r.loader.update(tracks(5)); await tick();
  for (let i = 0; i < 5; i++) { r.finish(`url:t${i}`); await tick(); }
  await r.loader.protect(2, ['url:t4']);
  expect(r.configure).toHaveBeenLastCalledWith(2, ['url:t4'], expect.arrayContaining(['url:t0', 'url:t4']), 2);
  expect(r.configure.mock.calls.at(-1)?.[2]).toHaveLength(5);
  r.loader.dispose();
});
it('does not endlessly evict and re-download when the list exceeds the cache budget', async () => {
  const r = rig(); r.loader.update(tracks(7)); await tick();
  r.fail('url:t0', 'Cache limit cannot fit this song without removing a protected song.'); await tick();
  r.finish('url:t1'); await vi.advanceTimersByTimeAsync(120_000);
  expect(r.started).toHaveLength(2);
  expect(r.loader.snapshot().blocked).toBe(true);
  await r.loader.protect(3, []); await tick();
  expect(r.started.length).toBeGreaterThan(2);
  r.loader.dispose();
});
it('retries immediately then backs off with a five-minute cap while continuing other songs', async () => {
  const r = rig(); r.loader.update(tracks(3)); await tick();
  r.finish('url:t1'); await tick(); r.finish('url:t2'); await tick();
  r.fail('url:t0', 'Network disconnected'); await tick();
  expect(r.started).toHaveLength(4); // first retry has no deliberate delay
  for (const delay of [5000, 30_000, 120_000, 300_000]) {
    const count = r.started.length;
    r.fail('url:t0', 'Network disconnected'); await tick();
    await vi.advanceTimersByTimeAsync(delay - 20);
    expect(r.started).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(20);
    expect(r.started).toHaveLength(count + 1);
  }
  r.finish('url:t0'); await tick();
  expect(r.loader.snapshot()).toMatchObject({ ready: 3, failed: 0, active: 0 });
  r.loader.dispose();
});

it('retries a missing source without clicks and bypasses negative resolution caches', async () => {
  const r = rig(); r.resolve.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  r.loader.update(tracks(1)); await tick();
  expect(r.resolve).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(r.resolve).toHaveBeenCalledTimes(2);
  expect(r.loader.snapshot()).toMatchObject({ failed: 1, queued: 0 });
  await vi.advanceTimersByTimeAsync(29900);
  // The third argument is the dead-link list (SOURCE-SWAP-001); nothing has failed to DOWNLOAD
  // here — the source never resolved — so there is no link to exclude yet.
  expect(r.resolve).toHaveBeenLastCalledWith(tracks(1)[0], true, undefined);
  expect(r.resolve).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(100);
  expect(r.started).toEqual(['url:t0']);
  r.finish('url:t0'); await tick();
  expect(r.loader.snapshot()).toMatchObject({ ready: 1, failed: 0 });
  r.loader.dispose();
});
it('routes every cache-config through the preloader, so no caller silently cancels list downloads', async () => {
  // The shells cancel any queued cache job whose URL is absent from `wanted`. A direct
  // dl.cacheConfig(gb, protected) call therefore wipes the whole list prefetch; it must go
  // through QueuePreloader.protect, which always resends the full wanted set.
  const fs = await import('node:fs/promises');
  for (const f of ['../Player.tsx', '../Settings.tsx', '../App.tsx', '../Downloads.tsx']) {
    const src = await fs.readFile(new URL(f, import.meta.url), 'utf8').catch(() => '');
    expect(src, `${f} must not call dl.cacheConfig directly`).not.toMatch(/\bdl\.cacheConfig\s*\(/);
  }
});
it('ignores a stale source resolution after replacing the list', async () => {
  const r = rig(); let done!: (u: string) => void;
  r.resolve.mockImplementationOnce(() => new Promise<string>(f => { done = f; }));
  r.loader.update(tracks(1)); await tick();
  r.loader.update([]); done('url:t0'); await tick();
  expect(r.started).toEqual([]); expect(r.loader.snapshot().total).toBe(0);
  r.loader.dispose();
});

// Explicit list requests do not replace the global automatic queue or its settings.
it('downloads a deduplicated requested list beyond count, with live list-specific readiness', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 2, preload: { target: 'count', count: 1 } });
  r.loader.update(tracks(5)); await tick();
  expect(r.started).toEqual(['url:t0']);
  r.loader.downloadAll([...tracks(4), ...tracks(2)]); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1']);
  expect(r.loader.snapshotFor(tracks(4))).toMatchObject({ total: 4, ready: 0, active: 2 });
  for (let i = 0; i < 4; i++) {
    r.finish(`url:t${i}`);
    expect(r.loader.snapshotFor(tracks(4)).ready).toBe(i + 1);
    await tick();
  }
  expect(r.started).toEqual(['url:t0', 'url:t1', 'url:t2', 'url:t3']);
  expect(r.loader.snapshotFor([...tracks(4), ...tracks(2)])).toMatchObject({ total: 4, ready: 4 });
  r.states.set('url:t2', 'missing');
  expect(r.loader.snapshotFor(tracks(4)).ready).toBe(3);
  expect(r.loader.snapshot().ready).toBe(3);
  expect(r.loader.cardOf('t2', { kept: false, percent: null }).state).not.toBe('ready');
  r.loader.update(tracks(6)); await tick();
  expect(r.started).not.toContain('url:t4');
  expect(r.started).not.toContain('url:t5');
  r.loader.dispose();
});

it('captures manual requests across automatic navigation and exposes list-scoped bulkActive', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 1, preload: { target: 'count', count: 1 } });
  r.loader.downloadAll(tracks(3)); await tick();
  r.loader.update([tracks(8)[7]!]); await tick();
  expect(r.loader.snapshotFor(tracks(3))).toMatchObject({ total: 3, bulkActive: true });
  expect(r.loader.snapshotFor([tracks(8)[7]!])).toMatchObject({ total: 1, bulkActive: false });
  for (let i = 0; i < 3; i++) { r.finish(`url:t${i}`); await tick(); }
  expect(r.loader.snapshotFor(tracks(3))).toMatchObject({ ready: 3, bulkActive: false });
  expect(r.started).toEqual(expect.arrayContaining(['url:t0', 'url:t1', 'url:t2']));
  r.loader.dispose();
});

it('does not refill an evicted completed song until explicitly requested again', async () => {
  const r = rig(); r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick();
  r.fail('url:t0', ''); await tick();
  expect(r.loader.snapshotFor(tracks(1)).ready).toBe(0);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(r.started).toEqual(['url:t0']);
  r.loader.downloadAll(tracks(1)); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t0']);
  r.loader.dispose();
});

it('keeps the GB quota authoritative for manual lists and distinguishes blocked from failed', async () => {
  const r = rig(); await r.loader.protect(0.5, ['playing']);
  await r.loader.limits({ parallel: 1, preload: { target: 'count', count: 1 } });
  r.loader.downloadAll(tracks(4)); await tick();
  r.fail('url:t0', 'Cache limit cannot fit this song'); await tick();
  expect(r.loader.snapshotFor(tracks(4))).toMatchObject({ blocked: true, bulkActive: false, ready: 0, failed: 0 });
  r.loader.downloadAll(tracks(4)); await tick();
  expect(r.started).toEqual(['url:t0']);
  expect(r.configure).toHaveBeenLastCalledWith(0.5, ['playing'], expect.any(Array), 1);
  await r.loader.protect(2, ['playing']); await tick();
  expect(r.started).toHaveLength(2);
  r.loader.dispose();
});

it('refills an evicted song when the listener raises the cache limit', async () => {
  // Parking an evicted song stops fill/evict churn, but a bigger cache is a new instruction:
  // the song fitted nowhere before and fits now, so the list must finish filling itself.
  const r = rig(); r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick();
  r.fail('url:t0', ''); await tick();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(r.started).toEqual(['url:t0']);
  await r.loader.protect(4, []); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t0']);
  r.loader.dispose();
});

it('coalesces cache updates stalled behind a slow writer and recovers with the latest protection', async () => {
  const r = rig();
  let reject!: (e: Error) => void;
  r.configure.mockImplementationOnce(() => new Promise<undefined>((_,no) => { reject = no; }));
  const initial = r.loader.protect(1, ['old']).catch(e => e.message);
  await tick();
  const burst = Array.from({length:80}, (_,i)=>r.loader.protect(2,['song:'+i]));
  const limit = r.loader.limits({parallel:5});
  expect(r.configure).toHaveBeenCalledTimes(1);
  reject(new Error('The downloader did not answer.'));
  await Promise.all([...burst,limit]);
  expect(await initial).toContain('downloader');
  expect(r.configure).toHaveBeenCalledTimes(2);
  expect(r.configure).toHaveBeenLastCalledWith(2,['song:79'],[],5);
  r.loader.update(tracks(2));
  await tick();
  expect(r.started).toEqual(['url:t0','url:t1']);
  r.loader.dispose();
});

it('serializes bulk, protection and limits through the same config writer', async () => {
  const r = rig(); let active = 0; let maximum = 0;
  r.configure.mockImplementation(async () => {
    maximum = Math.max(maximum, ++active);
    await new Promise<void>(resolve => setTimeout(resolve, 2));
    active--;
  });
  r.loader.downloadAll(tracks(3));
  const protectedConfig = r.loader.protect(2, ['playing']);
  const limitsConfig = r.loader.limits({ parallel: 1 });
  await vi.advanceTimersByTimeAsync(100);
  await Promise.all([protectedConfig, limitsConfig]);
  expect(maximum).toBe(1);
  expect(r.started).toEqual(['url:t0']);
  expect(r.configure).toHaveBeenLastCalledWith(2, ['playing'], ['url:t0'], 1);
  r.loader.dispose();
});

const MiB = 1024 * 1024;
it('does not let a removed quota-blocked entry stop the new queue', async () => {
  const r = rig(async () => ({ bytes: 0, limit: 100 * MiB }));
  r.loader.update(tracks(1)); await tick();
  r.fail('url:t0', 'Cache limit cannot fit'); await tick();
  r.loader.update([tracks(2)[1]!]); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1']);
  expect(r.loader.snapshot().blocked).toBe(false);
  r.loader.dispose();
});

it.each(['disposed', 'removed', 'outside COUNT'])('does not retry a failed source once %s', async mode => {
  const r = rig(); r.resolve.mockResolvedValue(null);
  r.loader.update(tracks(1)); await tick();
  if (mode === 'disposed') r.loader.dispose();
  else if (mode === 'removed') r.loader.update([]);
  else {
    r.states.set('url:t1', 'ready');
    r.resolve.mockResolvedValue('url:t1');
    r.loader.update([tracks(2)[1]!, tracks(1)[0]!]);
    await r.loader.limits({ preload: { target: 'count', count: 1 } });
  }
  await vi.advanceTimersByTimeAsync(1_000_000);
  expect(r.resolve.mock.calls.filter(([track]) => track.key === 't0')).toHaveLength(1); // removed before first retry
  expect(r.started).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  r.loader.dispose();
});

it('preempts future retry timers on notifications without duplicate starts', async () => {
  const r = rig(); r.resolve.mockImplementation(async t => t.key === 't0' ? null : `url:${t.key}`);
  r.loader.update(tracks(3)); await tick();
  expect(r.started).toEqual(['url:t1', 'url:t2']);
  r.finish('url:t1'); r.finish('url:t1'); await tick();
  expect(r.loader.snapshot()).toMatchObject({ ready: 1, active: 1, failed: 1 });
  r.loader.update(tracks(4)); await tick();
  expect(r.started).toEqual(['url:t1', 'url:t2', 'url:t3']);
  await vi.advanceTimersByTimeAsync(5000);
  expect(r.resolve).toHaveBeenCalledTimes(4); // t0 failed once, then waits while both slots are busy
  r.resolve.mockImplementation(async t => `url:${t.key}`);
  r.finish('url:t2'); await tick();
  expect(r.started).toEqual(['url:t1', 'url:t2', 'url:t3', 'url:t0']);
  r.loader.dispose();
});

it('rechecks COUNT after an in-flight resolution before starting a download', async () => {
  const r = rig(); let release!: (url: string) => void;
  r.resolve.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  r.loader.update(tracks(1)); await tick();
  r.states.set('url:t1', 'ready');
  r.loader.update([tracks(2)[1]!, tracks(1)[0]!]);
  await r.loader.limits({ preload: { target: 'count', count: 1 } });
  release('url:t0'); await tick();
  expect(r.started).toEqual([]);
  r.loader.dispose();
});

it('keeps one-shot manual requests retrying outside COUNT until ready', async () => {
  const r = rig(); r.resolve.mockResolvedValueOnce(null);
  await r.loader.limits({ preload: { target: 'count', count: 1 } });
  r.loader.downloadAll(tracks(1)); await tick();
  r.loader.update([]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(r.started).toEqual(['url:t0']);
  r.finish('url:t0'); await tick();
  r.fail('url:t0', ''); await vi.advanceTimersByTimeAsync(600_000);
  expect(r.started).toHaveLength(1);
  r.loader.dispose();
});

it.each(['disposed', 'removed', 'outside COUNT'])('ignores a slow single-flight capacity result after %s', async mode => {
  let release!: (value: { bytes: number; limit: number }) => void;
  const capacity = vi.fn(() => new Promise<{ bytes: number; limit: number }>(resolve => { release = resolve; }));
  const r = rig(capacity); r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick(); r.fail('url:t0', ''); await tick();
  await vi.advanceTimersByTimeAsync(30_000);
  for (let i = 0; i < 5; i++) { r.loader.update(tracks(1)); await vi.advanceTimersByTimeAsync(30_000); }
  expect(capacity).toHaveBeenCalledTimes(1);
  if (mode === 'disposed') r.loader.dispose();
  else if (mode === 'removed') r.loader.update([]);
  else {
    r.states.set('url:t1', 'ready');
    r.resolve.mockResolvedValue('url:t1');
    r.loader.update([tracks(2)[1]!, tracks(1)[0]!]);
    await r.loader.limits({ preload: { target: 'count', count: 1 } });
  }
  release({ bytes: 0, limit: 100 * MiB }); await tick();
  expect(r.started).toHaveLength(1);
  r.loader.dispose();
});

it('requires both headroom thresholds, handles failed health, and resumes on crossing the threshold', async () => {
  const capacity = vi.fn(async () => ({ bytes: 36 * MiB, limit: 50 * MiB }));
  capacity.mockRejectedValueOnce(new Error('health unavailable'));
  const r = rig(capacity); r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick(); r.fail('url:t0', ''); await tick();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(capacity).toHaveBeenCalledTimes(2);
  expect(r.started).toHaveLength(1);
  capacity.mockResolvedValue({ bytes: 34 * MiB, limit: 50 * MiB });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(r.started).toHaveLength(2);
  r.loader.dispose();
});

it('resets failure backoff after a ready file is evicted and refilled', async () => {
  const r = rig(async () => ({ bytes: 0, limit: 100 * MiB }));
  r.loader.update(tracks(1)); await tick();
  for (const delay of [5000, 30_000, 120_000]) {
    r.fail('url:t0', 'Network'); await tick(); await vi.advanceTimersByTimeAsync(delay);
  }
  r.finish('url:t0'); await tick(); r.fail('url:t0', ''); await tick();
  await vi.advanceTimersByTimeAsync(30_000);
  const starts = r.started.length;
  r.fail('url:t0', 'Network'); await tick(); await vi.advanceTimersByTimeAsync(5000);
  expect(r.started).toHaveLength(starts + 1);
  r.loader.dispose();
});

it('passively refills evictions once with headroom, but never churns at unchanged capacity', async () => {
  const capacity = vi.fn(async () => ({ bytes: 50 * MiB, limit: 100 * MiB }));
  const r = rig(capacity); r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick(); r.fail('url:t0', ''); await tick();
  expect(r.loader.snapshot().ready).toBe(0);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(r.started).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(r.started).toEqual(['url:t0', 'url:t0']);
  r.finish('url:t0'); await tick();
  expect(r.loader.snapshot()).toMatchObject({ ready: 1, active: 0 });
  r.fail('url:t0', ''); await tick();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(r.started).toHaveLength(2);
  expect(capacity.mock.calls.length).toBeLessThanOrEqual(21);
  capacity.mockResolvedValue({ bytes: 30 * MiB, limit: 100 * MiB });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(r.started).toHaveLength(3);
  r.loader.dispose();
});

it.each(['eviction', 'quota'])('parks %s at full capacity and resumes only on meaningful free space', async mode => {
  const capacity = vi.fn(async () => ({ bytes: 100 * MiB, limit: 100 * MiB }));
  const r = rig(capacity); r.loader.update(tracks(1)); await tick();
  if (mode === 'eviction') { r.finish('url:t0'); await tick(); }
  r.fail('url:t0', mode === 'quota' ? 'Cache limit cannot fit this song' : ''); await tick();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(r.started).toHaveLength(1);
  expect(capacity).toHaveBeenCalledTimes(20);
  capacity.mockResolvedValue({ bytes: 99 * MiB, limit: 100 * MiB });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(r.started).toHaveLength(1);
  capacity.mockResolvedValue({ bytes: 80 * MiB, limit: 100 * MiB });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(r.started).toEqual(['url:t0', 'url:t0']);
  expect(r.loader.snapshot()).toMatchObject({ blocked: false, active: 1 });
  r.loader.dispose();
});

/**
 * RETRY-SPIN-001 — the owner must be able to SEE that retrying is happening.
 *
 * Owner: "i dont see a spinning arrow indicating active retrying."
 *
 * The spinner was driven by `active`, which counts downloads in flight. A song waiting out its
 * 5s/30s/2min/5min backoff is `failed` with a future retry time, so `active` is 0 and the arrow
 * stopped — exactly when the owner most wants to know the app has not given up. The snapshot now
 * reports work that is scheduled as well as work in flight.
 */
it('reports songs waiting on a scheduled retry, so the spinner can show it', async () => {
  const r = rig();
  r.resolve.mockResolvedValue(null);
  r.loader.update(tracks(1)); await tick();
  const s = r.loader.snapshot();
  expect(s).toMatchObject({ failed: 1, active: 0 });
  expect(s.retrying).toBe(1); // a retry is booked, and the UI can say so
  r.loader.dispose();
});

it('does not claim a retry is pending when a song is parked for want of space', async () => {
  const r = rig();
  r.loader.update(tracks(1)); await tick();
  r.fail('url:t0', 'cache limit reached');
  await tick();
  const s = r.loader.snapshot();
  expect(s.blocked).toBe(true);
  expect(s.retrying).toBe(0); // nothing is scheduled; it waits for room, which is a different story
  r.loader.dispose();
});

it('reports no pending retry once every song is local', async () => {
  const r = rig();
  r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick();
  expect(r.loader.snapshot()).toMatchObject({ ready: 1, retrying: 0 });
  r.loader.dispose();
});

/**
 * SOURCE-SWAP-001 — a source that keeps failing must be swapped, not retried for ever.
 *
 * Owner: "Ensure sources can download needed data and actively trys different or retries sources."
 *
 * `e.url ??= await resolve(...)` resolved a song once and then retried that same link for ever. A
 * link that is geo-blocked, taken down or unplayable can never succeed, so the song stayed stuck
 * even though another source might have had it. After repeated failures the loader now asks again
 * and says which links already failed, so the resolver can offer something else.
 */
it('asks for a different source after one link keeps failing', async () => {
  const r = rig();
  r.loader.update(tracks(1)); await tick();
  r.fail('url:t0', 'Requested format is not available');
  await vi.advanceTimersByTimeAsync(8000); // first backoff, second attempt on the same link
  r.fail('url:t0', 'Requested format is not available');
  await vi.advanceTimersByTimeAsync(40_000); // second backoff elapses
  const exclusions = r.resolve.mock.calls.map(c => c[2]).filter((x): x is readonly string[] => !!x);
  expect(exclusions.length).toBeGreaterThan(0); // it stopped assuming the first answer was the only one
  expect(exclusions.at(-1)).toContain('url:t0'); // and named the link that will not work
  r.loader.dispose();
});

/**
 * AGE-FALLBACK-001 — an age-gated YouTube link is refused to every signed-out player client, so the
 * loader must go looking for another upload at once rather than spending its retries on a link that
 * can never work. Measured on a real gated recording: yt-dlp's default, visionos, tv_embedded,
 * web_embedded, android_vr, mweb, tv and ios clients were all refused with this message.
 */
it('asks for a different source on the first age-verification failure', async () => {
  const r = rig(undefined, new Set<string>(), true);
  r.resolve.mockClear();
  r.resolve.mockResolvedValueOnce('https://music.youtube.com/watch?v=t0123456789');
  r.loader.update(tracks(1)); await tick();
  const failed = 'https://music.youtube.com/watch?v=t0123456789';
  r.fail(failed, 'ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.');
  await vi.advanceTimersByTimeAsync(8000);
  const exclusions = r.resolve.mock.calls.map(c => c[2]).filter((x): x is readonly string[] => !!x);
  expect(exclusions.at(-1)).toContain(failed); // one failure is enough: the gate will not open
  expect(r.resolve.mock.calls.some(c => c[3] === true)).toBe(true);
  expect(r.started).toEqual([failed, 'https://soundcloud.com/artist/matching-track']);
  r.loader.dispose();
});

// YT-COOKIES-001: once the listener saves a YouTube sign-in, a song YouTube refused for age asks YouTube again (the
// signed-in run can now play it) instead of staying on the other upload or waiting for one that does not exist.
it('a saved YouTube sign-in lets an age-refused song ask YouTube again', async () => {
  const r = rig(undefined, new Set<string>(), true);
  const gated = 'https://music.youtube.com/watch?v=t0123456789';
  r.resolve.mockReset();
  r.resolve.mockImplementation(async (_t, _retry, _exclude, avoid) => (avoid ? null : gated));
  r.loader.update(tracks(1)); await tick();
  r.fail(gated, 'ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.');
  await vi.advanceTimersByTimeAsync(8000);
  expect(r.resolve.mock.calls.at(-1)?.[3]).toBe(true); // signed out: only other providers are asked
  r.resolve.mockClear();
  r.loader.retryFailed(); await vi.advanceTimersByTimeAsync(3000);
  expect(r.resolve.mock.calls.every(c => c[3] === true)).toBe(true); // an ordinary retry still avoids YouTube
  r.resolve.mockClear();
  r.loader.retryFailed({ signIn: true }); await vi.advanceTimersByTimeAsync(3000);
  expect(r.resolve.mock.calls.length).toBeGreaterThan(0);
  const first = r.resolve.mock.calls[0]!;
  expect(first[3]).not.toBe(true);
  expect(first[2] ?? []).not.toContain(gated);
  r.loader.dispose();
});

it('keeps using a link that works and never asks for an alternative', async () => {
  const r = rig();
  r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick();
  await vi.advanceTimersByTimeAsync(10_000);
  const exclusions = r.resolve.mock.calls.map(c => c[2]).filter((x): x is readonly string[] => !!x);
  expect(exclusions.flat()).not.toContain('url:t0'); // a working source is never discarded
  r.loader.dispose();
});

/**
 * SEAMLESS-001 — a song that is already on disk must be playable without asking the network again.
 *
 * Owner: "The music on both apps needs to load faster when playing songs from song list" and
 * "if the song isnt loaded locally and ready to be played dont make it a canidate for shuffle".
 *
 * The loader already knows the link it downloaded for every song, but kept it private, so the
 * player re-ran a full source lookup (a live YouTube/SoundCloud search) on every click for any
 * song whose provider is not YouTube Music — seconds of waiting in front of a file already on
 * disk. Readiness must be answerable synchronously, and it must mean "the shell holds the bytes",
 * never "we found a link once".
 */
it('hands back the local link for a downloaded song, so playing it needs no new lookup', async () => {
  const r = rig();
  const [track] = tracks(1);
  r.loader.update(tracks(1)); await tick();
  expect(r.loader.readyUrl(track!)).toBeNull(); // resolved, but the bytes are not here yet
  expect(r.loader.isReady(track!)).toBe(false);
  r.finish('url:t0'); await tick();
  expect(r.loader.readyUrl(track!)).toBe('url:t0');
  expect(r.loader.isReady(track!)).toBe(true);
  r.loader.dispose();
});

it('stops calling a song ready the moment its file is gone', async () => {
  // Eviction and a deleted file both make a previously ready song unplayable. Shuffle asks this
  // question at the moment of the pick, so a stale yes would start silence.
  const r = rig();
  const [track] = tracks(1);
  r.loader.update(tracks(1)); await tick();
  r.finish('url:t0'); await tick();
  expect(r.loader.isReady(track!)).toBe(true);
  r.fail('url:t0', ''); await tick();
  expect(r.loader.isReady(track!)).toBe(false);
  expect(r.loader.readyUrl(track!)).toBeNull();
  r.loader.dispose();
});

it('never claims readiness for a song it has no source for at all', async () => {
  const r = rig(); r.resolve.mockResolvedValue(null);
  const [track] = tracks(1);
  r.loader.update(tracks(1)); await tick();
  expect(r.loader.isReady(track!)).toBe(false);
  expect(r.loader.readyUrl(track!)).toBeNull();
  r.loader.dispose();
});

/**
 * SEAMLESS-002 — a song no source can supply is dropped from the list after ten minutes.
 *
 * Owner: "the music list should silently remove songs it cant find for more than 10 minutes" and
 * "the arrow should stop spinning if its stop searching or cant load the full song".
 *
 * Retrying for ever is what made the dashboard sit at 95 of 97 with a spinner running all day.
 * After ten minutes of genuine failure the loader gives up on that song: no further attempts, no
 * retry claim, no timer, and the key is published so the list can quietly stop showing it.
 */
it('expires a failed song on the clock even while fresh downloads occupy every slot', async () => {
  const r = rig();
  await r.loader.limits({ parallel: 1 });
  // First song fails to resolve; a new song then occupies the sole slot indefinitely. This is
  // what the live APK did: Plant Island was 16 minutes old, still failed, with its retry overdue.
  r.resolve.mockImplementation(async t => t.key === 't0' ? null : await new Promise<string | null>(() => {}));
  r.loader.update(tracks(1)); await tick();
  r.loader.update(tracks(2)); await tick();
  expect(r.loader.snapshot().active).toBe(1);
  expect(r.loader.expiredKeys().has('t0')).toBe(false);
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 2500);
  expect(r.loader.expiredKeys().has('t0')).toBe(true);
  expect(r.loader.snapshotFor(tracks(1))).toMatchObject({ active: 0, retrying: 0, failed: 1 });
  r.loader.dispose();
});

it('gives up on a song no source can supply after ten minutes, and stops the spinner', async () => {
  const r = rig(); r.resolve.mockResolvedValue(null);
  const [track] = tracks(1);
  r.loader.update(tracks(1)); await tick();
  await vi.advanceTimersByTimeAsync(9 * 60_000);
  expect(r.loader.expiredKeys().has('t0')).toBe(false); // still trying at nine minutes
  expect(r.loader.snapshot().retrying).toBe(1);
  const attempts = r.resolve.mock.calls.length;
  expect(attempts).toBe(5); // attempts at 0, 5, 35, 155, 455 seconds
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(r.loader.expiredKeys().has('t0')).toBe(true);
  expect(r.loader.snapshot()).toMatchObject({ retrying: 0, failed: 1, queued: 0 }); // unavailable, not 'Queued' for ever
  expect(r.loader.cardOf('t0', { kept: false, percent: null }).state).toBe('failed');
  const settled = r.resolve.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(r.resolve.mock.calls.length).toBe(settled); // and it stays given up on
  expect(vi.getTimerCount()).toBe(0); // an idle loader holds no timers
  expect(r.loader.isReady(track!)).toBe(false);
  r.loader.dispose();
});

it('keeps the give-up clock running across list updates rather than restarting it', async () => {
  // The queue is re-stated every few seconds as the listener advances; if each update reset the
  // clock, a song could never reach ten minutes and would retry for ever.
  const r = rig(); r.resolve.mockResolvedValue(null);
  r.loader.update(tracks(1)); await tick();
  for (let i = 0; i < 12; i++) { await vi.advanceTimersByTimeAsync(60_000); r.loader.update(tracks(1)); }
  await tick();
  expect(r.loader.expiredKeys().has('t0')).toBe(true);
  r.loader.dispose();
});

it('does not give up on a song that is merely waiting for cache room', async () => {
  // Owner's rule: a full cache is not the song's fault, and it clears by raising the limit.
  // Dropping it from the list would hide a song that is perfectly findable.
  const capacity = vi.fn(async () => ({ bytes: 100 * MiB, limit: 100 * MiB }));
  const r = rig(capacity);
  r.loader.update(tracks(1)); await tick();
  r.fail('url:t0', 'Cache limit cannot fit this song'); await tick();
  await vi.advanceTimersByTimeAsync(20 * 60_000);
  expect(r.loader.expiredKeys().has('t0')).toBe(false);
  expect(r.loader.snapshot().blocked).toBe(true);
  r.loader.dispose();
});

it('does not give up on a song that succeeds late', async () => {
  const r = rig(); r.resolve.mockResolvedValue(null);
  r.loader.update(tracks(1)); await tick();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  r.resolve.mockResolvedValue('url:t0');
  r.loader.retryFailed(); await tick();
  r.finish('url:t0'); await tick();
  await vi.advanceTimersByTimeAsync(20 * 60_000);
  expect(r.loader.expiredKeys().has('t0')).toBe(false);
  expect(r.loader.isReady(tracks(1)[0]!)).toBe(true);
  r.loader.dispose();
});

it('tries again for an expired song when the listener explicitly asks for it', async () => {
  // Silent removal is for the automatic list. An explicit "download" is a new instruction.
  const r = rig(); r.resolve.mockResolvedValue(null);
  r.loader.update(tracks(1)); await tick();
  await vi.advanceTimersByTimeAsync(11 * 60_000);
  expect(r.loader.expiredKeys().has('t0')).toBe(true);
  r.resolve.mockResolvedValue('url:t0');
  r.loader.downloadAll(tracks(1)); await tick();
  expect(r.started).toContain('url:t0');
  expect(r.loader.expiredKeys().has('t0')).toBe(false);
  r.loader.dispose();
});

it('tells subscribers when a song is dropped, so the list can update itself', async () => {
  const r = rig(); r.resolve.mockResolvedValue(null);
  let notices = 0;
  const off = r.loader.subscribe(() => { notices++; });
  r.loader.update(tracks(1)); await tick();
  const before = notices;
  await vi.advanceTimersByTimeAsync(11 * 60_000);
  expect(r.loader.expiredKeys().has('t0')).toBe(true);
  expect(notices).toBeGreaterThan(before);
  off(); r.loader.dispose();
});

/**
 * SHUFFLE-START-001. Owner: "shuffle shouldnt play songs that arent fully loaded". A list the app has
 * not examined yet reads as "nothing held", so a shuffled start fell on its first song while songs
 * already on disk waited. look() finds out what is held, and nothing else: no download, no queueing.
 */
function lookRig(held: string[], known: (t: Track) => string | null = t => `url:${t.key}`, askMs = 0) {
  const states = new Map<string, string>();
  const asked: string[] = [];
  const ensure = vi.fn(async () => undefined);
  const resolve = vi.fn(async (t: Track) => `url:${t.key}`);
  const configure = vi.fn(async () => undefined);
  const library = {
    status: (u: string) => states.get(u) ?? 'unknown',
    error: () => null,
    subscribe: () => () => {},
    ensure,
    refresh: async (u: string) => {
      asked.push(u);
      if (askMs) await new Promise(r => setTimeout(r, askMs));
      states.set(u, held.includes(u) ? 'ready' : 'missing');
    },
  };
  const loader = new QueuePreloader({ resolve, known, library, configure });
  return { loader, states, asked, ensure, resolve, configure };
}

it('look() learns which songs are already held, without downloading or queueing anything (SHUFFLE-START-001)', async () => {
  const r = lookRig(['url:t1', 'url:t3']);
  const list = tracks(4);
  expect(list.filter(t => r.loader.isReady(t))).toEqual([]);
  let notices = 0;
  r.loader.subscribe(() => { notices++; });
  await r.loader.look(list);
  expect(list.filter(t => r.loader.isReady(t)).map(t => t.key)).toEqual(['t1', 't3']);
  expect(notices).toBeGreaterThan(0);
  expect(r.ensure).not.toHaveBeenCalled();
  expect(r.resolve).not.toHaveBeenCalled();
  expect(r.configure).not.toHaveBeenCalled();
  expect(r.loader.snapshot().total).toBe(0);
  r.loader.dispose();
});

it('look() asks only about links it has and has no answer for yet', async () => {
  const r = lookRig(['url:t0'], t => (t.key === 't2' ? null : `url:${t.key}`));
  r.states.set('url:t1', 'missing');
  await r.loader.look(tracks(3));
  expect(r.asked).toEqual(['url:t0']);
  await r.loader.look(tracks(3));
  expect(r.asked).toEqual(['url:t0']);
  r.loader.dispose();
});

it('look() is over at once for a shell that cannot be asked', async () => {
  const r = rig();
  await r.loader.look(tracks(3));
  expect(r.library.ensure).not.toHaveBeenCalled();
  r.loader.dispose();
});

it('look() stops asking when its time is up and answers with what it has, so a long list cannot hold up the start', async () => {
  const r = lookRig(Array.from({ length: 400 }, (_, i) => `url:t${i}`), undefined, 100);
  const list = tracks(400);
  let done = false;
  void r.loader.look(list).then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(LOOK_BUDGET_MS + 150);
  expect(done).toBe(true);
  expect(r.asked.slice(0, 4)).toEqual(['url:t0','url:t1','url:t2','url:t3']);
  expect(r.asked.length).toBeGreaterThan(8);
  expect(r.asked.length).toBeLessThan(60);
  // What it did learn is usable, and the next look carries on with the rest.
  expect(list.filter(t => r.loader.isReady(t)).length).toBe(r.asked.length);
  const before = r.asked.length;
  void r.loader.look(list);
  await vi.advanceTimersByTimeAsync(LOOK_BUDGET_MS + 150);
  expect(new Set(r.asked).size).toBe(r.asked.length);
  expect(r.asked.length).toBeGreaterThan(before);
  r.loader.dispose();
});

// QUEUE-CACHE-LIMIT-001 (owner, 2026-12-09): "fix the queue cache problem". The size the listener sets in Settings
// must reach the shell as soon as the app knows it, NOT only while a song plays. Measured on Windows before this:
// the slider was raised to 20 GB while the queue preloaded and the shell's own limit stayed at 1 GB, so songs past
// the old size were refused ("Cache full · Raise the cache limit") long after it had been raised.
it('sets the cache size with nothing playing, and leaves the live decks it was told to protect alone', async () => {
  const r = rig(); r.loader.update(tracks(4)); await tick();
  await r.loader.protect(2, ['url:t1']);
  expect(r.configure).toHaveBeenLastCalledWith(2, ['url:t1'], expect.any(Array), 2);
  // The Settings push: a size, no decks named. The decks the player protected must survive it.
  await r.loader.protect(6); await tick();
  expect(r.configure).toHaveBeenLastCalledWith(6, ['url:t1'], expect.any(Array), 2);
  // A player that names decks still replaces the set, including naming none.
  await r.loader.protect(6, []); await tick();
  expect(r.configure).toHaveBeenLastCalledWith(6, [], expect.any(Array), 2);
  r.loader.dispose();
});
it('a size that arrives with nothing playing unblocks a full cache and starts the queue again', async () => {
  const r = rig(); r.loader.update(tracks(5)); await tick();
  r.fail('url:t0', 'Cache limit cannot fit this song without removing a protected song.'); await tick();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(r.loader.snapshot().blocked).toBe(true);
  const started = r.started.length;
  await r.loader.protect(8); await tick();
  await vi.advanceTimersByTimeAsync(50);
  expect(r.loader.snapshot().blocked).toBe(false);
  expect(r.started.length).toBeGreaterThan(started);
  r.loader.dispose();
});

it('keeps a manual download active across a hidden queue refresh and drains when ready', async () => {
  const r = rig();
  expect(r.loader.hasWork()).toBe(false);
  r.loader.downloadAll(tracks(1));
  expect(r.loader.hasWork()).toBe(true);
  r.loader.update([]);
  await tick();
  expect(r.started).toEqual(['url:t0']);
  expect(r.loader.hasWork()).toBe(true);
  r.finish('url:t0');
  await tick();
  expect(r.loader.hasWork()).toBe(false);
  r.loader.dispose();
});

it('finishes 100 files with the screen timers frozen, a dismissed UI and a different playback context', async () => {
  const scheduled = new Map<number, number>();
  const bridge = {
    request: vi.fn(), version: () => 'test',
    delay(id: number, ms: number) { scheduled.set(id, ms); return true; },
    cancelDelay(id: number) { scheduled.delete(id); },
  };
  vi.stubGlobal('window', { AirwaveNative: bridge });
  nativeHttpPort();
  const r = rig();
  const fire = async (delay: number) => {
    const match = [...scheduled].find(([, ms]) => ms === delay);
    expect(match).toBeDefined();
    scheduled.delete(match![0]);
    window.__awDelay!(match![0]);
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const drain = async () => {
    for (let i = 0; i < 20 && [...scheduled.values()].includes(0); i++) await fire(0);
  };
  try {
    r.loader.update(tracks(100));
    await drain();
    for (let i = 0; i < 100; i++) {
      if (i === 36) {
        r.loader.backgroundQueue(tracks(100));
        r.loader.update([]);
        r.loader.update([{ key: 'other', title: 'Other' } as Track]);
      }
      expect(r.started[i]).toBe('url:t' + i);
      r.finish('url:t' + i);
      await drain();
    }
    expect(r.loader.snapshotFor(tracks(100))).toMatchObject({ ready: 100, total: 100, active: 0 });
    expect(r.loader.hasWork()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    const fn = vi.fn();
    const cancel = phoneTimer(fn, 300_000);
    await fire(120_000);
    await fire(120_000);
    expect([...scheduled.values()]).toContain(60_000);
    cancel();
    expect(scheduled.size).toBe(0);
    expect(fn).not.toHaveBeenCalled();
  } finally {
    r.loader.dispose();
    vi.unstubAllGlobals();
  }
});

it('does not let expired rows consume slots and detects a 36 of 100 queue with failed sources', async () => {
  const missing = new Set(tracks(100).slice(36).map(t => t.key));
  const r = rig(undefined, missing);
  for (let i = 0; i < 36; i++) r.states.set('url:t' + i, 'ready');
  r.loader.update(tracks(100));
  // Two slots admit the 36 previously cached files over several pump turns.
  await vi.advanceTimersByTimeAsync(100);
  expect(r.loader.snapshot().ready).toBe(36);
  expect(r.loader.needsMoreCandidates(tracks(100), 100)).toBe(true);
  await r.loader.limits({ preload: { target: 'count', count: 36 } });
  expect(r.loader.needsMoreCandidates(tracks(100), 100)).toBe(false);
  await r.loader.limits({ preload: { target: 'count', count: 100 } });
  r.loader.update(tracks(164));
  await tick();
  for (let i = 100; i < 164; i++) {
    expect(r.started[i - 100]).toBe('url:t' + i);
    r.finish('url:t' + i);
    await tick();
  }
  expect(r.loader.snapshot().ready).toBe(100);
  expect(r.loader.needsMoreCandidates(tracks(164), 100)).toBe(false);
  r.loader.dispose();
});

// DL-KEEP-RUNNING-001 (owner, 2026-12-17): "ensure the queue can't cancel when downloading music".
it('keeps a running transfer known to the shell when its song leaves the list, and lets it go once it ends', async () => {
  const r = rig();
  r.loader.update(tracks(2)); await tick();
  expect(r.started).toEqual(['url:t0', 'url:t1']);
  // The list is replaced (a Clear, a refresh, the radio taking the page) while both songs download.
  r.loader.update([]); await tick();
  const wanted = r.configure.mock.lastCall?.[2] ?? [];
  expect(wanted).toEqual(expect.arrayContaining(['url:t0', 'url:t1']));
  expect(r.loader.hasWork()).toBe(true);
  // One finishes, one fails: both leave, and the shell is told a list without them.
  r.finish('url:t0'); r.fail('url:t1', 'network'); await tick();
  expect(r.configure.mock.lastCall?.[2]).toEqual([]);
  expect(r.loader.snapshot().total).toBe(0);
  expect(r.loader.hasWork()).toBe(false);
  r.loader.dispose();
});
it('does not keep a song that was only looking up its source when it leaves the list', async () => {
  const r = rig(); let done!: (u: string) => void;
  r.resolve.mockImplementationOnce(() => new Promise<string>(f => { done = f; }));
  r.loader.update(tracks(1)); await tick();
  r.loader.update([]); done('url:t0'); await tick();
  expect(r.started).toEqual([]);
  expect(r.loader.snapshot().total).toBe(0);
  r.loader.dispose();
});

it('Stop suspends automatic admissions through list changes and hidden fills until the next search', async () => {
  const { loader, started, configure } = rig();
  loader.update(tracks(2));
  await tick();
  expect(started.length).toBeGreaterThan(0);
  loader.stopDiscovery(true);
  loader.backgroundQueue(tracks(8));
  loader.update(tracks(12));
  const count = started.length;
  await tick();
  expect(started).toHaveLength(count);
  expect(configure).toHaveBeenLastCalledWith(expect.any(Number), [], [], expect.any(Number), true);
  loader.downloadAll([tracks(12)[11]!]);
  await tick();
  expect(started).toContain('url:t11');
  loader.stopDiscovery(false);
  expect(loader.snapshot().total).toBeGreaterThan(1);
  loader.dispose();
});

it('keeps a failed first lookup eligible for retry without spending one of the 50 successor slots', async () => {
  const r = rig(), rows = tracks(60);
  await r.loader.limits({parallel:2,preload:{target:'count',count:51}});
  r.resolve.mockImplementation(async t => t.key === 't1' ? null : 'url:' + t.key);
  r.loader.update(rows);
  await tick();
  expect(r.loader.cardFacts('t1').inTarget).toBe(true);
  expect(r.loader.cardFacts('t51').inTarget).toBe(true);
  expect(r.loader.cardFacts('t52').inTarget).toBe(false);
  for (const i of [0,...Array.from({length:50}, (_, n) => n + 2)]) {
    expect(r.started).toContain('url:t' + i);
    r.finish('url:t' + i);
    await tick();
  }
  expect(rows.filter(row => r.loader.isReady(row))).toHaveLength(51);
  expect(r.loader.isReady(rows[1]!)).toBe(false);
  r.loader.dispose();
});

it('refills the next 50 after 60 skips even while old transfers remain in the library',async()=>{
  const r=rig(), rows=tracks(125);
  await r.loader.limits({parallel:2,preload:{target:'count',count:51}});
  r.loader.update(rows);
  await tick();
  expect(r.started).toEqual(['url:t0','url:t1']);
  for(let i=1;i<=60;i++)r.loader.playbackWindow(rows.slice(i,i+51).map(row=>row.key));
  await tick();
  expect(r.started.slice(2)).toEqual(['url:t60','url:t61']);
  for(let i=60;i<=110;i++){
    r.finish('url:t'+i);
    await tick();
  }
  expect(r.started.slice(2)).toEqual(rows.slice(60,111).map(row=>'url:'+row.key));
  expect(r.states.get('url:t0')).toBe('running');
  r.loader.dispose();
});
