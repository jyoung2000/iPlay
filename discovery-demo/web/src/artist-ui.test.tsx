// @vitest-environment happy-dom
/**
 * ARTIST-PAGE-001 in the UI. Owner: "can we add artist pages where we can see all of an artist songs
 * and albums".
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type * as Api from './api';
import type { AlbumSummary, ArtistView as ArtistData, Track } from './api';

const artistCall = vi.fn();
const songsCall = vi.fn();
const albumCall = vi.fn();
// FEATURES-ALL-001: the features are their own request; none more unless a test says so.
const featuresCall = vi.fn();
vi.mock('./api', async (orig) => {
  const real = await orig<typeof Api>();
  return { ...real, api: { ...real.api, artist: (a: unknown) => artistCall(a), artistSongs: (a: unknown) => songsCall(a), artistFeatures: (a: unknown) => featuresCall(a), album: (a: unknown) => albumCall(a), artistSources: () => Promise.resolve({ songs: [], albums: [], singles: [], sources: {} }) } };
});
const { ArtistView, ArtistNames, artistTargetsOf, namesArtist, SONGS_FOLDED } = await import('./Artists');
const { AlbumView } = await import('./Albums');
const { TrackList } = await import('./Search');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const song = (k: string, title: string, artists = ['Ken Carson']): Track =>
  ({ key: k, title, artist: artists.join(', '), artists, album: 'A Great Chaos', duration: 150, artwork: null, preview: null, provider: 'deezer', platform_id: k, release: null, tags: [], artist_ids: { deezer: '2568121' } }) as unknown as Track;
const album = (id: string, title: string, kind: AlbumSummary['kind'], year: string): AlbumSummary => ({ id, provider: 'deezer', title, artist: 'Ken Carson', artwork: null, year, kind, count: 10, url: '' });
const popular = Array.from({ length: 14 }, (_, i) => song(`p${i}`, `Popular ${i + 1}`));
/** A song of another artist's that Ken Carson is on: their name second, and the lead's own id. */
const feature = (k: string, title: string, lead = 'Lil Tecca'): Track =>
  ({ ...song(k, title, [lead, 'Ken Carson']), artist_ids: { deezer: '14492701' } }) as unknown as Track;
const features = [feature('f0', 'Fell In Love'), ...Array.from({ length: 11 }, (_, i) => feature(`f${i + 1}`, `Guest ${i + 1}`, 'Playboi Carti'))];
const view: ArtistData = {
  id: 'dz:2568121', name: 'Ken Carson', picture: null, detail: '4.47M monthly audience', songs: popular,
  albums: [album('dz:1', 'xperiment', 'album', '2026'), album('dz:2', 'A Great Chaos', 'album', '2023'), album('dz:3', 'Teen X : Relapsed', 'ep', '2021')],
  singles: [album('dz:4', 'Possession', 'single', '2026')], features,
  links: { deezer: 'https://www.deezer.com/artist/2568121' }, sources: { deezer: { state: 'ok', count: 14 }, ytmusic: { state: 'ok', count: 0 } },
};
const every = [...popular, song('x1', 'Deep Cut One'), song('x2', 'Deep Cut Two')];

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  featuresCall.mockResolvedValue({ features: [], complete: true });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  artistCall.mockReset();
  songsCall.mockReset();
  albumCall.mockReset();
  featuresCall.mockReset();
});
const draw = async (el: React.ReactElement) => act(async () => root.render(el));
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const byText = (t: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(t));
const titles = (label: string) => [...host.querySelectorAll(`ul[aria-label="${label}"] .track__title`)].map((x) => x.textContent?.trim());
const page = (extra: Record<string, unknown> = {}) => (
  <ArtistView target={{ id: 'dz:2568121', name: 'Ken Carson' }} onBack={() => {}} onPreview={() => {}} onOpenAlbum={() => {}} onOpenArtist={() => {}} seedKeys={new Set()} onAdd={() => {}} {...extra} />
);

it('names each artist on a song as its own button; the first carries the song\u2019s artist id', async () => {
  expect(artistTargetsOf(song('a', 'deaf note', ['Ken Carson', 'Playboi Carti']))).toEqual([
    { name: 'Ken Carson', target: { id: 'dz:2568121', name: 'Ken Carson' } },
    { name: 'Playboi Carti', target: { name: 'Playboi Carti' } },
  ]);
  expect(artistTargetsOf({ ...song('b', 'x', ['Unknown artist']), artist_ids: {} } as never)).toEqual([{ name: 'Unknown artist', target: null }]);
  const open = vi.fn();
  await draw(<ArtistNames track={song('a', 'deaf note', ['Ken Carson', 'Playboi Carti'])} onOpen={open} />);
  expect(host.querySelector('.track__artist')!.textContent).toBe('Ken Carson, Playboi Carti');
  await act(async () => button('Open the artist Playboi Carti')!.click());
  expect(open).toHaveBeenCalledWith({ name: 'Playboi Carti' });
});

it('makes the artist on every song row a way to the artist page', async () => {
  const open = vi.fn();
  await draw(<TrackList tracks={[song('a', 'overseas')]} seedKeys={new Set()} onAdd={() => {}} onPreview={() => {}} label="Results" onOpenArtist={open} />);
  await act(async () => button('Open the artist Ken Carson')!.click());
  expect(open).toHaveBeenCalledWith({ id: 'dz:2568121', name: 'Ken Carson' });
});

it('opens on the most played songs, then offers every song once they are found', async () => {
  artistCall.mockResolvedValue({ artist: view });
  let release: (v: unknown) => void = () => {};
  songsCall.mockReturnValue(new Promise((r) => (release = r)));
  await draw(page());
  await flush();
  expect(host.querySelector('#artist-h')!.textContent).toBe('Ken Carson');
  expect(document.activeElement).toBe(button('Back'));
  expect(titles('Songs by Ken Carson')).toHaveLength(SONGS_FOLDED);
  expect(host.textContent).toContain('Most played');
  expect(host.textContent).toContain('Finding every song on Ken Carson\u2019s albums and singles');
  expect(songsCall).toHaveBeenCalledWith({ id: 'dz:2568121', name: 'Ken Carson' });

  await act(async () => { release({ songs: every, opened: 4, failed: 0 }); });
  await flush();
  expect(host.textContent).not.toContain('Finding every song');
  expect(host.querySelector('.album__meta')!.textContent).toBe('4.47M monthly audience · 16 songs · 3 albums · 12 features');
  await act(async () => byText('Show all 16 songs')!.click());
  expect(titles('Songs by Ken Carson')).toEqual(every.map((t) => t.title));
  expect(host.textContent).toContain('All songs');
});

it('plays the whole list from its first song', async () => {
  artistCall.mockResolvedValue({ artist: view });
  songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  const play = vi.fn();
  await draw(page({ onPreview: play }));
  await flush();
  await act(async () => button('Play songs by Ken Carson')!.click());
  expect(play).toHaveBeenCalledWith(every[0], every);
});

it('plays Most played as its own playlist, not the hidden full catalogue (ARTIST-TOP-PLAY-001)', async () => {
  artistCall.mockResolvedValue({ artist: view }); songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  const playAll = vi.fn(); const preview = vi.fn();
  await draw(page({ onPlayAll: playAll, onPreview: preview })); await flush();
  const play = button('Play most played songs by Ken Carson');
  expect(play).not.toBeNull();
  expect(play!.querySelector('svg')).not.toBeNull();
  await act(async () => play!.click());
  expect(playAll).toHaveBeenCalledExactlyOnceWith(every.slice(0, SONGS_FOLDED));
  expect(playAll.mock.calls[0]![0].map((t: Track) => t.title)).toEqual(titles('Songs by Ken Carson'));
  expect(preview).not.toHaveBeenCalled();
  expect(playAll.mock.calls[0]![0].some((t: Track) => t.key === 'x1')).toBe(false);
});

it('passes the section playlist to the ordinary full-song path when no list-start callback is supplied', async () => {
  artistCall.mockResolvedValue({ artist: view }); songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  const preview = vi.fn(); await draw(page({ onPreview: preview })); await flush();
  const play = button('Play most played songs by Ken Carson'); expect(play).not.toBeNull();
  await act(async () => play!.click());
  expect(preview).toHaveBeenCalledExactlyOnceWith(every[0], every.slice(0, SONGS_FOLDED));
});

it('plays all displayed songs from the expanded section without changing the artist-wide play action', async () => {
  artistCall.mockResolvedValue({ artist: view }); songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  const playAll = vi.fn(); await draw(page({ onPlayAll: playAll })); await flush();
  await act(async () => byText('Show all 16 songs')!.click());
  const play = button('Play all songs by Ken Carson'); expect(play).not.toBeNull();
  await act(async () => play!.click()); expect(playAll).toHaveBeenLastCalledWith(every);
  await act(async () => button('Play songs by Ken Carson')!.click()); expect(playAll).toHaveBeenLastCalledWith(every);
});

it('disables section playback with no songs', async () => {
  artistCall.mockResolvedValue({ artist: { ...view, songs: [], features: [] } }); songsCall.mockResolvedValue({ songs: [], opened: 0, failed: 0 });
  const playAll = vi.fn(); await draw(page({ onPlayAll: playAll })); await flush();
  const play = button('Play most played songs by Ken Carson'); expect(play).not.toBeNull(); expect(play!.disabled).toBe(true);
  await act(async () => play!.click()); expect(playAll).not.toHaveBeenCalled();
});

it('lists albums and EPs apart from singles, and each opens as an album page', async () => {
  artistCall.mockResolvedValue({ artist: view });
  songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  const openAlbum = vi.fn();
  await draw(page({ onOpenAlbum: openAlbum }));
  await flush();
  const names = (label: string) => [...host.querySelectorAll(`ul[aria-label="${label}"] .track__title`)].map((x) => x.textContent);
  expect(names('Albums by Ken Carson')).toEqual(['xperiment', 'A Great Chaos', 'Teen X : Relapsed']);
  expect(names('Singles by Ken Carson')).toEqual(['Possession']);
  await act(async () => button('Open the album A Great Chaos by Ken Carson')!.click());
  expect(openAlbum).toHaveBeenCalledWith(view.albums[1]);
});

it('lists the songs other artists have them on, folded, each naming the artist it belongs to', async () => {
  artistCall.mockResolvedValue({ artist: view });
  // The deferred call brings more features; the one already on the page is not repeated.
  songsCall.mockResolvedValue({ songs: every, features: [feature('f0', 'Fell In Love'), feature('late', 'Late Guest', 'Yeat')], opened: 4, failed: 0 });
  const open = vi.fn();
  await draw(page({ onOpenArtist: open }));
  await flush();
  expect(host.textContent).toContain('Features');
  expect(titles('Songs featuring Ken Carson')).toEqual(features.slice(0, SONGS_FOLDED).map((t) => t.title));
  // The lead artist opens from the feature row, so a discography leads on to the artists it names.
  await act(async () => button('Open the artist Lil Tecca')!.click());
  // The row carries the lead's own id, so their page opens by id rather than by a name search.
  expect(open).toHaveBeenCalledWith({ id: 'dz:14492701', name: 'Lil Tecca' });
  expect(host.querySelector('.album__meta')!.textContent).toContain('13 features');
  await act(async () => byText('Show all 13 features')!.click());
  expect(titles('Songs featuring Ken Carson')).toEqual([...features.map((t) => t.title), 'Late Guest']);
});

it('leaves the features out when the artist is on nobody else\u2019s songs', async () => {
  artistCall.mockResolvedValue({ artist: { ...view, features: [] } });
  songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  await draw(page());
  await flush();
  expect(host.textContent).not.toContain('Features');
  expect(host.querySelector('.album__meta')!.textContent).toBe('4.47M monthly audience \u00b7 16 songs \u00b7 3 albums');
});

it('says it is still looking for the songs other artists have them on (ARTIST-FEATURES-001)', async () => {
  // The page opens on the most played songs; the features of an artist whose best known guest spots
  // are not in that list arrive with the deferred read, which takes seconds. Saying nothing reads as
  // “this artist has no features”, so the wait is named while it is going on.
  artistCall.mockResolvedValue({ artist: { ...view, features: [] } });
  songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  let land: (v: unknown) => void = () => {};
  featuresCall.mockReturnValue(new Promise((r) => (land = r)));
  await draw(page());
  await flush();
  expect(host.textContent).toContain('Looking for more songs other artists have Ken Carson on');
  await act(async () => { land({ features: [feature('late', 'Late Guest', 'Yeat')], complete: true }); });
  await flush();
  expect(titles('Songs featuring Ken Carson')).toEqual(['Late Guest']);
  expect(host.textContent).not.toContain('Looking for more songs');
});

it('says so when only the most played songs could be listed, or some albums could not be read', async () => {
  artistCall.mockResolvedValue({ artist: view });
  songsCall.mockRejectedValue(new Error('offline'));
  await draw(page());
  await flush();
  expect(host.textContent).toContain('Only the most played songs could be listed');
  expect(byText('Show all 14 most played')).toBeTruthy();

  await act(async () => root.unmount());
  root = createRoot(host);
  songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 2 });
  await draw(page());
  await flush();
  expect(host.textContent).toContain('2 albums could not be read, so their songs may be missing');
});

it('says when not every feature could be looked up, and looks again on request', async () => {
  artistCall.mockResolvedValue({ artist: view });
  songsCall.mockResolvedValue({ songs: every, features: [feature('late', 'Late Guest', 'Yeat')], featuresComplete: false, opened: 4, failed: 0 });
  await draw(page());
  await flush();
  expect(host.textContent).toContain('Not every feature could be looked up');
  songsCall.mockResolvedValue({ songs: every, features: [feature('late', 'Late Guest', 'Yeat'), feature('later', 'Later Guest', 'Yeat')], featuresComplete: true, opened: 4, failed: 0 });
  await act(async () => byText('Look again')!.click());
  await flush();
  expect(host.textContent).not.toContain('Not every feature could be looked up');
  await act(async () => byText('Show all 14 features')!.click());
  expect(host.textContent).toContain('Later Guest');
});

it('explains a failure to open, in words', async () => {
  const real = await vi.importActual<typeof Api>('./api');
  artistCall.mockRejectedValue(new real.ApiError('No artist named \u201cNobody\u201d was found on Deezer or YouTube Music.', 404, null));
  await draw(page());
  await flush();
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('No artist named \u201cNobody\u201d was found');
});

it('opens the album artist\u2019s page from the album page, but not for Various Artists', async () => {
  const open = vi.fn();
  albumCall.mockResolvedValue({ album: { ...view.albums[1]!, tracks: [song('a', 'Green Room')], duration: 150, genres: [] } });
  await draw(<AlbumView target={{ id: 'dz:2' }} onBack={() => {}} onPreview={() => {}} seedKeys={new Set()} onAdd={() => {}} onOpenArtist={open} />);
  await flush();
  await act(async () => button('Open the artist Ken Carson')!.click());
  expect(open).toHaveBeenCalledWith({ name: 'Ken Carson' });

  await act(async () => root.unmount());
  root = createRoot(host);
  albumCall.mockResolvedValue({ album: { ...view.albums[1]!, artist: 'Various Artists', tracks: [song('a', 'Green Room')], duration: 150, genres: [] } });
  await draw(<AlbumView target={{ id: 'dz:9' }} onBack={() => {}} onPreview={() => {}} seedKeys={new Set()} onAdd={() => {}} onOpenArtist={open} />);
  await flush();
  expect(button('Open the artist Various Artists')).toBeNull();
});

it('shows an artist in a search only when the words are that artist\u2019s name', () => {
  expect(namesArtist('ken carson', { name: 'Ken Carson' })).toBe(true);
  expect(namesArtist('  BEYONCE ', { name: 'Beyonc\u00e9' })).toBe(true);
  expect(namesArtist('Tyler, The Creator', { name: 'Tyler The Creator' })).toBe(true);
  expect(namesArtist('ken carson overseas', { name: 'Ken Carson' })).toBe(false);
  expect(namesArtist('', { name: 'Ken Carson' })).toBe(false);
});

it('keeps artist names whole and their hit area out of the layout (CSS)', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8').replace(/\r/g, '');
  const rule = (sel: string) => new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[2] ?? '';
  expect(rule('.artistlink')).toMatch(/overflow-wrap: anywhere/);
  expect(rule('.artistlink')).toMatch(/margin: -6px 0;[\s\S]*padding: 6px 0/);
  expect(rule('.artistlink:focus-visible')).toMatch(/outline: 2px solid/);
  expect(rule('.artistlink--head')).toMatch(/min-height: 44px/);
  expect(rule('.artist__part')).toMatch(/white-space: nowrap/);
  // ARTIST-FEATURES-001: the line under Features reads as a note, not as another heading, and at
  // 11px it needs --ink-2 (measured 6.86:1); --ink-3 came out at 2.86:1, under the 4.5:1 bar.
  expect(rule('.artist__hint')).toMatch(/font-size: 11px/);
  expect(rule('.artist__hint')).toMatch(/color: var\(--ink-2\)/);
  expect(css).toMatch(/@media \(max-width: 480px\) \{\n {2}\.artist \.album__head \.artist-pic \.art \{\n {4}width: 72px !important;/);
});

// ARTIST-SEARCH-001 (owner, 2026-12-06): "Add a search bar to the artist page on windows and android so a user can search
// an artist discography like albums, songs, features".
it('a search bar above the type icons narrows songs, albums and features to the words typed, unfolded', async () => {
  artistCall.mockResolvedValue({ artist: view });
  songsCall.mockResolvedValue({ songs: every, opened: 4, failed: 0 });
  await draw(page());
  await flush();
  const q = host.querySelector<HTMLInputElement>('form.search__form.artist__search input.field[type="search"]')!;
  expect(q).toBeTruthy();
  expect(q.placeholder).toBe('Search Ken Carson’s songs, albums and features');
  // The bar sits right before the type icons, as on the Search tab.
  expect(q.closest('form')!.nextElementSibling!.className).toBe('typefilter');
  const type = async (v: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(q, v); q.dispatchEvent(new Event('input', { bubbles: true })); });
  await type('deep cut');
  expect(titles('Songs by Ken Carson')).toEqual(['Deep Cut One', 'Deep Cut Two']);
  expect(host.textContent).toContain('Songs (2)');
  expect(host.querySelector('[aria-label="Albums by Ken Carson"]')).toBeNull();
  expect(host.querySelector('[aria-label="Songs featuring Ken Carson"]')).toBeNull();
  expect(byText('Show all')).toBeUndefined();
  await type('chaos');
  // Every song is on the album "A Great Chaos", so the album word finds them all (unfolded) and the one album.
  expect(titles('Songs by Ken Carson')).toHaveLength(every.length);
  expect(host.querySelectorAll('[aria-label="Albums by Ken Carson"] li')).toHaveLength(1);
  expect(host.textContent).toContain('A Great Chaos');
  expect(host.textContent).not.toContain('xperiment');
  await type('2021');
  expect(host.querySelector('[aria-label="Songs by Ken Carson"]')).toBeNull();
  expect(host.textContent).toContain('Teen X : Relapsed');
  await type('guest 1');
  // Every matching feature shows, none folded.
  expect(titles('Songs featuring Ken Carson')).toEqual(['Guest 1', 'Guest 10', 'Guest 11']);
  await type('zzzz');
  expect(host.textContent).toContain('Nothing of Ken Carson’s matches “zzzz”.');
  await act(async () => button('Clear search ken carson’s songs, albums and features')!.click());
  expect(q.value).toBe('');
  expect(titles('Songs by Ken Carson')).toHaveLength(SONGS_FOLDED);
});
