/**
 * The Android app's native audio engine, seen from the page (plan ruling 2026-11-08, Task 2).
 *
 * Inside the Android app the service plays every song, through ports of this app's own EQ,
 * crossfade and mixer, so music carries on with the screen off and after the app is closed, and
 * the lock screen, Bluetooth and Android Auto control the same playback. The page stays in charge of
 * WHAT plays while it is open — it chooses (`load`) and says what comes next (`cue`) — and mirrors
 * WHERE playback is from the state the engine reports. Nothing here plays sound itself.
 *
 * Elsewhere (the Windows app, a browser) `engineAvailable()` is false and none of this runs.
 */
import { COMPLETE_S, classifyNext, qualifiesCompletion } from '../util';
import { ownVideoId } from './explicit-pref';
import { songFromTrack, type NativeSong } from './media-native';
import { sourceUrlFor } from './local-audio';
import { streamableSource } from './stream-pick';
import { isPublicPreviewAudio } from './public-preview';
import { shareable } from './hub-sources';
import { answeringEnginePress, takeEnginePress } from './engine-press';
import type { Track } from '../api';

/** A song as the engine needs it (`songFromTrack`). `source` is the download link of the complete local file. */
export type EngineSong = NativeSong;

/**
 * The song as the engine is told about it. Unlike the car's library entry it carries its download
 * link even before the file is here: the engine waits on that link and starts the song the moment
 * the file lands, with no help from this page. The link only ever names a file the app downloaded.
 */
export function engineSong(track: Track, ready: boolean, link: string | null): EngineSong {
  return { ...songFromTrack(track, ready, link), source: engineSource(track, link) };
}

/** Keep the car's local-file flag independent of public preload hints. Only the
 * paired service can confirm whether a hint is actually held on Docker. */
export function queueEngineSong(track: Track, local: string | null, hint?: string | null): EngineSong {
  if (local || String(track.provider) === 'imported') return songFromTrack(track, !!local, local);
  const page = track.provider === 'ytmusic' ? sourceUrlFor(ownVideoId(track)) : track.url;
  return { ...songFromTrack(track, false), source: [hint, page].find(shareable) ?? null };
}

/**
 * The normal source remains the download's exact key. After all full recordings fail, the page may
 * explicitly select a verified public preview. Preserve that direct-audio URL: replacing it with the
 * track's refused YouTube id silently defeats recovery. Android opens trusted clips without yt-dlp.
 * Browser-only proxy routes and untrusted URLs still cannot become native sources.
 */
function engineSource(track: Track, link: string | null): string | null {
  // Imported songs already carry their exact document. The shell still checks
  // the folder grant and opens the file itself. Never send this to a provider.
  if (String(track.provider) === 'imported' && link && track.url === link && link.length <= 2000 &&
      /^imported:content:\/\/[^\s\x00-\x1f]+$/.test(link)) return link;
  if (link && (streamableSource(link) || isPublicPreviewAudio(link))) return link;
  return (ownVideoId(track) ? sourceUrlFor(ownVideoId(track)) : null);
}

/** Something the engine did by itself, with how much of the song it left was heard. */
export interface EngineEvent {
  seq: number;
  /** 'end' (played out), 'blend' (the mixer blended into the next), 'repeat' (repeat-one looped),
   *  'next' / 'prev' (a control pressed while the page was not open). */
  cause: 'end' | 'blend' | 'repeat' | 'next' | 'prev';
  /** False when the song ended and nothing followed (the end of the list, or waiting for the page). */
  advanced: boolean;
  from: { id: string; heardMs: number; durationMs: number };
  /** QUEUE-HEARD-001: when it happened (ms since 1970); newer engines only. Makes the listen id the same on every page. */
  at?: number;
}

export interface EngineState {
  queueResetRev?:number;
  queueRev?:number;
  queueOrderVersion?:number;
  syncRefresh?:boolean;
  handoff?: import('./handoff').PlayOrder & {updatedAt:number};
  /** Bumped by every change of song the engine made itself; sent back with `load`. */
  rev: number;
  id: string | null;
  mediaId: string | null;
  playing: boolean;
  playWhenReady: boolean;
  buffering: boolean;
  /** Keys with a primed decoder or retained startup ranges on this phone. */
  preparedKeys?: string[];
  /** The chosen song's file is not on the phone yet; it starts when it is. */
  waiting: boolean;
  /** STREAM-DL-001: the engine plays this song from its source while the file downloads. */
  streaming?: boolean;
  openingStream?: boolean;
  fromHub?: boolean;
  /** Native session totals for Docker stream starts, failures, file copies and avoided local jobs. */
  hubStats?: [number,number,number,number];
  /** Failure of the active explicit source; sequence deduplicates repeated state snapshots. */
  sourceFailure?: { id: string; url: string; reason: 'age_verification' | 'other'; sequence: number };
  ended: boolean;
  error: string | null;
  positionMs: number;
  durationMs: number;
  blending: string | null;
  /** PLAYER-TRUTH-001: the song the engine's deck is sounding (the one before, while a chosen song opens). */
  sounding?: string | null;
  soundingPlaying?: boolean;
  soundingMs?: number;
  soundingDurMs?: number;
  event?: EngineEvent;
  /** After `hello`: what the engine did while the page was away, oldest first. */
  pending?: EngineEvent[];
  /** AA-TOPUP-60-002 / AA-SHUFFLE-NO-REPEAT-001: every song the engine has had this session, however briefly. */
  played?: string[];
}

type Bridge = { engine?: (json: string) => void };
const bridge = (): Bridge | undefined =>
  typeof window === 'undefined' ? undefined : (window as unknown as { AirwaveNative?: Bridge }).AirwaveNative;

/** True only inside the Android app, whose service owns playback. */
export const engineAvailable = (): boolean => typeof bridge()?.engine === 'function';

type Command =
  | { op: 'warmHead'; source: string }
  | { op: 'clear-playback' }
  | { op: 'reshuffle' }
  | { op: 'load'; song: EngineSong; mediaId?: string | null; positionMs: number; play: boolean; rev: number; press?: number }
  | { op: 'cue'; song: EngineSong | null }
  | { op: 'play' }
  | { op: 'pause' }
  | { op: 'seek'; positionMs: number }
  | { op: 'settings'; eq?: unknown; mix?: number; playThrough?: number; volume?: number; adventurous?: number; mood_queue?: boolean; speakerQuiet?: boolean; speakerSilent?: boolean }
  | { op: 'ack'; seq: number }
  | { op: 'hello' };

export function engineSend(cmd: Command): boolean {
  const b = bridge();
  if (typeof b?.engine !== 'function') return false;
  // AA-SHUFFLE-NO-REPEAT-001: the page adopting a song the engine chose loads it with the rev of the report that named
  // it, not the newest one: a page that woke late (a car's Next it did not answer) must not pull the engine back.
  if (cmd.op === 'load' && adopted) {
    if (adopted.id === cmd.song.id) cmd = { ...cmd, rev: Math.min(cmd.rev, adopted.rev) };
    adopted = null;
  }
  // AA-SHUFFLE-NO-REPEAT-001: the first load after the engine asked this page to answer a car's Next/Previous is that
  // answer, and says so; the engine drops it if it already moved on itself while this page was slow.
  if (cmd.op === 'load') {
    const press = takeEnginePress();
    if (press !== undefined) cmd = { ...cmd, press };
  }
  try {
    b.engine(JSON.stringify(cmd));
    return true;
  } catch {
    return false;
  }
}

let latest: EngineState | null = null;
let adopted: { id: string; rev: number } | null = null;


/**
 * AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): the page is about to load [id] only because the engine's report at
 * [rev] said the engine plays it. The load that follows carries that rev, so the engine drops it as stale once it has
 * moved on; with the newest rev it took a song from seconds ago back.
 */
export function adoptEngineSong(id: string, rev: number): void { adopted = { id, rev }; }
const listeners = new Set<(s: EngineState) => void>();

/** The engine's last reported state (null until it has reported). */
export const engineState = (): EngineState | null => latest;

/** The newest `rev` the page has seen; a `load` carries it so the engine can drop a stale one. */
export const engineRev = (): number => latest?.rev ?? 0;

export function subscribeEngineState(fn: (s: EngineState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The native side calls `window.__awEngine(json)`. Installed on import. */
export function installEngineHook(): void {
  if (typeof window === 'undefined') return;
  (window as unknown as { __awEngine?: (json: string) => void }).__awEngine = (json: string) => {
    let s: EngineState;
    try {
      s = JSON.parse(json) as EngineState;
    } catch {
      return;
    }
    if (!s || typeof s !== 'object' || typeof s.rev !== 'number') return;
    latest = s;
    for (const l of [...listeners]) l(s);
  };
}
installEngineHook();

/** For tests: forget the last state and every listener. */
export function resetEngineForTests(): void {
  latest = null;
  adopted = null;
  answeringEnginePress(null);
  listeners.clear();
  handled.clear();
}

/**
 * Claim an engine event for handling and acknowledge it, so the engine forgets it. Returns false
 * when it was already handled: a live event and the same one listed again in `pending` after the
 * app returns must be counted once.
 */
const handled = new Set<number>();
export function markEngineEvent(seq: number): boolean {
  if (handled.has(seq)) return false;
  handled.add(seq);
  if (handled.size > 512) handled.delete(handled.values().next().value as number);
  engineSend({ op: 'ack', seq });
  return true;
}

/**
 * What a song the engine played while the page was away teaches, by the same rules the player
 * applies to a song it watched: a completion needs COMPLETE_S of listening and enough of the song
 * (qualifiesCompletion); a Next press after SKIP_MIN_S..SKIP_MAX_S is a skip. The engine counts
 * every frame it rendered, so `heardMs` is time listened (a rewind is counted again); coverage is
 * capped at the song's length.
 */
export function listenFromEvent(ev: EngineEvent): { kind: 'complete' | 'skip' | 'partial'; listened: number; coverage: number; duration: number | null } | null {
  const listened = Math.max(0, ev.from.heardMs) / 1000;
  const duration = ev.from.durationMs > 0 ? Math.round(ev.from.durationMs / 1000) : null;
  const coverage = duration !== null ? Math.min(listened, ev.from.durationMs / 1000) : listened;
  if (ev.cause === 'end' || ev.cause === 'blend' || ev.cause === 'repeat') {
    return listened >= COMPLETE_S && qualifiesCompletion('full', coverage, duration) ? { kind: 'complete', listened, coverage, duration } : null;
  }
  // WP3 (A3): same classification as the page's Next button.
  if (ev.cause === 'next') {
    const kind = classifyNext(listened, coverage, duration, 'full');
    return kind ? { kind, listened, coverage, duration } : null;
  }
  return null;
}
