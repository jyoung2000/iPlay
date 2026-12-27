// @vitest-environment happy-dom
// BROWSER-MEDIA-PREV-001: the OS Previous key on Windows behaves as the Android engine's does
// (EnginePlayer RESTART_THRESHOLD_MS): more than 3 s into a song it restarts the song; earlier it goes back a song.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyBrowserMediaState, resetBrowserMediaForTests, setBrowserMediaHandlers } from './browser-media-session';

type FakeSession = { metadata: unknown; playbackState: string; handlers: Record<string, (d?: unknown) => void>; setActionHandler: (n: string, f: (d?: unknown) => void) => void; setPositionState: () => void };
let session: FakeSession;

beforeEach(() => {
  resetBrowserMediaForTests();
  session = { metadata: null, playbackState: 'none', handlers: {}, setPositionState: () => {},
    setActionHandler(n, f) { this.handlers[n] = f; } };
  Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
  (globalThis as unknown as { MediaMetadata: unknown }).MediaMetadata = class { constructor(public init: unknown) {} };
  delete (window as unknown as { AirwaveNative?: unknown }).AirwaveNative;
});
afterEach(() => { resetBrowserMediaForTests(); });

it('routes a head unit stop to the current pause callback without changing tracks', () => {
  const old = vi.fn(), pause = vi.fn(), next = vi.fn();
  setBrowserMediaHandlers({pause:old, next});
  setBrowserMediaHandlers({pause});
  session.handlers.stop?.();
  expect(pause).toHaveBeenCalledOnce();
  expect(old).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
});

describe('OS Previous key (BROWSER-MEDIA-PREV-001)', () => {
  const wire = () => {
    const prev = vi.fn(); const seek = vi.fn();
    setBrowserMediaHandlers({ prev, seek });
    return { prev, seek };
  };

  it('restarts the song when more than 3 s in, as the Android engine does', () => {
    const { prev, seek } = wire();
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 66_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(seek).toHaveBeenCalledWith(0);
    expect(prev).not.toHaveBeenCalled();
  });

  it('goes back a song in the first 3 s', () => {
    const { prev, seek } = wire();
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 2_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(prev).toHaveBeenCalledTimes(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it('goes back a song at exactly 3 s (the threshold is strictly greater, as on Android)', () => {
    const { prev, seek } = wire();
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 3_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(prev).toHaveBeenCalledTimes(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it('goes back a song when no position is known yet', () => {
    const { prev, seek } = wire();
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A' });
    session.handlers.previoustrack?.();
    expect(prev).toHaveBeenCalledTimes(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it('reads the live playhead from the getter, not the throttled published position', () => {
    const { prev, seek } = wire();
    setBrowserMediaHandlers({ getPositionMs: () => 3_400 });
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 2_900, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(seek).toHaveBeenCalledWith(0);
    expect(prev).not.toHaveBeenCalled();
  });

  it('goes back a song when the live playhead is under 3 s, even if the published one is over', () => {
    const { prev, seek } = wire();
    setBrowserMediaHandlers({ getPositionMs: () => 1_000 });
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 66_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(prev).toHaveBeenCalledTimes(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it('goes back a song at exactly 3000 ms live (strict threshold)', () => {
    const { prev, seek } = wire();
    setBrowserMediaHandlers({ getPositionMs: () => 3_000 });
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 66_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(prev).toHaveBeenCalledTimes(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it('a getter that reports nothing falls back to the published position', () => {
    const { prev, seek } = wire();
    setBrowserMediaHandlers({ getPositionMs: () => undefined });
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 66_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(seek).toHaveBeenCalledWith(0);
    expect(prev).not.toHaveBeenCalled();
  });

  it('a later merge (next/prev) keeps the registered getter', () => {
    const { seek } = wire();
    setBrowserMediaHandlers({ getPositionMs: () => 5_000 });
    const next = vi.fn();
    const prevLater = vi.fn();
    setBrowserMediaHandlers({ next, prev: prevLater });
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 0, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(seek).toHaveBeenCalledWith(0);
    expect(prevLater).not.toHaveBeenCalled();
  });

  it('goes back a song when no seek handler is wired', () => {
    const prev = vi.fn();
    setBrowserMediaHandlers({ prev });
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 66_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(prev).toHaveBeenCalledTimes(1);
  });
});

it('lock screen skips use the live position, requested seconds and track bounds', () => {
  const seek=vi.fn();
  setBrowserMediaHandlers({seek,getPositionMs:()=>11000});
  applyBrowserMediaState({durationMs:23000});
  session.handlers.seekbackward?.();
  session.handlers.seekforward?.({seekOffset:5});
  session.handlers.seekforward?.();
  expect(seek.mock.calls).toEqual([[0],[16000],[23000]]);
});
