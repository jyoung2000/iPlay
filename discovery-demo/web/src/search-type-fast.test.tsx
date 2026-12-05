// @vitest-environment happy-dom
/**
 * SEARCH-TYPE-FAST-001. Owner, 2026-12-05: "typing in search feels laggy and not responsive sometimes". Measured in
 * the packaged app (4x CPU throttle): a key typed over a result list took 38-55 ms to reach the screen against 3-17 ms
 * over an empty page, because every keystroke drew the whole list again. A keystroke now draws the field only.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { SearchResponse, Track } from './api';
import type * as Api from './api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const track = (k: string): Track =>
  ({ key: k, title: `Song ${k}`, artist: 'Queen', artists: ['Queen'], album: null, duration: 300, artwork: null, preview: null,
    provider: 'ytmusic', platform_id: k, url: null, release: null }) as unknown as Track;
const search = vi.fn((q: string) => Promise.resolve({ query: q, results: [track('t1'), track('t2'), track('t3')], sources: { ytmusic: { state: 'ok', count: 3 } }, ms: 5, bytes: 0 } as unknown as SearchResponse));
vi.mock('./api', async (orig) => {
  const real = await orig<typeof Api>();
  return { ...real, api: { ...real.api, search: (q: string) => search(q), searchLyrics: () => new Promise(() => {}), searchAlbums: () => new Promise(() => {}), searchArtists: () => new Promise(() => {}) } };
});

let artDraws = 0;
vi.mock('./Art', () => ({ Art: () => { artDraws++; return null; } }));
const { Search } = await import('./Search');

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  search.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const type = async (text: string) => {
  const input = host.querySelector<HTMLInputElement>('#q')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { set.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); });
};
const props = { seeds: [], onAdd: () => {}, onPreview: () => {} };

it('typing over a result list does not draw the rows again', async () => {
  await act(async () => root.render(<Search {...props} />));
  await type('queen');
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  for (let i = 0; i < 40 && !host.querySelector('.track, li'); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  expect(host.textContent).toContain('Song t1');
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const before = artDraws;
  expect(before).toBeGreaterThan(0);
  // five more keys, each inside the live-search delay, so no new answer lands
  for (const t of ['queen ', 'queen b', 'queen bo', 'queen boh', 'queen bohe']) await type(t);
  expect(host.querySelector<HTMLInputElement>('#q')!.value).toBe('queen bohe');
  expect(artDraws).toBe(before);
});

it('the list is still drawn again when what it shows changes', async () => {
  await act(async () => root.render(<Search {...props} />));
  await type('queen');
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  for (let i = 0; i < 40 && !/Song t1/.test(host.textContent ?? ''); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const before = artDraws;
  // a parent update that changes what a row shows (the song now playing) reaches the rows
  await act(async () => root.render(<Search {...props} playingKey="t2" />));
  expect(artDraws).toBeGreaterThan(before);
});
