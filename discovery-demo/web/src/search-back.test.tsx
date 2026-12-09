// @vitest-environment happy-dom
/**
 * SEARCH-BACK-001 (owner, 2026-12-08): "when the user enters text in the search bar the magnifying glass should turn
 * to a back arrow that gets rid of search when clicked".
 * The Discover search bar: an empty bar shows the magnifier (a picture, not a control). Once there is text it shows
 * the same left-pointing chevron as every Back button in the app, as a real 44px button. Pressing it clears the
 * words and the results and leaves the field, so the phone's keyboard goes away. The ✕ inside the bar still only
 * clears the words and keeps typing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type * as Api from './api';
import type { SearchResponse, Track } from './api';
import { GLYPH_PATHS } from '@now-playing/aqua-ui/icons';

const track = { key: 'dz:1', title: 'Overseas', artist: 'Ken Carson', artists: ['Ken Carson'], album: 'Overseas', duration: 136, artwork: null, preview: null, provider: 'deezer', platform_id: '1', url: null, release: null } as unknown as Track;
const songs = { results: [track], sources: { deezer: { state: 'ok', count: 1 } }, ms: 5, bytes: 0 } as unknown as SearchResponse;
vi.mock('./api', async (orig) => {
  const real = await orig<typeof Api>();
  return {
    ...real,
    api: {
      ...real.api,
      search: () => Promise.resolve(songs),
      searchLyrics: () => Promise.resolve({ mode: 'lyrics', query: 'q', results: [], named: 0, unplayable: 0, sources: {}, ms: 1, bytes: 0 }),
      searchAlbums: () => Promise.resolve({ query: 'q', sources: {}, albums: [] }),
      searchArtists: () => Promise.resolve({ query: 'q', artists: [] }),
    },
  };
});
const { Search } = await import('./Search');

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Search seeds={[]} onAdd={() => {}} onPreview={() => {}} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const field = () => host.querySelector<HTMLInputElement>('#q')!;
const back = () => host.querySelector<HTMLButtonElement>('button[aria-label="Leave search"]');
const iconPaths = () => [...host.querySelectorAll('.search__icon path, .search__back path')].map((p) => p.getAttribute('d'));
const type = async (text: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(field(), text);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Enter submits at once, as the existing search tests do, rather than waiting out the typing pause.
  await act(async () => {
    field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 30));
  });
};

describe('the search bar\u2019s magnifier becomes a Back arrow while there is text (SEARCH-BACK-001)', () => {
  it('an empty bar shows the magnifier, and it is not a button', () => {
    expect(back()).toBeNull();
    expect(iconPaths()).toContain(GLYPH_PATHS.search);
    expect(host.querySelector('.search__icon')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('typing turns the magnifier into a Back arrow (the app\u2019s Back chevron)', async () => {
    await type('ken carson');
    expect(back()).not.toBeNull();
    expect(iconPaths()).toContain(GLYPH_PATHS['chevron-left']);
    expect(iconPaths()).not.toContain(GLYPH_PATHS.search);
    expect(back()!.type).toBe('button');
  });

  it('the arrow stays put while results load, so it never jumps from under a finger', async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      set.call(field(), 'ken');
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Before the debounce settles and while the answer is on its way.
    expect(back()).not.toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(back()).not.toBeNull();
  });

  it('pressing it gets rid of the search: words, results and focus all go', async () => {
    await type('ken carson');
    field().focus();
    expect(host.textContent).toContain('Overseas');
    await act(async () => back()!.click());
    expect(field().value).toBe('');
    expect(host.textContent).not.toContain('Overseas');
    expect(document.activeElement).not.toBe(field());
    // And the magnifier is back.
    expect(back()).toBeNull();
    expect(iconPaths()).toContain(GLYPH_PATHS.search);
  });

  it('the \u2715 still only clears the words and keeps the cursor in the field', async () => {
    await type('ken carson');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!.click());
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
  });
});
