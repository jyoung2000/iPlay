/**
 * SERVICE-CANCEL-001 / SERVICE-CANCEL-002. The phone page abandons requests constantly: every
 * keystroke starts a new search and drops the last, and a listener leaving a page aborts its reads.
 * Before: the page dropped its own promise, but the service engine kept fetching — several searches'
 * worth of provider traffic for answers nobody would read, and the page's in-engine fallback ran to
 * completion too. Now the engine's reads carry a token that the abandonment cancels, and a shell that
 * supports it is told which request to stop.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Track } from '../api';
import { CancelToken } from './net';
import { LocalApi } from './local-api';
import { Store, MemoryBackend } from './store';
import { ServiceActor } from './service-actor';
import { ServiceClient, type Scheduler } from './service-client';

const track = (key: string): Track => ({ key, title: `T ${key}`, artist: 'A', provider: 'deezer', platform_id: key } as unknown as Track);

function fakeScheduler() {
  const timers = new Map<number, () => void>();
  let n = 0;
  const s: Scheduler = { set: (fn) => { timers.set(++n, fn); return n; }, clear: (h) => { timers.delete(h as number); } };
  return { s, timers, fire: () => { for (const [k, f] of [...timers]) { timers.delete(k); f(); } } };
}

const openApi = async (port: { request: (...a: unknown[]) => Promise<never> }) => {
  const store = await Store.open(new MemoryBackend());
  return new LocalApi({ store, port: port as never, encoder: null, spotifySearch: () => async () => [] });
};
type Sources = Record<string, { state: string }>;

describe('the page\'s engine reads stop when the page moves on', () => {
  it('does not start a provider read for a request already abandoned', async () => {
    let asked = 0;
    const api = await openApi({ request: async () => { asked++; throw new Error('offline'); } });
    const token = new CancelToken();
    token.cancel('the page moved on');
    const abandoned = await api.handle('GET', '/api/search?q=ken%20carson', null, token);
    expect(asked, 'no provider was asked').toBe(0);
    expect((abandoned.body as { sources: Sources }).sources).toBeTruthy();
    // The same search without the token does ask the providers: the stop came from the token, not the route.
    await api.handle('GET', '/api/search?q=ken%20carson');
    expect(asked).toBeGreaterThan(0);
  });

  it('carries the token into the album, artist and lyrics routes too', async () => {
    const asked: string[] = [];
    const api = await openApi({ request: async (...a: unknown[]) => { asked.push((a[0] as { url: string }).url); throw new Error('offline'); } });
    const token = new CancelToken();
    token.cancel('the page moved on');
    await api.handle('GET', '/api/search/albums?q=ken%20carson', null, token);
    await api.handle('GET', '/api/search/artists?q=ken%20carson', null, token);
    await api.handle('GET', '/api/search/lyrics?q=where%20did%20all%20the%20stars%20go', null, token);
    expect(asked).toEqual([]);
  });
});

describe('ServiceActor', () => {
  const setup = () => {
    const replies: [string, unknown][] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const local = { handle: vi.fn(async (_m: string, _p: string, _b: unknown, _token?: unknown) => { await gate; return { status: 200, body: { ok: true } }; }) };
    const actor = new ServiceActor({ local, queue: {} as never, cars: {} as never, reply: (id, json) => replies.push([id, JSON.parse(json)]) });
    return { actor, local, replies, release: () => release() };
  };

  it('hands each request its own token, cancels it on abandon, and delivers no reply for it', async () => {
    const t = setup();
    const p = t.actor.onRequest(JSON.stringify({ id: 'r1', method: 'GET', path: '/api/search?q=x', body: null }));
    expect(t.local.handle).toHaveBeenCalledTimes(1);
    const token = t.local.handle.mock.calls[0]![3] as CancelToken;
    expect(token, 'the engine read got a token').toBeInstanceOf(CancelToken);
    expect(token.cancelled).toBe(false);
    expect(t.actor.cancel('r1')).toBe(true);
    expect(token.cancelled, 'abandoning cancels the engine\'s reads').toBe(true);
    t.release();
    expect(await p).toBe(true);
    expect(t.replies, 'an abandoned request is never answered').toHaveLength(0);
  });

  it('delivers the reply for a request that finished, and forgets its token', async () => {
    const t = setup();
    const p = t.actor.onRequest(JSON.stringify({ id: 'r2', method: 'GET', path: '/api/library', body: null }));
    t.release();
    await p;
    expect(t.replies).toEqual([['r2', { status: 200, body: { ok: true } }]]);
    expect(t.actor.cancel('r2'), 'a finished request is not cancellable').toBe(false);
    expect(t.actor.cancel('never-existed')).toBe(false);
  });
});

describe('ServiceClient tells a shell that can stop work', () => {
  it('cancels the request on the shell when the page aborts it', async () => {
    const ids: number[] = [];
    const cancels: number[] = [];
    const c = new ServiceClient({ api: (id) => ids.push(id), cancel: (id) => cancels.push(id) }, fakeScheduler().s);
    const ctl = new AbortController();
    const p = c.request('GET', '/api/a', null, ctl.signal);
    ctl.abort();
    await expect(p).rejects.toMatchObject({ reason: 'aborted' });
    expect(cancels).toEqual(ids);
  });

  it('cancels on the shell when the request times out, and stays quiet on a shell without cancel', async () => {
    const f = fakeScheduler();
    const ids: number[] = [];
    const cancels: number[] = [];
    const c = new ServiceClient({ api: (id) => ids.push(id), cancel: (id) => cancels.push(id) }, f.s, { timeoutMs: 10 });
    const p = c.request('GET', '/api/a');
    f.fire();
    await expect(p).rejects.toMatchObject({ reason: 'timeout' });
    expect(cancels).toEqual(ids);

    const old = new ServiceClient({ api: () => undefined }, fakeScheduler().s);
    const ctl = new AbortController();
    const p2 = old.request('GET', '/api/a', null, ctl.signal);
    ctl.abort();
    await expect(p2).rejects.toMatchObject({ reason: 'aborted' });
  });

  it('offers cancel only when the shell exposes apiCancel', async () => {
    const { nativeApiBridge } = await import('./service-client');
    expect(nativeApiBridge({ AirwaveNative: { api: () => undefined } })!.cancel).toBeUndefined();
    const calls: number[] = [];
    const bridge = nativeApiBridge({ AirwaveNative: { api: () => undefined, apiCancel: (id: number) => calls.push(id) } })!;
    bridge.cancel?.(7);
    expect(calls).toEqual([7]);
  });
});

describe('a queue track list is unaffected by cancellation', () => {
  it('still answers ordinary native queue routes', async () => {
    const replies: [string, unknown][] = [];
    const queue = { snapshot: () => ({ count: 1 }), snapshotFor: () => ({ count: 1 }) };
    const actor = new ServiceActor({ local: { handle: async () => ({ status: 200, body: {} }) }, queue: queue as never, cars: {} as never, reply: (id, json) => replies.push([id, JSON.parse(json)]) });
    await actor.onRequest(JSON.stringify({ id: 'q1', method: 'POST', path: '/_native/queue/snapshot', body: { tracks: [track('a')] } }));
    expect(replies).toHaveLength(1);
  });
});
