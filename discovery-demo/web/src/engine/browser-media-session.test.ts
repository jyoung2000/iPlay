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

  it('goes back a song when no seek handler is wired', () => {
    const prev = vi.fn();
    setBrowserMediaHandlers({ prev });
    applyBrowserMediaState({ hasTrack: true, playing: true, title: 'A', positionMs: 66_000, durationMs: 240_000 });
    session.handlers.previoustrack?.();
    expect(prev).toHaveBeenCalledTimes(1);
  });
});
