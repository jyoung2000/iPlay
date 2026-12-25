/**
 * START-FAST-002 (owner, 2026-12-06: "the app takes way to long to load music on first open"). The cache and vector
 * tables are most of the database and none of the first screen: a deferred open answers the first screen's routes
 * from the small tables at once, reads the big ones behind it, and gates every other route on that read.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store, type Table } from './store';
import type { HttpPort } from './net';

const port = { request: async () => { throw new Error('no network in this test'); } } as unknown as HttpPort;

/** A backend whose big-table read finishes only when the test says so. */
class SlowHeavyBackend extends MemoryBackend {
  release!: () => void;
  private gate = new Promise<void>((r) => { this.release = r; });
  override async loadTables(tables: Table[]) {
    if (tables.includes('cache')) await this.gate;
    return super.loadTables(tables);
  }
}

const row = (v: unknown) => {
  const now = Date.now() / 1000;
  return { kind: 'search', format: 1, v, size: JSON.stringify(v).length, created: now, expires: now + 600, accessed: now };
};

const settled = async (p: Promise<unknown>) => {
  let done = false;
  void p.then(() => { done = true; }, () => { done = true; });
  await new Promise((r) => setTimeout(r, 25));
  return done;
};

describe('the first screen does not wait for the big tables', () => {
  it('answers its own routes at once and holds the rest until the read lands', async () => {
    const be = new SlowHeavyBackend();
    await be.put('kv', 'settings', { daily_mb: 50 });
    await be.put('cache', 'k', row({ saved: 'earlier' }));
    const store = await Store.open(be, { deferCache: true });
    const api = new LocalApi({ store, port, encoder: null });
    expect(store.loadedAll).toBe(false);
    const last = await api.handle('GET', '/api/last');
    expect(last.status).toBe(404); // answered — not waiting on the big read
    expect((await api.handle('GET', '/api/settings')).status).toBe(200);
    const gated = api.handle('GET', '/api/export');
    expect(await settled(gated)).toBe(false);
    be.release();
    await store.whenLoaded;
    expect((await gated).status).toBe(200);
    expect(store.loadedAll).toBe(true);
  });

  it('a cached answer from before the restart is a miss only until the read lands', async () => {
    const be = new SlowHeavyBackend();
    await be.put('cache', 'k', row({ saved: 'earlier' }));
    const store = await Store.open(be, { deferCache: true });
    expect(store.cacheGet('k')).toBeNull();
    be.release();
    await store.whenLoaded;
    expect(store.cacheGet('k')?.value).toEqual({ saved: 'earlier' });
  });

  it('an answer cached while the read runs wins over the one the read carries', async () => {
    const be = new SlowHeavyBackend();
    await be.put('cache', 'k', row({ saved: 'earlier' }));
    const store = await Store.open(be, { deferCache: true });
    await store.cachePut('k', 'search', { saved: 'during' }, 600);
    be.release();
    await store.whenLoaded;
    expect(store.cacheGet('k')?.value).toEqual({ saved: 'during' });
  });

  it('a cache cleared while the read runs stays cleared', async () => {
    const be = new SlowHeavyBackend();
    await be.put('cache', 'k', row({ saved: 'earlier' }));
    const store = await Store.open(be, { deferCache: true });
    store.clearCache();
    be.release();
    await store.whenLoaded;
    expect(store.cacheGet('k')).toBeNull();
    expect(store.cacheCensus().rows).toBe(0);
  });

  it('a full open is unchanged: everything is there at once', async () => {
    const be = new MemoryBackend();
    await be.put('cache', 'k', row({ saved: 'earlier' }));
    const store = await Store.open(be);
    expect(store.loadedAll).toBe(true);
    expect(store.cacheGet('k')?.value).toEqual({ saved: 'earlier' });
  });
});
