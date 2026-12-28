/**
 * BROWSER-MEDIA-001: the OS media controls (the Windows lock screen, media keys and volume overlay) through
 * navigator.mediaSession. The Android shell keeps its own native session (media-native.ts), so this stays inert
 * whenever that bridge is present; otherwise Android would run two sessions and double every command.
 */

import { mediaAction } from './mobile-browser';

type Action = 'play' | 'pause' | 'stop' | 'previoustrack' | 'nexttrack' | 'seekto' | 'seekbackward' | 'seekforward';
const ACTIONS: readonly Action[] = ['play', 'pause', 'stop', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward'];

type SessionLike = {
  metadata: unknown;
  playbackState: 'none' | 'paused' | 'playing';
  setActionHandler(action: Action, handler: ((details?: { seekTime?: number; seekOffset?: number }) => void) | null): void;
  setPositionState?(state?: { duration?: number; position?: number; playbackRate?: number }): void;
};
type MetadataCtor = new (init: { title: string; artist: string; album: string; artwork: { src: string }[] }) => unknown;

export interface BrowserMediaState {
  hasTrack?: boolean;
  /** Local identity only. Multiple items can share a title and artist. */
  trackKey?: string;
  playing?: boolean;
  title?: string;
  artist?: string;
  album?: string | null;
  artwork?: string | null;
  durationMs?: number;
  positionMs?: number;
}

export interface BrowserMediaHandlers {
  /** Adopt any native queue section reached while the page was suspended. */
  beforeAction?: () => void;
  play?: () => void;
  pause?: () => void;
  seek?: (ms: number) => void;
  next?: () => void;
  prev?: () => void;
  /** The live playhead in ms, read when Previous is pressed. The published positionMs can lag by up to a second. */
  getPositionMs?: () => number | undefined;
}

/** The Android engine's Previous threshold (EnginePlayer.RESTART_THRESHOLD_MS), kept equal for parity. */
const RESTART_THRESHOLD_MS = 3000;

let state: BrowserMediaState = {};
let handlers: BrowserMediaHandlers = {};
let installed: SessionLike | undefined;
let metadataKey = '';
let positioned: SessionLike | undefined;

const session = (): SessionLike | undefined =>
  typeof navigator === 'undefined' ? undefined : (navigator as unknown as { mediaSession?: SessionLike }).mediaSession;

const androidBridge = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as unknown as { AirwaveNative?: { media?: unknown } }).AirwaveNative?.media === 'function';

/** True when this page should drive navigator.mediaSession: a browser such as the Windows shell, not the Android app. */
export const browserMediaAvailable = (): boolean => !androidBridge() && Boolean(session());

/** Merge the latest track and playback facts (App and Player each send their own part) and publish them. */
export function applyBrowserMediaState(partial: BrowserMediaState): void {
  // The queue may advance inside one native playlist before the next timeupdate.
  // Keep a clock only when it belongs to the current item.
  if (partial.trackKey !== undefined && partial.trackKey !== state.trackKey) {
    state = { playing: state.playing };
  }
  state = partial.hasTrack === false ? {} : { ...state, ...partial };
  const s = browserMediaAvailable() ? session() : undefined;
  if (!s) return;
  try { s.playbackState = !state.hasTrack ? 'none' : state.playing ? 'playing' : 'paused'; }
  catch { /* Some platforms expose a read-only state. */ }
  const duration = (state.durationMs ?? -1) / 1000;
  const timed = state.hasTrack && Number.isFinite(duration) && duration > 0;
  if (!timed && positioned === s) {
    // Leaving the old position in Media Session lets the OS extrapolate a
    // stale progress bar through a stop or unbounded live media duration.
    try { s.setPositionState?.(); } catch { /* unsupported reset */ }
    positioned = undefined;
  }
  if (!state.hasTrack) {
    metadataKey = '';
    try { s.metadata = null; } catch { /* no metadata support */ }
    return;
  }
  // A new metadata object on each timeupdate can make WebKit keep requesting
  // cover art. Bad artwork must not interfere with the transport or seek bar.
  const Meta = (globalThis as unknown as { MediaMetadata?: MetadataCtor }).MediaMetadata;
  const key = JSON.stringify([state.title,state.artist,state.album,state.artwork]);
  if (Meta && (key !== metadataKey || !s.metadata)) {
    const details = {title:state.title || 'jPlay',artist:state.artist ?? '',album:state.album ?? ''};
    try {
      s.metadata = new Meta({...details,artwork:state.artwork ? [{src:state.artwork}] : []});
      metadataKey = key;
    } catch {
      try { s.metadata = new Meta({...details,artwork:[]}); metadataKey = key; } catch { /* no metadata support */ }
    }
  }
  try {
    if (timed && s.setPositionState) {
      const seconds = (state.positionMs ?? 0) / 1000;
      const position = Number.isFinite(seconds) ? Math.min(Math.max(seconds, 0), duration) : 0;
      s.setPositionState({ duration, position, playbackRate: 1 });
      positioned = s;
    }
  } catch {
    /* a platform that rejects one field keeps the rest */
  }
}

/** Route the lock-screen and media-key actions to the page's own playback callbacks (read at call time). */
export function setBrowserMediaHandlers(partial: BrowserMediaHandlers): void {
  handlers = { ...handlers, ...partial };
  const s = browserMediaAvailable() ? session() : undefined;
  if (!s || s === installed) return;
  installed = s;
  const skip = (direction: number, offset?: number) => {
    const current = handlers.getPositionMs?.() ?? state.positionMs ?? 0;
    const interval = typeof offset === 'number' && offset > 0 && Number.isFinite(offset) ? offset : 15;
    if (!Number.isFinite(current)) return;
    const target = Math.max(0, current + direction * interval * 1000);
    handlers.seek?.(state.durationMs && state.durationMs > 0 ? Math.min(target, state.durationMs) : target);
  };
  const on: Record<Action, (details?: { seekTime?: number; seekOffset?: number }) => void> = {
    play: () => handlers.play?.(),
    pause: () => handlers.pause?.(),
    // A head unit can send Stop on disconnect. Preserve the current playhead.
    stop: () => handlers.pause?.(),
    // BROWSER-MEDIA-PREV-001: as the Android engine does (EnginePlayer RESTART_THRESHOLD_MS), more than 3 s into a
    // song the OS Previous key restarts it; earlier it goes back a song.
    previoustrack: () => {
      const ms = handlers.getPositionMs?.() ?? state.positionMs ?? 0;
      if (ms > RESTART_THRESHOLD_MS && handlers.seek) handlers.seek(0);
      else handlers.prev?.();
    },
    nexttrack: () => handlers.next?.(),
    seekbackward: details => skip(-1, details?.seekOffset),
    seekforward: details => skip(1, details?.seekOffset),
    seekto: (details) => {
      const t = details?.seekTime;
      if (typeof t !== 'number' || !Number.isFinite(t)) return;
      const limit = state.durationMs ?? -1;
      const ms = Math.max(0, t * 1000);
      handlers.seek?.(limit > 0 && Number.isFinite(limit) ? Math.min(ms, limit) : ms);
    },
  };
  for (const action of ACTIONS) {
    try {
      s.setActionHandler(action, details => {
        // Reconcile first, outside the action's flushSync. It may synchronously
        // replace both the displayed song and the callbacks used below.
        handlers.beforeAction?.();
        mediaAction(() => on[action](details), action === 'nexttrack' || action === 'previoustrack');
      });
    } catch {
      /* this platform does not offer that control */
    }
  }
}

/** Test helper: forget the merged state and handlers between cases. */
export function resetBrowserMediaForTests(): void {
  state = {};
  handlers = {};
  installed = undefined;
  metadataKey = '';
  positioned = undefined;
}
