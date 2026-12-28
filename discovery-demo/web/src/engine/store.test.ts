import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { cached } from './deezer';
import { openIdbBackend } from './idb';
import { DiskFull, MemoryBackend, Store } from './store';

let clock = 1_000_000;
const tick = () => (clock += 0.01);
const mk = (budget = 10_000) => Store.open(new MemoryBackend(), { cacheBudget: budget, now: tick });

describe('Store (port of test_store_net.py)', () => {
  it('copies a history snapshot in one batch, without exposing database IDs or sharing nested tracks', async () => {
    const s = await mk();
    for (let i = 0; i < 100; i++) await s.addFeedback(`id${i}`, `song${i}`, 'like', 'a', { tags: ['jazz'] }, null);
    await s.flush();
    const copy = vi.spyOn(globalThis, 'structuredClone');
    const history = s.feedback();
    const count = copy.mock.calls.length;
    copy.mockRestore();
    expect(history).toHaveLength(100);
    expect(history[0]).not.toHaveProperty('id');
    (history[0]!.track!['tags'] as string[]).push('rock');
    expect(s.feedback()[0]!.track!['tags']).toEqual(['jazz']);
    expect(count).toBe(1);
  });

  it('LRU-evicts cache, keeps the recently used one, protects user data', async () => {
    const s = await mk();
    await s.put('settings', { mode: 'discover' });
    await s.setSeeds([{ key: 's', title: 'Seed', artists: ['A'] }]);
    await s.addFeedback('e1', 'k', 'like', 'a', null, null);
    for (let i = 0; i < 8; i++) await s.cachePut(`k${i}`, 'search', { pad: 'x'.repeat(900) }, 60);
    s.cacheGet('k0');
    for (let i = 8; i < 13; i++) await s.cachePut(`k${i}`, 'search', { pad: 'x'.repeat(900) }, 60);
    expect(s.cacheBytes()).toBeLessThanOrEqual(10_000);
    expect(s.cacheGet('k0')).not.toBeNull();
    expect(s.cacheGet('k1')).toBeNull();
    expect(s.get('settings')).toEqual({ mode: 'discover' });
    expect(s.seeds()).toHaveLength(1);
    expect(s.feedback()).toHaveLength(1);
  });

  it('never revives expired provider data in a signed-in browser, even on network failure', async () => {
    const s = await Store.open(new MemoryBackend(), { freshOnly:true, now:tick });
    await s.cachePut('q','search',[{title:'Expired'}],1);
    expect(s.cacheGet('q')).not.toBeNull();
    clock += 2;
    await expect(cached(s,'q','search',60,async () => { throw Error('Offline'); })).rejects.toThrow('Offline');
    expect(s.cacheGet('q',true)).toBeNull();
    await s.cachePut('q','search',[{title:'Fresh'}],60);
    expect(s.cacheGet('q')?.value).toEqual([{title:'Fresh'}]);
  });

  it('returns stale cache only when asked', async () => {
    const s = await mk();
    await s.cachePut('q', 'search', [1, 2], -1);
    expect(s.cacheGet('q')).toBeNull();
    const hit = s.cacheGet('q', true)!;
    expect(hit.stale).toBe(true);
    expect(hit.value).toEqual([1, 2]);
  });

  it('treats a malformed cache row as a miss and removes it', async () => {
    const be = new MemoryBackend();
    be.data.cache.set('bad', { kind: 'x', v: {}, size: 2, created: 0, expires: 'not-a-time', accessed: 0 });
    const s = await Store.open(be, { now: tick });
    expect(s.cacheGet('bad')).toBeNull();
    await s.flush();
    expect(be.data.cache.has('bad')).toBe(false);
  });

  it.each([false,true])('rejects damaged and incompatible derived data while keeping user records (defer=%s)', async deferCache=>{
    const be = new MemoryBackend();
    const original = await Store.open(be,{now:tick});
    await original.put('playlists',[{name:'Keep'}]);
    await original.put('settings',{volume:0.7});
    await original.cachePut('good','search',[{title:'ok'}],100);
    await original.vectorPut('keep','model','v1',[0,1],'test');
    await original.flush();
    const row=be.data.cache.get('good') as Record<string,unknown>;
    be.data.cache.set('corrupt',null);
    be.data.cache.set('legacy',{...row,format:undefined});
    be.data.cache.set('expired-clock',{...row,expires:NaN});
    be.data.cache.set('http-error',{...row,v:{error:'unavailable',status:503}});
    be.data.vectors.set('bad',{dim:2,v:[NaN,null],source:'broken'});
    const s=await Store.open(be,{now:tick,deferCache});
    await s.whenLoaded;
    await s.flush();
    expect([...be.data.cache.keys()]).toEqual(['good']);
    expect(s.vectorCount()).toBe(1);
    expect(be.data.vectors.size).toBe(1);
    expect(s.get('playlists')).toEqual([{name:'Keep'}]);
    expect(s.get('settings')).toEqual({volume:0.7});
    expect(s.cacheGet('good')?.value).toEqual([{title:'ok'}]);
  });

  it('a failed deferred cache read does not disable the library or discard edits', async()=>{
    const be=new MemoryBackend();
    const load=be.loadTables.bind(be);
    vi.spyOn(be,'loadTables').mockImplementation(tables=>tables.includes('cache')?Promise.reject(Error('cache unavailable')):load(tables));
    const s=await Store.open(be,{deferCache:true});
    await s.whenLoaded;
    expect(s.loadedAll).toBe(true);
    await s.put('settings',{level:2});
    await s.flush();
    expect(be.data.kv.get('settings')).toEqual({level:2});
  });

  it('keeps expired pages and error responses out of catalog results',async()=>{
    const s=await mk();
    await s.cachePut('bad','search',{status:503,error:'busy'},300);
    expect(s.cacheGet('bad')).toBeNull();
    await s.cachePut('page','search',[1],-1);
    await expect(cached(s,'page','search',60,async()=>{throw Error('unavailable');})).rejects.toThrow('unavailable');
    expect(await cached(s,'page','search',60,async()=>[2])).toEqual([2]);
    expect(s.cacheGet('page')?.value).toEqual([2]);
  });

  it('deduplicates feedback by event id and removes by key and kind', async () => {
    const s = await mk();
    expect(await s.addFeedback('e1', 'k', 'like', 'a', null, null)).toBe(true);
    expect(await s.addFeedback('e1', 'k', 'like', 'a', null, null)).toBe(false);
    expect(s.feedback()).toHaveLength(1);
    expect(s.removeFeedback('k', ['like'])).toBe(1);
    expect(await s.addFeedback('e1', 'k', 'like', 'a', null, null)).toBe(true);
  });

  it('keys vectors by model and preprocessing', async () => {
    const s = await mk();
    await s.vectorPut('rec', 'model-a', 'pre-1', [0, 1, 2, 3], 'deezer');
    expect(s.vectorGet('rec', 'model-b', 'pre-1')).toBeNull();
    expect(s.vectorGet('rec', 'model-a', 'pre-2')).toBeNull();
    expect(Array.from(s.vectorGet('rec', 'model-a', 'pre-1')!)).toEqual([0, 1, 2, 3]);
  });

  it('keeps seed order and emphasis, impressions per window, and export shape', async () => {
    const s = await mk();
    await s.setSeeds([{ key: 'b', title: 'B', emphasis: 2 }, { key: 'a', title: 'A' }]);
    expect(s.seeds().map((x) => [x.key, x.emphasis])).toEqual([['b', 2], ['a', 1]]);
    // IMPRESSION-HYGIENE-001: an impression is a SHOWING. The same row twice in one draw, or again a moment
    // later, is one showing; a genuine later showing counts again.
    await s.addImpressions(['x', 'x', 'y'], 100);
    await s.addImpressions(['x'], 200);
    expect(s.impressions(150)).toEqual({});
    expect(s.impressions(0)).toEqual({ x: 1, y: 1 });
    await s.addImpressions(['x'], 100 + 3600);
    expect(s.impressions(150)).toEqual({ x: 1 });
    expect(s.expireImpressions(150)).toBe(2);
    expect(s.export().format).toBe('airwave-discovery-export/1');
  });

  it('accounts transfer by day and category', async () => {
    const s = await mk();
    s.addTransfer('audio', 10, '2026-10-28');
    s.addTransfer('audio', 5, '2026-10-28');
    s.addTransfer('audio', 0, '2026-10-28');
    s.addTransfer('json', 7, '2026-10-27');
    expect(s.transferToday('2026-10-28')).toEqual({ audio: 15 });
  });

  it('refuses writes when free space is under the floor', async () => {
    const s = await Store.open(new MemoryBackend(), { freeFloor: 512, freeBytes: async () => 100 });
    await expect(s.put('k', 1)).rejects.toBeInstanceOf(DiskFull);
  });

  // START-FAST-001: what a start has to read, so a phone's log says whether old rows are what makes it slow.
  it('counts what the cache holds: rows, size, how many are out of date and how many long so', async () => {
    let t = 1_000_000;
    const s = await Store.open(new MemoryBackend(), { now: () => t });
    await s.cachePut('fresh', 'search', 'abcd', 3600);
    await s.cachePut('gone', 'search', 'ab', 60);
    await s.cachePut('long-gone', 'metadata', 'abcdef', 60);
    t += 500; // both short rows ran out 440 s ago
    expect(s.cacheCensus(100)).toEqual({ rows: 3, bytes: 6 + 4 + 8, expired: 2, old: 2, kinds: 'search 2 0.0MB, metadata 1 0.0MB' });
    expect(s.cacheCensus(1000)).toMatchObject({ expired: 2, old: 0 });
  });

  /**
   * START-FAST-001. Measured on the owner's phone: every start read back 24,754 cache rows (84 MB), and
   * 17,386 of them were out of date. A search answer is good for 15 minutes and was then kept for ever,
   * only to answer the same search again should the request for it fail.
   */
  it('drops search answers that ran out more than a day ago, in one write, and keeps everything else', async () => {
    let t = 1_000_000;
    const be = new MemoryBackend();
    const s = await Store.open(be, { now: () => t });
    await s.cachePut('old-search', 'search', [1], 900);
    await s.cachePut('old-meta', 'metadata', [2], 900); // other kinds are read on purpose after they run out
    t += 2 * 86400;
    await s.cachePut('new-search', 'search', [3], 900);
    t += 3600; // ran out 45 minutes ago: still the answer when the request for it fails
    await s.flush();
    const many = vi.spyOn(be, 'delMany');
    const one = vi.spyOn(be, 'del');

    expect(s.pruneCache(['search'], 86400)).toBe(1);
    await s.flush();

    expect(s.cacheGet('old-search', true)).toBeNull();
    expect(s.cacheGet('new-search', true)!.value).toEqual([3]);
    expect(s.cacheGet('old-meta', true)!.value).toEqual([2]);
    expect([...be.data.cache.keys()].sort()).toEqual(['new-search', 'old-meta']);
    expect(many).toHaveBeenCalledTimes(1);
    expect(one).not.toHaveBeenCalled();
    expect(s.pruneCache(['search'], 86400)).toBe(0);
  });

  it('prunes through a backend that can only delete one row at a time', async () => {
    let t = 1_000_000;
    const be = new MemoryBackend();
    (be as { delMany?: unknown }).delMany = undefined;
    const s = await Store.open(be, { now: () => t });
    await s.cachePut('a', 'search', 1, 60);
    await s.cachePut('b', 'search', 2, 60);
    t += 3 * 86400;
    expect(s.pruneCache(['search'], 86400)).toBe(2);
    await s.flush();
    expect(be.data.cache.size).toBe(0);
  });

  it('reset clears user data and optionally the cache', async () => {
    const s = await mk();
    await s.put('settings', 1);
    await s.cachePut('c', 'x', 1, 60);
    s.reset(true);
    expect(s.get('settings')).toBeUndefined();
    expect(s.cacheGet('c')).not.toBeNull();
    s.reset(false);
    expect(s.cacheGet('c')).toBeNull();
  });
});

describe('Store on IndexedDB', () => {
  // START-FAST-001: the pruned rows must be gone from the database itself, or the next start reads them again.
  it('forgets pruned rows for good', async () => {
    const name = `t-${Math.random()}`;
    let t = 1_000_000;
    const a = await Store.open(await openIdbBackend(name), { now: () => t });
    for (let i = 0; i < 5; i++) await a.cachePut(`s${i}`, 'search', [i], 900);
    await a.cachePut('m', 'metadata', ['kept'], 900);
    t += 2 * 86400;
    expect(a.pruneCache(['search'], 86400)).toBe(5);
    await a.flush();

    const b = await Store.open(await openIdbBackend(name), { now: () => t });
    expect(b.cacheCensus().rows).toBe(1);
    expect(b.cacheGet('m', true)!.value).toEqual(['kept']);
  });

  it('survives a restart', async () => {
    const name = `t-${Math.random()}`;
    const a = await Store.open(await openIdbBackend(name));
    await a.put('settings', { adventurous: 0.4 });
    await a.setSeeds([{ key: 's1', title: 'One' }, { key: 's2', title: 'Two', emphasis: 3 }]);
    await a.addFeedback('e1', 's1', 'like', 'x', { key: 's1' }, 12);
    await a.addImpressions(['s1'], 50);
    await a.cachePut('c', 'search', { n: 1 }, 600);
    await a.vectorPut('r', 'm', 'p', [1, 2, 3], 'deezer');
    a.addTransfer('json', 9, '2026-10-28');
    await a.flush();

    const b = await Store.open(await openIdbBackend(name));
    expect(b.get('settings')).toEqual({ adventurous: 0.4 });
    expect(b.seeds().map((x) => [x.key, x.emphasis])).toEqual([['s1', 1], ['s2', 3]]);
    expect(b.feedback()).toHaveLength(1);
    expect(b.feedback()[0]!.listened).toBe(12);
    expect(b.impressions(0)).toEqual({ s1: 1 });
    expect(b.cacheGet('c')!.value).toEqual({ n: 1 });
    expect(Array.from(b.vectorGet('r', 'm', 'p')!)).toEqual([1, 2, 3]);
    expect(b.transferToday('2026-10-28')).toEqual({ json: 9 });
    expect(await b.addFeedback('e1', 's1', 'like', 'x', null, null)).toBe(false);
  });
});
