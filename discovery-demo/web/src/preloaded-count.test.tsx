// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { Track } from './api';
import { publishCards } from './card-cache-context';
import { usePreloadedCount } from './RowPlay';
import type { CardCache } from './engine/queue-controls';

it('counts each ready queue song once and updates on completion, eviction and clearing', () => {
  const rows = ['a', 'a', 'b'].map(key => ({key} as Track));
  const ready = new Set(['outside']);
  const lookup = (key: string) => ({ state: ready.has(key) ? 'ready' : 'downloading', progress: 99 } as CardCache);
  const { result, rerender, unmount } = renderHook((tracks: Track[]) => usePreloadedCount(tracks, lookup), {initialProps:rows});
  expect(result.current).toBe(0);
  act(() => { ready.add('a'); publishCards(); });
  expect(result.current).toBe(1);
  act(() => { ready.add('b'); publishCards(); });
  expect(result.current).toBe(2);
  act(() => { ready.delete('a'); publishCards(); });
  expect(result.current).toBe(1);
  rerender([]);
  expect(result.current).toBe(0);
  unmount();
});
