// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { RecItem, Track } from './api';
import { Results } from './Results';

const warm = vi.hoisted(() => vi.fn());
vi.mock('./engine/warm-shell', () => ({ warmer: () => ({ warm }) }));
const track = (k: string) => ({ key: k, title: k, artists: ['Artist'], provider: 'deezer', platform_id: k, tags: [] } as unknown as Track);
const item = (k: string) => ({ track: track(k), rank: 1, reasons: [], characteristics: {}, playback: { open: [], embed: null, preview: null } } as unknown as RecItem);
const props = (items: RecItem[], ready = new Set<string>()) => ({
  items, seeds: [], onRemoveSeed: vi.fn(), onEmphasis: vi.fn(), focusKey: null, playingKey: null,
  flags: {}, onFocus: vi.fn(), onPlay: vi.fn(), onPlayTrack: vi.fn(), onFeedback: vi.fn(),
  cacheOf: (k: string) => ready.has(k) ? { state: 'ready' as const, kept: false, text: '', glyph: '', progress: 100, indeterminate: false, keptText: null } : null,
});
let observed: Element[] = [];
let fire: ((entries: { target: Element; isIntersecting: boolean }[]) => void) | null = null;
const oldIO = globalThis.IntersectionObserver;
class FakeIO {
  constructor(cb: (entries: { target: Element; isIntersecting: boolean }[]) => void) { fire = cb; }
  observe(el: Element) { if (!observed.includes(el)) observed.push(el); }
  unobserve(el: Element) { observed = observed.filter((e) => e !== el); }
  disconnect() { observed = []; }
}
afterEach(() => { cleanup(); warm.mockClear(); fire = null; observed = []; Object.assign(globalThis, { IntersectionObserver: oldIO }); });

describe('QUEUE-SKIP-WARM-001: warm the queue row before the listener taps it', () => {
  it('waits for the visible rows to settle, then warms only up to three uncached songs in display order', async () => {
    Object.assign(globalThis, { IntersectionObserver: FakeIO });
    const songs = ['a','b','c','d','e','f'].map(item);
    render(<Results {...props(songs, new Set(['a','c']))} />);
    expect(observed).toHaveLength(6);
    observed.forEach((el, i) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ ...el.getBoundingClientRect(), top: i * 100 } as DOMRect));
    await act(async () => { fire!([observed[5],observed[0],observed[1],observed[2],observed[3],observed[4]].map((target) => ({ target: target!, isIntersecting: true }))); });
    expect(warm).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 460)); });
    expect(warm.mock.calls.map(([t]) => t.key)).toEqual(['b','d','e']);
  });
  it('immediately warms the aimed row on hover/focus, not the rows outside the viewport', () => {
    Object.assign(globalThis, { IntersectionObserver: FakeIO });
    const { container } = render(<Results {...props([item('a'), item('b')])} />);
    const row = container.querySelectorAll('li.rec')[1]!;
    fireEvent.pointerOver(row);
    expect(warm.mock.calls.map(([t]) => t.key)).toEqual(['b']);
    fireEvent.focus(row);
    expect(warm.mock.calls.map(([t]) => t.key)).toEqual(['b','b']);
  });
  it('does not warm an imported local file or a row already held on the phone', () => {
    Object.assign(globalThis, { IntersectionObserver: FakeIO });
    const imported = { ...track('local'), provider: 'imported', url: 'imported:my-song' } as unknown as Track;
    const { container } = render(<Results {...props([{ ...item('local'), track: imported }, item('held')], new Set(['held']))} />);
    for (const row of container.querySelectorAll('li.rec')) fireEvent.pointerOver(row);
    expect(warm).not.toHaveBeenCalled();
  });
});

it('leaves untouched rows subscribed when the playing song changes and uses the latest play action', () => {
  Object.assign(globalThis, { IntersectionObserver: FakeIO });
  const songs = ['a','b','c','d','e','f'].map(k => ({ ...item(k), playback: { ...item(k).playback, preview: '/p/' + k } }));
  const first = props(songs);
  const later = vi.fn();
  const { container, rerender } = render(<Results {...first} playingKey="a" />);
  const untouched = container.querySelectorAll('li.rec')[4]!;
  const removed = vi.spyOn(FakeIO.prototype, 'unobserve');
  try {
    rerender(<Results {...first} onPlay={later} playingKey="b" />);
    expect(removed).not.toHaveBeenCalledWith(untouched);
    expect(container.querySelector('[aria-current=true]')?.textContent).toContain('b');
    fireEvent.click(untouched);
    expect(later).toHaveBeenCalledWith(songs[4]);
    expect(first.onPlay).not.toHaveBeenCalled();
  } finally { removed.mockRestore(); }
});
