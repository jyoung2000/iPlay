import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Cancelled, CancelToken, Meter, type Http } from './net';
import { YouTubeMusic } from './ytmusic';
import type { CatalogRecovery } from './catalog-recovery';
import type { Store } from './store';

const page = JSON.parse(readFileSync(resolve('src/engine/golden/ytm-search.json'), 'utf8'));
function cache() {
  const rows = new Map<string, { value: unknown; ttl: number }>();
  const store = {
    cacheGet: (key: string) => rows.get(key),
    cachePut: async (key: string, _kind: string, value: unknown, ttl: number) => { rows.set(key, { value, ttl }); },
  } as unknown as Store;
  return { store, rows };
}

it('shares one page across 50 simultaneous limits, then reuses it without sharing mutable rows', async () => {
  const { store, rows } = cache();
  const getJson = vi.fn(async (_url, { meter }) => { meter?.add('metadata', 823); return page; });
  const yt = new YouTubeMusic({ getJson } as unknown as Http, store);
  const meters = Array.from({ length: 50 }, () => new Meter(5000, 5000));
  const results = await Promise.all(meters.map((meter, i) =>
    yt.search(i % 2 ? 'CAFÉ   song' : ' cafe\u0301 song ', i+1, { meter })));
  expect(getJson).toHaveBeenCalledTimes(1);
  expect(meters.reduce((sum, m) => sum + m.total, 0)).toBe(823);
  expect(results[0]).toHaveLength(1);
  expect(results[1]).toHaveLength(2);
  results[0]![0]!.artists.push('caller edit');
  expect(results[1]![0]!.artists).not.toContain('caller edit');
  const later = await yt.search('café song', 10);
  expect(later[0]!.artists).not.toContain('caller edit');
  expect(later.length).toBeGreaterThan(1);
  expect(getJson).toHaveBeenCalledTimes(1);
  expect([...rows.values()].map(row => row.ttl)).toEqual([900]);
  await yt.search('café song', 3, { refresh:true });
  expect(getJson).toHaveBeenCalledTimes(2);
});

it('keeps providers, filters, punctuation, and sessions separate and expires misses early', async () => {
  const getJson = vi.fn(async () => ({}));
  const { store, rows } = cache();
  const http = { getJson } as unknown as Http;
  const yt = new YouTubeMusic(http, store);
  await Promise.all([yt.search('A+B'), yt.search('A B'), yt.searchVideos('A+B', 2),
    yt.searchVideos('a+b', 8), yt.searchYouTube('A+B', 1), yt.searchYouTube('A+B', 10),
    new YouTubeMusic(http, cache().store).search('A+B')]);
  expect(getJson).toHaveBeenCalledTimes(5);
  expect([...rows.values()].map(row => row.ttl)).toEqual([60, 60, 60, 60]);
});

it('detaches a cancelled listener and aborts only when everyone leaves, including immediate re-entry', async () => {
  const pending: { token: CancelToken; resolve: (value: unknown) => void }[] = [];
  const getJson = vi.fn((_url, {token}) => new Promise(resolve => pending.push({token,resolve})));
  const yt = new YouTubeMusic({ getJson } as unknown as Http, cache().store);
  const a = new CancelToken(), b = new CancelToken();
  const first = yt.search('row', 1, { token:a });
  const next = yt.search('row', 3, { token:b });
  a.cancel();
  expect(getJson).toHaveBeenCalledOnce();
  expect(pending[0]!.token.cancelled).toBe(false);
  await expect(first).rejects.toBeInstanceOf(Cancelled);
  b.cancel();
  expect(pending[0]!.token.cancelled).toBe(true);
  const fresh = yt.search('row', 3);
  await expect(next).rejects.toBeInstanceOf(Cancelled);
  pending[0]!.resolve({});
  pending[1]!.resolve(page);
  expect((await fresh).length).toBeGreaterThan(1);
  expect(await yt.search('row', 3)).toEqual(await fresh);
  expect(getJson).toHaveBeenCalledTimes(2);
});

it('cleans up after a shared failure and applies recovery eligibility per listener', async () => {
  const getJson = vi.fn().mockRejectedValueOnce(new Error('HTTP 429')).mockResolvedValue(page);
  const tracks = vi.fn(async (_q, _background, official) => [{ title: official ? 'official' : 'interactive' }]);
  const yt = new YouTubeMusic({ getJson } as unknown as Http, undefined, true, { tracks } as unknown as CatalogRecovery);
  const [background, interactive] = await Promise.all([yt.search('row'), yt.search('row', 2, { foreground:true })]);
  expect(getJson).toHaveBeenCalledOnce();
  expect(background[0]!.title).toBe('official');
  expect(interactive[0]!.title).toBe('interactive');
  expect((await yt.search('row')).length).toBeGreaterThan(1);
  expect(getJson).toHaveBeenCalledTimes(2);
});

it('keeps the interactive deadline when it joins a slow background request', async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: unknown) => void;
    const getJson = vi.fn(() => new Promise(resolve => { finish=resolve; }));
    const tracks = vi.fn(async () => [{title:'interactive'}]);
    const yt = new YouTubeMusic({ getJson } as unknown as Http, undefined, true, { tracks } as unknown as CatalogRecovery);
    const background = yt.search('row');
    const play = yt.search('row', 1, {foreground:true});
    await vi.advanceTimersByTimeAsync(4500);
    expect(tracks).toHaveBeenCalledOnce();
    expect((await play)[0]!.title).toBe('interactive');
    finish(page);
    expect((await background).length).toBeGreaterThan(1);
    expect(getJson).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
