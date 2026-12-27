// @vitest-environment happy-dom
// BROWSER-MEDIA-001 (App wiring): the real App publishes the playing track to navigator.mediaSession and routes
// the OS next/previous keys to its queue. With the Android bridge present, the browser session must stay off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Track, RecItem, RecResult } from './api';
import { api } from './api';
import { App } from './App';
import { resetShuffleNextForTests } from './util';

const tracks = ['a', 'b', 'c', 'd'].map(key => ({ key, title: key.toUpperCase(), artists: ['Test'], provider: 'deezer', platform_id: key, preview: `/fixture/${key}`, tags: [] } as unknown as Track));
const rows = tracks.map((track, i) => ({ track, rank: i + 1, reasons: [], playback: { preview: track.preview, embed: null, open: [] }, characteristics: {} } as unknown as RecItem));
const lists = ['p', 'q'].map(id => ({ id, name: id, items: tracks.map(track => ({ key: track.key, track, played: false })), count: tracks.length, unplayed: tracks.length }));
const shell = vi.hoisted(() => ({ on: false, ready: new Set<string>() }));
vi.mock('./engine/downloads', async orig => ({ ...await orig<typeof import('./engine/downloads')>(), downloadsAvailable: () => shell.on }));
vi.mock('./engine/queue-audio', () => ({ queueAudio: {
  subscribe: () => () => {}, expiredKeys: () => new Set<string>(), cardOf: () => ({ state: 'queued', glyph: '', text: 'Queued', keptText: null, kept: false, progress: 0, indeterminate: false }),
  isReady: (t: Track) => shell.ready.has(t.key), readyUrl: (t: Track) => shell.ready.has(t.key) ? `/fixture/${t.key}` : null,
  sourceHint: () => null,
} }));
vi.mock('./QueuePreparation', () => ({ QueuePreparation: () => null }));
vi.mock('./ListDownloadBar', () => ({ ListDownloadBar: () => null, ListDownloadButton: () => null, ListFolderButton: () => null, ListLoadedNote: () => null }));
vi.mock('./api', async orig => {
  const real = await orig<typeof import('./api')>();
  return { ...real, api: { ...real.api,
    seeds: vi.fn().mockResolvedValue({ seeds: [] }), settings: vi.fn().mockResolvedValue(null),
    feedbackState: vi.fn().mockResolvedValue({ state: {}, taste: null }), last: vi.fn(),
    playlists: vi.fn(), saved: vi.fn(), impressions: vi.fn().mockResolvedValue({ recorded: 0 }),
    health: vi.fn(() => new Promise(() => {})), status: vi.fn(() => new Promise(() => {})),
  } };
});
// Player is replaced (audio is not under test here); the App's own media wiring is.
vi.mock('./Player', () => ({ Player: (p: { playing: { track: Track } | null; onNext: (manual?: boolean) => void; onPrev: () => void; onShuffle: () => void; canNext: boolean; upNext: { key: string }[] }) => <div>
  <output data-testid="current">{p.playing?.track.key ?? '-'}</output>
  <button onClick={() => p.onNext(true)} disabled={!p.canNext}>Fixture Next</button>
  <button onClick={p.onPrev}>Fixture Previous</button>
  <button onClick={p.onShuffle}>Fixture Shuffle</button>
</div> }));
vi.mock('./SavedView', () => ({ SavedView: (p: { onPreview: (t: Track, id?: string) => void }) => <div>{['p', 'q'].flatMap(id => tracks.map(t => <button key={id + t.key} onClick={() => p.onPreview(t, id)}>Saved {id} {t.key}</button>))}</div> }));
vi.mock('./Results', async orig => ({ ...await orig<typeof import('./Results')>(), Results: (p: { onPlay: (r: RecItem) => void }) => <div>{rows.map(r => <button key={r.track.key} onClick={() => p.onPlay(r)}>Queue {r.track.key}</button>)}</div> }));
vi.mock('./Search', async orig => ({ ...await orig<typeof import('./Search')>(), Search: (p: { onPreview: (t: Track, list: Track[]) => void }) => <div>{tracks.map(t => <button key={t.key} onClick={() => p.onPreview(t, tracks)}>Search {t.key}</button>)}</div> }));

const current = () => screen.getByTestId('current').textContent;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
type FakeSession = { metadata: { init: { title: string } } | null; playbackState: string; handlers: Record<string, (d?: unknown) => void>; setActionHandler: (n: string, f: (d?: unknown) => void) => void; setPositionState: () => void };
let session: FakeSession;
const title = () => session.metadata?.init.title ?? null;

async function savedStart() {
  render(<App />);
  click('My Music');
  await waitFor(() => expect(api.saved).toHaveBeenCalled());
  await waitFor(() => expect(api.playlists).toHaveBeenCalled());
  click('Saved p a');
  await waitFor(() => expect(current()).toBe('a'));
}

beforeEach(() => {
  vi.clearAllMocks(); resetShuffleNextForTests(); localStorage.clear();
  shell.on = false; shell.ready.clear();
  localStorage.setItem('airwave.shuffle', 'on'); localStorage.setItem('airwave.repeat', 'all');
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.mocked(api.last).mockResolvedValue({ items: rows, count: tracks.length, asked: tracks.length, phase: 'final', sources: {}, transfer: {} } as unknown as RecResult);
  vi.mocked(api.playlists).mockResolvedValue({ lists } as never);
  vi.mocked(api.saved).mockResolvedValue({ items: tracks.map(track => ({ track })) } as never);
  session = { metadata: null, playbackState: 'none', handlers: {}, setPositionState: () => {},
    setActionHandler(n, f) { this.handlers[n] = f; } };
  Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
  (globalThis as unknown as { MediaMetadata: unknown }).MediaMetadata = class { constructor(public init: unknown) {} };
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); localStorage.clear();
  delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
});

describe('BROWSER-MEDIA-001: the real App drives the OS media session', () => {
  it('publishes the playing track as the session title', async () => {
    await savedStart();
    await waitFor(() => expect(title()).toBe('A'));
  });

  it('routes the OS next and previous keys to the App queue', async () => {
    await savedStart();
    await waitFor(() => expect(title()).toBe('A'));
    expect(session.handlers.nexttrack, 'nexttrack is registered').toBeTypeOf('function');
    expect(session.handlers.previoustrack, 'previoustrack is registered').toBeTypeOf('function');
    act(() => session.handlers.nexttrack?.());
    await waitFor(() => expect(current()).not.toBe('a'));
    await waitFor(() => expect(title()).toBe(current()?.toUpperCase()));
    act(() => session.handlers.previoustrack?.());
    await waitFor(() => expect(current()).toBe('a'));
    await waitFor(() => expect(title()).toBe('A'));
  });

  it('stays off when the Android bridge is present, so the phone session is not doubled', async () => {
    (window as unknown as { AirwaveNative?: unknown }).AirwaveNative = { media: vi.fn() };
    await savedStart();
    expect(title()).toBeNull();
    expect(session.handlers.nexttrack).toBeUndefined();
  });
});
