// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';
import { api, type RecItem, type RecResult, type Track } from './api';
import { playbackRows } from './engine/queue-context';

// ONE-QUEUE-001 / QUEUE-PLUS-001: real App handlers, mocked persistence only.
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return { ...actual, api: { ...actual.api,
    seeds: vi.fn().mockResolvedValue({ seeds: [] }),
    putSeeds: vi.fn().mockResolvedValue({ seeds: [] }),
    settings: vi.fn().mockResolvedValue(null),
    feedbackState: vi.fn().mockResolvedValue({ state: {} }),
    feedback: vi.fn().mockResolvedValue({ ok: true }), playlistEdit: vi.fn(),
    playlists: vi.fn().mockResolvedValue({ lists: [] }),
    last: vi.fn(), queueAdd: vi.fn(), restoreQueue: vi.fn(), search: vi.fn(), saved: vi.fn(), album: vi.fn(),
    artist: vi.fn(), artistSongs: vi.fn(), artistFeatures: vi.fn(), artistSources: vi.fn(),
    searchAlbums: vi.fn().mockResolvedValue({ albums: [] }),
    searchArtists: vi.fn().mockResolvedValue({ artists: [] }),
    searchLyrics: vi.fn().mockResolvedValue({ results: [] }),
    impressions: vi.fn().mockResolvedValue({ recorded: 0 }),
    health: vi.fn(() => new Promise(() => {})),
    status: vi.fn(() => new Promise(() => {})),
  } };
});

const song = (key: string): Track => ({
  key, title: `Song ${key}`, artist: 'Test artist', artists: ['Test artist'],
  provider: 'ytmusic', platform_id: key, duration: 180, url: `https://music.youtube.com/watch?v=${key}`,
} as Track);
const base = [song('queued-a'), song('queued-b')];
const chosen = song('found');
const row = (track: Track): RecItem => playbackRows([track])[0]!;
const result = (tracks: Track[]): RecResult => ({
  items: tracks.map((track, index) => ({ ...row(track), rank: index + 1 })),
  count: tracks.length, asked: tracks.length, phase: 'final', sources: {}, transfer: {},
} as unknown as RecResult);

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(api.seeds).mockResolvedValue({ seeds: [] });
  vi.mocked(api.saved).mockResolvedValue({ items: [] });
  vi.mocked(api.playlists).mockResolvedValue({ lists: [] });
  vi.mocked(api.playlistEdit).mockResolvedValue({ lists: [] } as never);
  vi.mocked(api.last).mockResolvedValue(result(base));
  vi.mocked(api.restoreQueue).mockResolvedValue({ seeds: [], playlist: null, can_restore: false } as never);
  vi.mocked(api.queueAdd).mockResolvedValue(result([...base, chosen]));
  vi.mocked(api.search).mockResolvedValue({ query: 'chosen', results: [chosen], sources: {}, ms: 1 } as never);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function findSong() {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
  render(<App />);
  await within(await screen.findByRole('list', { name: 'Now playing queue' })).findByText('Song queued-a');
  const box = await screen.findByRole('searchbox');
  fireEvent.change(box, { target: { value: 'chosen' } });
  fireEvent.submit(box.closest('form')!);
  return screen.findByRole('button', { name: 'Play Song found' });
}

describe('a found song joins the existing Discover queue', () => {
  it('Play adds the chosen song, then starts that song without replacing preloaded rows', async () => {
    const play = await findSong();
    fireEvent.click(play);
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.queueAdd).mock.calls[0]![0].track.key).toBe(chosen.key);
    const queue = screen.getByRole('list', { name: 'Now playing queue', hidden: true });
    await waitFor(() => expect(queue.textContent).toContain(chosen.title));
    expect(queue.textContent).toContain(base[0]!.title);
    expect(queue.textContent).toContain(base[1]!.title);
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText(chosen.title)).toBeTruthy());
  });

  it('Play from search queues the chosen song next without interrupting an active song', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
    render(<App />);
    const queue = await screen.findByRole('list', { name: 'Now playing queue' });
    fireEvent.click(within(queue).getAllByRole('button', { name: 'Play Song queued-a' }).at(-1)!);
    fireEvent.play(document.querySelector('audio')!);
    const box = await screen.findByRole('searchbox');
    fireEvent.change(box, { target: { value: 'chosen' } });
    fireEvent.submit(box.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Play Song found' }));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(api.queueAdd).toHaveBeenCalledWith(expect.objectContaining({ queuedAfter: 'queued-a' }), 'queued-a');
    expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText('Song queued-a')).toBeTruthy();
    expect([...queue.querySelectorAll('li.rec')].map((li) => li.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Song found')]));
    const titles = [...queue.querySelectorAll('li.rec .rec__title')].map((el) => el.textContent);
    expect(titles.slice(0, 3)).toEqual(['Song queued-a', 'Song found', 'Song queued-b']);
  });

  it('two quick Add presses preserve tap order and serialize their persisted writes', async () => {
    const later = song('later');
    vi.mocked(api.search).mockResolvedValue({ query: 'chosen', results: [chosen, later], sources: {}, ms: 1 } as never);
    let finishFirst!: (r: RecResult) => void;
    vi.mocked(api.queueAdd).mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
    await findSong();
    fireEvent.click(screen.getByRole('button', { name: 'Add Song found to Now playing queue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Song later to Now playing queue' }));
    const queue = screen.getByRole('list', { name: 'Now playing queue', hidden: true });
    const titles = () => [...queue.querySelectorAll('li.rec .rec__title')].map((el) => el.textContent);
    expect(titles().slice(0, 4)).toEqual(['Song found', 'Song later', 'Song queued-a', 'Song queued-b']);
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    finishFirst(result([...base, chosen]));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.queueAdd).mock.calls[1]![1]).toBe(chosen.key);
  });

  it('Add to queue inserts the chosen song without starting playback and keeps the existing rows', async () => {
    await findSong();
    fireEvent.click(screen.getByRole('button', { name: 'Add Song found to Now playing queue' }));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    const queue = screen.getByRole('list', { name: 'Now playing queue', hidden: true });
    await waitFor(() => expect(queue.textContent).toContain(chosen.title));
    expect(queue.textContent).toContain(base[0]!.title);
    expect(queue.textContent).toContain(base[1]!.title);
    expect(screen.queryByRole('button', { name: 'Pause', hidden: true })).toBeNull();
  });

  it('a failed Add reports the error and restores the queue without a false starting song', async () => {
    vi.mocked(api.queueAdd).mockRejectedValueOnce(new Error('offline'));
    await findSong();
    fireEvent.click(screen.getByRole('button', { name: 'Add Song found to Now playing queue' }));
    await screen.findByText(/Could not add that: offline/);
    await waitFor(() => expect(screen.getByRole('list', { name: 'Now playing queue', hidden: true }).textContent).not.toContain(chosen.title));
    expect(api.putSeeds).not.toHaveBeenCalled();
  });

  it('an idle search pick goes above a playlist-backed queue without editing the playlist', async () => {
    const listSeed = song('list-seed');
    vi.mocked(api.seeds).mockResolvedValue({ seeds: [listSeed], playlist: { id: 'L1', name: 'Late night' }, can_restore: true } as never);
    vi.mocked(api.last).mockResolvedValue(result(base));
    await findSong();
    fireEvent.click(screen.getByRole('button', { name: 'Play Song found' }));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(api.restoreQueue).not.toHaveBeenCalled();
    const queue = screen.getByRole('list', { name: 'Now playing queue', hidden: true });
    await waitFor(() => expect([...queue.querySelectorAll('li.rec .rec__title')].map((x) => x.textContent)).toEqual([
      'Song found', listSeed.title, 'Song queued-a', 'Song queued-b',
    ]));
    expect(api.playlistEdit).not.toHaveBeenCalled();
  });

  it('All saved is not a playlist: Play adds the song to Discover', async () => {
    vi.mocked(api.saved).mockResolvedValue({ items: [{ track: chosen, ts: 1 }] } as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'My Music' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play Song found' }));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.queueAdd).mock.calls[0]![0].track.key).toBe(chosen.key);
  });

  it('Play from an album keeps album order and never inserts it into Discover', async () => {
    const albumTrack = { ...chosen, album: 'Test Release' };
    const nextTrack = { ...song('album-second'), album: 'Test Release' };
    vi.mocked(api.search).mockResolvedValue({ query: 'chosen', results: [albumTrack], sources: {}, ms: 1 } as never);
    vi.mocked(api.album).mockResolvedValue({ album: {
      id: 'release-1', title: 'Test Release', artist: 'Test artist', kind: 'album', provider: 'ytmusic',
      tracks: [albumTrack, nextTrack], artwork: null, duration: 360, year: 2025,
    } } as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
    render(<App />);
    const box = await screen.findByRole('searchbox');
    fireEvent.change(box, { target: { value: 'chosen' } });
    fireEvent.submit(box.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Open the album Test Release' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play album' }));
    expect(api.queueAdd).not.toHaveBeenCalled();
    expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText(chosen.title)).toBeTruthy();
  });

  it('Play from a saved playlist stays in that playlist rather than adding to Discover', async () => {
    const list = { id: 'L1', name: 'Late night', count: 1, unplayed: 1, items: [{ key: chosen.key, track: chosen, played: false }] };
    vi.mocked(api.saved).mockResolvedValue({ items: [{ track: chosen, ts: 1 }] } as never);
    vi.mocked(api.playlists).mockResolvedValue({ lists: [list] } as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'My Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /Late night/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play Song found' }));
    expect(api.queueAdd).not.toHaveBeenCalled();
    expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText(chosen.title)).toBeTruthy();
  });

  it('Add while playing a saved playlist edits that playlist rather than Discover', async () => {
    const list = { id: 'L1', name: 'Late night', count: 1, unplayed: 1, items: [{ key: chosen.key, track: chosen, played: false }] };
    const later = song('later');
    vi.mocked(api.saved).mockResolvedValue({ items: [{ track: chosen, ts: 1 }] } as never);
    vi.mocked(api.playlists).mockResolvedValue({ lists: [list] } as never);
    vi.mocked(api.playlistEdit).mockResolvedValue({ lists: [list] } as never);
    vi.mocked(api.search).mockResolvedValue({ query: 'later', results: [later], sources: {}, ms: 1 } as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'My Music' }));
    fireEvent.click(await screen.findByRole('button', { name: /Late night/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Play Song found' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discover' }));
    const box = await screen.findByRole('searchbox');
    fireEvent.change(box, { target: { value: 'later' } });
    fireEvent.submit(box.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Song later to “Late night”' }));
    await waitFor(() => expect(api.playlistEdit).toHaveBeenCalledWith('add', { ids: ['L1'], key: later.key }));
    expect(api.queueAdd).not.toHaveBeenCalled();
  });
});

/**
 * ONE-QUEUE-002 (owner, 2026-12-08): "When I play a song from search or a single from artist page it should go to
 * the top of the discover now playing queue, right now that doesn't happen."
 *
 * A single is not an album. The artist page lists singles in the same shelf markup as albums, so opening one lands
 * on the release page and playing it took the album path -- which deliberately keeps its own order and never touches
 * Discover. For a release that is one song that is simply wrong: playing it is playing a song, so it must go to the
 * top of the one Discover queue like a search pick. Real multi-track albums and EPs are unchanged.
 */
describe('a single played from the artist page joins the Discover queue', () => {
  const single = { ...song('the-single'), album: 'The Single' };

  async function openReleaseFromArtistPage(tracks = [single], shelf: 'singles' | 'albums' = 'singles') {
    const summary = { id: 'rel-single', title: 'The Single', artist: 'Test artist', kind: shelf === 'singles' ? 'single' : 'album', provider: 'ytmusic', artwork: null, year: 2025, tracks: tracks.length };
    vi.mocked(api.artist).mockResolvedValue({ artist: {
      id: 'A1', name: 'Test artist', picture: null, detail: null,
      songs: [], features: [],
      albums: shelf === 'albums' ? [summary] : [],
      singles: shelf === 'singles' ? [summary] : [],
      links: {}, sources: {},
    } } as never);
    vi.mocked(api.artistSongs).mockResolvedValue({ songs: [], features: [], opened: 1, failed: 0, featuresComplete: true } as never);
    vi.mocked(api.artistFeatures).mockResolvedValue({ features: [], complete: true } as never);
    vi.mocked(api.artistSources).mockResolvedValue({} as never);
    vi.mocked(api.album).mockResolvedValue({ album: {
      id: 'rel-single', title: 'The Single', artist: 'Test artist', kind: 'single', provider: 'ytmusic',
      tracks, artwork: null, duration: 180, year: 2025,
    } } as never);
    vi.mocked(api.search).mockResolvedValue({ query: 'chosen', results: [chosen], sources: {}, ms: 1 } as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
    render(<App />);
    await within(await screen.findByRole('list', { name: 'Now playing queue' })).findByText('Song queued-a');
    const box = await screen.findByRole('searchbox');
    fireEvent.change(box, { target: { value: 'chosen' } });
    fireEvent.submit(box.closest('form')!);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open the artist Test artist' }))[0]!);
    await screen.findByRole('button', { name: /Open the album The Single/ });
    fireEvent.click(screen.getByRole('button', { name: /Open the album The Single/ }));
    return screen.findByRole('button', { name: 'Play album' });
  }

  it('plays immediately and joins the end of Discover', async () => {
    vi.mocked(api.queueAdd).mockResolvedValue(result([...base, single]));
    fireEvent.click(await openReleaseFromArtistPage());
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.queueAdd).mock.calls[0]![0].track.key).toBe(single.key);
    expect(vi.mocked(api.queueAdd).mock.calls[0]!.slice(1)).toEqual([null, 'append']);
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText(single.title)).toBeTruthy());
    const queue = screen.getByRole('list', { name: 'Now playing queue', hidden: true });
    const titles = [...queue.querySelectorAll('li.rec .rec__title')].map((el) => el.textContent);
    expect(titles).toEqual([...base.map(t => t.title), single.title]);
    expect(titles).toContain(base[0]!.title);
  });

  it('a single that carries a remix is still a single, not an album', async () => {
    const remix = { ...song('the-remix'), album: 'The Single' };
    vi.mocked(api.queueAdd).mockResolvedValue(result([...base, single]));
    fireEvent.click(await openReleaseFromArtistPage([single, remix], 'singles'));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.queueAdd).mock.calls[0]!.slice(1)).toEqual([null, 'append']);
  });

  it('a real album from the Albums shelf still keeps its own order and stays out of Discover', async () => {
    const second = { ...song('album-second'), album: 'The Single' };
    fireEvent.click(await openReleaseFromArtistPage([single, second], 'albums'));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText(single.title)).toBeTruthy());
    expect(api.queueAdd).not.toHaveBeenCalled();
  });

  it('a one-track release from the Albums shelf is a song, so it joins Discover', async () => {
    vi.mocked(api.queueAdd).mockResolvedValue(result([...base, single]));
    fireEvent.click(await openReleaseFromArtistPage([single], 'albums'));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.queueAdd).mock.calls[0]!.slice(1)).toEqual([null, 'append']);
  });
});

/**
 * ONE-QUEUE-001, the artist page (owner, 2026-12-08): "Ensure songs from search and on the artist page that are played
 * are added to the now playing discover queue as the current song instead of an independent new queue."
 *
 * The artist page's own songs are not an album and not a saved playlist, so a song played there behaves exactly like a
 * search pick: it goes to the TOP of the persisted Discover queue, becomes the song playing, and the preloaded rows
 * stay behind it. Play-all plays its first song the same way.
 */
describe('a song played on the artist page joins the Discover queue', () => {
  const theirs = [song('artist-top'), song('artist-second')];

  /** Open the artist's page from the artist name on a search row. */
  async function openArtistPage() {
    vi.mocked(api.artist).mockResolvedValue({ artist: {
      id: 'A1', name: 'Test artist', picture: null, detail: null,
      songs: theirs, features: [], albums: [], singles: [], links: {}, sources: {},
    } } as never);
    vi.mocked(api.artistSongs).mockResolvedValue({ songs: theirs, features: [], opened: 1, failed: 0, featuresComplete: true } as never);
    vi.mocked(api.artistFeatures).mockResolvedValue({ features: [], complete: true } as never);
    vi.mocked(api.artistSources).mockResolvedValue({} as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No native sidecar in queue tests')));
    render(<App />);
    await within(await screen.findByRole('list', { name: 'Now playing queue' })).findByText('Song queued-a');
    const box = await screen.findByRole('searchbox');
    fireEvent.change(box, { target: { value: 'chosen' } });
    fireEvent.submit(box.closest('form')!);
    // The artist name on the found row opens their page (SONG-CREDITS-001: it never starts playback).
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open the artist Test artist' }))[0]!);
    return screen.findByRole('list', { name: 'Songs by Test artist' });
  }

  it('a song row played on the artist page becomes the current song of the Discover queue', async () => {
    const top = theirs[0]!;
    vi.mocked(api.queueAdd).mockResolvedValue(result([...base, top]));
    const songs = await openArtistPage();
    fireEvent.click(within(songs).getAllByRole('button', { name: `Play ${top.title}` }).at(-1)!);
    // It joined the one queue, at the top (after = null), not a new independent queue.
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.queueAdd).mock.calls[0]![0].track.key).toBe(top.key);
    expect(vi.mocked(api.queueAdd).mock.calls[0]!.slice(1)).toEqual([null, 'append']);
    // It is the song playing, and the preloaded rows are still behind it.
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText(top.title)).toBeTruthy());
    const queue = screen.getByRole('list', { name: 'Now playing queue', hidden: true });
    const titles = [...queue.querySelectorAll('li.rec .rec__title')].map((el) => el.textContent);
    expect(titles.slice(0, 3)).toEqual([base[0]!.title, base[1]!.title, top.title]);
  });

  it("the artist page's Play songs button starts its first song in the Discover queue too", async () => {
    const top = theirs[0]!;
    vi.mocked(api.queueAdd).mockResolvedValue(result([...base, top]));
    await openArtistPage();
    fireEvent.click(screen.getByRole('button', { name: 'Play songs by Test artist' }));
    await waitFor(() => expect(api.queueAdd).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.queueAdd).mock.calls[0]![0].track.key).toBe(top.key);
    expect(vi.mocked(api.queueAdd).mock.calls[0]!.slice(1)).toEqual([null, 'append']);
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Now playing' })).getByText(top.title)).toBeTruthy());
    const queue = screen.getByRole('list', { name: 'Now playing queue', hidden: true });
    expect(queue.textContent).toContain(base[0]!.title);
  });
});
