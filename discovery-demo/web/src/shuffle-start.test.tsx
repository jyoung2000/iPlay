// @vitest-environment happy-dom
/**
 * SHUFFLE-START-001. Owner: "shuffle shouldnt play songs that arent fully loaded", seen "right after
 * pressing Play songs / Play album / Play as my queue with shuffle on". Automatic movement already kept
 * to loaded songs; the START of a whole list did not: it always began on the first row. With shuffle on,
 * a whole-list Play now begins on a loaded song when the list has one. With none loaded it begins on
 * the first song, at once, as before (the owner's choice). A tapped row is still that row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Track, RecItem, RecResult } from './api';
import { api } from './api';
import { App } from './App';
import * as hub from './HubSettings';
import { beginOrderSync, readOrder } from './engine/linked-order';
import { publishWindow } from './engine/shared-preload';
import { LIST_LOOK_MS, listStart, resetShuffleNextForTests } from './util';

const tracks = ['a', 'b', 'c', 'd'].map(key => ({ key, title: key.toUpperCase(), artists: ['Test'], provider: 'deezer', platform_id: key, preview: `/fixture/${key}`, tags: [] } as unknown as Track));
const rows = tracks.map((track, i) => ({ track, rank: i + 1, reasons: [], playback: { preview: track.preview, embed: null, open: [] }, characteristics: {} } as unknown as RecItem));
const lists = ['p', 'q'].map(id => ({ id, name: id, items: tracks.map(track => ({ key: track.key, track, played: false })), count: tracks.length, unplayed: tracks.length }));
const shell = vi.hoisted(() => ({ on: false, ready: new Set<string>(), listeners: new Set<() => void>(), prioritised: [] as string[], look: null as null | ((list: readonly { key: string }[]) => Promise<void>) }));
vi.mock('./engine/downloads', async orig => ({ ...await orig<typeof import('./engine/downloads')>(), downloadsAvailable: () => shell.on }));
vi.mock('./engine/queue-audio', () => ({ queueAudio: {
  subscribe: (notify: () => void) => { shell.listeners.add(notify); return () => shell.listeners.delete(notify); }, expiredKeys: () => new Set<string>(),
  // As the real loader: every song has a card, and one not on hand is just queued.
  cardOf: (key: string) => ({ state: shell.ready.has(key) ? 'ready' : 'queued', glyph: '', text: 'Queued', keptText: null, kept: false, progress: 0, indeterminate: false }),
  isReady: (t: Track) => shell.ready.has(t.key), readyUrl: (t: Track) => shell.ready.has(t.key) ? `/fixture/${t.key}` : null,
  sourceHint: () => null,
  // DL-FAST-002: a press orders that song first in the queue cache.
  downloadAll: (list: Track[]) => { shell.prioritised.push(...list.map(t => t.key)); },
  // Present only where a test supplies one: an older loader has no look() at all.
  get look() { return shell.look ?? undefined; },
} }));
vi.mock('./QueuePreparation', () => ({ QueuePreparation: () => null }));
vi.mock('./ListDownloadBar', () => ({ ListDownloadBar: () => null, ListDownloadButton: () => null, ListFolderButton: () => null, ListLoadedNote: () => null }));
vi.mock('./api', async orig => {
  const real = await orig<typeof import('./api')>();
  return { ...real, api: { ...real.api,
    seeds: vi.fn().mockResolvedValue({ seeds: [] }), settings: vi.fn().mockResolvedValue(null),
    feedbackState: vi.fn().mockResolvedValue({ state: {}, taste: null }), last: vi.fn(),
    playlists: vi.fn(), saved: vi.fn(), impressions: vi.fn().mockResolvedValue({ recorded: 0 }),
    queueAdd: vi.fn(),
    health: vi.fn(() => new Promise(() => {})), status: vi.fn(() => new Promise(() => {})),
  } };
});
// Keep the real App queue/round/history decisions; replace only audio and list-view boundaries.
vi.mock('./Player', () => ({ Player: (p: { playing: { track: Track } | null; onUnavailableChange?: (v:{track:Track}|null)=>void; onPlayReady?:()=>void; onNext: (manual?: boolean) => void; onPrev: () => void; onShuffle: () => void; canNext: boolean; upNext: { key: string }[] }) => <div>
  <output data-testid="current">{p.playing?.track.key ?? '-'}</output>
  <output data-testid="upnext">{p.upNext.map(x => x.key).join(',')}</output>
  <button onClick={() => p.onUnavailableChange?.(p.playing)}>Fixture failed</button>
  {p.onPlayReady && <button onClick={p.onPlayReady}>Play first ready song</button>}
  <button onClick={() => p.onNext(true)} disabled={!p.canNext}>Fixture Next</button>
  <button onClick={p.onPrev}>Fixture Previous</button>
  <button onClick={p.onShuffle}>Fixture Shuffle</button>
</div> }));
vi.mock('./SavedView', () => ({ SavedView: (p: { onPreview: (t: Track, id?: string) => void; onPlayAll?: (list: Track[], id: string) => void; onUseAsQueue?: (id: string) => void }) => <div><button onClick={() => p.onPlayAll?.(tracks, 'p')}>Saved p play all</button><button onClick={() => p.onUseAsQueue?.('p')}>Saved p as queue</button>{['p', 'q'].flatMap(id => tracks.map(t => <button key={id + t.key} onClick={() => p.onPreview(t, id)}>Saved {id} {t.key}</button>))}</div> }));
vi.mock('./Artists', async orig => ({ ...await orig<typeof import('./Artists')>(), ArtistView: (p: { onPlayAll?: (list: Track[]) => void; onPreview: (t: Track, list: Track[]) => void }) => <div><button onClick={() => p.onPlayAll?.(tracks)}>Artist play all</button><button onClick={() => p.onPreview(tracks[0]!, tracks)}>Artist row a</button><button onClick={() => p.onPreview(tracks[1]!, tracks)}>Artist row b</button></div> }));
vi.mock('./Albums', async orig => ({ ...await orig<typeof import('./Albums')>(), AlbumView: (p: { onPlayAll?: (list: Track[]) => void }) => <div><button onClick={() => p.onPlayAll?.(tracks)}>Album play all</button></div> }));
vi.mock('./Results', async orig => ({ ...await orig<typeof import('./Results')>(), Results: (p: { items: RecItem[]; onPlay: (r: RecItem) => void }) => <div>{p.items.map(r => <button key={r.track.key} onClick={() => p.onPlay(r)}>Queue {r.track.key}</button>)}</div> }));
vi.mock('./Search', async orig => ({ ...await orig<typeof import('./Search')>(), Search: (p: { onPreview: (t: Track, list: Track[]) => void; onOpenArtist?: (t: { name: string }) => void; onOpenAlbumTarget?: (t: { id: string }) => void }) => <div><button onClick={() => p.onOpenArtist?.({ name: 'Test' })}>Open artist</button><button onClick={() => p.onOpenAlbumTarget?.({ id: 'dz:1' })}>Open album</button>{tracks.map(t => <button key={t.key} onClick={() => p.onPreview(t, tracks)}>Search {t.key}</button>)}</div> }));
const current = () => screen.getByTestId('current').textContent;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const T = (k: string) => tracks.find(t => t.key === k)!;
beforeEach(() => {
  vi.clearAllMocks(); resetShuffleNextForTests(); localStorage.clear();
  shell.on = true; shell.ready.clear(); shell.prioritised.length = 0; shell.look = null;
  localStorage.setItem('airwave.shuffle', 'on'); localStorage.setItem('airwave.repeat', 'off');
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.mocked(api.last).mockResolvedValue({ items: rows, count: tracks.length, asked: tracks.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
  vi.mocked(api.queueAdd).mockImplementation(async (item, after) => {
    const rest = rows.filter((r) => r.track.key !== item.track.key);
    const index = after ? rest.findIndex((r) => r.track.key === after) : -1;
    const items = [...rest.slice(0, index + 1), item, ...rest.slice(index + 1)];
    return { items, count: items.length, asked: items.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult;
  });
  vi.mocked(api.playlists).mockResolvedValue({ lists } as never);
  vi.mocked(api.saved).mockResolvedValue({ items: tracks.map(track => ({ track })) } as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

describe('Profile and queue preload placement', () => {
  // The cold Settings chunk is lazy. Wait for the actual import, not the speed
  // of Vitest's first transform of this page. Keep the real click and heading.
  async function openSettings() {
    click('Settings');
    await act(async () => { await vi.dynamicImportSettled(); });
    await screen.findByRole('heading', { name: 'Settings' });
  }
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    ['Android', { hubAvailable: () => true }],
    ['Windows', { desktopHub: true }],
  ] as const)('keeps the %s navigation clear and shows the count in My Algorithm › Profile', async (_, bridge) => {
    vi.stubGlobal('AirwaveNative', { ...bridge, version: () => 'test' });
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('{}', {status:503})));
    const { container } = render(<App />);
    await screen.findByRole('button', {name:'Queue a'});
    expect(container.querySelector('.side__count, .phonebrand__count, .account-icon')).toBeNull();
    expect(container.querySelector('.phonebrand .brand-home')).toBeTruthy();
    shell.ready.add('a');
    await openSettings();
    expect(screen.queryByRole('region',{name:'Profile'})).toBeNull();
    click('My Algorithm');
    const profile = await screen.findByRole('region', {name:'Profile'});
    expect(profile.querySelector('.profile-preload')?.textContent).toBe('1 song preloaded');
    await act(async () => {
      shell.ready.add('b');
      shell.listeners.forEach(notify => notify());
    });
    expect(profile.querySelector('.profile-preload')?.textContent).toBe('2 songs preloaded');
    expect(container.querySelector('.side__count, .phonebrand__count, .account-icon')).toBeNull();
  });
  it('moves Docker account and preload information out of the header in both layouts', async () => {
    vi.stubGlobal('AirwaveNative', {docker:true});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', {status:503})));
    const { container } = render(<App />);
    await screen.findByRole('button', {name:'Queue a'});
    expect(container.querySelector('.side .account-icon, .phonebrand .account-icon, .side__count, .phonebrand__count')).toBeNull();
    await openSettings();
    expect(screen.queryByRole('region',{name:'Profile'})).toBeNull();
    click('My Algorithm');
    await screen.findByRole('region', {name:'Profile'});
  });
});

describe('Docker Discover queue start', () => {
  const order = () => screen.getAllByRole('button', {name:/^Queue [a-d]$/}).map(el=>el.textContent!.slice(-1)).join('');
  const update = (...keys: string[]) => act(async () => {
    shell.ready = new Set(keys);
    shell.listeners.forEach(notify=>notify());
  });
  beforeEach(() => {
    vi.stubGlobal('AirwaveNative', {docker:true});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', {status:503})));
    localStorage.setItem('airwave.shuffle', 'off');
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([{docker:true,linked:true},{hubAvailable:()=>true}])('renders the same remote shuffle across independent cache updates on %j',async bridge=>{
    vi.stubGlobal('AirwaveNative',bridge);
    vi.spyOn(hub,'useLinkedLibrary').mockReturnValue('test-linked');
    beginOrderSync('test-linked').receive({version:1,keys:['d','c','b','a']});
    shell.ready.add('b');
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    expect(order()).toBe('dcba');
    await update('a','c');
    expect(order()).toBe('dcba');
    await act(async()=>beginOrderSync('test-linked').receive({version:2,keys:['b','c','d','a']}));
    expect(order()).toBe('bcda');
    click('Reshuffle upcoming songs');
    await waitFor(()=>expect(readOrder('test-linked').pending).toBe(true));
    expect(order()).toBe(readOrder('test-linked').keys.join(''));
    click('Fixture Shuffle');
    expect(order()).toBe('abcd');
    expect(readOrder('test-linked').keys).toEqual([]);
    expect(localStorage.getItem('airwave.shuffle')).toBe('off');
  });

  it('uses the committed unheard window for Play and Next even when this device has different listening history',async()=>{
    vi.stubGlobal('AirwaveNative',{docker:true,linked:true});
    vi.spyOn(hub,'useLinkedLibrary').mockReturnValue('window-test');
    beginOrderSync('window-test').receive({version:1,keys:['a','b','c','d']});
    shell.ready=new Set(['a','c','d']);
    render(<App/>);
    await screen.findByRole('button',{name:'Queue a'});
    try {
      await act(async()=>publishWindow('window-test',{queueRev:5,orderVersion:1,current:null,keys:['b','d'],ready:1,target:2}));
      click('Play now playing queue');
      expect(current()).toBe('b');
      await act(async()=>publishWindow('window-test',{queueRev:5,orderVersion:1,current:'b',keys:['d'],ready:1,target:2}));
      click('Fixture Next');
      expect(current()).toBe('d');
      click('Queue c');
      expect(current()).toBe('c');
    } finally { await act(async()=>publishWindow('window-test',null)); }
  });

  it.each([{docker:true,linked:true},{hubAvailable:()=>true}])('starts the shared shuffle at the first unheard row on %j',async bridge=>{
    vi.stubGlobal('AirwaveNative',bridge);
    vi.spyOn(hub,'useLinkedLibrary').mockReturnValue('test-linked');
    beginOrderSync('test-linked').receive({version:1,keys:['d','c','b','a']});
    localStorage.setItem('airwave.queue-started',JSON.stringify(['d','c']));
    shell.ready=new Set(['d','b','a']);
    render(<App/>);
    await screen.findByRole('button',{name:'Queue a'});
    click('Play now playing queue');
    await waitFor(()=>expect(current()).toBe('b'));
    expect(order()).toBe('dcba');
    click('Queue d');
    expect(current()).toBe('d');
  });

  it('lets an idle Windows player start the first ready song without reordering the queue',async()=>{
    vi.stubGlobal('AirwaveNative',{desktopHub:true,localRanges:true});
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    expect(screen.queryByRole('button',{name:'Play first ready song'})).toBeNull();
    await update('b','c');
    click('Play first ready song');
    expect(current()).toBe('b');
    expect(order()).toBe('abcd');
  });

  it('keeps linked Docker rows in Android order even when the second song is the first playable one',async()=>{
    vi.stubGlobal('AirwaveNative',{docker:true,linked:true});
    shell.ready.add('b');
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    expect(order()).toBe('abcd');
    click('Play now playing queue');
    expect(current()).toBe('a');
    await update('a','b','d');
    expect(current()).toBe('a');
    expect(order()).toBe('abcd');
  });
  it('holds the ordered head through out-of-order arrivals and continues forward from its repaired copy',async()=>{
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    expect(order()).toBe('abcd');
    await update('c','d');
    await waitFor(()=>expect(order()).toBe('abcd'));
    await update('b','c','d');
    await waitFor(()=>expect(order()).toBe('abcd'));
    const look=vi.fn();
    shell.look=look;
    click('Play now playing queue');
    expect(current()).toBe('a');
    expect(look).not.toHaveBeenCalled();
    await update('a','b','c','d');
    expect(order()).toBe('abcd');
    expect(current()).toBe('a');
    click('Fixture Next');
    expect(current()).toBe('b');
    click('Fixture Next');
    expect(current()).toBe('c');
    expect(order()).toBe('abcd');
  });
  it.each(['Queue b','Play now playing queue'])('waits for an explicit %s after a failed selection without autoplay',async name=>{
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    click('Queue a');
    expect(current()).toBe('a');
    click('Fixture failed');
    await update('b','d');
    await waitFor(()=>expect(order()).toBe('abcd'));
    expect(current()).toBe('a');
    expect(screen.queryByRole('button',{name:'Play first ready song'})).toBeNull();
    click(name);
    expect(current()).toBe('b');
    expect(order()).toBe('abcd');
  });
  it('does not select a later hit when the ordered queue is cold',async()=>{
    shell.look=async()=>{shell.ready.add('d');};
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    click('Play now playing queue');
    await waitFor(()=>expect(current()).toBe('a'));
    await update('d');
    expect(current()).toBe('a');
    expect(order()).toBe('abcd');
  });
  it('starts on the first shown cached song without a second random draw when shuffle is on',async()=>{
    localStorage.setItem('airwave.shuffle', 'on');
    vi.mocked(Math.random).mockReturnValue(0.999);
    shell.ready.add('b');
    shell.ready.add('d');
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    expect(order()).toBe('abcd');
    click('Play now playing queue');
    expect(current()).toBe('b');
    expect(order()).toBe('abcd');
  });
  it('uses row one when it becomes available before Play',async()=>{
    shell.ready.add('b');
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    expect(order()).toBe('abcd');
    await update('a','b');
    await waitFor(()=>expect(order()).toBe('abcd'));
    click('Play now playing queue');
    expect(current()).toBe('a');
  });
  it('leaves an explicit song tap alone when a different recording finishes preparing',async()=>{
    render(<App />);
    await screen.findByRole('button',{name:'Queue a'});
    click('Play now playing queue');
    click('Queue c');
    await update('b');
    expect(current()).toBe('c');
    expect(order()).toBe('abcd');
  });
});

describe('SHUFFLE-START-001: which song a whole list starts on', () => {
  const ready = (keys: string[]) => (t: Track) => keys.includes(t.key);
  it('is the first song when shuffle is off, loaded or not', () => {
    expect(listStart(tracks, { shuffle: false, ready: ready(['c']) })).toBe(T('a'));
  });
  it('is a loaded song when shuffle is on and the list has one, never an unloaded one', () => {
    for (const r of [0, 0.2, 0.49, 0.5, 0.99, 1]) {
      expect(['b', 'd']).toContain(listStart(tracks, { shuffle: true, ready: ready(['b', 'd']), rand: () => r })!.key);
    }
    expect(listStart(tracks, { shuffle: true, ready: ready(['b', 'd']), rand: () => 0 })).toBe(T('b'));
    expect(listStart(tracks, { shuffle: true, ready: ready(['b', 'd']), rand: () => 0.99 })).toBe(T('d'));
  });
  it('is the first song when shuffle is on and nothing is loaded yet: it starts at once and loads as it plays', () => {
    expect(listStart(tracks, { shuffle: true, ready: ready([]) })).toBe(T('a'));
  });
  it('is the first song where the shell cannot say what is loaded (a plain browser)', () => {
    expect(listStart(tracks, { shuffle: true })).toBe(T('a'));
  });
  it('is nothing for an empty list', () => {
    expect(listStart([], { shuffle: true, ready: ready(['a']) })).toBeNull();
  });
});

describe('SHUFFLE-START-001: the real App starts a whole list on a loaded song', () => {
  it('Play songs on an artist page', async () => {
    shell.ready.add('c');
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    expect(current()).toBe('c');
  });
  it('Play album on an album page', async () => {
    shell.ready.add('c');
    render(<App />); click('Open album'); fireEvent.click(await screen.findByRole('button', { name: 'Album play all' }));
    expect(current()).toBe('c');
  });
  it('Play album on a saved album', async () => {
    shell.ready.add('d');
    render(<App />); click('My Music');
    await waitFor(() => expect(api.playlists).toHaveBeenCalled());
    click('Saved p play all');
    expect(current()).toBe('d');
  });
  it('Play as my queue', async () => {
    shell.ready.add('b');
    (api as unknown as { queuePlaylist: unknown }).queuePlaylist = vi.fn().mockResolvedValue({ seeds: tracks, playlist: { id: 'p', name: 'p' }, can_restore: true });
    (api as unknown as { run: unknown }).run = vi.fn(() => new Promise(() => {}));
    render(<App />); click('My Music');
    await waitFor(() => expect(api.playlists).toHaveBeenCalled());
    click('Saved p as queue');
    await waitFor(() => expect(current()).toBe('b'));
  });
  it('then moves on only to loaded songs, each once', async () => {
    shell.ready.add('c'); shell.ready.add('d');
    render(<App />); await screen.findByRole('button', { name: 'Queue a' });
    click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    expect(current()).toBe('c');
    click('Fixture Next'); expect(current()).toBe('d');
    // Automatic advance stops at the end of the loaded songs, but an explicit Next opens a new round (owner 2026-11-28).
    expect(screen.getByRole('button', { name: 'Fixture Next' })).toHaveProperty('disabled', false);
  });
  it('starts the first song at once when nothing in the list is loaded', async () => {
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    expect(current()).toBe('a');
  });
  it('starts the first song when shuffle is off, even with another song loaded', async () => {
    localStorage.setItem('airwave.shuffle', 'off'); shell.ready.add('c');
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    expect(current()).toBe('a');
  });
  it('leaves a tapped row alone: the listener chose that song', async () => {
    shell.ready.add('c');
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist row a' }));
    expect(current()).toBe('a');
  });
});

describe('SHUFFLE-START-001: a list the app has not examined yet', () => {
  it('looks before it chooses, and starts on a held song it had not known about', async () => {
    const looked: string[][] = [];
    shell.look = async (list) => { looked.push(list.map(t => t.key)); shell.ready.add('c'); };
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    await waitFor(() => expect(current()).toBe('c'));
    expect(looked).toEqual([['a', 'b', 'c', 'd']]);
  });
  it('starts the first song when the look finds nothing held', async () => {
    shell.look = async () => {};
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    await waitFor(() => expect(current()).toBe('a'));
  });
  it('starts the first song when the look fails', async () => {
    shell.look = async () => { throw new Error('the service did not answer'); };
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    await waitFor(() => expect(current()).toBe('a'));
  });
  it('does not wait on a look that never answers', async () => {
    shell.look = () => new Promise<void>(() => {});
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    expect(current()).toBe('-');
    await waitFor(() => expect(current()).toBe('a'), { timeout: LIST_LOOK_MS + 1500 });
  });
  it('still looks when it already knows of one held song: knowing one is not having examined the list', async () => {
    // Seen on Windows: after a launch the app knew only the song it had resumed, so a shuffled
    // "Play songs" chose from that one song and nothing seemed to happen.
    shell.ready.add('d');
    shell.look = async () => { shell.ready.add('b'); shell.ready.add('c'); };
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    await waitFor(() => expect(current()).toBe('b'));
  });
  it('does not look when shuffle is off', async () => {
    const look = vi.fn(async () => {});
    shell.look = look; shell.ready.add('c');
    localStorage.setItem('airwave.shuffle', 'off');
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' }));
    expect(current()).toBe('a');
    expect(look).not.toHaveBeenCalled();
  });
  it('lets a row tapped while it looks win', async () => {
    let done: (() => void) | undefined;
    shell.look = () => new Promise<void>((r) => { done = () => { shell.ready.add('c'); r(); }; });
    render(<App />); click('Open artist'); fireEvent.click(await screen.findByRole('button', { name: 'Artist play all' })); click('Artist row b');
    expect(current()).toBe('b');
    // The look starts a moment after the press; wait for it, then let it answer.
    await waitFor(() => expect(done).toBeDefined());
    done!();
    await new Promise((r) => setTimeout(r, 30));
    expect(current()).toBe('b');
  });
  it('looks for Play as my queue too', async () => {
    shell.look = async () => { shell.ready.add('d'); };
    (api as unknown as { queuePlaylist: unknown }).queuePlaylist = vi.fn().mockResolvedValue({ seeds: tracks, playlist: { id: 'p', name: 'p' }, can_restore: true });
    (api as unknown as { run: unknown }).run = vi.fn(() => new Promise(() => {}));
    render(<App />); click('My Music');
    await waitFor(() => expect(api.playlists).toHaveBeenCalled());
    click('Saved p as queue');
    await waitFor(() => expect(current()).toBe('d'));
  });
});

/**
 * DL-FAST-002. Owner: "the first 100 songs in the queue don't have a blue button to show they preloaded" — a song
 * the listener picks is ordered first in the queue cache, so the row being watched fills ahead of the songs queued
 * behind it (measured vc138: ~2.3 s a song on Windows, 10-15 s on a phone, so the last row waited minutes). This
 * App-level harness is where a tap can be followed through to that order.
 */
describe('DL-FAST-002: a tapped song is ordered first in the queue cache', () => {
  it('orders the song the listener picked', () => {
    render(<App />); click('Search c');
    expect(shell.prioritised).toEqual(['c']);
  });
  it('orders nothing for a song already on hand: it plays from disk now', () => {
    shell.ready.add('c');
    render(<App />); click('Search c');
    expect(shell.prioritised).toEqual([]);
  });
  it('orders nothing where this build cannot download', () => {
    shell.on = false;
    render(<App />); click('Search c');
    expect(shell.prioritised).toEqual([]);
  });
});
