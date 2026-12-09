// @vitest-environment happy-dom
// ARTIST-FAV-001 (owner, 2026-11-21): "let the user favorite and star artist ... Also let the user see and edit their
// artist list in the settings".
// ARTIST-LIST-PROFILE-001 (owner, 2026-12-09): "move the your artist section from settings to profile, add the
// searchbar ontop and have each artist be row in a scrollable list with a max height, also add the artist image and
// link to there artist page in the row".
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ list: [] as { name: string; deezerId: string | null; fans: number | null; picture: string | null; pageId: string | null; addedAt: number }[] }));
vi.mock('./api', () => ({
  api: {
    searchArtists: vi.fn(async (q: string) => ({ query: q, artists: q.toLowerCase().startsWith('nett') ? [{ id: 'dz:99', provider: 'deezer', name: 'Nettspend', picture: null, detail: '13,505 fans', fans: 13505, url: '' }] : [] })),
    favArtists: vi.fn(async () => ({ artists: server.list, algorithm: { id: 'user-under', name: 'Underground' } })),
    editFavArtists: vi.fn(async (body: { op: string; artist?: { name: string; pageId?: string; fans?: number | null }; name?: string }) => {
      if (body.op === 'add' && body.artist) server.list = [{ name: body.artist.name, deezerId: null, fans: body.artist.fans ?? null, picture: null, pageId: body.artist.pageId ?? null, addedAt: Date.now() }, ...server.list.filter((a) => a.name.toLowerCase() !== body.artist!.name.toLowerCase())];
      if (body.op === 'remove') server.list = server.list.filter((a) => a.name.toLowerCase() !== String(body.name).toLowerCase());
      return { artists: server.list, algorithm: { id: 'user-under', name: 'Underground' } };
    }),
  },
}));

import { ArtistStarButton, FavArtistsCard } from './FavArtists';
import { ArtistCard } from './ArtistLinks';
import { readFileSync } from 'node:fs';
import { favArtistsStore } from './fav-artists-store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };
const source = (p: string) => readFileSync(`${process.cwd()}/src/${p}`, 'utf8');
const typeIn = async (input: HTMLInputElement, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const names = () => [...host.querySelectorAll('.fav-artists__name')].map((n) => n.textContent);

beforeEach(() => { server.list = []; favArtistsStore.reset(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('starring an artist (ARTIST-FAV-001)', () => {
  it('the artist page’s star adds the artist, says so, and a second press removes it', async () => {
    await act(async () => root.render(<ArtistStarButton artist={{ id: 'dz:141771412', name: 'OsamaSon', picture: null, fans: 21296 }} />));
    await flush();
    const btn = host.querySelector('button')!;
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.getAttribute('aria-label')).toBe('Star OsamaSon: your discovery takes this artist into account');
    await act(async () => btn.click()); await flush();
    expect(server.list.map((a) => a.name)).toEqual(['OsamaSon']);
    expect(server.list[0]).toMatchObject({ pageId: 'dz:141771412', fans: 21296 });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.getAttribute('aria-label')).toBe('Unstar OsamaSon');
    await act(async () => btn.click()); await flush();
    expect(server.list).toEqual([]);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  // ARTIST-STAR-LOOK-001 (owner, 2026-11-21): "the star on the artist page should be black and white until tapped then
  // gets blue and white filled tapped, also add a star button to the artist search results".
  it('the star is black and white until tapped, then a blue disc with a filled white star', async () => {
    await act(async () => root.render(<ArtistStarButton artist={{ id: 'dz:1', name: 'OsamaSon', picture: null }} />));
    await flush();
    const btn = host.querySelector('button')!;
    expect(btn.className).not.toMatch(/push--default/);
    const outline = btn.innerHTML;
    await act(async () => btn.click()); await flush();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.innerHTML).not.toBe(outline); // the filled star
    const css = readFileSync(`${process.cwd()}/src/fav-artists.css`, 'utf8');
    expect(css).toMatch(/\.artist__star\[aria-pressed='false'\][^{]*\{[^}]*background:\s*#fff[^}]*color:\s*var\(--ink\)[^}]*box-shadow:\s*inset 0 0 0 1px var\(--hair\)/);
    expect(css).toMatch(/\.artist__star\[aria-pressed='true'\][^{]*\{[^}]*background:\s*var\(--accent\)[^}]*color:\s*#fff/);
  });

  it('an artist in the search results has its own star', async () => {
    await act(async () => root.render(<ArtistCard artist={{ id: 'dz:7', provider: 'deezer', name: 'OsamaSon', picture: null, detail: '21,296 fans', fans: 21296, url: '' }} onOpen={() => {}} />));
    await flush();
    const star = host.querySelector('button[aria-label="Star OsamaSon: your discovery takes this artist into account"]') as HTMLButtonElement;
    expect(star).not.toBeNull();
    await act(async () => star.click()); await flush();
    expect(server.list[0]).toMatchObject({ name: 'OsamaSon', pageId: 'dz:7', fans: 21296 });
  });

  it('the active tab’s icon takes the tab’s own colour (white on Windows, blue on Android)', () => {
    expect(readFileSync(`${process.cwd()}/src/fav-artists.css`, 'utf8')).toMatch(/\.side__item\.is-on svg \{ fill: currentColor; \}/);
  });
});

describe('Your artists on the Profile tab (ARTIST-LIST-PROFILE-001)', () => {
  beforeEach(() => {
    server.list = [
      { name: 'OsamaSon', deezerId: null, fans: 21296, picture: 'https://cdn.test/osamason.jpg', pageId: 'dz:5', addedAt: 2 },
      { name: 'Summrs', deezerId: null, fans: null, picture: null, pageId: null, addedAt: 1 },
    ];
  });

  // ARTIST-FAV-ALGO-001 (owner, 2026-11-22): "Ensure users can see the list of starred artist in the profile tab ...
  // ensure in the profile tab users can remove artist from there artist list".
  it('is one card with its own heading, the algorithm named, and a row for each artist', async () => {
    await act(async () => root.render(<FavArtistsCard />));
    await flush();
    expect(host.querySelector('h2')!.textContent).toBe('Your artists');
    expect(host.textContent).toContain('“Underground”');
    expect(names()).toEqual(['OsamaSon', 'Summrs']);
    expect(host.querySelectorAll('.fav-artists__rows > li.track.album-row')).toHaveLength(2);
    await act(async () => (host.querySelector('button[aria-label="Remove OsamaSon from your artists"]') as HTMLButtonElement).click()); await flush();
    expect(names()).toEqual(['Summrs']);
    expect(server.list.map((a) => a.name)).toEqual(['Summrs']);
  });

  it('Settings no longer draws the list; the Profile is its only home', () => {
    expect(source('Profile.tsx')).toMatch(/<FavArtistsCard query=\{q\} onOpenArtist=\{onOpenArtist\} \/>/);
    expect(source('Settings.tsx')).not.toMatch(/FavArtists/);
    expect(source('settings-index.ts')).not.toMatch(/your artists/i);
  });

  it('each row shows the artist image', async () => {
    await act(async () => root.render(<FavArtistsCard />));
    await flush();
    const [first, second] = [...host.querySelectorAll('.fav-artists__rows > li')];
    expect(first!.querySelector('.artist-pic img')!.getAttribute('src')).toBe('https://cdn.test/osamason.jpg');
    // No picture: the app's own quiet placeholder, never a broken image.
    expect(second!.querySelector('.artist-pic .art--none')).not.toBeNull();
    expect(second!.querySelector('img')).toBeNull();
  });

  it('the row opens that artist’s page, by its page id when known and by name otherwise', async () => {
    const open = vi.fn();
    await act(async () => root.render(<FavArtistsCard onOpenArtist={open} />));
    await flush();
    await act(async () => (host.querySelector('button[aria-label="Open the artist OsamaSon"]') as HTMLButtonElement).click());
    expect(open).toHaveBeenLastCalledWith({ id: 'dz:5', name: 'OsamaSon' });
    await act(async () => (host.querySelector('button[aria-label="Open the artist Summrs"]') as HTMLButtonElement).click());
    expect(open).toHaveBeenLastCalledWith({ name: 'Summrs' });
  });

  it('the search bar sits above the list and narrows it as you type', async () => {
    await act(async () => root.render(<FavArtistsCard />));
    await flush();
    const form = host.querySelector('form.fav-artists__search')!;
    const list = host.querySelector('.fav-artists__rows')!;
    expect(form.className).toMatch(/search__form/);
    expect(form.querySelector('.search__icon')).not.toBeNull();
    expect(form.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const input = form.querySelector('input') as HTMLInputElement;
    expect(input.type).toBe('search');
    await typeIn(input, 'summ');
    expect(names()).toEqual(['Summrs']);
    expect(host.textContent).toContain('1 of 2');
    // Nothing matches: the card says so rather than showing an empty box.
    await typeIn(input, 'zzz');
    expect(names()).toEqual([]);
    expect(host.querySelector('.fav-artists__rows')).toBeNull();
    expect(host.textContent).toContain('No starred artist matches.');
    // The profile's own search narrows it too (PROFILE-FILTER-001).
    await act(async () => root.render(<FavArtistsCard query="osama" />)); await flush();
    expect(names()).toEqual([]);
  });

  // ARTIST-ADD-SEARCH-001 (owner, 2026-11-22): "ensure the add artist ui and ux fits with the rest of the app and looks
  // like the other search boxes".
  it('the same box adds an artist: real suggestions with their picture and size, and Enter adds what was typed', async () => {
    await act(async () => root.render(<FavArtistsCard />));
    await flush();
    const input = host.querySelector('form.fav-artists__search input') as HTMLInputElement;
    await typeIn(input, 'nett');
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); }); await flush();
    const found = host.querySelector('ul.fav-artists__found')!;
    expect(found.getAttribute('aria-label')).toBe('Artists to add');
    const add = found.querySelector('button[aria-label="Add Nettspend to your artists"]') as HTMLButtonElement;
    expect(add).not.toBeNull();
    await act(async () => add.click()); await flush();
    expect(server.list[0]).toMatchObject({ name: 'Nettspend', pageId: 'dz:99', fans: 13505 });
    expect(input.value).toBe('');
    // Enter adds the words themselves when no suggestion carries that exact name.
    await typeIn(input, '  Lone ');
    await act(async () => (host.querySelector('form.fav-artists__search') as HTMLFormElement).requestSubmit()); await flush();
    expect(server.list[0]).toMatchObject({ name: 'Lone' });
  });

  it('the list scrolls inside a capped box instead of running the page long', () => {
    const css = source('fav-artists.css');
    expect(css).toMatch(/\.fav-artists__rows \{[^}]*max-height:\s*min\(46vh, 420px\)[^}]*overflow-y:\s*auto/);
    // The remove and open buttons keep the app's 44px touch target.
    expect(css).toMatch(/\.iconbtn\.fav-artists__remove \{[^}]*width:\s*44px[^}]*height:\s*44px/);
  });

  it('an empty list says how to add artists', async () => {
    server.list = [];
    await act(async () => root.render(<FavArtistsCard />));
    await flush();
    expect(host.textContent).toMatch(/No starred artists yet/);
  });
});
