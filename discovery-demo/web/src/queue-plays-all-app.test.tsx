// @vitest-environment happy-dom
/**
 * QUEUE-PLAY-ALL-001 (owner, 2026-12-08): "I play songs from my queue and I feel like all songs aren't being played in
 * queue before running out songs and needing to wait to find more songs. Ensure this isn't the case."
 *
 * Automatic advance — songs playing out one after another, no button pressed — stepped only between songs whose whole
 * file was already held. A Discover queue whose downloads were behind therefore reported itself dry with unplayed songs
 * still in it, and the listener waited for discovery. This drives the real App: the queue must play all of itself.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetEngineForTests } from './engine/native-engine';
import type { RecItem, RecResult, Track } from './api';
import { api } from './api';
import { App } from './App';
import { resetShuffleNextForTests } from './util';
import * as sources from './engine/hub-sources';
import * as media from './engine/media-native';
import { resetBrowserMediaForTests } from './engine/browser-media-session';

const letters = 'abcdef'.split('');
/** Every song carries a full-song YouTube link, so one still downloading can be streamed in its turn. */
const yt = (key: string) => `https://music.youtube.com/watch?v=${key.padEnd(11, 'x')}`;
const tracks = letters.map((key, i) => ({ key, title: key.toUpperCase(), artists: [`Artist ${i}`], provider: 'youtube', platform_id: key, url: yt(key), preview: `/fixture/${key}`, tags: [] } as unknown as Track));
const rows = tracks.map((track, i) => ({ track, rank: i + 1, reasons: [], playback: { preview: track.preview, embed: null, open: [{ url: yt(track.key), label: 'Open' }] }, characteristics: {} } as unknown as RecItem));

/** Only 'a' and 'b' finished downloading; c-f are a top-up still coming down. */
const ready = new Set(['a', 'b']);
vi.mock('./engine/downloads', async orig => ({ ...await orig<typeof import('./engine/downloads')>(), downloadsAvailable: () => true, useDownloads: () => ({ on: false, activeCount: 0, jobs: [], downloadTrack: () => undefined }) }));
vi.mock('./engine/queue-audio', () => ({ queueAudio: {
  subscribe: () => () => {}, expiredKeys: () => new Set<string>(), cardOf: () => ({ state: 'queued', glyph: '', text: 'Queued', keptText: null, kept: false, progress: 0, indeterminate: false }),
  isReady: (t: Track) => ready.has(t.key), readyUrl: () => null, sourceHint: () => null,
  look: async () => undefined,
} }));
vi.mock('./QueuePreparation', () => ({ QueuePreparation: () => null }));
vi.mock('./engine/media-native', async orig => ({ ...await orig<typeof import('./engine/media-native')>(),
  mediaNativeAvailable: () => true,
  pushMediaState: () => undefined,
  pushMediaLibrary: () => undefined, pushMediaTracks: () => undefined, setMediaHandlers: () => undefined,
  installMediaCommands: () => undefined, pushSourceUpdates: () => undefined, pushQueueTopUp: () => undefined,
  pushCarUnsaved: () => undefined,
}));
vi.mock('./ListDownloadBar', () => ({ ListDownloadBar: () => null, ListDownloadButton: () => null, ListFolderButton: () => null, ListLoadedNote: () => null }));
vi.mock('./api', async orig => {
  const real = await orig<typeof import('./api')>();
  return { ...real, api: { ...real.api,
    seeds: vi.fn().mockResolvedValue({ seeds: [] }), settings: vi.fn().mockResolvedValue(null),
    feedbackState: vi.fn().mockResolvedValue({ state: {}, events: 0, taste: null }), last: vi.fn(),
    playlists: vi.fn().mockResolvedValue({ lists: [] }), saved: vi.fn().mockResolvedValue({ items: [] }),
    impressions: vi.fn().mockResolvedValue({ recorded: 0 }),
    health: vi.fn(() => new Promise(() => {})), status: vi.fn(() => new Promise(() => {})),
    mood: vi.fn(() => new Promise(() => {})), feedback: vi.fn().mockResolvedValue({}),
    rerank: vi.fn().mockRejectedValue(new Error('no pool')),
    queueRecommend: vi.fn().mockResolvedValue({ job: null }),
  } };
});
/**
 * The player strip reduced to what this contract needs: what is playing, and the two ways the next song is reached.
 * "Fixture Ends" is `onNext()` with no argument — the song playing out on its own, which is the owner's case.
 */
vi.mock('./Player', () => ({ Player: (p: { playing: { track: Track } | null; onNext: (manual?: boolean) => void; canNext: boolean; upNext?: { key: string }[] }) => <div>
  <output data-testid="current">{p.playing?.track.key ?? '-'}</output>
  <output data-testid="upnext">{(p.upNext ?? []).map(x => x.key).join(',')}</output>
  <button onClick={() => p.onNext()}>Fixture Ends</button>
</div> }));
vi.mock('./SavedView', () => ({ SavedView: () => null }));
vi.mock('./Search', async orig => ({ ...await orig<typeof import('./Search')>(), Search: () => null }));
vi.mock('./Results', async orig => ({ ...await orig<typeof import('./Results')>(), Results: (p: { onPlay: (r: RecItem) => void; items?: RecItem[] }) => {
  const shown = p.items?.length ? p.items : rows;
  return <div>{shown.map(r => <button key={r.track.key} onClick={() => p.onPlay(r)}>Queue {r.track.key}</button>)}</div>;
} }));

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const current = () => screen.getByTestId('current').textContent;
const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));

beforeEach(() => {
  vi.clearAllMocks(); resetShuffleNextForTests(); localStorage.clear();
  ready.clear(); ready.add('a'); ready.add('b');
  vi.mocked(api.last).mockResolvedValue({ items: rows, count: rows.length, asked: rows.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

/** Let songs end one after another until the queue stops moving, and report everything that played. */
async function playOut(): Promise<string[]> {
  const played = [current()!];
  for (let i = 0; i < letters.length * 3; i++) {
    click('Fixture Ends');
    await tick();
    const now = current()!;
    if (now === played[played.length - 1]) break;
    played.push(now);
  }
  return played;
}

it('honors every media key in a single burst and keeps the next automatic step in order', async () => {
  const actions = new Map<string, () => void>();
  const session = { setActionHandler: (action: string, handler: () => void) => actions.set(action, handler) };
  const original = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');
  Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
  try {
    localStorage.setItem('airwave.shuffle', 'off');
    letters.forEach(key => ready.add(key));
    render(<App />);
    await screen.findByRole('button', {name:'Queue a'});
    await tick(0);
    click('Queue a');
    await tick();
    expect(current()).toBe('a');
    act(() => {
      for (const command of ['nexttrack','nexttrack','previoustrack','nexttrack','nexttrack','nexttrack'])
        actions.get(command)!();
    });
    expect(current()).toBe('e');
    expect(screen.getByTestId('upnext').textContent!.split(',')[0]).toBe('f');
    click('Fixture Ends');
    expect(current()).toBe('f');
  } finally {
    resetBrowserMediaForTests();
    if (original) Object.defineProperty(navigator, 'mediaSession', original);
    else Reflect.deleteProperty(navigator, 'mediaSession');
  }
});

it('sends public links to the sleeping phone for upcoming songs without marking them downloaded', async () => {
  const state = vi.spyOn(media, 'pushMediaState');
  render(<App />);
  await screen.findByRole('button', {name:'Queue a'});
  await tick(0);
  click('Queue a');
  await tick();
  const queue = state.mock.calls.flatMap(([s]) => s.queue ?? []);
  expect(queue.find(song=>song.id==='c')).toMatchObject({ready:false,source:yt('c')});
});

it('keeps a Docker-only match in the held shuffle tier for Up Next and automatic playback', async () => {
  localStorage.setItem('airwave.shuffle', 'on');
  ready.delete('b');
  vi.spyOn(sources, 'hubStream').mockImplementation(key => key === 'b' ? yt('b') : undefined);
  const remote = {...rows[1]!, track: {...tracks[1]!, url: null}, playback: {...rows[1]!.playback, open: []}};
  vi.mocked(api.last).mockResolvedValue({items:[rows[0],remote,...rows.slice(2)], count:6, asked:6, phase:'final',
    sources:{}, transfer:{}} as unknown as RecResult);
  render(<App />);
  await screen.findByRole('button', {name:'Queue a'});
  await tick(0);
  click('Queue a');
  await waitFor(() => expect(current()).toBe('a'));
  expect(screen.getByTestId('upnext').textContent!.split(',')[0]).toBe('b');
  click('Fixture Ends');
  await waitFor(() => expect(current()).toBe('b'));
  expect(ready.has('b')).toBe(false);
});

it.each([
  ['next', 8000, 'skip'],
  ['next', 65000, 'partial'],
  ['end', 180000, 'complete'],
] as const)('asks for discovery after %s at %d ms with the recorded %s id', async (cause, heardMs, kind) => {
  vi.stubGlobal('AirwaveNative', {engine:vi.fn()});
  const recommend = vi.spyOn(api, 'recommend').mockResolvedValue({job:null});
  try {
    render(<App />);
    await screen.findByRole('button', {name:'Queue a'});
    await tick(0);
    const pending = [{seq:1, cause, at:1798400000000, advanced:true, from:{id:'a',heardMs,durationMs:180000}}];
    const report = (window as unknown as {__awEngine: (json:string)=>void}).__awEngine;
    await act(async () => { report(JSON.stringify({rev:1,pending})); });
    await waitFor(() => expect(recommend).toHaveBeenCalledTimes(1));
    const [recorded,,meta] = vi.mocked(api.feedback).mock.calls[0]!;
    expect(recorded).toBe(kind);
    expect(meta?.event_id).toBeTruthy();
    expect(recommend.mock.calls[0]![0]?.event_id).toBe(meta?.event_id);
  } finally { resetEngineForTests(); vi.unstubAllGlobals(); }
});

it('drains a sleeping phone’s listens without flooding the bridge with taste reads and discovery jobs', async () => {
  vi.stubGlobal('AirwaveNative', {engine:vi.fn()});
  let active = 0, peak = 0;
  const recommend = vi.spyOn(api, 'recommend').mockResolvedValue({job:null});
  vi.mocked(api.feedback).mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return {recorded:true};
  });
  try {
    render(<App />);
    await screen.findByRole('button', {name:'Queue a'});
    await tick(0);
    const before = vi.mocked(api.feedbackState).mock.calls.length;
    const pending = Array.from({length:47}, (_, seq) => ({seq:seq+1, cause:'end', advanced:true, at:1798400000000+seq*180000,
      from:{id:letters[seq % letters.length], heardMs:180000, durationMs:180000}}));
    const report = (window as unknown as {__awEngine: (json:string)=>void}).__awEngine;
    await act(async () => { report(JSON.stringify({rev:1,pending})); report(JSON.stringify({rev:1,pending})); });
    await waitFor(() => expect(api.feedback).toHaveBeenCalledTimes(47));
    expect(peak).toBe(1);
    expect(vi.mocked(api.feedback).mock.calls[0]![2]?.at).toBe(1798400000);
    expect(new Set(vi.mocked(api.feedback).mock.calls.map(c=>c[2]?.event_id)).size).toBe(47);
    expect(api.feedbackState).toHaveBeenCalledTimes(before+1);
    expect(recommend).toHaveBeenCalledTimes(1);
  } finally { resetEngineForTests(); vi.unstubAllGlobals(); }
});

it('retries a busy bridge once with the same listen and continues after an unavailable row', async () => {
  vi.stubGlobal('AirwaveNative', {engine:vi.fn()});
  const feedback = vi.mocked(api.feedback);
  feedback.mockRejectedValueOnce({status:503}).mockRejectedValueOnce({status:503}).mockResolvedValue({recorded:true});
  const recommend = vi.spyOn(api, 'recommend').mockResolvedValue({job:null});
  try {
    render(<App />);
    await screen.findByRole('button', {name:'Queue a'});
    await tick(0);
    const pending = ['a','b'].map((id,i) => ({seq:100+i, at:1798400000000+i*180000, cause:'end',
      advanced:true, from:{id, heardMs:180000, durationMs:180000}}));
    const report = (window as unknown as {__awEngine: (json:string)=>void}).__awEngine;
    await act(async () => { report(JSON.stringify({rev:1,pending})); });
    await waitFor(() => expect(recommend).toHaveBeenCalledTimes(1), {timeout:2000});
    expect(feedback).toHaveBeenCalledTimes(3);
    expect(feedback.mock.calls[0]).toEqual(feedback.mock.calls[1]);
    expect(feedback.mock.calls[2]![1].key).toBe('b');
  } finally { resetEngineForTests(); vi.unstubAllGlobals(); }
});

it('plays every song in the queue before it needs more, with shuffle on', async () => {
  localStorage.setItem('airwave.shuffle', 'on');
  render(<App />);
  await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
  await screen.findByRole('button', { name: 'Queue a' });
  await tick(0);
  click('Queue a');
  await tick();
  const played = await playOut();
  expect(new Set(played), `played ${played.join(' -> ')}`).toEqual(new Set(letters));
});

it('plays the songs it already holds before the ones still downloading', async () => {
  localStorage.setItem('airwave.shuffle', 'on');
  render(<App />);
  await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
  await screen.findByRole('button', { name: 'Queue a' });
  await tick(0);
  click('Queue a');
  await tick();
  const played = await playOut();
  expect(played.slice(0, 2).sort(), `played ${played.join(' -> ')}`).toEqual(['a', 'b']);
});

it('shows the song it is about to blend into, so Up Next never goes empty while songs remain', async () => {
  localStorage.setItem('airwave.shuffle', 'on');
  render(<App />);
  await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
  await screen.findByRole('button', { name: 'Queue a' });
  await tick(0);
  click('Queue a');
  await tick();
  click('Fixture Ends'); // 'b', the other held song, plays
  await tick();
  // Both held songs are used up; the rows the player cues must now name the songs still downloading.
  expect(screen.getByTestId('upnext').textContent, 'Up Next must not be empty with four songs unplayed').not.toBe('');
  const shown = screen.getByTestId('upnext').textContent!.split(',');
  click('Fixture Ends');
  await tick();
  expect(shown, `Up Next promised ${shown.join(',')}, played ${current()}`).toContain(current());
});

it('asks for more songs on every change of song, so the queue is topped up before it runs out', async () => {
  localStorage.setItem('airwave.shuffle', 'on');
  render(<App />);
  await waitFor(() => expect(api.feedbackState).toHaveBeenCalled());
  await screen.findByRole('button', { name: 'Queue a' });
  await tick(0);
  click('Queue a');
  await tick();
  click('Fixture Ends');
  await tick();
  // AA-TOPUP-60-002: asked with every song the player has had, however briefly — a 0-second skip counts.
  const calls = vi.mocked(api.queueRecommend).mock.calls;
  expect(calls.length, 'the engine must be asked as songs go by').toBeGreaterThanOrEqual(2);
  expect(calls.at(-1)![0].played).toContain('a');
});
