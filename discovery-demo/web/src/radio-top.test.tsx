// @vitest-environment happy-dom
/**
 * RADIO-TOP-001 (owner, 2026-12-08): "On the radio tab add a button to go back to the top when scrolling down to far".
 * The Radio page uses the queue's Back to the top button (QUEUE-TOP-001). It appears once the station search box has
 * scrolled away above the screen -- the point where the listener can no longer search or filter without scrolling
 * back -- and a press returns to the top and puts focus on the Radio heading.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GLYPH_PATHS } from '@now-playing/aqua-ui/icons';
vi.mock('./engine/radio-client', () => ({
  matchSongBroadcast: async () => null,
  radioDirectory: { page: async () => ({ stations: [], nextOffset: null }), search: async () => [], countries: async () => [] },
  radioSession: { subscribe: () => () => {}, get: () => ({ station: null }), setStations: () => {} },
  favouriteStations: async () => [], saveFavouriteStations: async (s: unknown) => s, stationMetadata: async () => ({ state: 'unavailable', kind: 'programme', artist: null }), shareRadioPlaces: async () => {},
}));
vi.mock('./engine/radio-playing-client', () => ({ radioPlayingNow: { search: async () => [] } }));
const { Radio } = await import('./Radio');

let root: Root, host: HTMLDivElement;
let searchBottom = 300;
let reduced = false;
const scrollTo = vi.fn();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(async () => {
  searchBottom = 300;
  reduced = false;
  scrollTo.mockClear();
  vi.stubGlobal('scrollTo', scrollTo);
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') ? reduced : false, media: q, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Radio onTune={() => {}} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const q = host.querySelector<HTMLElement>('#radio-q')!;
  q.getBoundingClientRect = () => ({ top: searchBottom - 44, bottom: searchBottom, left: 0, right: 300, width: 300, height: 44, x: 0, y: searchBottom - 44, toJSON() {} }) as DOMRect;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = () => host.querySelector<HTMLButtonElement>('button[aria-label="Back to the top"]');
const scrollPast = async (bottom: number) => {
  searchBottom = bottom;
  await act(async () => {
    window.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 40));
  });
};

describe('Back to the top on the Radio tab (RADIO-TOP-001)', () => {
  it('is not there while the station search box is on screen', async () => {
    expect(button()).toBeNull();
    await scrollPast(10);
    expect(button()).toBeNull();
  });

  it('appears once the search box has scrolled away, with the up arrow', async () => {
    await scrollPast(-5);
    expect(button()).not.toBeNull();
    expect([...button()!.querySelectorAll('path')].map((p) => p.getAttribute('d'))).toContain(GLYPH_PATHS['chevron-up']);
  });

  it('goes away again when the listener scrolls back up', async () => {
    await scrollPast(-400);
    expect(button()).not.toBeNull();
    await scrollPast(200);
    expect(button()).toBeNull();
  });

  it('a press goes back to the top and focuses the Radio heading', async () => {
    await scrollPast(-2000);
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement?.id).toBe('radio-h');
  });

  it('jumps instantly when less motion is asked for', async () => {
    reduced = true;
    await scrollPast(-2000);
    await act(async () => button()!.click());
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });
});
