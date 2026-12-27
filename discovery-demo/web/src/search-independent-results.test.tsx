// @vitest-environment happy-dom
/** Regression for independent search sources and immediate invalidation of obsolete replies. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type * as Api from './api';
import type { AlbumSearchResponse, SearchResponse, Track } from './api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const track: Track = { id: 'lyric-song', key: 'lyric-song', title: 'Lyric Song', artist: 'Singer', artists: ['Singer'], duration: 180, provider: 'ytmusic', platform_id: 'lyric-song' };
const lyricReply = { results: [track], named: 1, unplayable: 0 };
const albumReply: AlbumSearchResponse = { query: 'where did all the stars go', sources: {}, albums: [{ id: 'dz:99', provider: 'deezer', title: 'The Unheld Album', artist: 'Singer', artwork: null, year: '2024', kind: 'album', count: 10, url: '' }] };
const emptySongs = (query: string): SearchResponse => ({ query, results: [], sources: {}, ms: 0, bytes: 0 }) as SearchResponse;
const search = vi.fn((_query: string, _signal?: AbortSignal, _sources?: readonly string[]) => new Promise<SearchResponse>(() => {}));
const searchLyrics = vi.fn((_query: string, _signal?: AbortSignal) => new Promise<typeof lyricReply>(() => {}));
const searchAlbums = vi.fn((_query: string, _signal?: AbortSignal) => new Promise<AlbumSearchResponse>(() => {}));
vi.mock('./api', async (orig) => {
  const real = await orig<typeof Api>();
  return { ...real, api: { ...real.api, search: (q: string, s?: AbortSignal, sources?: readonly string[]) => search(q, s, sources), searchLyrics: (q: string, s?: AbortSignal) => searchLyrics(q, s), searchAlbums: (q: string, s?: AbortSignal) => searchAlbums(q, s) } };
});
vi.mock('./engine/warm-shell', () => ({ warmer: () => ({ warmFirst: () => {}, warm: () => {} }) }));
const { Search } = await import('./Search');
const props = { seeds: [], onAdd: () => {}, onPreview: () => {} };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  search.mockReset(); searchLyrics.mockReset(); searchAlbums.mockReset();
  search.mockImplementation(() => new Promise(() => {}));
  searchLyrics.mockImplementation(() => new Promise(() => {}));
  searchAlbums.mockImplementation(() => new Promise(() => {}));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const edit = async (text: string) => {
  const input = host.querySelector<HTMLInputElement>('#q')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const submit = async () => {
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};
const settle = async (fn: () => void) => { await act(async () => { fn(); await Promise.resolve(); }); };
const paste = async (text: string) => {
  const input = host.querySelector<HTMLInputElement>('#q')!;
  await act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
    input.dispatchEvent(event);
  });
  // happy-dom does not perform the browser's default input replacement after a paste event.
  await edit(text);
};

it('shows a ready song even when the normally quick group is still pending', async () => {
  search.mockImplementation((_q, _s, sources) => sources?.includes('spotify')
    ? Promise.resolve({ ...emptySongs('singer'), results: [track] }) : new Promise(() => {}));
  await act(async () => root.render(<Search {...props} />));
  await edit('singer');
  await submit();
  expect(host.querySelector('[aria-label="Results for singer"]')?.textContent).toContain(track.title);
});

it('keeps the same live request on Enter and immediately restores a completed query on backspace', async () => {
  vi.useFakeTimers();
  try {
    const pending = deferred<SearchResponse>();
    search.mockReturnValue(pending.promise);
    await act(async () => root.render(<Search {...props} />));
    await edit('singer');
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(search).toHaveBeenCalledTimes(2);
    await submit();
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls[0]![1]?.aborted).toBe(false);
    await settle(() => pending.resolve({ ...emptySongs('singer'), results: [track] }));
    search.mockResolvedValue(emptySongs('singers'));
    await edit('singers');
    await submit();
    expect(host.textContent).not.toContain(track.title);
    await edit('singer');
    expect(host.textContent).toContain(track.title);
    expect(search).toHaveBeenCalledTimes(4);
  } finally { vi.useRealTimers(); }
});

it('publishes lyric matches for a five-word query while both title waves remain unanswered', async () => {
  const lyrics = deferred<typeof lyricReply>();
  searchLyrics.mockReturnValue(lyrics.promise);
  await act(async () => root.render(<Search {...props} />));
  await edit('where did all the stars go');
  await submit();
  await settle(() => lyrics.resolve(lyricReply));
  expect(host.querySelector('[aria-label="Songs with the words where did all the stars go"]')?.textContent).toContain('Lyric Song');
});

it('publishes album matches while both title waves remain unanswered', async () => {
  const albums = deferred<AlbumSearchResponse>();
  searchAlbums.mockReturnValue(albums.promise);
  await act(async () => root.render(<Search {...props} onOpenAlbumTarget={() => {}} />));
  await edit('where did all the stars go');
  await submit();
  await settle(() => albums.resolve(albumReply));
  expect(host.querySelector('[aria-label="Albums for where did all the stars go"]')?.textContent).toContain('The Unheld Album');
});

it('does not publish old lyric or album replies after a query edit, even if their providers ignore abort', async () => {
  const lyrics = deferred<typeof lyricReply>();
  const albums = deferred<AlbumSearchResponse>();
  searchLyrics.mockReturnValue(lyrics.promise);
  searchAlbums.mockReturnValue(albums.promise);
  await act(async () => root.render(<Search {...props} onOpenAlbumTarget={() => {}} />));
  await edit('where did all the stars go');
  await submit();
  await edit('di');
  await settle(() => { lyrics.resolve(lyricReply); albums.resolve(albumReply); });
  expect(host.querySelector('[aria-label="Songs with the words where did all the stars go"]')).toBeNull();
  expect(host.querySelector('[aria-label="Albums for where did all the stars go"]')).toBeNull();
  expect(host.textContent).not.toContain('The Unheld Album');
});

it.each([
  ['typing a replacement', 'new artist'],
  ['backspacing below autocomplete length', 'di'],
  ['pasting replacement text', 'pasted artist'],
])('discards an obsolete reply immediately on %s before the debounce fires', async (_action, next) => {
  const old = deferred<SearchResponse>();
  search.mockImplementation((query) => query === 'different artist' ? old.promise : Promise.resolve(emptySongs(query)));
  await act(async () => root.render(<Search {...props} />));
  await edit('different artist');
  await submit();
  if (_action === 'pasting replacement text') await paste(next);
  else await edit(next);
  await settle(() => old.resolve({ ...emptySongs('different artist'), results: [track] }));
  expect(host.querySelector<HTMLInputElement>('#q')?.value).toBe(next);
  expect(host.querySelector('[aria-label="Results for different artist"]')).toBeNull();
  expect(host.textContent).not.toContain('Lyric Song');
});
