// @vitest-environment happy-dom
import { afterEach, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Results, rowId } from './Results';
import type { RecItem } from './api';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('keeps scroll targets and the playing row, mounts nearby controls and releases distant ones', () => {
  const watchers = new Map<Element, (near: boolean) => void>();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private cb: (events: Partial<IntersectionObserverEntry>[]) => void, private opts?: IntersectionObserverInit) {}
    observe(target: Element) {
      if (this.opts?.rootMargin?.includes('px')) watchers.set(target, near =>
        this.cb([{ target, isIntersecting: near, boundingClientRect: new DOMRect(0, 0, 350, 191) }]));
    }
    unobserve(el: Element) { watchers.delete(el); }
    disconnect() {}
  });
  const items = Array.from({ length: 200 }, (_, i) => ({
    track: { key: 'k' + i, title: 'Song ' + i, artist: 'Singer', artists: ['Singer'], tags: [], duration: 180 },
    rank: i + 1, reasons: [], playback: { kind: 'preview', preview: { url: 'https://example.org/song.mp3' } }, characteristics: {},
  })) as unknown as RecItem[];
  const play = vi.fn();
  const { container, unmount } = render(<Results seeds={[]} items={items} focusKey={null} playingKey="k160"
    onRemoveSeed={vi.fn()} onEmphasis={vi.fn()} flags={{}} onFocus={vi.fn()} onPlay={play}
    onPlayTrack={vi.fn()} onFeedback={vi.fn()} lists={[]} onLists={vi.fn()} />);
  const at = (i: number) => document.getElementById(rowId('k' + i))!;
  expect(container.querySelectorAll('.recs > li')).toHaveLength(200);
  expect(container.querySelectorAll('.rec__art').length).toBeLessThan(20);
  expect(at(160).getAttribute('aria-current')).toBe('true');
  expect(at(150).querySelector('.rec__art')).toBeNull();
  act(() => watchers.get(at(150))!(true));
  expect(at(150).querySelector('.rec__art')).toBeTruthy();
  fireEvent.click(at(150));
  expect(play).toHaveBeenCalledWith(items[150]);
  act(() => watchers.get(at(150))!(false));
  expect(at(150).querySelector('.rec__art')).toBeNull();
  expect(at(150).style.height).toBe('191px');
  expect([...container.querySelectorAll('.recs > li')].map(row => row.id)).toEqual(items.map(x => rowId(x.track.key)));
  unmount();
  expect(watchers.size).toBe(0);
});
