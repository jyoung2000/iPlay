// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Track } from './api';
import { useListProgress, usePreloadedCount } from './RowPlay';
import { publishCards, useSongCard } from './card-cache-context';
import { dl } from './engine/downloads';
import { browserAudio, localLibrary } from './engine/local-audio';
import { withJob } from './engine/play-state';
import { readyMemo } from './engine/ready-memo';
import { useCardCache } from './useCardCache';
import { useKeptKeys } from './useKeptKeys';

vi.hoisted(() => {
  Object.assign(window, { AirwaveNative: { docker: true, hubMode: 'guest', downloads: vi.fn() } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const track = (id: string) => ({
  key: 'ytmusic:' + id, provider: 'ytmusic', platform_id: id, title: id,
} as Track);
const url = (t: Track) => 'https://music.youtube.com/watch?v=' + t.platform_id;

it('keeps navigation, rows and the meter in sync across verification, alternates and eviction', async () => {
  vi.useFakeTimers();
  const cached = track('aaaaaaaaaaa'), kept = track('bbbbbbbbbbb'), alternate = track('ccccccccccc');
  const stale = track('ddddddddddd');
  const imported = {key:'android:1', provider:'imported', url:'imported:1'} as unknown as Track;
  const rows = [cached, cached, kept, alternate, stale, imported];
  const copy = url(alternate).replace('music.', 'www.');
  const files = new Set([url(cached), url(kept)]);
  readyMemo.remember(url(stale));
  const batch = vi.spyOn(dl, 'localBatch').mockImplementation(async urls => ({
    items: Object.fromEntries(urls.map(u => [u, {
      cached: files.has(u) && u !== url(kept), kept: files.has(u) && u === url(kept),
    }])),
  }));
  vi.spyOn(dl, 'jobs').mockResolvedValue({jobs: []});
  const single = vi.spyOn(dl, 'local').mockRejectedValue(Error('Unexpected single lookup'));
  const {result, unmount} = renderHook(() => {
    const saved = useKeptKeys(rows);
    const cache = useCardCache(rows, saved);
    const lookup = (key: string) => withJob(cache(key), key === stale.key ? {state: 'done', percent: 100} : null);
    return {
      count: usePreloadedCount(rows, lookup), meter: useListProgress(rows, lookup),
      alternate: useSongCard(alternate.key, lookup), kept: useSongCard(kept.key, lookup),
      stale: useSongCard(stale.key, lookup), imported: useSongCard(imported.key, lookup),
    };
  });
  try {
    expect(result.current.count).toBe(0);
    expect(result.current.meter).toMatchObject({done: 0, total: 5});
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(batch).toHaveBeenCalledOnce();
    expect(single).not.toHaveBeenCalled();
    expect(result.current.count).toBe(0);
    expect(result.current.kept).toMatchObject({fromServer:true, prepared:false});
    const playable = new Set(files);
    vi.spyOn(browserAudio,'get').mockImplementation(u=>playable.has(u) ? 'blob:'+u : null);
    act(() => publishCards());
    expect(result.current.count).toBe(2);
    expect(result.current.meter).toMatchObject({done: 2, total: 5, progress: 40});
    expect(result.current.kept).toMatchObject({state: 'ready', kept: true});
    expect(result.current.stale?.state).not.toBe('ready');
    expect(result.current.imported?.state).not.toBe('ready');
    playable.add(copy);
    act(() => localLibrary.acceptServerFiles([copy, copy, url(cached)]));
    expect(result.current.alternate?.state).toBe('ready');
    expect(result.current.count).toBe(3);
    expect(result.current.meter).toMatchObject({done: 3, total: 5, progress: 60});
    files.clear();
    await act(async () => { await localLibrary.checkHeld([copy, url(cached), url(kept)]); });
    expect(result.current.alternate?.state).not.toBe('ready');
    expect(result.current.kept?.state).not.toBe('ready');
    expect(result.current.count).toBe(0);
    expect(result.current.meter).toMatchObject({done: 0, total: 5, progress: 0});
  } finally {
    unmount();
  }
});
