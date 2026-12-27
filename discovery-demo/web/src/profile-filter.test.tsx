// @vitest-environment happy-dom
/**
 * PROFILE-FILTER-001 / PROFILE-UNIFORM-001 (owner, 2026-12-06): "similar to search can we add a search bar and icon select
 * menu in the profile tab and clean up and homogenize the UI in the profile tab ... buttons, icons, boxes, sliders and
 * everything all unified and with the rest of the app".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({ local: null as null | { handle: (m: string, p: string, b?: Record<string, unknown> | null) => Promise<{ status: number; body: unknown }> } }));
const call = async (m: string, p: string, b?: unknown) => {
  const r = await h.local!.handle(m, p, b as Record<string, unknown> | undefined);
  if (r.status >= 400) throw new Error(String((r.body as { detail?: string }).detail ?? r.status));
  return r.body;
};
vi.mock('./api', () => ({
  api: {
    settings: () => call('GET', '/api/settings'),
    putSettings: (patch: unknown) => call('PUT', '/api/settings', patch),
    profile: () => { profileCalls.push(Date.now()); return call('GET', '/api/profile'); },
    favArtists: () => call('GET', '/api/fav-artists'),
    editFavArtists: (body: unknown) => call('POST', '/api/fav-artists', body),
    algorithmData: () => call('GET', '/api/algorithm-data'),
    importAlgorithmData: (data: unknown) => call('POST', '/api/import/algorithm-data', data),
    searchArtists: async () => ({ artists: [] }),
    health: () => new Promise(() => {}),
    status: () => new Promise(() => {}),
  },
}));

import { LocalApi } from './engine/local-api';
import { MemoryBackend, Store } from './engine/store';
import type { HttpPort } from './engine/net';
import { ProfileView } from './Profile';
import { PROFILE_SECTIONS, matchesQuery } from './ProfileFilter';
import { clearAlgorithmDrafts } from './useAlgorithmDraft';
import { favArtistsStore } from './fav-artists-store';

const port = { request: async () => { throw new Error('UI tests must not contact providers'); } } as HttpPort;
const NOW = Math.floor(Date.now() / 1000) - 600;
const song = (n: number, artist: string, genres = ['Rap/Hip Hop']) => ({ key: `dz:${n}`, title: `Song ${n}`, artists: [artist], genres, bpm: 140 });

beforeEach(async () => {
  clearAlgorithmDrafts();
  favArtistsStore.reset();
  const store = await Store.open(new MemoryBackend());
  await store.setSeeds([song(1, 'Playboi Carti'), song(2, 'Beyoncé', ['Pop'])]);
  for (let i = 0; i < 4; i++) await store.addFeedback(`ev-${i}`, `dz:${10 + i}`, 'complete', 'playboi carti', song(10 + i, 'Playboi Carti'), 180, NOW + i * 60);
  await store.addFeedback('ev-skip', 'dz:20', 'skip', 'beyonce', song(20, 'Beyoncé', ['Pop']), 10, NOW + 500);
  h.local = new LocalApi({ store, port, encoder: null });
  await call('POST', '/api/fav-artists', { op: 'add', artist: { name: 'OsamaSon', pageId: 'dz:7', fans: 21296 } });
});
afterEach(cleanup);

const search = () => screen.getByRole('searchbox', { name: 'Search your algorithm' }) as HTMLInputElement;
const profileCalls: number[] = [];
const icon = (name: RegExp) => within(screen.getByRole('group', { name: 'Show only' })).getByRole('button', { name });
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((x) => x.textContent);

async function open() {
  render(<ProfileView />);
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Listening overview', level: 2 })).toBeTruthy());
  await waitFor(() => expect(screen.getByText('OsamaSon')).toBeTruthy());
}

describe('the Profile tab’s search bar and icon menu', () => {
  it('sits first, drawn as the Search tab’s bar and icon row; there is no Refresh button (the tab reads itself afresh)', async () => {
    await open();
    const page = document.querySelector('.profile')!;
    expect(page.firstElementChild!.matches('.algorithm-tools')).toBe(true);
    expect(page.querySelector('.settings-toolbar h1')?.textContent).toBe('My Algorithm');
    expect(page.querySelector('.pfilter form.search__form .search__field input.field[type="search"]')).toBe(search());
    const group = screen.getByRole('group', { name: 'Show only' });
    expect(group.classList.contains('snav__menu')).toBe(true);
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(PROFILE_SECTIONS.length);
    expect(buttons.map((b) => b.getAttribute('data-section'))).toEqual([...PROFILE_SECTIONS]);
    for (const b of buttons) { expect(b.className).toBe('snav__tile'); expect(b.textContent?.trim()).toBeTruthy(); expect(b.getAttribute('aria-pressed')).toBe('false'); expect(b.querySelector('svg')).toBeTruthy(); }
    // PROFILE-FRESH-001: no Refresh anywhere; the profile is read when the tab opens and when the app comes to the front.
    expect(screen.queryByRole('button', { name: /refresh/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  it('reads the profile again when the app comes back to the front', async () => {
    await open();
    const before = profileCalls.length;
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(profileCalls.length).toBe(before + 1));
  });

  // PROFILE-EMPTY-001 (owner: "the album button doesnt load anything").
  it('a chosen kind with nothing to show says why instead of showing nothing', async () => {
    await open();
    fireEvent.click(icon(/^Albums/));
    expect(headings()).toEqual(['Albums']);
    expect(screen.getByRole('status').textContent).toBe('No albums scored yet. An album counts once you play two or more of its songs.');
    fireEvent.click(icon(/^Albums/));
    expect(headings().length).toBeGreaterThan(5);
  });

  // PROFILE-ICONS-001 (owner: "Every section in profile should have a quick icon").
  it('returns to the default dashboard from the My Algorithm title', async () => {
    await open();
    fireEvent.click(icon(/^Artists/));
    fireEvent.change(search(), {target: {value: 'solo'}});
    fireEvent.click(screen.getByRole('button', {name: 'Show default algorithm view'}));
    expect(search().value).toBe('');
    expect(icon(/^Artists/).getAttribute('aria-pressed')).toBe('false');
    expect(headings()).toEqual(expect.arrayContaining(['Listening overview', 'Taste map']));
  });

  it('every card’s heading row starts with its kind’s icon', async () => {
    await open();
    for (const sec of document.querySelectorAll('.profile > section.card')) {
      const head = sec.querySelector(':scope > .card__head')!;
      expect(head.firstElementChild!.className, sec.getAttribute('aria-labelledby') ?? '').toBe('card__icon');
      expect(head.firstElementChild!.querySelector('svg')).toBeTruthy();
    }
  });

  it('nothing chosen shows every card; a chosen kind shows only its cards; tapping again shows everything', async () => {
    await open();
    const all = headings();
    expect(all).toEqual(expect.arrayContaining(['Recommendation algorithm', 'Listening overview', 'Listening taste', 'Taste map', 'Your artists', 'Recommendation formula', 'How songs are scored', 'Starting songs', 'Last discovery run', 'Recent activity', 'Raw data']));
    fireEvent.click(icon(/^Artists/));
    expect(icon(/^Artists/).getAttribute('aria-pressed')).toBe('true');
    expect(headings()).toEqual(['Your artists', 'Artists']);
    fireEvent.click(icon(/^Taste/));
    expect(headings()).toEqual(['Taste map', 'Listening taste', 'Your artists', 'Artists']);
    fireEvent.click(icon(/^Artists/));
    fireEvent.click(icon(/^Taste/));
    expect(headings()).toEqual(all);
    fireEvent.click(icon(/^Algorithm/));
    expect(headings()).toEqual(['Recommendation algorithm', 'Recommendation formula', 'How songs are scored', 'Last discovery run']);
    fireEvent.click(icon(/^Activity/));
    expect(headings()).toContain('Recent activity');
    expect(headings()).toContain('Raw data');
    expect(headings()).toContain('Listening overview');
  });

  it('typed words narrow every list to the rows that carry them and hide a card with nothing left', async () => {
    await open();
    fireEvent.change(search(), { target: { value: 'carti' } });
    expect(document.querySelector('.pfilter form')!.className).toMatch(/has-text/);
    // Artist and song scores: only Carti rows; the album table and the Beyoncé song are gone.
    const scores = screen.getByRole('heading', { name: 'Artists and Songs', level: 2 }).closest('section')!;
    expect([...scores.querySelectorAll('caption')].map((c) => c.textContent)).toEqual(['Artists', 'Songs']);
    expect(within(scores).queryByText('Beyoncé')).toBeNull();
    // Starting songs: 1 of 2.
    const seeds = screen.getByRole('heading', { name: 'Starting songs', level: 2 }).closest('section')!;
    expect(within(seeds).getAllByRole('row')).toHaveLength(1);
    expect(within(seeds).getByText('1 of 2')).toBeTruthy();
    // Cards that have no Carti in them are gone; the starred list (OsamaSon only) is gone too.
    expect(headings()).not.toContain('Your artists');
    expect(headings()).not.toContain('Raw data');
    expect(headings()).not.toContain('Recommendation algorithm');
    // Clear brings everything back.
    fireEvent.click(screen.getByRole('button', { name: 'Clear search your algorithm' }));
    expect(search().value).toBe('');
    expect(headings()).toContain('Raw data');
  });

  it('finds the algorithm by a parameter’s words, and says so when nothing matches at all', async () => {
    await open();
    fireEvent.change(search(), { target: { value: 'coverage floor' } });
    expect(headings()).toEqual(['Recommendation algorithm', 'Recommendation formula']);
    const formula = screen.getByRole('heading', { name: 'Recommendation formula', level: 2 }).closest('section')!;
    expect(within(formula).getAllByRole('row').filter((r) => r.querySelector('th[scope="row"]')).map((r) => r.querySelector('th')!.textContent)).toEqual(['Coverage floor', 'Final step']);
    fireEvent.change(search(), { target: { value: 'zzzz nothing' } });
    expect(screen.getByRole('status', { name: '' }).textContent ?? screen.getByText(/Nothing in your algorithm matches/).textContent).toMatch(/Nothing in your algorithm matches “zzzz nothing”/);
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);
  });

  it('matching ignores case, accents and punctuation, and needs every word', () => {
    expect(matchesQuery('beyonce', 'Beyoncé')).toBe(true);
    expect(matchesQuery('hip hop', 'Rap/Hip Hop')).toBe(true);
    expect(matchesQuery('carti pop', 'Playboi Carti', 'Rap')).toBe(false);
    expect(matchesQuery('', 'anything')).toBe(true);
    expect(matchesQuery('x', null, undefined)).toBe(false);
  });
});

describe('one look for the Profile’s controls (PROFILE-UNIFORM-001)', () => {
  const profile = readFileSync(resolve(__dirname, 'Profile.tsx'), 'utf8');
  const css = readFileSync(resolve(__dirname, 'profile-filter.css'), 'utf8');

  it('returns to the default dashboard from the My Algorithm title', async () => {
    await open();
    fireEvent.click(icon(/^Artists/));
    fireEvent.change(search(), {target: {value: 'solo'}});
    fireEvent.click(screen.getByRole('button', {name: 'Show default algorithm view'}));
    expect(search().value).toBe('');
    expect(icon(/^Artists/).getAttribute('aria-pressed')).toBe('false');
    expect(headings()).toEqual(expect.arrayContaining(['Listening overview', 'Taste map']));
  });

  it('every card opens with the same heading row, and the only buttons in a heading row are icon buttons', async () => {
    await open();
    for (const sec of document.querySelectorAll('.profile > section.card')) {
      const head = sec.firstElementChild!;
      expect(head.className, sec.getAttribute('aria-labelledby') ?? '').toBe('card__head');
      expect(head.querySelector('h2')).toBeTruthy();
      for (const b of head.querySelectorAll('button')) expect(b.className).toMatch(/\biconbtn\b/);
    }
    const copy = screen.getByRole('button', { name: 'Copy profile JSON' });
    expect(copy.className).toBe('iconbtn');
    expect(screen.queryByRole('button', { name: 'Copy JSON' })).toBeNull();
  });

  it('no word buttons of their own are left: Copy JSON is an icon, Refresh is gone; the long card notes are gone', () => {
    expect(profile).not.toMatch(/className="push"/);
    expect(profile).not.toMatch(/Refresh/);
    expect(profile).not.toMatch(/Everything the recommender has recorded on this device/);
    expect(profile).not.toMatch(/Every genre and subgenre on the picker's field/);
    expect(profile).not.toMatch(/The score the app gives each candidate, from the active algorithm/);
  });

  it('the taste map’s zoom buttons take the app’s flat pill look, and touch targets are 44px', () => {
    expect(css).toMatch(/\.profile \.tpick \.tpick__zoom button \{[^}]*border-radius: 999px;/);
    const coarse = css.slice(css.indexOf('@media (pointer: coarse) {'));
    expect(coarse).toMatch(/\.pfilter__row \.typefilter__btn \{ min-width: 44px; min-height: 44px; \}/);
    expect(coarse).toMatch(/\.profile \.card__head \.iconbtn \{ width: 44px; height: 44px; \}/);
    // ALGO-SELECT-001: the algorithm choice is a pill like the app's other fields.
    expect(css).toMatch(/\.algo \.algo__select \{[^}]*border-radius: 999px;/);
    expect(coarse).toMatch(/\.profile \.tpick \.tpick__zoom button \{ min-height: 44px; \}/);
  });
});
