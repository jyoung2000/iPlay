// @vitest-environment happy-dom
// BROWSER-MEDIA-001: Windows (and any browser without the Android bridge) gets the OS media controls through
// navigator.mediaSession. The Android shell keeps its own native session, so this must stay inert there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyBrowserMediaState,
  browserMediaAvailable,
  resetBrowserMediaForTests,
  setBrowserMediaHandlers,
} from './engine/browser-media-session';

type Details = { seekTime?: number };
type Session = {
  metadata: { init: { title: string; artist: string; album: string; artwork: { src: string }[] } } | null;
  playbackState: string;
  setActionHandler: ReturnType<typeof vi.fn>;
  setPositionState: ReturnType<typeof vi.fn>;
};

const WHITELIST = ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward'];
let session: Session;
let actions: Record<string, (d?: Details) => void>;

const win = window as unknown as Record<string, unknown>;

beforeEach(() => {
  actions = {};
  session = {
    metadata: null,
    playbackState: 'none',
    setActionHandler: vi.fn((name: string, fn: (d?: Details) => void) => {
      if (!WHITELIST.includes(name)) throw new TypeError(`Unsupported action ${name}`);
      actions[name] = fn;
    }),
    setPositionState: vi.fn(),
  };
  Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
  (globalThis as unknown as Record<string, unknown>).MediaMetadata = class {
    constructor(public init: unknown) {}
  };
  delete win.AirwaveNative;
  resetBrowserMediaForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete win.AirwaveNative;
  delete (navigator as unknown as Record<string, unknown>).mediaSession;
  resetBrowserMediaForTests();
});

const song = {
  hasTrack: true,
  title: 'Song',
  artist: 'Artist',
  album: 'Album',
  artwork: 'https://example.test/a.jpg',
  durationMs: 200_000,
  positionMs: 5_000,
  playing: true,
};

describe('browser media session (Windows and other browsers)', () => {
  it('is available only when navigator.mediaSession exists and no Android bridge is present', () => {
    expect(browserMediaAvailable()).toBe(true);
    delete (navigator as unknown as Record<string, unknown>).mediaSession;
    expect(browserMediaAvailable()).toBe(false);
  });

  it('sets the track metadata, playing state and position', () => {
    applyBrowserMediaState(song);
    expect(session.metadata?.init.title).toBe('Song');
    expect(session.metadata?.init.artist).toBe('Artist');
    expect(session.metadata?.init.album).toBe('Album');
    expect(session.metadata?.init.artwork).toEqual([{ src: 'https://example.test/a.jpg' }]);
    expect(session.playbackState).toBe('playing');
    expect(session.setPositionState).toHaveBeenLastCalledWith({ duration: 200, position: 5, playbackRate: 1 });
  });

  it('reports paused when the track is not playing', () => {
    applyBrowserMediaState({ ...song, playing: false });
    expect(session.playbackState).toBe('paused');
  });

  it('merges partial updates so playback position and track metadata come from different pages', () => {
    applyBrowserMediaState(song);
    applyBrowserMediaState({ positionMs: 9_000, playing: false });
    expect(session.metadata?.init.title).toBe('Song');
    expect(session.playbackState).toBe('paused');
    expect(session.setPositionState).toHaveBeenLastCalledWith({ duration: 200, position: 9, playbackRate: 1 });
  });

  it('clears metadata and hides the controls when playback ends', () => {
    applyBrowserMediaState(song);
    applyBrowserMediaState({ hasTrack: false, playing: false });
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe('none');
  });

  it('discards the previous song clock even when both Safari playlist rows have identical labels', () => {
    const seek = vi.fn(), prev = vi.fn();
    setBrowserMediaHandlers({ seek, prev });
    applyBrowserMediaState({ ...song, trackKey: 'one', positionMs: 170_000 });
    applyBrowserMediaState({ hasTrack: true, trackKey: 'two', title: song.title, durationMs: 120_000 });
    expect(session.setPositionState).toHaveBeenLastCalledWith({ duration: 120, position: 0, playbackRate: 1 });
    actions.previoustrack?.();
    expect(prev).toHaveBeenCalledOnce();
    expect(seek).not.toHaveBeenCalled();
    applyBrowserMediaState({ trackKey: 'two', positionMs: 24_000 });
    applyBrowserMediaState({ trackKey: 'two', artist: 'New credit' });
    expect(session.setPositionState).toHaveBeenLastCalledWith({ duration: 120, position: 24, playbackRate: 1 });
  });

  it('clears a published lock-screen clock on stop or an unknown duration without publishing Infinity', () => {
    applyBrowserMediaState(song);
    applyBrowserMediaState({ durationMs: Infinity });
    expect(session.setPositionState).toHaveBeenLastCalledWith();
    applyBrowserMediaState(song);
    applyBrowserMediaState({ hasTrack: false });
    expect(session.setPositionState).toHaveBeenLastCalledWith();
    applyBrowserMediaState({ hasTrack: true, title: 'Paused on restore', durationMs: 90_000 });
    expect(session.playbackState).toBe('paused');
    expect(session.setPositionState).toHaveBeenLastCalledWith({ duration: 90, position: 0, playbackRate: 1 });
  });

  it.each(['iPhone', 'Macintosh'])('refreshes the suspended Safari section before each OS action on %s', userAgent => {
    const audioSession = { type: 'auto' };
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 5, audioSession, mediaSession: session });
    win.AirwaveNative = { docker: true, hubMode: 'guest' };
    const play = vi.fn(), pause = vi.fn(), next = vi.fn(), prev = vi.fn(), seek = vi.fn();
    const old = vi.fn();
    const beforeAction = vi.fn(() => {
      applyBrowserMediaState({ hasTrack: true, trackKey: 'current', durationMs: 12_000, positionMs: 500 });
      setBrowserMediaHandlers({ play, pause, seek, next, prev, getPositionMs: () => 500 });
    });
    applyBrowserMediaState({ ...song, trackKey: 'stale' });
    setBrowserMediaHandlers({ play: old, pause: old, seek: old, next: old, prev: old, beforeAction });
    actions.play?.();
    actions.pause?.();
    actions.nexttrack?.();
    actions.previoustrack?.();
    actions.seekto?.({ seekTime: 180 });
    expect(old).not.toHaveBeenCalled();
    expect(beforeAction).toHaveBeenCalledTimes(5);
    for (const callback of [play, pause, next, prev]) expect(callback).toHaveBeenCalledOnce();
    expect(seek).toHaveBeenCalledWith(12_000);
    expect(audioSession.type).toBe('playback');
  });

  it('routes play, pause, seek, next and previous to the playback callbacks', () => {
    const play = vi.fn();
    const pause = vi.fn();
    const seek = vi.fn();
    const next = vi.fn();
    const prev = vi.fn();
    setBrowserMediaHandlers({ play, pause, seek, next, prev });
    actions.play?.();
    actions.pause?.();
    actions.seekto?.({ seekTime: 42 });
    actions.nexttrack?.();
    actions.previoustrack?.();
    expect(play).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(seek).toHaveBeenCalledWith(42_000);
    expect(next).toHaveBeenCalledTimes(1);
    expect(prev).toHaveBeenCalledTimes(1);
  });

  it('registers only the whitelisted actions, never the car-only ones', () => {
    setBrowserMediaHandlers({ play: vi.fn(), next: vi.fn() });
    const names = session.setActionHandler.mock.calls.map((c) => c[0]);
    expect(names.slice().sort()).toEqual(WHITELIST.slice().sort());
    expect(names).not.toContain('catalogSearch');
  });

  it('does not throw when the platform rejects an action or position state', () => {
    session.setActionHandler.mockImplementation(() => { throw new TypeError('unsupported'); });
    session.setPositionState.mockImplementation(() => { throw new TypeError('bad state'); });
    expect(() => setBrowserMediaHandlers({ play: vi.fn() })).not.toThrow();
    expect(() => applyBrowserMediaState(song)).not.toThrow();
  });

  it('skips the position state when the duration is unknown', () => {
    applyBrowserMediaState({ ...song, durationMs: -1 });
    expect(session.setPositionState).not.toHaveBeenCalled();
  });

  it('stays inert when the Android native bridge is present, so the phone session is not doubled', () => {
    win.AirwaveNative = { media: vi.fn() };
    expect(browserMediaAvailable()).toBe(false);
    applyBrowserMediaState(song);
    setBrowserMediaHandlers({ play: vi.fn(), next: vi.fn() });
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe('none');
    expect(session.setPositionState).not.toHaveBeenCalled();
    expect(session.setActionHandler).not.toHaveBeenCalled();
  });
});
