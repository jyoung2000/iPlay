// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, type ArtistView, type FavArtist, type PlaylistSummary, type Track } from './api';
import { QuickPicks } from './QuickPicks';
import { favArtistsStore } from './fav-artists-store';
import { artistReleases, discoveryPool, latestPicks, moodPicks, playlistPool } from './engine/quick-picks';

const thisYear = String(new Date().getUTCFullYear());
const song = (title: string, artist = 'River') => ({
  key: title, title, artists: [artist], provider: 'deezer', release: { date: thisYear, precision: 'year' },
} as Track);
const list = (tracks: Track[]) => ({ id: 'road', items: tracks.map(track => ({ key: track.key, track })) } as PlaylistSummary);
const star = { name: 'River', pageId: 'dz:42' } as FavArtist;

afterEach(() => { cleanup(); favArtistsStore.reset(); vi.restoreAllMocks(); });

it('spreads releases across artists even if one album has every newest date', () => {
  const pool = ['A', 'B', 'C'].flatMap((artist, i) => Array.from({ length: 10 }, (_, n) => ({
    ...song(artist + n, artist), release: { ...song('').release!, date: String(2025 - i) },
  })));
  const picks = latestPicks(pool, [], new Set(), 3);
  expect(picks.map(t => t.artists![0])).toEqual(['A','B','C','A','B','C','A','B','C']);
  expect(latestPicks(pool.slice(0, 10), [], new Set(), 3)).toHaveLength(3);
});

it('mixes two new matches into seven playlist picks and omits heard, blocked, saved and mismatched songs', async () => {
  const saved = Array.from({ length: 10 }, (_, n) => song('Saved ' + n));
  const suggestions = ['Like', 'Like2', 'WrongMood', 'DislikedStyle', 'Heard', 'Blocked', 'Favorite', 'Saved 1']
    .map(title => ({ track: song(title) }));
  const fresh = discoveryPool(suggestions as never, [{ track: song('Favorite') }] as never, new Set(['Heard']), new Set(['Blocked']));
  expect(fresh.map(t => t.key)).toEqual(['Like','Like2','WrongMood','DislikedStyle','Saved 1']);
  vi.spyOn(api, 'mood').mockResolvedValue({ confidence: .9,
    fit: { Like: .95, Like2: .8, WrongMood: .1, DislikedStyle: 1 },
    tasteFit: { Like: .95, Like2: .8, WrongMood: 1, DislikedStyle: .1 },
  } as never);
  const rows = await moodPicks(saved, [], true, 0, fresh);
  expect(rows).toHaveLength(9);
  expect(rows[2]?.key).toBe('Like');
  expect(rows[6]?.key).toBe('Like2');
  expect(rows.filter(t => t.key.startsWith('Saved'))).toHaveLength(7);
  expect((await moodPicks(saved, [], true, 0, fresh.slice(1))).filter(t => !t.key.startsWith('Saved')).map(t => t.key)).toEqual(['Like2']);
});

it('ranks saved playlists by listening mood and avoids repeated recordings across lists', async () => {
  const pool = playlistPool([list([song('One'), song('Two')]), list([song('Two'), song('Three'), { ...song('Three'), key: 'other-source' }])], null);
  const score = vi.spyOn(api, 'mood').mockResolvedValue({ fit: { Two: .1, Three: .9, One: .6 } } as never);
  expect((await moodPicks(pool, [], true, 0)).map(t => t.title)).toEqual(['Three', 'One', 'Two']);
  expect(score).toHaveBeenCalledWith(expect.objectContaining({ scoreOnly: true, upcoming: [] }));
  await moodPicks(pool, [], false, 1);
  expect(score).toHaveBeenCalledTimes(1);
});

it('checks actual releases, skips unrelated credits, old and future songs, and survives a failed artist source', async () => {
  vi.spyOn(api, 'artist').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({ artist: {
    id: 'dz:42', name: 'River', songs: [song('Other', 'River Club'), { ...song('Archive'), release: { date: '2001' } },
      { ...song('Later'), release: { date: '2099' } }], albums: [{ id: 'a', kind: 'album', year: thisYear }], singles: [],
  } as unknown as ArtistView });
  vi.spyOn(api, 'album').mockResolvedValue({ album: { year: thisYear, artwork: 'art', tracks: [song('Latest')] } } as never);
  const results = await artistReleases([{ name: 'Missing' } as FavArtist, star], 0, new AbortController().signal, () => {});
  expect(results.map(t => t.title)).toEqual(['Latest']);
  expect(results[0]?.artwork).toBe('art');
});

it('renders the mood discoveries as New and gives later stars a turn without moving the queue', async () => {
  const artists = ['River', 'Valley', 'Ridge', 'Brook'].map(name => ({ name } as FavArtist));
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists });
  vi.spyOn(api, 'artist').mockImplementation(async ({ name }) => ({ artist: {
    name, songs: Array.from({ length: 10 }, (_, i) => song(name + ' single ' + i, name)), albums: [], singles: [],
  } as unknown as ArtistView }));
  const score = vi.spyOn(api, 'mood').mockResolvedValue({ fit: { Nova: .9, Night: .8 }, confidence: .9 } as never);
  const onPick = vi.fn();
  const discoveries = ['Nova', 'Night'].map(title => ({ track: song(title) }));
  render(<QuickPicks lists={[list(Array.from({ length: 12 }, (_, i) => song('Song ' + i)))]}
    saved={null} discoveries={discoveries as never} follow mood={null} heard={new Set()} blocked={new Set()}
    onPick={onPick} playingKey={null} />);
  const picks = within(screen.getByRole('region', { name: 'Quick picks' }));
  const releases = within(screen.getByRole('region', { name: 'New from starred artists' }));
  await waitFor(() => expect(picks.getAllByText('New')).toHaveLength(2));
  expect(picks.getAllByRole('button', { name: /^Play / })).toHaveLength(9);
  expect(releases.getAllByRole('button', { name: /^Play / })).toHaveLength(9);
  for (const { name } of artists) expect(releases.getAllByText(name).length).toBeGreaterThanOrEqual(2);
  expect(score).toHaveBeenCalledWith(expect.objectContaining({ scoreOnly: true, upcoming: [] }));
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.click(picks.getByRole('button', { name: /^Play Nova/ }));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ key: 'Nova' }));
});

it('shows two independent nine-song grids and refreshes only the requested source', async () => {
  vi.spyOn(api, 'favArtists').mockResolvedValue({ artists: [star] });
  const saved = Array.from({ length: 20 }, (_, i) => song('Saved ' + i));
  const releases = Array.from({ length: 20 }, (_, i) => song('Release ' + i));
  const artist = vi.spyOn(api, 'artist').mockResolvedValue({ artist: { name: 'River', songs: releases, albums: [], singles: [] } as unknown as ArtistView });
  const score = vi.spyOn(api, 'mood').mockResolvedValue({ fit: {} } as never);
  const onPick = vi.fn();
  render(<QuickPicks lists={[list(saved)]} saved={null} follow mood={null}
    heard={new Set(['Release 0'])} blocked={new Set(['Saved 0', 'Release 1'])} onPick={onPick} playingKey={null} />);
  const picks = within(screen.getByRole('region', { name: 'Quick picks' }));
  const latest = within(screen.getByRole('region', { name: 'New from starred artists' }));
  const tiles = (grid: typeof picks) => grid.queryAllByRole('button', { name: /^Play / });
  const labels = (grid: typeof picks) => tiles(grid).map(b => b.textContent);
  await waitFor(() => { expect(tiles(picks)).toHaveLength(9); expect(tiles(latest)).toHaveLength(9); });
  expect(tiles(picks)[0]?.textContent).toContain('Saved 1');
  expect(tiles(latest)[0]?.textContent).toContain('Release 2');
  const left = labels(picks), right = labels(latest);
  fireEvent.click(picks.getByRole('button', { name: /Refresh/ }));
  await waitFor(() => expect(labels(picks).every(t => !left.includes(t))).toBe(true));
  expect(labels(latest)).toEqual(right);
  expect(artist).toHaveBeenCalledTimes(1);
  const updated = labels(picks);
  fireEvent.click(latest.getByRole('button', { name: /Refresh/ }));
  await waitFor(() => expect(labels(latest).every(t => !right.includes(t))).toBe(true));
  expect(artist).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true, id: 'dz:42' }), expect.any(AbortSignal));
  expect(labels(picks)).toEqual(updated);
  expect(score).toHaveBeenCalledTimes(2);
  fireEvent.click(tiles(picks)[0]!);
  fireEvent.click(tiles(latest)[0]!);
  expect(onPick.mock.calls.map(([t]) => t.title)).toEqual([expect.stringMatching(/^Saved/), expect.stringMatching(/^Release/)]);
});
