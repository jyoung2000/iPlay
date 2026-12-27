import { afterEach, expect, it, vi } from 'vitest';
import { api, type SearchResponse, type Track } from '../api';
import { LocalApi } from './local-api';
import { CancelToken } from './net';
import { Store, MemoryBackend } from './store';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('publishes the first provider at 80ms, then merges in source order with usable alternate links', async () => {
  vi.useFakeTimers();
  const rows: SearchResponse[] = [];
  const request = vi.fn(async (path: string) => {
    const source = new URL(path, 'https://test.invalid').searchParams.get('sources')!;
    const ms = source === 'apple' ? 80 : 2500;
    await new Promise(resolve => setTimeout(resolve, ms));
    const track = { provider: source, key: 'k', artist: 'Singer', title: 'Test', duration: 140,
      platform_id: source + '-1', url: 'https://test.invalid/' + source };
    return new Response(JSON.stringify({ results: [track], sources: { [source]: { state: 'ok' } }, ms, bytes: 21 }));
  });
  vi.stubGlobal('fetch', request);
  const done = api.search('Singer', undefined, ['ytmusic', 'apple'], r => rows.push(r));
  await vi.advanceTimersByTimeAsync(80);
  expect(rows[0]?.results[0]?.provider).toBe('apple');
  await vi.advanceTimersByTimeAsync(2420);
  const result = await done;
  expect(result.results).toHaveLength(1);
  expect(result.results[0]).toMatchObject({ provider: 'ytmusic', also_on: [{ provider: 'apple', id: 'apple-1', url: 'https://test.invalid/apple' }] });
  expect(result.bytes).toBe(42);
  expect(rows[0]!.results[0]!.also_on).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(2);
});

it('joins equivalent phone and car searches per engine, releasing the provider only after the last cancellation', async () => {
  const calls: AbortSignal[] = [];
  const search = vi.fn((_q: string, _n: number, ctx: { token: CancelToken }) => {
    calls.push(ctx.token.signal);
    return new Promise<never>((_, reject) => ctx.token.signal.addEventListener('abort', () => reject(new Error('cancelled'))));
  });
  const local = new LocalApi({ store: await Store.open(new MemoryBackend()), encoder: null, port: { request: vi.fn() } });
  vi.spyOn(local.ytm, 'search').mockImplementation(search as never);
  const a = new CancelToken(), b = new CancelToken();
  const phone = local.handle('GET','/api/search?sources=ytmusic&q=The%20Song', null, a);
  const car = local.handle('GET','/api/search?sources=ytmusic&q=the%20%20song', null, b);
  await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
  expect(search).toHaveBeenCalledTimes(1);
  a.cancel();
  expect(calls[0]!.aborted).toBe(false);
  b.cancel();
  expect(calls[0]!.aborted).toBe(true);
  await Promise.allSettled([phone, car]);
});

it('does not add alternate links to the cached provider row across repeat searches', async () => {
  const local = new LocalApi({ store: await Store.open(new MemoryBackend()), encoder: null, port: { request: vi.fn() } });
  const first = { provider: 'ytmusic', key: 'song', artist: 'One', artists: ['One'], title: 'Tune', duration: 180, platform_id: '1' } as Track;
  vi.spyOn(local.ytm, 'search').mockResolvedValue([first] as never);
  vi.spyOn(local.ytm, 'searchYouTube').mockResolvedValue([{ ...first, platform_id: '2' }] as never);
  const run = async () => (await local.handle('GET','/api/search?sources=ytmusic,youtube&q=Tune')).body as SearchResponse;
  expect((await run()).results[0]?.also_on).toHaveLength(1);
  expect((await run()).results[0]?.also_on).toHaveLength(1);
  expect(first.also_on).toBeUndefined();
});
