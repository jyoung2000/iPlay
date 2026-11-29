/**
 * BROWSER-MEDIA-001: the OS media controls (the Windows lock screen, media keys and volume overlay) through
 * navigator.mediaSession. The Android shell keeps its own native session (media-native.ts), so this stays inert
 * whenever that bridge is present; otherwise Android would run two sessions and double every command.
 */

type Action = 'play' | 'pause' | 'previoustrack' | 'nexttrack' | 'seekto';
const ACTIONS: readonly Action[] = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'];

type SessionLike = {
  metadata: unknown;
  playbackState: 'none' | 'paused' | 'playing';
  setActionHandler(action: Action, handler: ((details?: { seekTime?: number }) => void) | null): void;
  setPositionState?(state?: { duration?: number; position?: number; playbackRate?: number }): void;
};
type MetadataCtor = new (init: { title: string; artist: string; album: string; artwork: { src: string }[] }) => unknown;

export interface BrowserMediaState {
  hasTrack?: boolean;
  playing?: boolean;
  title?: string;
  artist?: string;
  album?: string | null;
  artwork?: string | null;
  durationMs?: number;
  positionMs?: number;
}

export interface BrowserMediaHandlers {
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

const session = (): SessionLike | undefined =>
  typeof navigator === 'undefined' ? undefined : (navigator as unknown as { mediaSession?: SessionLike }).mediaSession;

const androidBridge = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as unknown as { AirwaveNative?: { media?: unknown } }).AirwaveNative?.media === 'function';

/** True when this page should drive navigator.mediaSession: a browser such as the Windows shell, not the Android app. */
export const browserMediaAvailable = (): boolean => !androidBridge() && Boolean(session());

/** Merge the latest track and playback facts (App and Player each send their own part) and publish them. */
export function applyBrowserMediaState(partial: BrowserMediaState): void {
  state = { ...state, ...partial };
  const s = browserMediaAvailable() ? session() : undefined;
  if (!s) return;
  try {
    if (!state.hasTrack) {
      s.metadata = null;
      s.playbackState = 'none';
      return;
    }
    const Meta = (globalThis as unknown as { MediaMetadata?: MetadataCtor }).MediaMetadata;
    if (Meta) {
      s.metadata = new Meta({
        title: state.title || 'jPlay',
        artist: state.artist ?? '',
        album: state.album ?? '',
        artwork: state.artwork ? [{ src: state.artwork }] : [],
      });
    }
    s.playbackState = state.playing ? 'playing' : 'paused';
    const duration = (state.durationMs ?? -1) / 1000;
    if (duration > 0 && s.setPositionState) {
      const position = Math.min(Math.max((state.positionMs ?? 0) / 1000, 0), duration);
      s.setPositionState({ duration, position, playbackRate: 1 });
    }
  } catch {
    /* a platform that rejects one field keeps the rest */
  }
}

/** Route the lock-screen and media-key actions to the page's own playback callbacks (read at call time). */
export function setBrowserMediaHandlers(partial: BrowserMediaHandlers): void {
  handlers = { ...handlers, ...partial };
  const s = browserMediaAvailable() ? session() : undefined;
  if (!s) return;
  const on: Record<Action, (details?: { seekTime?: number }) => void> = {
    play: () => handlers.play?.(),
    pause: () => handlers.pause?.(),
    // BROWSER-MEDIA-PREV-001: as the Android engine does (EnginePlayer RESTART_THRESHOLD_MS), more than 3 s into a
    // song the OS Previous key restarts it; earlier it goes back a song.
    previoustrack: () => {
      const ms = handlers.getPositionMs?.() ?? state.positionMs ?? 0;
      if (ms > RESTART_THRESHOLD_MS && handlers.seek) handlers.seek(0);
      else handlers.prev?.();
    },
    nexttrack: () => handlers.next?.(),
    seekto: (details) => {
      const t = details?.seekTime;
      if (typeof t === 'number' && Number.isFinite(t)) handlers.seek?.(Math.max(0, t) * 1000);
    },
  };
  for (const action of ACTIONS) {
    try {
      s.setActionHandler(action, on[action]);
    } catch {
      /* this platform does not offer that control */
    }
  }
}

/** Test helper: forget the merged state and handlers between cases. */
export function resetBrowserMediaForTests(): void {
  state = {};
  handlers = {};
}
