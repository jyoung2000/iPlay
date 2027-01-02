import { historyChanged, recordPlayback } from './engine/listening-history';
import { makePlayhead, Playhead } from './Playhead';
import { markPlay, markSound } from './engine/perf-marks';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { providerPlayer } from './engine/provider-player';
import { OpenLinkCycle } from './OpenLinkCycle';
import { usePlayerSwipe } from './usePlayerSwipe';
import { heldOverKey } from './engine/player-truth';
import { RepeatGlyph, ShuffleGlyph } from './icons';
import { api, type ArtistTarget, type Playback, type Track } from './api';
import { ArtistNames } from './ArtistLinks';
import { warmer } from './engine/warm-shell';
import { warmUpcoming } from './engine/warm-play';
import { PREVIEW_ROUTE } from './engine/shape';
import { Art } from './Art';
import './player-upcoming.css';
import './player-inline.css';
import './player-big.css';
import './dock-centre.css';
import './player-search.css';
import { PlayingArtistHeart } from './FavArtists';
import { volumeStore } from './volume-store';
import { speakerQuietStore } from './speaker-quiet-store';
import { speakerSilentStore } from './speaker-silent-store';
import { VOLUME_MAX, elementVolume } from './engine/volume-boost';
import { PlayerActions, type TrackActionProps } from './PlayerActions';
import { Wheel } from './Wheel';
import { loadYouTube, youtubeEmbedUrl, type YTPlayer } from './youtube';
import { directAudio, mediaAction, playbackSession, prepareAppleNext } from './engine/mobile-browser';
import { rangePlayback } from './engine/range-playback';
import { attachElement, bus as audioBus, eqConfig, savedSettingsApplied, mixSlider, playThrough, resumeEngine, setUnprocessable, setVolumeBoost, subscribeEngine } from './audio-engine';
import { browserAudio, localLibrary, sourceUrlFor } from './engine/local-audio';
import { rescueSource } from './engine/rescue';
import { pickStream, hlsFirst, hlsInfoUrl, streamAudioUrl, streamableSource } from './engine/stream-pick';
import { startHls } from './engine/hls';
import * as downloadsModule from './engine/downloads';
import { downloadsAvailable, playbackActive } from './engine/downloads';
import { setYtSignedIn } from './engine/yt-signed-in';
import { artistNamesOf, mediaNativeAvailable, pushMediaState, setMediaHandlers } from './engine/media-native';
import { applyBrowserMediaState, browserMediaAvailable, setBrowserMediaHandlers } from './engine/browser-media-session';
import { engineAvailable, engineRev, engineSend, engineSong, engineState, markEngineEvent, subscribeEngineState, type EngineState } from './engine/native-engine';
import { heardForNext } from './engine/play-state';
import { cachedRecordingUrl, probeCachedRecording, queueAudio, resolveQueueSourceDetailed, youtubeAgeRefusal, type QueueSource } from './engine/queue-audio';
import { recordingUrls } from '../../../docker-container/recording-id.js';
import { ownVideoId } from './engine/explicit-pref';
import { rejectedLink, SWAP_SOURCE_AFTER } from './engine/queue-preload';
import { songSources } from './engine/song-sources';
import { recordingLinks } from './engine/recording-links';
import { contiguous, nativePlaylist, openQueue, queueTicket, section, seekBufferedSection } from './engine/apple-queue';
import { appleTouch } from './engine/apple-touch';
import { lookupRecording } from './engine/recording-lookup';
import { logEvent } from './engine/diagnostics';
import { hubStream } from './engine/hub-sources';
import { clearResume, writeResume } from './engine/resume';
import { type DeckId } from './engine/audio-bus';
import { PreviewMixer } from './engine/preview-mixer';
import { onYtSignInChanged } from './engine/yt-sign-in';
import { COMPLETE_S, ListenMeter, PROVIDER_LABEL, trackSource, trackSourceLabel, artistOf, classifyNext, classNames, fmtDuration, isSilent, qualifiesCompletion, consumeRepeat, type RepeatMode } from './util';

/** Leave playback to the service if no playable local copy is available. */
function RecordingSearch({ track }: { track: Track }) {
  const artist = track.artist?.trim() || (track.artists ?? []).join(', ');
  const query = [artist, track.title].filter(Boolean).join(' ').trim();
  const [answer, setAnswer] = useState<({key:string} & Awaited<ReturnType<typeof lookupRecording>>)|null>(null);
  useEffect(() => {
    if (!window.AirwaveNative?.docker) return;
    let current = true;
    void lookupRecording(track).then(result => {
      if (current && (result.matched || result.preferYouTube)) setAnswer({key:track.key,...result});
    }).catch(() => undefined);
    return () => { current = false; };
  }, [track]);
  const known = recordingLinks(track);
  const links = answer?.key === track.key ? {...answer,direct:answer.matched || known.direct} : known;
  const youtubeFirst = answer?.key === track.key && answer.preferYouTube;
  const label = (service: string) => links.direct ? `Open ${query} on ${service}` : `Search ${service} for ${query}`;
  return <div className="np__search" role="group" aria-label={links.direct ? 'Open this recording' : 'Search for this song'}>
    {(youtubeFirst ? ['YouTube','YouTube Music'] : ['YouTube Music','YouTube']).map(service =>
      <a key={service} href={service==='YouTube'?links.youtube:links.music} target="_blank" rel="noopener noreferrer" aria-label={label(service)}>
        {service} <span aria-hidden="true">↗</span>
      </a>)}

  </div>;
}

export interface Playing {
  /** Ordinary queue advance only. A tap, Back, restore or pinned request keeps its recording. */
  advance?: boolean;
  /** A pressed, verified local song was sent before the queue render. */
  nativeStarted?: boolean;
  track: Track;
  playback: Playback;
  /**
   * Seconds to start this song at, set only when the app reopens on a song the listener was
   * part-way through (RESUME-001). Consumed once: the deck seeks here on its first load and
   * ordinary plays of the same song start from zero.
   */
  resumeAt?: number;
  handoffAt?: number;
  /**
   * SESSION-RESET-001 / RESUME-PAUSED-001: the app put this song back when it opened (it was not chosen now). It
   * opens PAUSED — at 0:00 in a new session, at `resumeAt` in the same one — and starts only on the listener's Play.
   */
  restored?: boolean;
}

export interface UpNext {
  key: string;
  title: string;
  artist: string;
  artwork?: string | null;
  /**
   * The next song's preview route, when it has one. The mixer needs it before the current song
   * ends: a crossfade means both are audible at once, so the incoming one has to be cued early.
   */
  preview?: string | null;
  /** The song itself, so the lookahead can ask about a full version before cueing a blend. */
  track?: Track;
}

interface Props {
  /** Start an already held browser file in the actual tap handler. */
  transport?: import('./queue-transport').QueueTransport;
  transportList?: string|null;
  readyTap?: {current: ((track: Track) => void) | null};
  playing: Playing | null;
  upNext: UpNext[];
  continuousNext?: UpNext[];
  allowPreload?: boolean;
  idleHead?: Track | undefined;
  onResumeRestored?: () => void;
  docked: boolean;
  canPrev: boolean;
  canNext: boolean;
  /** Automatic advance at a song's end (and the wait for a new song) may only cross into the next song when true. */
  canAdvance?: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Maximum private queue cache, in GB; downloads explicitly kept by the listener are separate. */
  cacheGb?: number;
  /** Like, dislike and download for the song now playing. */
  actions: TrackActionProps;
  onShuffle: () => void;
  onRepeat: () => void;
  /** Called only when a requested extra play actually starts. Native sends its own updated mode. */
  onRepeatConsumed?: (remaining: RepeatMode) => void;
  onPrev: () => void;
  /** `true` for an explicit Next (button, swipe, car); called with no argument for automatic advance. */
  onNext: (manual?: boolean) => void;
  /** Only real, observed listening: a preview played to its end, or skipped by the user after a short listen.
   *  `meta.instance` is one nonce per loaded playback, so a duplicated end-callback cannot double-record;
   *  a second end of the same instance (loop) arrives as 'replay', later loops are not events at all. */
  onListen: (kind: 'complete' | 'skip' | 'partial' | 'replay', track: Track, listened: number, meta: ListenTelemetry) => void;
  onWheel: (dir: 1 | -1) => void;
  onSelect: () => void;
  onMenu: () => void;
  onPickUpNext: (key: string, advance?: boolean) => void;
  /** ARTIST-PAGE-001: the full-size player's artist line opens the artist's page. */
  onOpenArtist?: ((t: ArtistTarget) => void) | undefined;
  /** TASTE-SPIN-001: play/pause for the taste line's spinner. */
  onPausedChange?: (paused: boolean) => void;
  onUnavailableChange?: (selection: Playing | null) => void;
  onPlayReady?: () => void;
  /** Present only when the next queue step has a held recording. */
  keepOrder?: boolean;
  onReadyAdvance?: () => void;
  onMoodListen?: (key: string, seconds: number) => void;
}


/** What the player observed about the playback a listen event came from. */
export interface ListenTelemetry {
  /** One nonce per loaded playback; the same instance never records the same kind twice. */
  instance: string;
  medium: 'full' | 'preview';
  /** Length of what actually played (player-reported, else catalogue), seconds; null = unknown. */
  duration: number | null;
  /** Unique content heard (rewinds do not inflate it), seconds. */
  coverage: number;
}

/** The YouTube video id a song plays from, when it already has one. */
function knownVideoId(p: Playing | null): string | null {
  if (!p) return null;
  // EXPLICIT-PREFER-001: a song known to be clean asks the source chain for its explicit version first.
  if (p.track.provider === 'ytmusic' && !ownVideoId(p.track)) return null;
  const e = p.playback.embed;
  if (e?.provider === 'ytmusic') return /\/embed\/([\w-]{11})/.exec(e.url)?.[1] ?? null;
  return p.track.provider === 'ytmusic' ? p.track.platform_id : null;
}

/**
 * FAST-PLAY-001: the verified local link the queue preloader already holds for a song, if any.
 *
 * Owner: "the music on both apps needs to load faster when playing songs from song list". The
 * player asked the source chain for a video id on every play, including for songs the preloader had
 * already resolved AND downloaded — a network round trip in front of audio sitting on disk. The
 * method is read defensively so an older preloader build simply has no fast path.
 */
function readyLocalUrl(track: Track): string | null {
  const probe = queueAudio as { readyUrl?: (t: Track) => string | null };
  return typeof probe.readyUrl === 'function' ? probe.readyUrl(track) ?? null : null;
}

function knownLocalUrl(track: Track): string | null {
  const probe = queueAudio as { sourceHint?: (t: Track) => string | null };
  return typeof probe.sourceHint === 'function' ? probe.sourceHint(track) ?? null : null;
}

/** `local`: the downloaded full song, on a deck — the only full-song path the engine can reach. */
type Mode = 'full' | 'local' | 'preview' | 'embed' | 'none';

/**
 * Now playing. The full song plays in YouTube's own embedded player, which Airwave drives through
 * YouTube's player API (play, pause, seek, volume, progress); the page never downloads that audio.
 * A song with no YouTube Music version falls back to its 30-second Deezer preview in an <audio>
 * element. SoundCloud songs play in SoundCloud's widget, whose progress and volume Airwave cannot reach.
 */
/** SHUFFLE-ONCE-001: how long a played-out song waits for a next one to carry on by itself. */
const WAIT_NEXT_MS = 30 * 60_000;

export function Player({ playing, readyTap, transport: rowTransport, transportList, upNext, continuousNext = upNext, idleHead, allowPreload = true, onResumeRestored, docked, canPrev, canNext, canAdvance = canNext, shuffle, repeat, cacheGb = 1, actions, onShuffle, onRepeat, onRepeatConsumed, onPrev, onNext, onListen, onWheel, onSelect, onMenu, onPickUpNext, onOpenArtist, onPausedChange, onUnavailableChange, onPlayReady, onReadyAdvance, keepOrder, onMoodListen }: Props) {
  // Two decks, because a crossfade needs both songs audible at once: the outgoing song keeps
  // playing on its own element while the incoming one starts on the other. Both elements live for
  // the player's lifetime — a MediaElementAudioSourceNode can be made only once per element.
  const deckA = useRef<HTMLAudioElement>(null);
  const deckB = useRef<HTMLAudioElement>(null);
  const soundingDeck = useRef<DeckId | null>(null);
  const [deck, setDeck] = useState<DeckId>('a');
  /** Set when the mixer promotes a song that is ALREADY playing, so the load effect leaves it. */
  const promoted = useRef<string | null>(null);
  const [mixNote, setMixNote] = useState<string | null>(null);
  /** The song the Android engine is blending into right now, as it reports (null when not). */
  const [engineBlend, setEngineBlend] = useState<string | null>(null);
  const [configuredMix, setMix] = useState(mixSlider);
  const mix = directAudio() ? 0 : configuredMix;
  useEffect(
    () => subscribeEngine(() => setMix(mixSlider())),
    [],
  );
  // The shell's library of downloaded songs, re-read whenever it changes.
  const [libraryTick, setLibraryTick] = useState(0);
  useEffect(() => localLibrary.subscribe(() => setLibraryTick((n) => n + 1)), []);
  useEffect(() => {
    if (window.AirwaveNative?.docker) return browserAudio.subscribe(() => setLibraryTick(n => n + 1));
  }, []);
  const meter = useRef(new ListenMeter());
  const [paused, setPaused] = useState(true);
  const [soundingFile, setSoundingFile] = useState<string | null>(null);
  const rangePlayer = useRef<ReturnType<typeof rangePlayback> | null>(null);
  /**
   * TRANSPORT-INTENT-001: what the listener last asked for, from the tap to the moment the engine
   * confirms it. A native report is a snapshot the engine sampled BEFORE the command reached it; the
   * page used to draw the pause flag from every one of them, so the button bounced back to "Pause"
   * after a Pause tap and the next tap sent Play — a second tap that looked ignored. The listener's
   * intent wins until a report agrees with it (or a beat passes, so a failed command still shows).
   */
  const transportIntent = useRef<{ play: boolean; at: number } | null>(null);
  const told = (play: boolean) => { transportIntent.current = { play, at: performance.now() }; };
  /**
   * The press still waiting on the engine, or null once it has spoken (or a beat passed, so a command
   * that never lands cannot wedge the button). A command the engine answered is forgotten, which is
   * what lets the car's own play/pause take over afterwards.
   */
  const pendingPlay = () => {
    const i = transportIntent.current;
    if (!i) return null;
    if (performance.now() - i.at >= 3000) { transportIntent.current = null; return null; }
    return i.play;
  };
  const settled = (play: boolean) => { if (transportIntent.current?.play === play) transportIntent.current = null; };
  /** What the listener wants now: their outstanding press, else what the engine last reported. */
  const wantsPlay = () => { const p = pendingPlay(); return p === null ? !paused : p; };
  /**
   * For an answer that arrives after a lookup the listener did not start (a source being fetched, a
   * download landing): play, unless a Pause was pressed while it was on its way.
   */
  const stillWanted = () => pendingPlay() !== false;
  const [clock] = useState(makePlayhead);
  const setCur = clock.set;
  const [scrub, setScrub] = useState<{ key: string | null; value: number } | null>(null);
  const drag = useRef<{ pointer: number; key: string | null; changed: boolean } | null>(null);
  const seekPending = useRef<{ key: string | null; at: number; until: number } | null>(null);
  const clearScrub = () => { drag.current = null; setScrub(null); };
  // PLAYER-TRUTH-001: the song still sounding while a chosen one opens (Android engine), and the last
  // song the engine confirmed it was sounding for this page.
  const [held, setHeld] = useState<{ track: Track; cur: number; dur: number; paused: boolean } | null>(null);
  const soundingTrackRef = useRef<Track | null>(null);
  const [dur, setDur] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Safari dispatches play before it knows that the next file can play.
  const inactive = paused || (!!window.AirwaveNative?.docker && loading);
  useEffect(() => { onPausedChange?.(inactive); }, [inactive]);
  // VOLUME-SETTINGS-001: the level is the app's (set at the top of Settings), not this player's own.
  const volValue = useSyncExternalStore(volumeStore.subscribe, volumeStore.level);
  const volMuted = useSyncExternalStore(volumeStore.subscribe, volumeStore.muted);
  const vol = useMemo(() => ({ value: volValue, muted: volMuted }), [volValue, volMuted]);
  // SPEAKER-QUIET-002: the Settings switch for the phone speaker's 95% reduction.
  const speakerQuiet = useSyncExternalStore(speakerQuietStore.subscribe, speakerQuietStore.on);
  const speakerSilent = useSyncExternalStore(speakerSilentStore.subscribe, speakerSilentStore.on);
  const yt = useRef<YTPlayer | null>(null);
  const [ytReady, setYtReady] = useState(false);
  const ended = useRef(false);
  /**
   * SHUFFLE-ONCE-001 (owner, 2026-11-24): the song that played out with no next song to go to (every song in the queue
   * heard, the next one still downloading or still being found). The player carries on by itself once there is one.
   */
  const waitingAfter = useRef<{ key: string; at: number } | null>(null);
  /** Playhead the resume point was last written at, so `timeupdate` does not write four times a second. */
  const savedAt = useRef(0);
  // BROWSER-MEDIA-POS-001: when the OS session last heard the playhead (throttle for timeupdate, ~4 a second).
  const lastPosPush = useRef(0);
  /**
   * The pending resume playhead, held outside React state because the deck load effect consumes it
   * exactly once: a re-render must not make the song jump back to it a second time.
   */
  const resumeAtRef = useRef<number | null>(playing?.resumeAt ?? null);
  // A paused restore can leave its seek pending until the next deck loads. It
  // belongs to this selection only, including when the next song has no seek.
  const resumeKey = useRef(playing?.track.key);
  const playedRestored = useRef<string | null>(null);
  const handoffAt = useRef(playing?.handoffAt);
  if (resumeKey.current !== playing?.track.key ||
      (playing?.restored && playing.handoffAt && playing.handoffAt !== handoffAt.current)) {
    resumeKey.current = playing?.track.key;
    handoffAt.current = playing?.handoffAt;
    resumeAtRef.current = playing?.resumeAt ?? null;
    playedRestored.current = null;
    savedAt.current = 0;
  }
  const holdRestored = () => Boolean(playing?.restored) && playedRestored.current !== (playing?.track.key ?? null);
  const instance = useRef('');
  const endsThisInstance = useRef(0);
  const lastLogged = useRef('');
  const logSound = () => {
    if (!playing) return;
    const token = instance.current + ':' + endsThisInstance.current;
    if (token === lastLogged.current) return;
    lastLogged.current = token;
    if (native) window.dispatchEvent(new Event(historyChanged));
    else recordPlayback(playing.track.title, artistOf(playing.track), playing.track.key);
  };
  const volRef = useRef(vol);
  volRef.current = vol;
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;
  const onEndRef = useRef<(engineHeard?: number) => void | Promise<void>>(() => undefined);
  const key = playing?.track.key ?? null;
  const measureListen = (position: number, audible: boolean) => {
    meter.current.tick(position, audible);
    if (key && audible) onMoodListen?.(key, meter.current.listened);
  };
  // A new song is a fresh play request: a pause left waiting on the previous one must not hold it back.
  useLayoutEffect(() => { transportIntent.current = null; }, [key]);
  const keyRef = useRef(key);
  keyRef.current = key;
  /**
   * Inside the Android app the service's native engine plays (plan ruling 2026-11-08): this page
   * chooses the song and what follows, and mirrors what the engine reports. The two <audio> decks
   * below stay silent there, so there is never double audio.
   */
  const native = engineAvailable();
  const onEngineRef = useRef<(s: EngineState) => void>(() => undefined);

  // `audio` is the deck playing now, so every existing use of it still means "the current element".
  // The mixer owns which deck that is: after a blend the incoming deck becomes the current one.
  const audio = deck === 'a' ? deckA : deckB;
  const continuous = useRef<ReturnType<typeof openQueue> | null>(null);
  const [deckRevision, reviseDeck] = useState(0);
  const retryFile = useRef<{ key: string; paused:boolean; direct:boolean } | null>(null);
  // Keep a failed native loader out of subsequent taps and automatic
  // transitions on this deck. A fresh page may try native HLS again.
  const directOnly = useRef(false);
  const reportedClock = useRef(false);
  useLayoutEffect(()=>{reportedClock.current=false;},[key]);
  const reconcile = useRef<() => boolean>(() => false);
  const seconds = (a: HTMLMediaElement) => Math.max(0, a.currentTime - (continuous.current?.offset ?? 0));
  const lengthOf = (a: HTMLMediaElement) => {
    const q=continuous.current;
    return q ? q.durations[q.index] ?? playing?.track.duration ?? 0 : a.duration;
  };
  const resetQueue = useRef<(direct:boolean)=>void>(()=>{});
  resetQueue.current = direct => {
    const q=continuous.current, a=audio.current;
    if(!q || !a || !key)return;
    if(direct)directOnly.current=true;
    retryFile.current={key,paused:q.paused || (!direct && a.paused && !a.error),direct};
    if(a.currentTime>0)resumeAtRef.current=seconds(a);
    q.close();
    continuous.current=null;
    reviseDeck(n=>n+1);
  };
  useLayoutEffect(()=>()=>{continuous.current?.close();continuous.current=null;},[]);
  const tappedFile = useRef<{key:string;src:string;play:Promise<void>;ticket?:ReturnType<typeof queueTicket>} | null>(null);
  useLayoutEffect(() => {
    if (!readyTap || native || !(window.AirwaveNative?.docker || window.AirwaveNative?.localRanges)) return;
    readyTap.current = track => {
      // The native stream has already crossed this boundary. The same
      // selection handler also runs when Safari wakes without a fresh tap.
      if (continuous.current?.adopting===track.key || promoted.current===track.key) return;
      const direct = directAudio();
      if (!direct) resumeEngine();
      let a = direct ? audio.current : (mixer.current?.active === 'b' ? deckB : deckA).current;
      if (!a || (track.key === key && !tappedFile.current)) return;
      const url = String(track.provider)==='imported' ? track.url :
        cachedRecordingUrl(track) ?? readyLocalUrl(track);
      const source = url && localLibrary.src(url);
      if (!source || !(source.startsWith('/local-audio?') || source.startsWith('blob:'))) return;
      if (direct && repeat==='off' && continuous.current && url &&
          seekBufferedSection(continuous.current, a, track.key, url)) return;
      // On desktop, start the held file inside the press too. A matching standby
      // element already owns its range request and should never get a second src.
      const prepared = !direct && mixer.current?.takePrepared(track.key, source);
      const target = prepared || (!direct && mixer.current?.stageSkip());
      if (target) {
        a = (target === 'a' ? deckA : deckB).current!;
        setDeck(target);
      } else if (!direct) mixer.current?.interrupt();
      const nativeQueue=direct && source.startsWith('/local-audio?') && !directOnly.current && repeat==='off' && nativePlaylist(a);
      // A single held track still needs play() inside the original touch.
      // An idle or stale projection cannot promise a second playable row.
      const ticket = nativeQueue && continuousNext.some(row=>row.key!==track.key && row.track && readyLocalUrl(row.track))
        ? queueTicket() : undefined;
      // iOS can withdraw activation during a queue render. Use the permanent
      // deck now and adopt this play promise at commit without reopening it.
      playbackSession();
      rangePlayer.current?.cancel();
      if (!prepared) a.src = ticket?.src ?? source;
      const play = a.play();
      void play.catch(() => undefined); // handled by the owning player after commit
      tappedFile.current = {key:track.key,src:source,play,ticket};
      // A batched Next then Back can end on the same key and URL.
      if (track.key === key) reviseDeck(n => n + 1);
    };
    return () => { readyTap.current = null; };
  }, [readyTap, audio, key, repeat, continuousNext, native]);
  const mixer = useRef<PreviewMixer | null>(null);
  if (!mixer.current)
    mixer.current = new PreviewMixer(
      // Getters, because the elements do not exist on the first render but the mixer does.
      {
        get a() {
          return deckA.current as HTMLAudioElement;
        },
        get b() {
          return deckB.current as HTMLAudioElement;
        },
      },
      audioBus,
      (route) => (route.startsWith(PREVIEW_ROUTE) ? api.previewUrl(route).then((r) => r.url) : Promise.resolve(route)),
      setMixNote,
    );

  // Which source plays. A song with no YouTube video yet is looked up once; only a confident match is used.
  const knownId = knownVideoId(playing);
  const widgetProvider = playing?.playback.embed?.provider;
  const providerEmbed = providerPlayer(widgetProvider,playing?.playback.open?.find(o=>o.provider===widgetProvider)?.url ?? playing?.track.url);
  // A selection token, not merely a key: A → B → A must invalidate the first A's lookup.
  const selectedRequest = useRef({ key, generation: 0 });
  const repairedRange = useRef<{selection:object; url:string; position:number} | null>(null);
  // Catalogue picks can start without a source. The lookup and the first native
  // waiting report can arrive in either order, even after the file wait expires.
  const missingLink = useRef<typeof selectedRequest.current | null>(null);
  const [linkRequested, setLinkRequested] = useState<typeof selectedRequest.current | null>(null);
  if (selectedRequest.current.key !== key) selectedRequest.current = { key, generation: selectedRequest.current.generation + 1 };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const rejectedSources = useRef(new Map<string, Set<string>>());
  const ageRejectedSources = useRef(new Map<string, Set<string>>());
  // YT-COOKIES-001: a saved (or removed) YouTube sign-in changes what an age-restricted link can play: ask again.
  useEffect(() => onYtSignInChanged(() => {
    for (const [key, urls] of ageRejectedSources.current) {
      const rejected = rejectedSources.current.get(key);
      if (rejected) for (const u of urls) rejected.delete(u);
    }
    ageRejectedSources.current.clear();
  }), []);
  // YT-SIGNIN-FAST-001: learn once at start whether a sign-in is saved (yes/no only), for the source choices.
  useEffect(() => {
    try {
      const d = (downloadsModule as { dl?: { ytCookies?: () => Promise<{ saved: boolean }> } }).dl;
      if (window.AirwaveNative?.docker || !downloadsAvailable() || typeof d?.ytCookies !== 'function') return;
      void d.ytCookies().then((s) => setYtSignedIn(s?.saved === true), () => undefined);
    } catch { /* a shell without the sign-in */ }
  }, []);
  const sourceAttempts = useRef(new Map<string, number>());
  const recovering = useRef<object | null>(null);
  const exhaustedRecovery = useRef<object | null>(null);
  const failureSequence = useRef(-1);
  /** PREVIEW-FALLBACK-005: the last plain engine error this page has already answered, so one dead
   *  source does not start a fresh search on every state the engine emits. */
  const engineErrorSeen = useRef<string | null>(null);
  const recoveryPlay = useRef<boolean | null>(null);
  const [replacement, setReplacement] = useState<{ key: string; url: string | null } | null>(null);
  // PREVIEW-FALLBACK-001: the public preview clip returned by a recovery pass that found no full song.
  const [recoveryPreview, setRecoveryPreview] = useState<{ key: string; url: string; provider: string } | null>(null);
  const [recoveryResolved, setRecoveryResolved] = useState<{ key: string; url: string | null } | null>(null);
  const [answer, setFound] = useState<{ selection: object; key: string; id: string | null; url?: string; preview?: { url: string; provider: string }; failure?: 'timeout' | 'request' } | null>(null);
  // A → held B → A can leave A's previous failure in state. A fresh
  // selection must wait for its own lookup before arming the skip timer.
  const found = answer?.selection === selectedRequest.current ? answer : null;
  // STREAM-DL-001: this song's stream from its source while its download runs (engine/stream-pick.ts).
  const [streamOf, setStreamOf] = useState<{ key: string; url: string | null; started: boolean; failed: boolean; hls?: boolean } | null>(null);
  const [badVideo, setBadVideo] = useState<string | null>(null);
  // PREVIEW-FALLBACK-001: the clip may come from the track's own catalogue data, from the initial
  // lookup, or from a recovery pass that found no full recording anywhere.
  const foundPreviewUrl = found?.key === key ? found.preview?.url ?? null : null;
  const recoveryPreviewUrl = recoveryPreview?.key === key ? recoveryPreview.url : null;
  const previewSrc = playing?.playback.preview ?? foundPreviewUrl ?? recoveryPreviewUrl;
  /** Which catalogue supplied the fallback preview, for the note the listener reads. */
  const previewFrom = found?.key === key ? found.preview?.provider ?? null : recoveryPreview?.key === key ? recoveryPreview.provider : null;
  // Songs the mixer blended into. They are already playing, as the preview they were blended as,
  // so they must not be looked up on YouTube: the lookup leaves `src` null while it runs, which
  // tore down the very deck the blend had just handed over, and a late video id would replace a
  // song mid-play with an iframe starting from zero.
  const previewOnly = useRef(new Set<string>());
  const cuedSources = useRef(new Map<string, string>());
  /**
   * The full song always wins. An earlier version preferred the 30-second preview while the
   * mixer was on, because only a preview can be routed through the mixer; the owner rejected
   * that trade ("both softwares should play the full song not a 30 second preview"). So the
   * mixer reaches only the songs that have no full version, and says so.
   */
  const stayPreview = !downloadsAvailable() && key !== null && previewOnly.current.has(key);
  const promotedSource = key ? cuedSources.current.get(key) ?? null : null;
  // FOLDER-IMPORT-SOURCE-001: a file the listener imported is itself the source of truth. Its
  // catalogue key can match a streamed copy in the queue cache; that cache must not silently
  // replace the user's file, even when the cached copy is already ready.
  const importedSource = String(playing?.track.provider) === 'imported' && playing?.track.url?.startsWith('imported:') ? playing.track.url : null;
  // FAST-PLAY-001: a song whose file the queue already holds needs no resolution at all.
  const aliases = useMemo(() => playing && (window.AirwaveNative?.docker || window.AirwaveNative?.localRanges) && !importedSource
    ? recordingUrls(playing.track) : [], [playing, importedSource]);
  const recording = playing && aliases.length ? cachedRecordingUrl(playing.track) : null;
  const readySource = playing && downloadsAvailable() && !importedSource ? recording ?? readyLocalUrl(playing.track) : null;
  const deferRestored = (!allowPreload || (!native && !!playing?.handoffAt)) && holdRestored();
  const [checkedRecording, setCheckedRecording] = useState<Playing | null>(null);
  // The Docker stream route atomically checks the same watch aliases in
  // this session. Do not hold an explicit YouTube tap behind a batch probe.
  const libraryFirst = !!(window.AirwaveNative?.docker || window.AirwaveNative?.desktopHub);
  const exactWatch = !!knownId && aliases.some(url=>url.endsWith('='+knownId));
  const checkingRecording = !deferRestored && !(libraryFirst && exactWatch && localLibrary.canStream()) && !promotedSource && !readySource && !!aliases.length && checkedRecording !== playing;
  useEffect(() => {
    if (!playing || !checkingRecording) return;
    let current = true;
    const finish = () => { if (current) setCheckedRecording(playing); };
    void probeCachedRecording(playing.track).then(finish, finish);
    return () => { current = false; };
  }, [playing, checkingRecording]);
  // A previously verified link is worth a direct native disk check on cold start. It is NOT
  // considered ready for shuffle until that check succeeds; don't repeat a catalog search first.
  const hintedSource = playing && downloadsAvailable() && !importedSource && !readySource ? hubStream(playing.track.key) ?? knownLocalUrl(playing.track) : null;
  // FAST-PLAY-003: the song's own downloadable link is worth asking the shell about on a cold page —
  // the file is often already there and a catalogue lookup in front of it costs seconds. It stays a
  // GUESS: it never cancels the lookup and only outranks the resolved recording once the shell has
  // answered "held", so a dead or private link cannot strand a song the catalogue could resolve.
  const directGuess = playing && downloadsAvailable() && !importedSource && !readySource && !hintedSource
    ? rescueSource({ links: playing.track.url ? [{ url: playing.track.url }] : [], shell: true })
    : null;
  const guessStatus = directGuess ? localLibrary.status(directGuess) : 'missing';
  const heldGuess = guessStatus === 'ready' ? directGuess : null;
  const askingGuess = guessStatus === 'unknown' || guessStatus === 'running' ? directGuess : null;
  const needsLookup = !deferRestored && !(native && holdRestored()) && !checkingRecording && Boolean(playing && !importedSource && !knownId && !promotedSource && !readySource && !hintedSource && !heldGuess && (!providerEmbed || downloadsAvailable())) && !stayPreview;
  const lookedUp = found?.key === key;
  const lookingUp = checkingRecording || (needsLookup && !lookedUp);
  const candidate = stayPreview ? null : knownId ?? (lookedUp ? found.id : null);
  const videoId = candidate && candidate !== badVideo ? candidate : null;
  // In the installed apps, every added/discovered song is a full local file. A search preview
  // may still be remote, but the Now Playing queue never substitutes it or an iframe for a song.
  const canLocal = downloadsAvailable();
  const wantSource = canLocal && videoId ? sourceUrlFor(videoId) : null;
  const foundSource = canLocal && lookedUp ? found?.url ?? null : null;
  // Once this song has started in YouTube's player it stays there: a download finishing mid-song
  // must not swap players and restart it at 0:00. The file is for next time and for the lookahead.
  const inYouTube = useRef<string | null>(null);
  const latched = inYouTube.current === key;
  /**
   * NP-ALWAYS-001. Owner's screenshot: "No player here for this song. Open it in its app.", with no
   * progress bar and a dead play button, on a song that was carrying a YouTube Music link all
   * along. YouTube's iframe refuses plenty of videos (embedding off, an age gate, a region) and
   * Deezer has no preview for everything — but both shells carry yt-dlp, so there is one more
   * thing to try before sending a listener elsewhere: download the song and play it here.
   *
   * It runs only where the song would otherwise be silent, so listening to a playable song still
   * downloads nothing the listener did not ask for — that is what `local_mix` is for.
   */
  const previewBrowser = !canLocal && !videoId && !lookingUp ? previewSrc : null;
  const embedPick = !canLocal && !videoId && !previewBrowser && !lookingUp ? providerEmbed : null;
  const stranded = !videoId && !foundSource && !previewBrowser && !embedPick && !lookingUp;
  const rescue = stranded
    ? rescueSource({
        badVideoId: badVideo,
        links: playing?.playback.open?.length ? playing.playback.open : playing?.track.url ? [{ url: playing.track.url }] : [],
        shell: canLocal,
      })
    : null;
  const originalSource = importedSource ?? promotedSource ?? readySource ?? hintedSource ?? heldGuess ?? wantSource ?? foundSource ?? askingGuess ?? rescue;
  // FULL-SONG-ONLY-001: a shell that can hold the whole recording (Docker, Windows, Android) must
  // play the full song and never substitute a 30-second catalogue preview; the queue and player
  // times then stay the full recording's own length instead of 0:30 against a 3:44 row.
  // A fresh cache hit supersedes a failed recovery left over from an older selection.
  const browserReady = window.AirwaveNative?.docker ? readySource : null;
  const localSource = deferRestored || checkingRecording ? null :
    browserReady ?? (replacement?.key === key ? replacement.url ?? readySource : originalSource);
  const linkedStream = native && !!key && !!localSource && !readySource && hubStream(key)===localSource;
  const previewPick = previewBrowser;
  const nextTrackForCache = allowPreload ? upNext[0]?.track : undefined;
  const upcomingSource = canLocal && nextTrackForCache
    ? readyLocalUrl(nextTrackForCache) ?? hubStream(nextTrackForCache.key) ?? knownLocalUrl(nextTrackForCache) ?? sourceUrlFor(ownVideoId(nextTrackForCache))
    : null;
  const localStatus = localSource ? localLibrary.status(localSource) : 'missing';
  // In the Android app the engine reads the file itself, so the page only needs to know it is held;
  // fetching it into a Blob as the <audio> deck needs would read every song twice.
  const localSrc = localSource && !latched
    ? native ? (readySource === localSource || localLibrary.status(localSource) === 'ready' ? localSource : null) : localLibrary.src(localSource)
    : null;

  // Once the whole song is on disk, let the model hear it (FULL-SONG-EMBED-001). The listener is
  // already listening, so nothing is waiting on this; it is fire-and-forget, costs no transfer
  // allowance, and the engine answers "already" rather than re-running for a song played twice.
  const embeddedRef = useRef<Set<string>>(new Set());
  const desktopAnalysis = useRef<Promise<unknown> | null>(null);
  useEffect(() => {
    if (!canLocal || !localSrc || !localSource || !playing || localSource.startsWith('imported:browser:')) return;
    // On Docker this is another full transfer over the network, not a disk read.
    // Keep mobile on the playback request alone and defer desktop analysis.
    if (window.AirwaveNative?.docker && (directAudio() || paused || loading || holdRestored() || !localLibrary.verified(localSource))) return;
    const k = playing.track.key;
    if (!k || embeddedRef.current.has(k)) return;
    const analyse = () => {
      embeddedRef.current.add(k);
      return api.embedLocal(playing.track, localSource).catch(error => {
        if (!window.AirwaveNative?.docker || error?.status !== 404) embeddedRef.current.delete(k);
      });
    };
    if (!window.AirwaveNative?.desktopHub && !window.AirwaveNative?.docker) { void analyse(); return; }
    // Windows decodes the entire file into PCM before running the model.
    // Don't start that second decoder during startup or while switching.
    if (paused || loading || holdRestored()) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      await desktopAnalysis.current;
      if (cancelled || embeddedRef.current.has(k)) return;
      desktopAnalysis.current = analyse();
    }, window.AirwaveNative?.docker ? 12000 : 3000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [canLocal, localSrc, localSource, playing, paused, loading]);

  // QUEUE-SKIP-WARM-001: the first Next may already be ready, but a second or third quick press used to pay for
  // source lookup and yt-dlp after the tap. Name up to three unheld upcoming songs while this one plays; the shared
  // warmer bounds network work and de-duplicates rows seen in Search or Now Playing.
  useEffect(() => {
    if (!allowPreload) return;
    warmUpcoming(upNext.map((u) => u.track),
      (track) => (String(track.provider) === 'imported' && track.url?.startsWith('imported:')) || Boolean(readyLocalUrl(track) || hubStream(track.key)),
      (track) => warmer().warm(track));
  }, [upNext, allowPreload]);

  // RING-CLOSE-001: the song's row follows this very download, so its ring closes with it.
  useEffect(() => { if (key && localSource) songSources.set(key, localSource); }, [key, localSource]);
  useEffect(() => {
    if (!canLocal) return;
    const protectedUrls = [localSource, upcomingSource].filter((u): u is string => Boolean(u));
    localLibrary.protect(protectedUrls);
    if (upcomingSource?.startsWith('imported:browser:')) void localLibrary.refresh(upcomingSource);
    // A foreground selection can check disk and start its file even
    // while the shell is reconciling cache sizes for the background queue.
    void queueAudio.protect(cacheGb, protectedUrls.filter(u => !u.startsWith('imported:'))).catch((e) => setErr('Queue cache: ' + e.message));
  }, [canLocal, localSource, upcomingSource, cacheGb]);
  useEffect(() => {
    if (canLocal && localSource && playing && !linkedStream && !deferRestored && recording !== localSource && !(readySource && localSrc)) {
      void localLibrary.ensure(localSource, playing.track.title + ' — ' + playing.track.artist, true);
    }
  }, [canLocal, key, localSource, linkedStream, deferRestored, recording, readySource, localSrc]);
  useEffect(() => {
    if (!localSource || !playing || canLocal || linkedStream || deferRestored) return;
    void localLibrary.ensure(localSource, `${playing.track.title} — ${playing.track.artist}`, true);
  }, [localSource, playing, canLocal, linkedStream, deferRestored]);
  const askingLocal = localSource !== null && !latched && (localStatus === 'unknown' || (localStatus === 'ready' && localSrc === null));
  const fetchingLocal = canLocal && localSource !== null && localStatus === 'running';
  // RING-CLOSE-001: from the press, the song's row shows the player is finding or fetching it.
  const gettingSong = canLocal && Boolean(key) && (lookingUp || askingLocal || fetchingLocal);
  useEffect(() => {
    songSources.fetching(gettingSong ? key : null);
    return () => songSources.fetching(null);
  }, [gettingSong, key]);
  const localError = localSource !== null && localStatus === 'missing' ? localLibrary.error(localSource) : null;
  const recoverSelected = (error: string, explicit = false, failedUrl: string | null = null) => {
    // PREVIEW-FALLBACK-003: the engine names the link that failed; trust it over this page's guess, so
    // the retry excludes the link that is actually dead and does not hand the same one back.
    const failedSource = failedUrl ?? localSource ?? (explicit ? originalSource : null);
    if (!playing || (!failedSource && !explicit) || importedSource || !canLocal) return;
    const token = selectedRequest.current;
    if (token.key !== playing.track.key) return;
    if (recovering.current === token) { if (explicit) recoveryPlay.current = true; return; }
    const url = failedSource ?? '', track = playing.track;
    // Once YouTube has refused this song at all, every retry skips it: going back to the gated source
    // only burns seconds before failing the same way (AGE-FALLBACK-001).
    const refusedBefore = Boolean(ageRejectedSources.current.get(track.key)?.size);
    const terminalAge = youtubeAgeRefusal(url, error) || refusedBefore || Boolean(ageRejectedSources.current.get(track.key)?.has(url));
    const attemptKey = `${track.key}\n${url}`;
    const attempts = (sourceAttempts.current.get(attemptKey) ?? 0) + 1;
    sourceAttempts.current.set(attemptKey, attempts);
    const dead = rejectedSources.current.get(track.key) ?? new Set<string>();
    rejectedSources.current.set(track.key, dead);
    if (!explicit && !dead.has(url) && !rejectedLink(error) && attempts < SWAP_SOURCE_AFTER) {
      // Use the library's existing one-shot retry, not another playback retry timer/loop.
      void localLibrary.retry(url, `${track.title} — ${track.artist ?? ''}`);
      return;
    }
    if (url) dead.add(url);
    if (url && youtubeAgeRefusal(url, error)) {
      const ageUrls = ageRejectedSources.current.get(track.key) ?? new Set<string>();
      ageUrls.add(url);
      ageRejectedSources.current.set(track.key, ageUrls);
    }
    recovering.current = token;
    exhaustedRecovery.current = null;
    recoveryPlay.current = explicit ? true : null;
    setLoading(true);
    setErr(!url ? 'Looking for a full recording…' : terminalAge ? 'YouTube age restriction — trying another full recording…' : 'Source failed — trying another full recording…');
    // Same strict full-recording chain as the queue; never advance to a different song/preview.
    void (dead.size <= 3 ? resolveQueueSourceDetailed(track, true, [...dead], terminalAge, native && explicit) : Promise.resolve({ url: null } as QueueSource)).then(({ url, preview }) => {
      if (!mounted.current || selectedRequest.current !== token) return;
      setReplacement({ key: track.key, url: url && !dead.has(url) ? url : null });
      setRecoveryResolved({ key: track.key, url: url && !dead.has(url) ? url : null });
      setStreamOf(null);
      if (url && !dead.has(url)) {
        setErr(null);
        // TRANSPORT-INTENT-001: the lookup can take seconds; a Pause pressed while it ran must not be
        // overwritten by the found song starting itself.
        const play = stillWanted();
        recoveryPlay.current = explicit ? play : null;
        if (native) engineSend({ op: 'load', song: engineSong(track, false, url), positionMs: 0, play, rev: engineRev() });
      }
      // PREVIEW-FALLBACK-001: no platform holds this recording in full. Play its public preview clip
      // rather than dead-ending, so the song is heard (and is never confused with a full recording).
      if (!url && preview && !canLocal) {
        // Only a plain browser with no downloader may use a preview clip; a shell that can hold the
        // full recording never substitutes the 30-second preview (FULL-SONG-ONLY-001).
        // This song's own video id is what keeps failing, so retire it: otherwise `videoId` stays set
        // and the player would keep preferring the dead YouTube source over the preview it just got.
        if (videoId) setBadVideo(videoId);
        setRecoveryPreview({ key: track.key, url: preview.url, provider: preview.provider });
        setLoading(false);
        // TRANSPORT-INTENT-001: this pass answers a lookup that can take seconds; a Pause pressed
        // while it ran must not be undone by the clip starting itself.
        const play = stillWanted();
        setPaused(!play);
        setErr(null);
        if (native) engineSend({ op: 'load', song: engineSong(track, true, preview.url), positionMs: 0, play, rev: engineRev() });
        else if (play) engineSend({ op: 'play' });
      }
      if (!url && (canLocal || !preview)) {
        setLoading(false);
        setPaused(true);
        exhaustedRecovery.current = token;
        recoveryPlay.current = null;
        engineSend({ op: 'pause' });
        setErr('No other full recording could be found. Press Play to retry.');
      }
    }).catch(() => {
      if (mounted.current && selectedRequest.current === token) {
        setReplacement({ key: track.key, url: null });
        setRecoveryResolved({ key: track.key, url: null });
        setLoading(false);
        setPaused(true);
        exhaustedRecovery.current = token;
        recoveryPlay.current = null;
        engineSend({ op: 'pause' });
        setErr('No other full recording could be found. Press Play to retry.');
      }
    }).finally(() => { if (recovering.current === token) recovering.current = null; });
  };
  const [engineStreams, setEngineStreams] = useState<string | null>(null);
  // An independent cache job can fail even while a public stream is playing.
  const canBufferStream = !!key && !native && ((soundingFile === key && !!localSrc) ||
    streamOf?.key === key && streamOf.started && !streamOf.failed);
  const [engineOpening, setEngineOpening] = useState<string | null>(null);
  // STREAM-DL-001: the song plays from its source while it downloads, on this page's own deck (the
  // Android engine streams for itself). Whichever is playable first wins; a stream that has started
  // plays to the end, since moving to the file then would restart the song.
  // Only what the deck reported is kept (it started; it failed); the choice itself is worked out here.
  // YouTube's own player is never used where songs download, so a stream never meets it.
  // SC-STREAM-001: a SoundCloud song has no single file to stream, so it starts on HLS straight away.
  const streamNow = streamOf?.key === key ? streamOf : !native && key && canLocal && localSource && localLibrary.canStream() && hlsFirst(localSource) ? { key, url: hlsInfoUrl(localSource), started: false, failed: false, hls: true } : null;
  const streamSrc = native || !key ? null : streamNow?.hls && !streamNow.failed ? (streamNow.started || !localSrc ? streamNow.url : null) : pickStream({ canStream: canLocal && localLibrary.canStream(), checksLibrary:libraryFirst, source: localSource, localStatus, localSrc, current: streamNow });
  // In the Android app the engine streams for itself and says so in its state.
  const [dockerStreamKey, setDockerStreamKey] = useState<string | null>(null);
  const streaming = Boolean(streamSrc) || (native && engineStreams !== null && engineStreams === key);
  // The file can fail before the first stream byte arrives. A second
  // resolver must not replace a pending or audible stream for this selection.
  const streamPending = streaming || (native && !!key && engineOpening === key);
  useEffect(() => {
    if (localError && !streamPending) recoverSelected(localError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, localSource, localError, libraryTick, streamPending]);
  // A downloadable full song never silently turns into a short catalogue preview.
  const src = deferRestored ? null : streamSrc ?? localSrc ?? previewPick;
  const embed = embedPick;
  const mode: Mode = localSrc || streaming ? 'local' : askingLocal || fetchingLocal ? 'none' : src ? 'preview' : canLocal ? 'none' : videoId ? 'full' : embed ? 'embed' : 'none';
  const hasSound = mode === 'full' || mode === 'local' || mode === 'preview';
  const onDeck = mode === 'local' || mode === 'preview';
  // The Docker UI also shows Play during a lookup or a stall. Record actual
  // transitions on the selected element, ignoring pauses from source changes.
  type DeckState = 'playing' | 'buffering' | 'paused' | 'ended';
  const deckReport = useRef<{state:DeckState; src:string; at:number} | null>(null);
  const reportDeck = (a:HTMLAudioElement, state:DeckState) => {
    if (!window.AirwaveNative?.docker || native || !onDeck || audio.current !== a) return;
    const last = deckReport.current;
    if (state === 'paused' && (!a.paused || a.ended || a.error || !last || last.state === 'ended' || last.src !== a.src)) return;
    if (last?.state === state && last.src === a.src) return;
    deckReport.current = { state, src:a.src, at:a.currentTime };
    logEvent('playback',state,Math.round(seconds(a)*1000));
  };
  const resumed = (a:HTMLAudioElement) => {
    if (!window.AirwaveNative?.docker || native || a !== audio.current || a.paused || a.ended || a.error || a.seeking) return;
    reportDeck(a,'playing');
    setLoading(false);
    setPaused(false);
    setErr(null);
  };
  // VOLUME-BOOST-001: past 100% needs audio jPlay processes itself: the Android engine, or a song on this page's own
  // decks. YouTube's and SoundCloud's own players stop at their 100%.
  const canBoost = native || (!directAudio() && mode !== 'full' && mode !== 'embed');
  const pending = lookingUp || ((askingLocal || fetchingLocal) && !streaming);
  const unavailable = !native && canLocal && !deferRestored && !pending && !hasSound && !embed && !loading;
  useEffect(() => { onUnavailableChange?.(unavailable ? playing : null); }, [unavailable, playing, onUnavailableChange]);
  // Offer an explicit fallback after a terminal lookup miss. A normal pause,
  // pending request or recoverable download keeps its original action.
  const playReady = unavailable && !localSource ? onPlayReady : undefined;

  useEffect(() => {
    if (!playing || !needsLookup) return;
    const selection = selectedRequest.current;
    let live = true;
    let retryTimer: number | undefined;
    const wanted = () => {
      if (!live || selection !== selectedRequest.current) return false;
      const st = native ? engineState() : null;
      return deckReport.current?.state !== 'playing' &&
        !(st && st.id === key && (st.playing || (st.sounding === key && st.soundingPlaying)));
    };
    // Keep this row pending for one transient retry. Publishing an interim
    // miss would arm the unavailable-song skip while the lookup is running.
    const lookup = () => {
      if (!wanted()) return;
      void api.fullSong(playing.track, canLocal, [], {foreground:true}).then(r => {
        if (!wanted()) return;
        if (retryTimer === undefined && r.timedOut && !r.id && !r.url && (canLocal || !(r.preview?.url || previewSrc))) {
          retryTimer = window.setTimeout(lookup, 700);
          return;
        }
        setFound({ selection, key: playing.track.key, id: r.id, url: r.url, preview: r.preview, failure: r.timedOut ? 'timeout' : undefined });
      }, error => {
        if (!wanted()) return;
        const timeout = error?.status === 408 || error?.status === 504 || error?.name === 'TimeoutError';
        if (retryTimer === undefined && (timeout || error?.status === 429 || error?.status === 503)) {
          retryTimer = window.setTimeout(lookup, 700);
          return;
        }
        setFound({ selection, key: playing.track.key, id: null, failure: timeout ? 'timeout' : 'request' });
      });
    };
    lookup();
    return () => {
      window.clearTimeout(retryTimer);
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, needsLookup]);

  useEffect(() => {
    setBadVideo(null);
  }, [key]);

  // Volume and mute reach whichever source is playing (the level itself is remembered by its store).
  useEffect(() => {
    const silent = isSilent(vol);
    // Both decks, not just the current one: during a blend the incoming song is already audible,
    // and leaving it at full level would make every transition jump in loudness.
    for (const el of [deckA.current, deckB.current]) {
      if (!el) continue;
      el.volume = elementVolume(vol.value);
      el.muted = silent;
    }
    // VOLUME-BOOST-001: above 100% the mix bus carries the rest (Windows; Android's engine takes the whole value).
    if (!native) setVolumeBoost(silent ? 1 : vol.value);
    const p = yt.current;
    if (p && ytReady) {
      // YouTube's player ignores a volume of 0 (it stays at about 5%), so slider 0 is a mute.
      p.setVolume(Math.max(1, Math.round(elementVolume(vol.value) * 100)));
      if (silent) p.mute();
      else p.unMute();
    }
  }, [vol, ytReady, src, native]);

  // The YouTube player for the current video: events in, controls out. The iframe belongs to React and is
  // replaced when the video changes, so the player object is only dropped here, never destroyed.
  const ytVideoId = mode === 'full' ? videoId : null;
  if (ytVideoId) inYouTube.current = key;
  useEffect(() => {
    yt.current = null;
    setYtReady(false);
    if (!ytVideoId) return;
    const videoId = ytVideoId;
    let live = true;
    let timer = 0;
    void loadYouTube()
      .then((YT) => {
        const frame = document.getElementById('yt-frame') as HTMLIFrameElement | null;
        if (!live || !frame) return;
        const p: YTPlayer = new YT.Player(frame, {
          events: {
            onReady: () => {
              if (!live) return;
              yt.current = p;
              setYtReady(true);
              timer = window.setInterval(() => {
                const c = p.getCurrentTime();
                const d = p.getDuration();
                setCur(c);
                if (d > 0) setDur(d);
                measureListen(c, p.getPlayerState() === 1);
              }, 500);
            },
            onStateChange: (e) => {
              if (!live) return;
              if (e.data === 1) {
              logSound();
                setPaused(false);
                setLoading(false);
                ended.current = false;
              } else if (e.data === 2) setPaused(true);
              else if (e.data === 3) setLoading(true);
              else if (e.data === 0) {
                ended.current = true;
                setPaused(true);
                onEndRef.current();
              }
            },
            onError: () => live && setBadVideo(videoId),
          },
        });
        setLoading(true);
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : 'The YouTube player could not be loaded.'));
    return () => {
      live = false;
      window.clearInterval(timer);
      yt.current = null;
    };
  }, [ytVideoId]);

  const safariRows = (a: HTMLAudioElement) =>
    key && localSource && src && src===localSrc && src.startsWith('/local-audio?') &&
      canAdvance && !directOnly.current && repeat==='off' && nativePlaylist(a)
      ? contiguous({key,url:localSource}, continuousNext, item=>item.track ? readyLocalUrl(item.track) : null) : [];

  // A saved position opens paused on a single seekable file. On the user's
  // first Play, include any tracks that became ready while it was paused.
  // Never swap the source under a running or already continuous player.
  const resumeAsQueue = (a: HTMLAudioElement) => {
    if (!key || continuous.current || !a.paused || safariRows(a).length < 2) return false;
    if (a.currentTime > 0) resumeAtRef.current = a.currentTime;
    rangePlayer.current?.cancel();
    reviseDeck(n=>n+1);
    return true;
  };

  useLayoutEffect(() => {
    meter.current = new ListenMeter();
    setSoundingFile(null);
    ended.current = false;
    instance.current = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    endsThisInstance.current = 0;
    clearScrub();
    seekPending.current = null;
    setCur(deferRestored ? resumeAtRef.current ?? 0 : 0);
    setDur(0);
    setErr(null);
    setPaused(true);
    // A single native HLS element keeps its place even if iPadOS suspends JS.
    // Adopt the measured section without touching its src or play promise.
    const previous=continuous.current;
    // A lock-screen skip may arrive without a touch gesture. Use the same measured
    // section boundary as an on-screen tap when the exact held file is buffered.
    if (previous && audio.current && !previous.adopting && !tappedFile.current && !playing?.restored &&
        !deferRestored && repeat==='off' && key && localSource && src===localSrc && localSrc) {
      seekBufferedSection(previous,audio.current,key,localSource);
    }
    if(previous && previous.adopting===key && audio.current && !deferRestored){
      previous.adopting='';
      const a=audio.current;
      setCur(seconds(a)); setDur(lengthOf(a)); setPaused(a.paused); setLoading(false);
      meter.current.seeked(seconds(a));
      syncPlayback();
      if(!a.paused)logSound();
      return;
    }
    deckReport.current = null;
    previous?.close();
    continuous.current=null;
    const retry=retryFile.current?.key===key ? retryFile.current : null;
    retryFile.current=null;
    if (deferRestored) { mixer.current?.finishSkip(deck); setLoading(false); return; }
    if (native) {
      if (!playing) return;
      // PREVIEW-FALLBACK-001: a preview clip is a plain media URL, so the engine's own download path
      // handles it — hand it that link instead of the age-gated source that started this, or the
      // phone would sit silent while the page believed it was playing.
      const song = engineSong(playing.track, Boolean(src), mode === 'preview' && previewPick ? previewPick : localSource);
      missingLink.current = song.source ? null : selectedRequest.current;
      const st = engineState();
      const mirror = (s: EngineState) => {
        // The engine already plays this song: it advanced or blended into it itself, or the app
        // reopened on it. Mirror it; reloading would restart it and throw away the overlap.
        resumeAtRef.current = null;
        const pending = pendingPlay();
        setPaused(pending !== null ? !pending : !s.playWhenReady);
        setLoading(s.buffering);
        setCur(s.positionMs / 1000);
        if (s.durationMs > 0) setDur(s.durationMs / 1000);
        meter.current.seeked(s.positionMs / 1000);
      };
      if (st && st.id === key) { mirror(st); return; }
      if (playing.nativeStarted) { setLoading(true); return; }
      const restoredNow = holdRestored();
      const open = () => {
        const at = resumeAtRef.current;
        resumeAtRef.current = null;
        if (at && at > 0) savedAt.current = at;
        // RESUME-PAUSED-001: a restored song is handed over paused; anything chosen now starts.
        setLoading(!restoredNow);
        if (restoredNow) setCur(Math.max(0, at ?? 0));
        // No file yet: the engine shows this song as loading and starts it when the file is sent.
        engineSend({ op: 'load', song, positionMs: Math.round(Math.max(0, at ?? 0) * 1000), play: !restoredNow, rev: engineRev() });
      };
      if (restoredNow && !st) {
        // RESUME-PAUSED-001: the page opened before the engine's first report. That report says whether the engine is
        // still playing this song in the background (follow it) or not (open it paused) — never guess play.
        let done = false;
        const settle = (s: EngineState | null) => {
          if (done) return;
          done = true;
          off();
          window.clearTimeout(timer);
          if (s && s.id === key) mirror(s);
          else open();
        };
        const off = subscribeEngineState((s) => settle(s));
        const timer = window.setTimeout(() => settle(engineState()), 2500);
        return () => { done = true; off(); window.clearTimeout(timer); };
      }
      open();
      return;
    }
    const tapped = tappedFile.current;
    tappedFile.current = null;
    const prepared = !directAudio() && key && src && (src === localSrc || src === streamSrc) && promoted.current !== key && !holdRestored()
      ? mixer.current?.takePrepared(key, src) : null;
    const staged = soundingDeck.current === deck && !prepared && !tapped && !directAudio() && !holdRestored() && !retry && src && src === localSrc &&
      (window.AirwaveNative?.docker || window.AirwaveNative?.localRanges) && mixer.current?.stageSkip();
    const target = prepared || staged;
    const a = target ? (target === 'a' ? deckA : deckB).current : audio.current;
    if (!a) return;
    if (target) setDeck(target);
    if (src) {
      // The mixer already blended into this song on this deck, and it is playing. Reassigning src
      // would restart it from zero and throw away the overlap the listener just heard.
      if (promoted.current === key) {
        promoted.current = null;
        if (!a.paused && a.currentTime > 0) logSound();
        setLoading(false);
        setPaused(a.paused);
        setDur(a.duration || 0);
        setCur(a.currentTime);
        meter.current.seeked(a.currentTime);
        return;
      }
      setLoading(true);
      // The catalogue holds a stable route, not a playable address: Deezer signs its preview URLs for
      // about fifteen minutes, so one is fetched now. A late answer for a song the user has already
      // moved past must not take over the element, hence the live check.
      let live = true;
      const tap=tapped?.key===key && tapped.src===src ? tapped : null;
      const rows = !retry?.direct && !holdRestored() ? safariRows(a) : [];
      if(rows.length>1 && (!tap || tap.ticket)){
        const q=openQueue(rows,()=>{
          if(continuous.current!==q)return;
          if(!reconcile.current())setDur(q.durations[q.index]??0);
        },()=>{if(continuous.current===q)resetQueue.current(true);},tap?.ticket);
        continuous.current=q;
      }
      const selection = selectedRequest.current;
      const recovery = !continuous.current && src === localSrc && src.startsWith('/local-audio?')
        ? rangePlayback(a, {
          loading() { setLoading(true); setErr(null); },
          progressed() { if (live) resumed(a); },
          checkMissing(stillWaiting) {
            if (!(window.AirwaveNative?.docker || window.AirwaveNative?.localRanges) || !localSource || !playing || importedSource ||
                (repairedRange.current?.selection === selection && repairedRange.current.url === localSource)) return;
            void localLibrary.confirmMissing(localSource).then(missing => {
              if (!missing || !live || selection !== selectedRequest.current || a !== audio.current || !stillWaiting()) return;
              repairedRange.current = {selection, url:localSource, position:deckReport.current ? seconds(a) : 0};
              rangePlayer.current?.cancel();
              localLibrary.invalidate(localSource);
              // Read-only recording aliases go back through the normal lookup.
              // A queue source may keep the same URL even after being repaired.
              if (localSource !== recording) void localLibrary.retry(localSource, playing.track.title + ' — ' + playing.track.artist);
              reviseDeck(n=>n+1);
            });
          },
          stopped(message) { mixer.current?.finishSkip(target || deck); setLoading(false); setPaused(true); setErr(message); },
        }) : null;
      rangePlayer.current = recovery;
      const begin = (url: string) => {
        const started = tap && (tap.ticket?.src ?? tap.src) === url && a.getAttribute('src') === url ? tap.play : undefined;
        // A prepared local deck starts synchronously and already has the right source.
        if (!prepared && !started) {
          if (!live || (!staged && audio.current !== a)) return;
          a.src = url;
        }
        // Reopened on a song that was part-way through: pick it up where it stopped (RESUME-001).
        // Seeking before play() works even before metadata arrives on a local file, and a failed
        // seek must not stop the song from starting.
        const repair = repairedRange.current?.selection === selection ? repairedRange.current : null;
        const at = resumeAtRef.current ?? repair?.position;
        if (repair) repair.position = 0;
        if (at && at > 0) {
          resumeAtRef.current = null;
          savedAt.current = at;
          const seekOnce = () => {
            if (!live || selectedRequest.current !== selection) return;
            try {
              a.currentTime = at;
            } catch {
              /* the song just starts from the beginning */
            }
          };
          if (a.readyState >= 1) seekOnce();
          else a.addEventListener('loadedmetadata', seekOnce, { once: true });
        }
        // A web lookup can outlast the native acknowledgement window. Keep
        // Pause until an explicit Play or a new selection clears the intent.
        if (retry?.paused || transportIntent.current?.play === false) {
          // Keep Safari's gesture hint across the switch to a paused file.
          if (retry?.direct && retry.paused && pendingPlay() !== false)
            setErr('Song ready. Tap Play to start listening.');
          setLoading(false); return;
        }
        // RESUME-PAUSED-001: the song the app reopened on waits, paused at its place, for the listener's Play.
        if (holdRestored()) { setLoading(false); setPaused(true); setCur(a.currentTime || resumeAtRef.current || 0); return; }
        playbackSession();
        if (recovery) {
          logEvent('playback','request',started ? 1 : 0);
          recovery.play(started);
          return;
        }
        const queue=continuous.current;
        queue?.watch(a);
        (started ?? a.play()).catch((error: unknown) => {
          if (!live) return;
          if (queue && (queue!==continuous.current || queue.paused)) return;
          if (queue && (error as Error)?.name !== 'NotAllowedError') {
            resetQueue.current(true); return;
          }
          mixer.current?.finishSkip(target || deck);
          queue?.pause();
          if (queue) resetQueue.current(true);
          // If a cold file arrived after Safari's activation expired, explain
          // the next action and let either the row or Play resume the deck.
          if (directAudio() && (error as Error)?.name === 'NotAllowedError') {
            logEvent('playback','blocked');
            setErr('Song ready. Tap Play to start listening.');
          }
          setLoading(false);
          setPaused(true);
        });
      };
      if (src.startsWith(PREVIEW_ROUTE)) {
        api.previewUrl(src).then(
          (r) => {
            if (!live || audio.current !== a) return;
            if (selection === selectedRequest.current) begin(r.url);
          },
          (e: unknown) => {
            if (!live || audio.current !== a || selection !== selectedRequest.current) return;
            setLoading(false);
            setPaused(true);
            setErr(e instanceof Error && e.message ? e.message : 'This preview could not be reached.');
          },
        );
      } else if (streamNow?.hls && streamSrc && localSource && key) {
        // A progressive stream was unavailable: attach HLS to the SAME permanent audio deck.
        // No blob/second element is created, so seeking, progress, WebAudio and mixer remain intact.
        return startHls(a, localSource, () => setStreamOf({ key, url: null, started: false, failed: true }));
      } else begin(continuous.current?.src ?? src);
      return () => {
        live = false;
        recovery?.dispose();
        rangePlayer.current = null;
      };
    } else {
      mixer.current?.finishSkip(deck);
      a.pause();
      a.removeAttribute('src');
      a.load();
      setPaused(true);
    }
  }, [key, src, deferRestored, deckRevision]);

  useEffect(()=>{
    const q=continuous.current;
    if(!q || q.adopting || q.rows[q.index]?.key!==key)return;
    // At the final section canAdvance normally becomes false. Replacing the
    // native source here would require another play gesture on a locked phone.
    if(q.index+1===q.rows.length)return;
    // Respect a new shuffle deal, a removal, repeat or an explicit Play Next.
    if(!canAdvance || repeat!=='off' || q.rows.slice(q.index+1).some((row,i)=>row.key!==continuousNext[i]?.key))
      resetQueue.current(false);
  }, [key, continuousNext, canAdvance, repeat]);

  // A second tap on the same row has the same key and URL. Reuse the paused
  // deck (and its playhead) rather than waiting for a source change that
  // will never happen. A passive render or handoff must never start audio.
  const lastSelection = useRef({playing,src});
  useLayoutEffect(() => {
    const before = lastSelection.current;
    lastSelection.current = {playing,src};
    if (!playing || playing.restored || before.playing === playing || !src ||
        before.src !== src || before.playing?.track.key !== key || (!directAudio() && !rangePlayer.current)) return;
    const a = audio.current;
    if (!a || (!a.paused && !a.error && !(rangePlayer.current && a.readyState < 2))) return;
    playbackSession();
    told(true);
    playedRestored.current = key;
    if (resumeAsQueue(a)) return;
    if (rangePlayer.current) { rangePlayer.current.play(); return; }
    if (a.error) a.load();
    continuous.current?.watch(a);
    let live = true;
    void a.play().catch(() => {
      if (!live) return;
      setLoading(false);
      setPaused(true);
      setErr('Could not start this song. Tap Play to retry.');
    });
    return () => { live = false; };
  }, [playing,src]);

  // The mixing graph is built only once the listener asks for it. Routing an element through Web
  // Audio lasts for that element's life, so an unwanted graph is not worth creating; and both
  // decks must be routed, not just the current one, or the incoming song arrives unprocessed.
  const equalizing = useSyncExternalStore(subscribeEngine, () => eqConfig().on);
  const wantGraph = !native && !directAudio() && (equalizing || mix > 0 || canLocal || vol.value > 1);
  useEffect(() => {
    if (!wantGraph) return;
    attachElement(deckA.current, 'a');
    attachElement(deckB.current, 'b');
    resumeEngine();
  }, [wantGraph]);

  // A song playing inside YouTube's or SoundCloud's own player cannot be processed or blended.
  // Saying so is the difference between an honest control and one that looks broken.
  useEffect(() => {
    setUnprocessable(mode === 'full' || mode === 'embed' ? 'iframe-playback' : null);
  }, [mode]);

  // Cue the next song while this one still plays: an overlap needs both loaded and decoded.
  //
  // Repeating one song is not a next song. Observed on the real app with repeat set to "this
  // song": the mixer cued the next preview and blended twelve audible seconds of it before the
  // repeat branch cancelled the blend and restarted the current song, so the listener heard the
  // next song fade in and then get yanked. The queue still reports a lookahead in that mode, so
  // the player has to be the one to say there is nothing to blend into.
  //
  // And it asks first. A blended-in song keeps playing as the preview it was blended as, so the
  // mixer must never cue a song that has a full version — that song is owed its full version in
  // YouTube's player. The lookahead resolves the next song the same way the player would, and
  // only cues one YouTube knows nothing about.
  const nextKey = upNext[0]?.key ?? null;
  const nextPreview = upNext[0]?.preview ?? null;
  const nextTrack = upNext[0]?.track ?? null;
  const repeatingThis = repeat === 'one' || repeat === 'once' || repeat === 'twice';
  const dj = !native && canAdvance && allowPreload && !repeatingThis && src && src === localSrc ? mix : 0;
  // A manual selection, a changed queue, or turning DJ off must also stop
  // an audible or about-to-start spare. A promoted deck is already current.
  useLayoutEffect(() => {
    const m = mixer.current;
    return () => m?.interrupt();
  }, [key, src, nextKey, dj > 0]);
  // QueuePreparation owns background downloads. The mixer may read an
  // existing file but must not jump a shuffled Next ahead of the queue.
  const nextReady = canLocal && nextTrack && !repeatingThis
    ? String(nextTrack.provider) === 'imported' && nextTrack.url?.startsWith('imported:') ? nextTrack.url : readyLocalUrl(nextTrack)
    : null;
  useEffect(() => {
    if (!native) return;
    const link = nextReady ?? (allowPreload && !repeatingThis && streamableSource(upcomingSource) ? upcomingSource : null);
    engineSend({ op: 'cue', song: nextTrack && link ? engineSong(nextTrack, !!nextReady, link) : null });
    // libraryTick: the next song's download finishing makes it ready to cue.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, key, nextKey, nextReady, repeatingThis, mix, libraryTick, allowPreload, upcomingSource]);
  const cueSource = allowPreload ? nextReady ?? upcomingSource : null;
  // Spend one spare deck on the ordered head while the listener is deciding.
  // Never touch shuffled recommendations, an opt-out, or an account's restored playhead.
  const idleSource = idleHead && !playing && canLocal && allowPreload
    ? readyLocalUrl(idleHead) ?? hubStream(idleHead.key) ?? knownLocalUrl(idleHead) ?? sourceUrlFor(ownVideoId(idleHead)) : null;
  const idleWatch = idleSource && /^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(idleSource) ? idleSource : null;
  const idleKey = idleHead?.key;
  const idleFile = !native && idleSource ? localLibrary.src(idleSource) : null;
  useEffect(() => {
    if (native || !allowPreload || directAudio()) return;
    const resume = () => mixer.current?.retryPreload();
    window.addEventListener('online', resume);
    return () => window.removeEventListener('online', resume);
  }, [native, allowPreload]);
  useEffect(() => {
    if (!native || !idleWatch || localLibrary.status(idleWatch) === 'ready') return;
    engineSend({op:'warmHead', source:idleWatch});
  }, [native, idleWatch]);
  useEffect(() => {
    if (!native && !continuous.current && directAudio() && allowPreload && nextReady && onDeck && !paused && !repeatingThis) {
      return prepareAppleNext(localLibrary.src(nextReady));
    }
  }, [native, allowPreload, nextReady, onDeck, paused, repeatingThis]);
  useEffect(() => {
    if (!native && canLocal && onDeck && !repeatingThis && cueSource && localLibrary.status(cueSource) === 'unknown') {
      void localLibrary.refresh(cueSource);
    }
  }, [native, canLocal, onDeck, repeatingThis, cueSource]);
  useEffect(() => {
    if (native) return;
    if (!allowPreload || directAudio()) {
      void mixer.current?.prepare(null);
      setMixNote(null);
      return;
    }
    if (idleKey && idleSource && (idleFile || (idleWatch && localLibrary.canStream()))) {
      const media = idleFile ?? streamAudioUrl(idleWatch!);
      cuedSources.current.set(idleKey,idleSource);
      if (cuedSources.current.size > 4) cuedSources.current.delete(cuedSources.current.keys().next().value as string);
      void mixer.current?.prepare({key:idleKey,preview:media},true);
      return;
    }
    // Do not discard the cue during the cache probe on a tap.
    if (key && promotedSource && !src && (localStatus === 'unknown' || checkingRecording)) return;
    // Windows can buffer a held file before Next even when blending is off.
    if ((!canLocal && mix <= 0) || !onDeck || !nextKey || repeatingThis) {
      if (!onDeck || (mix <= 0 && !mixer.current?.waitingForSkip)) mixer.current?.cancel();
      else void mixer.current?.prepare(null); // dropping lookahead must not erase this song's entrance
      setMixNote(repeatingThis && mix > 0 ? 'Repeating this song — nothing to blend into.' : null);
      return;
    }
    if (canLocal) {
      // Only one standby deck. Let the current stream start before competing for bandwidth.
      const streamCue = canBufferStream && cueSource && localLibrary.status(cueSource) !== 'ready' &&
        localLibrary.canStream() && streamableSource(cueSource) &&
        /^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(cueSource) ? streamAudioUrl(cueSource) : null;
      // A Docker file is still a network transfer. Let the chosen song
      // reach playing before a second full response can occupy the link.
      const ready = cueSource && (localLibrary.src(cueSource) || streamCue);
      if (window.AirwaveNative?.docker && key && !canBufferStream && loading && (audio.current?.readyState ?? 0)<2 && !holdRestored()) {
        void mixer.current?.prepare(null);
        return;
      }
      if (cueSource && ready) {
        cuedSources.current.set(nextKey, cueSource);
        if (cuedSources.current.size > 4) cuedSources.current.delete(cuedSources.current.keys().next().value as string);
        void mixer.current?.prepare({ key: nextKey, preview: ready }, true);
      } else {
        void mixer.current?.prepare(null);
        setMixNote(cueSource && localLibrary.status(cueSource) === 'running'
          ? 'Downloading the next song for after this one...' : 'Waiting for the next full song in the queue.');
      }
      return;
    }
    // A browser blend promotes a preview to the primary deck. Reserve full versions for playback.
    let live = true;
    const preview = () => { if (live) void mixer.current?.prepare({ key: nextKey, preview: nextPreview }); };
    if (!nextTrack) preview();
    else {
      setMixNote('Checking the next song for a full version...');
      void api.fullSong(nextTrack).then((match) => {
        if (!live) return;
        if (!match.id && !match.url?.startsWith('imported:')) return preview();
        void mixer.current?.prepare(null);
        setMixNote('Next full song is not ready yet. The current song will continue.');
      }).catch(preview);
    }
    return () => { live = false; };
  }, [mix, onDeck, nextKey, nextPreview, cueSource, repeatingThis, canLocal, libraryTick, native, allowPreload, canBufferStream, loading, idleKey, idleWatch, idleFile, idleSource, key, promotedSource, localStatus, checkingRecording, src]);

  const retryPreviewForFullSong = () => {
    if (!playing || !previewPick || !canLocal) return;
    const token = selectedRequest.current;
    if (recovering.current === token) return;
    recovering.current = token;
    const track = playing.track;
    const dead = [...(rejectedSources.current.get(track.key) ?? [])];
    const avoidYouTube = Boolean(ageRejectedSources.current.get(track.key)?.size);
    setLoading(true);
    setErr(null);
    // TRANSPORT-INTENT-001: every answer here can arrive after the listener pressed Pause; the press
    // governs, so a slow lookup never starts a song over a pause.
    const resumePreview = () => {
      const play = stillWanted();
      if (native) { if (play) engineSend({ op: 'play' }); }
      else if (play) {
        resumeEngine();
        void audio.current?.play().catch(() => setErr('This preview could not start.'));
      }
      setLoading(false);
      setPaused(!play);
    };
    void resolveQueueSourceDetailed(track, true, dead, avoidYouTube).then(({ url }) => {
      if (!mounted.current || selectedRequest.current !== token) return;
      if (!url || dead.includes(url)) { resumePreview(); return; }
      const play = stillWanted();
      recoveryPlay.current = play;
      if (native) {
        engineSend({ op: 'load', song: engineSong(track, false, url), positionMs: 0, play, rev: engineRev() });
      }
      setReplacement({ key: track.key, url });
      setRecoveryPreview(null);
      setPaused(!play);
    }).catch(() => {
      if (mounted.current && selectedRequest.current === token) resumePreview();
    }).finally(() => { if (recovering.current === token) recovering.current = null; });
  };
  useEffect(()=>{
    if(!window.AirwaveNative?.docker && !window.AirwaveNative?.desktopHub)return;
    const yieldPlayback=()=>{
      told(false);
      continuous.current?.pause();
      rangePlayer.current?.cancel();
      mixer.current?.finishSkip(mixer.current.active);
      deckA.current?.pause();
      deckB.current?.pause();
      setPaused(true);
    };
    window.addEventListener('jplay-yield-playback',yieldPlayback);
    return ()=>window.removeEventListener('jplay-yield-playback',yieldPlayback);
  },[key]);
  useEffect(()=>{
    if(playing?.handoffAt && playing.restored && !native)setCur(playing.resumeAt??0);
  },[playing?.handoffAt,native]);
  const publishProgress=(a:HTMLAudioElement,seek=false)=>{
    if(!key || !playing || holdRestored() || mode!=='local' || (!window.AirwaveNative?.docker && !window.AirwaveNative?.desktopHub) ||
        key.startsWith('imported:') || a.ended || !Number.isFinite(a.currentTime))return;
    const length=lengthOf(a);
    const duration=Number.isFinite(length)&&length>0?length:playing.track.duration??0;
    const value={key,positionMs:Math.round(seconds(a)*1000),durationMs:Math.round(duration*1000),playing:!a.paused};
    window.dispatchEvent(new CustomEvent('jplay-progress',{detail:{value,seek}}));
  };
  const toggle = () => {
    if (deferRestored) {
      resumeEngine();
      told(true);
      onResumeRestored?.();
      return;
    }
    // NATIVE-TAP-001: Pause must stop playback intent even while a file is opening/downloading.
    // A failed download may be retried on Play, never in place of a Pause command.
    if (native) {
      if (!playing) return;
      if (shownPaused && mode === 'preview' && canLocal) {
        retryPreviewForFullSong();
        return;
      }
      if (shownPaused && canLocal && !linkedStream && (localStatus === 'missing' || (replacement?.key === key && !replacement.url))) {
        recoverSelected(localError ?? 'Source failed', true);
        return;
      }
      // TRANSPORT-INTENT-001: a press still on its way decides — not the last snapshot of the engine
      // (which may have been taken before the previous press reached it, and made two taps send the
      // same command). With none in flight, the tap flips what the listener can see, so Pause still
      // stops the song that is actually sounding while the next one opens (PLAYER-TRUTH-001).
      const pending = pendingPlay();
      const play = pending !== null ? !pending : shownPaused;
      told(play);
      recoveryPlay.current = play;
      if (play) {
        playedRestored.current = key;
        markPlay(playing.track.key, Boolean(importedSource || localStatus === 'ready'));
      }
      engineSend({ op: play ? 'play' : 'pause' });
      setPaused(!play);
      setHeld((h) => h ? { ...h, paused: !play } : h);
      return;
    }
    if (canLocal && mode === 'preview' && audio.current?.paused) {
      retryPreviewForFullSong();
      return;
    }
    if (canLocal && !streamSrc && !browserReady && (localStatus === 'missing' || (replacement?.key === key && !replacement.url))) {
      recoverSelected(localError ?? 'Source failed', true);
      return;
    }
    if (mode === 'full') {
      const p = yt.current;
      if (!p) return;
      if (p.getPlayerState() === 1) p.pauseVideo();
      else p.playVideo();
      return;
    }
    const a = audio.current;
    if (!a || !src) return;
    // A browser only lets an AudioContext run from a gesture, and this is one.
    if (directAudio()) playbackSession();
    else resumeEngine();
    const start = a.paused || (!!rangePlayer.current && (paused || !!a.error));
    told(start);
    if (start) playedRestored.current = key;
    if (start && resumeAsQueue(a)) return;
    if (start && rangePlayer.current) rangePlayer.current.play();
    else if (start) {
      continuous.current?.watch(a);
      void a.play().catch(() => setErr(mode === 'local' ? 'Could not start this song. Tap Play to retry.' : 'This preview could not start.'));
    }
    else { mixer.current?.finishSkip(deck); continuous.current?.pause(); rangePlayer.current?.cancel(); a.pause(); }
  };

  const seek = (s: number) => {
    // Keep the next source preloaded, but reset any entrance automation on the current song.
    mixer.current?.seeked();
    if (native) {
      seekPending.current = { key, at: s, until: performance.now() + 750 };
      engineSend({ op: 'seek', positionMs: Math.round(Math.max(0, s) * 1000) });
    }
    else if (mode === 'full') yt.current?.seekTo(s, true);
    else if (audio.current) audio.current.currentTime = s + (continuous.current?.offset ?? 0);
    meter.current.seeked(s);
    setCur(s);
    if (mediaNativeAvailable()) pushMediaState({ positionMs: Math.round(Math.max(0, s) * 1000) });
  };

  // A song that plays to its end counts as listened; then the next one starts. A second end of the
  // same playback instance is one replay; beyond that, loops teach nothing new and record nothing.
  /**
   * A song that played to its end counts as listened (first end) or replayed (second end).
   * [engineHeard] is what the Android engine heard of it, in seconds: this page may have been asleep
   * or opened part-way through, so its own meter can be short of what the listener heard.
   */
  const recordEnd = (engineHeard = 0) => {
    // The place is spent: this song finished, so reopening the app must not return to it.
    clearResume();
    savedAt.current = 0;
    const duration = dur > 0 ? Math.round(dur) : playing?.track.duration ?? null;
    const l = Math.max(meter.current.listened, engineHeard);
    const coverage = Math.max(meter.current.coverage, Math.min(engineHeard, duration ?? engineHeard));
    const medium = mode === 'full' || mode === 'local' ? 'full' : 'preview';
    if (playing && l >= COMPLETE_S && qualifiesCompletion(medium, coverage, duration)) {
      const meta: ListenTelemetry = {
        instance: instance.current,
        medium,
        duration,
        coverage,
      };
      const n = ++endsThisInstance.current;
      if (n === 1) onListen('complete', playing.track, l, meta);
      else if (n === 2) onListen('replay', playing.track, l, meta);
    }
  };
  reconcile.current=()=>{
    const q=continuous.current,a=audio.current;
    if(!q || !a || !q.durations.length || q.adopting || a.seeking)return false;
    const point=section(q.durations,a.currentTime);
    if(point.index===q.index)return false;
    if(point.index>q.index)recordEnd();
    q.index=point.index;
    q.offset=point.offset;
    q.adopting=q.rows[point.index]!.key;
    mediaAction(()=>onPickUpNext(q.adopting));
    return true;
  };
  onEndRef.current = async (engineHeard?: number) => {
    recordEnd(engineHeard);
    if (repeatRef.current === 'one' || repeatRef.current === 'once' || repeatRef.current === 'twice') {
      // REPEAT-COUNT-001: this page is the one starting the extra play, so it counts it down. An
      // engine that loops by itself (Android) reports 'repeat' instead and never reaches here.
      const remaining = consumeRepeat(repeatRef.current);
      if (remaining !== repeatRef.current) { repeatRef.current = remaining; onRepeatConsumed?.(remaining); }
      // Repeating this song means there is no next song to blend into.
      mixer.current?.cancel();
      // Play this song again. The next end of the same playback counts as a replay (see above), not a new listen.
      meter.current.seeked(0);
      ended.current = false;
      setCur(0);
      if (native) {
        // The engine has ended this song; play starts it again from the top.
        engineSend({ op: 'play' });
      } else if (mode === 'full') {
        yt.current?.seekTo(0, true);
        yt.current?.playVideo();
      } else if (audio.current) {
        audio.current.currentTime = continuous.current?.offset ?? 0;
        if (rangePlayer.current) rangePlayer.current.play();
        else void audio.current.play().catch(() => setPaused(true));
      }
      return;
    }
    // If a blend ran, the next song is already playing on the other deck. Hand the deck over so
    // the load effect leaves it running instead of restarting it from zero.
    const endedKey = keyRef.current;
    const blended = native || directAudio() || !canAdvance ? null : await mixer.current?.handoff(mix) ?? null;
    if (keyRef.current !== endedKey) return; // a manual skip won while play() was pending
    if (blended) {
      promoted.current = blended.key;
      // Remember before onNext: the re-render that makes this song current happens immediately,
      // and it must already know not to look the song up or reload it.
      previewOnly.current.add(blended.key);
      if (previewOnly.current.size > 8) previewOnly.current.delete(previewOnly.current.values().next().value as string);
      ended.current = false;
      setDeck(blended.deck);
    }
    if (canAdvance) onNext();
    else {
      if (blended) mixer.current?.cancel();
      else if (endedKey) waitingAfter.current = { key: endedKey, at: Date.now() };
    }
  };

  const next = () => {
    // Stop any transition in progress, but keep a paused local cue for the selection above.
    if (canLocal) mixer.current?.seeked();
    else mixer.current?.cancel();
    // WP3 (A3): every way a Next press ends a song is recorded (skip / partial / complete), not only 2..12 s.
    if (playing && hasSound && !ended.current) {
      const medium = mode === 'full' || mode === 'local' ? 'full' : 'preview';
      const duration = dur > 0 ? Math.round(dur) : playing.track.duration ?? null;
      // LISTEN-NEXT-NATIVE-001: on Android the engine, not this page, played the song; its position is what the
      // listener heard. Without this a Next near the end of a song heard in full was recorded as a skip, and three
      // skips of one song rest it for thirty days.
      const engineNow = native && engineState()?.id === playing.track.key ? engineState() : null;
      const heard = heardForNext({ listened: meter.current.listened, coverage: meter.current.coverage }, engineNow, duration);
      const kind = classifyNext(heard.listened, heard.coverage, duration, medium);
      if (kind) onListen(kind, playing.track, heard.listened, { instance: instance.current, medium, duration, coverage: heard.coverage });
    }
    onNext(true);
  };
  // SHUFFLE-ONCE-001: a song found or made ready after the last one played out starts by itself, unless the listener has
  // picked something meanwhile or it has been more than half an hour.
  useEffect(() => {
    const w = waitingAfter.current;
    if (!w) return;
    if (w.key !== key || Date.now() - w.at > WAIT_NEXT_MS) { waitingAfter.current = null; return; }
    if (!canAdvance || !ended.current) return;
    waitingAfter.current = null;
    onNext();
  }, [canAdvance, key]);
  // The catalogue may hang or retry independently of playback. Only a queue
  // advance with a real successor can hand off. Never replace a tapped song.
  // Keep the deadline stable across queue refreshes and player heartbeats.
  const readyAdvance = useRef(onReadyAdvance);
  readyAdvance.current = onReadyAdvance;
  const waitingAdvance = !keepOrder && playing?.advance && onReadyAdvance && canAdvance && canLocal &&
    repeat === 'off' && !holdRestored() && !localSource && !videoId && !importedSource &&
    (checkingRecording || needsLookup) ? key : null;
  useEffect(() => {
    if (!waitingAdvance) return;
    const selection = selectedRequest.current;
    const timer = window.setTimeout(() => {
      if (selectedRequest.current !== selection || pendingPlay() === false ||
          deckReport.current?.state === 'playing') return;
      const st = native ? engineState() : null;
      if (st && (st.id !== waitingAdvance || !st.playWhenReady || st.playing ||
          (st.sounding === waitingAdvance && st.soundingPlaying))) return;
      readyAdvance.current?.();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [waitingAdvance, native]);

  // PREVIEW-FALLBACK-001: a song no platform can supply — not in full, and with no preview clip
  // either — is skipped rather than dead-ended (owner: "if a song really cant be played or found on
  // any platform just skip to next track"). Only where the app has nowhere else to go, guarded per
  // song, so a run of unavailable songs cannot skip-storm.
  const unavailableKey = !keepOrder && !waitingAdvance && !holdRestored() && canLocal && lookedUp && !videoId &&
    !foundSource && !localSource && !rescue && !importedSource && repeat === 'off' &&
    (playing?.advance || (!previewSrc && !found?.failure) || (window.AirwaveNative?.docker && found?.failure && playReady))
    ? key : null;
  const skippedUnavailable = useRef(new Set<string>());
  // `onNext` is a fresh prop each render, so hold it in a ref: depending on it would restart (and
  // clear) the timer on every re-render — during playback that is several times a second, and the
  // skip would never fire.
  const skipNext = useRef(onNext);
  skipNext.current = onNext;
  useEffect(() => {
    if (!canAdvance || !unavailableKey || skippedUnavailable.current.has(unavailableKey)) return;
    const t = setTimeout(() => {
      const st = native ? engineState() : null;
      if (pendingPlay() === false || (st && (st.id !== unavailableKey || !st.playWhenReady || st.playing))) return;
      skippedUnavailable.current.add(unavailableKey);
      skipNext.current();
    }, 1200);
    return () => clearTimeout(t);
  }, [canAdvance, unavailableKey, native]);
  // PLAYER-SWIPE-001: on the phone's player, swipe the song left for the next one, right for the previous.
  const swipe = usePlayerSwipe({ onNext: next, onPrev, canNext, canPrev, enabled: Boolean(docked && playing) });

  // PLAYER-TRUTH-001: what is sounding is what is shown; the chosen song shows as loading next.
  const heldShown = native && held && held.track.key !== key ? held : null;
  const t = heldShown?.track ?? playing?.track;
  // CURRENT-PRIMARY-001: lookahead is supplementary; never use it as current metadata.
  const upcoming: UpNext | undefined = heldShown && playing
    ? { key: playing.track.key, title: playing.track.title, artist: artistOf(playing.track), artwork: playing.track.artwork ?? null, track: playing.track }
    : repeatingThis ? undefined : upNext.find((u) => u.key !== t?.key);
  const upcomingUrl = upcoming ? cuedSources.current.get(upcoming.key) ?? (upcoming.track ? readyLocalUrl(upcoming.track) : null) ?? upcomingSource : null;
  const upcomingState = upcomingUrl ? localLibrary.status(upcomingUrl) : 'idle';
  const loadingNext = Boolean(heldShown) || upcomingState === 'running' || /^(Preparing|Downloading|Waiting for the next)/i.test(mixNote ?? '');
  const shownPaused = heldShown ? heldShown.paused : paused;
  useLayoutEffect(() => {
    if (!rowTransport) return;
    const controllable = t && !playReady && !err && (!playing?.restored || !shownPaused) &&
      (native || heldShown || (mode === 'full' ? ytReady : !!src));
    rowTransport.publish(controllable && t ? {key:t.key, list:transportList ?? null, paused:shownPaused, toggle} : null);
  });
  useLayoutEffect(() => () => rowTransport?.publish(null), [rowTransport]);
  const shuffleBtn = (
    <button
      className={classNames('tbtn', 'tbtn--mode', shuffle && 'is-on')}
      type="button"
      onClick={onShuffle}
      aria-pressed={shuffle}
      aria-label="Shuffle"
      title={shuffle ? 'Turn off shuffle' : 'Turn on shuffle'}
    >
      <ShuffleGlyph size={16} />
    </button>
  );
  const prevBtn = (
    <button className="tbtn" type="button" onClick={onPrev} disabled={!canPrev} aria-label="Previous song">
      <Glyph name="previous" size={16} />
    </button>
  );
  const playBtn = (
    <button
      className="tbtn tbtn--main"
      type="button"
      onClick={playReady ?? toggle}
      disabled={playReady || deferRestored ? false : native ? !playing : heldShown ? false : mode === 'full' ? !ytReady : !src && !(canLocal && localSource && localStatus === 'missing')}
      aria-label={playReady ? 'Play first ready song' : !native && !heldShown && canLocal && localSource && localStatus === 'missing' ? 'Retry full-song download' : shownPaused ? 'Play' : 'Pause'}
      title={playReady ? 'Play first ready song' : deferRestored ? 'Resume playback' : hasSound ? undefined : localError ?? (lookingUp ? 'Finding the full song…' : 'Waiting for a local full song')}
    >
      <Glyph name={playReady || shownPaused ? 'play' : 'pause'} size={18} />
    </button>
  );
  const nextBtn = (
    <button className="tbtn" type="button" onClick={next} disabled={!canNext} aria-label="Next song">
      <Glyph name="next" size={16} />
    </button>
  );
  const repeatBtn = (
    <button
      className={classNames('tbtn', 'tbtn--mode', repeat !== 'off' && 'is-on')}
      type="button"
      onClick={onRepeat}
      data-repeat={repeat}
      aria-label={repeat === 'once' ? 'Repeat song: 1 extra play' : repeat === 'twice' ? 'Repeat song: 2 extra plays' : repeat === 'one' ? 'Repeat song: infinite plays' : 'Repeat song: off'}
      title={repeat === 'once' ? 'Play this song once more, then continue' : repeat === 'twice' ? 'Play this song twice more, then continue' : repeat === 'one' ? 'Repeat this song forever' : 'Do not repeat this song'}
    >
      <RepeatGlyph mode={repeat} size={22} />
    </button>
  );
  const transport = (
    <div className="transport" role="group" aria-label="Playback">
      {shuffleBtn}{prevBtn}{playBtn}{nextBtn}{repeatBtn}
    </div>
  );

  const total = heldShown ? heldShown.dur : dur || playing?.track.duration || (mode === 'preview' ? 30 : 0);
  const seekDisabled = Boolean(heldShown) || !hasSound || total <= 0 || (mode === 'full' && !ytReady);
  /*
   * NP-ALWAYS-001: the bar belongs to the song, not to whether this app can play it. A strip with
   * no bar read as broken; a bar at 0:00 that cannot be dragged, with the reason in words under
   * it, reads as what it is.
   */
  const progress = playing ? (
    <Playhead clock={clock}>{cur => {
      const shownCur = heldShown ? heldShown.cur : scrub?.key === key && scrub ? scrub.value : cur;
      return (
    <div className="prog">
      <span className="prog__t">{fmtDuration(shownCur) || '0:00'}</span>
      <input
        className="prog__bar"
        type="range"
        min={0}
        max={total || 1}
        step={0.1}
        value={Math.min(shownCur, total || 1)}
        disabled={seekDisabled}
        aria-label={mode === 'preview' ? 'Position in the preview' : 'Position in the song'}
        aria-valuetext={`${fmtDuration(shownCur) || '0:00'} of ${fmtDuration(total) || '0:00'}`}
        style={{ ['--pct' as string]: `${total ? Math.min(100, Math.max(0, (shownCur / total) * 100)) : 0}%` }}
        onPointerDown={(e) => {
          if (e.button !== 0 || drag.current) return;
          drag.current = { pointer: e.pointerId, key, changed: false };
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setScrub({ key, value: Number(e.currentTarget.value) });
        }}
        onChange={(e) => {
          const value = Number(e.currentTarget.value);
          if (drag.current?.key === key && drag.current) {
            drag.current.changed = true;
            setScrub({ key, value });
          } else seek(value); // keyboard and assistive input do not send pointer events
        }}
        onPointerUp={(e) => {
          if (drag.current?.pointer !== e.pointerId || !drag.current) return;
          const commit = drag.current.changed && drag.current.key === key && !seekDisabled;
          const value = Number(e.currentTarget.value);
          clearScrub();
          if (commit) seek(value);
        }}
        onPointerCancel={clearScrub}
        onLostPointerCapture={clearScrub}
        onBlur={clearScrub}
      />
      <span className="prog__t">{fmtDuration(total || null)}</span>
    </div>
      );
    }}</Playhead>
  ) : null;

  // VOLUME-SETTINGS-001: the control is at the top of Settings; it is told how high this source can go, and when
  // the source keeps its own volume.
  const volumeBlocked = Boolean(playing) && (mode === 'embed' || mode === 'none');
  useEffect(() => {
    volumeStore.setLimits(canBoost ? VOLUME_MAX : 1, volumeBlocked ? 'SoundCloud’s player has its own volume control.' : '');
    return () => volumeStore.setLimits(VOLUME_MAX, '');
  }, [canBoost, volumeBlocked]);
  // PLAYER-ARTIST-HEART-001 (owner, 2026-11-22): in the volume's place, "a button and icon to heart the current
  // playing artist on the song and add them to your listening algorithim".
  const artistHeart = playing ? <PlayingArtistHeart artists={artistNamesOf(playing.track, playing.track.artist ?? '')} /> : null;

  // What the mixer is doing, in the listener's words — and it takes the *place* of the preview
  // note rather than stacking under it. Two grey lines under the artist made the strip forty
  // pixels taller and read as clutter; and while the mixer is on, a preview is playing *because*
  // of the mixer, so "no full version was found" would be the wrong explanation anyway.
  // No glyph: a 12px shuffle mark read as a stray "x" beside the sentence.
  // In the Android app the note follows from what the engine has been given, and a blend is what
  // the engine says it is doing; elsewhere the page's own mixer sets both.
  const nativeNote = !native || mix <= 0 ? null
    : repeatingThis ? 'Repeating this song — nothing to blend into.'
    : nextTrack && !nextReady ? 'Downloading the next song so it can be blended in…'
    : null;
  const note = native ? nativeNote : mixNote;
  const blending = native ? Boolean(playing && mix > 0 && engineBlend) : playing && mix > 0 && onDeck && Boolean(mixNote);

  // A failure must stay visible after the engine pauses on it (0:00/Pause with no explanation is
  // the worst case): the bad note outranks the "only while playing" rule; other notes still hide.
  // PREVIEW-FALLBACK-004: except once a preview is playing — then the engine's error belongs to the
  // source that was replaced, and leaving it up showed a raw downloader message over the music.
  // On the phone the native player may still be waiting for a source when
  // the catalogue has already answered. A playing native deck takes priority.
  const nativeState = native ? engineState() : null;
  const lookupMiss = recovering.current !== selectedRequest.current && !heldShown && !deferRestored && canLocal && !pending && !hasSound && !localSource &&
    needsLookup && lookedUp && !found?.id && !found?.url && !importedSource &&
    !(nativeState?.id === key && (nativeState?.playing || nativeState?.soundingPlaying));
  const searchOffered = !heldShown && !deferRestored && !importedSource && !pending && !hasSound &&
    (unavailable || lookupMiss || exhaustedRecovery.current === selectedRequest.current);
  const status = deferRestored ? null : lookupMiss ? (
    <p className="np__note np__note--bad" role="status">
      <Glyph name="warning" size={12} /> {found?.failure === 'timeout' ? 'Song lookup timed out.'
        : found?.failure === 'request' ? 'Couldn’t complete the song lookup.'
        : window.AirwaveNative?.docker ? 'No playable file in your library.' : 'No full recording matched this song.'}
      {playReady && ' Press Play for the first ready song.'}
    </p>
  ) : err && !recoveryPreviewUrl ? (
    <p className="np__note np__note--bad" role="status">
      <Glyph name="warning" size={12} /> {err}
    </p>
  ) : !playing ? null : native && previewPick ? (
    <p className="np__note" role="status">
      {`Preview from ${previewFrom === 'apple' ? 'Apple Music' : 'Deezer'}${loading ? ' — loading…' : ': no full version could be played.'}`}
    </p>
  ) : linkedStream && !localError && (!streaming || dockerStreamKey === key) ? (
    <p className="np__note vh">{streaming ? 'Streaming from jPlay' : 'Ready to stream from jPlay'}</p>
  ) : pending ? (
    <p className="np__note vh">
      {askingLocal ? 'Loading the full song…' : fetchingLocal ? 'Downloading the full song to the player…' : 'Finding the full song…'}
    </p>
  ) : mode === 'full' ? (
    <p className="np__note vh">
      {loading ? 'Loading the full song…' : localStatus === 'running' ? 'Full song in YouTube’s player while this app downloads it for the equaliser and mixer.' : 'Full song, played by YouTube’s own player.'}
    </p>
  ) : blending ? (
    <p className="np__note np__note--mix vh" aria-live="polite">{note}</p>
  ) : mode === 'local' && streaming ? (
    <p className="np__note vh">{loading ? 'Starting the full song from its source…' : localStatus === 'ready' ? 'Full song from its source — through the equaliser and mixer. Download finished.' : 'Full song, streaming from its source while it downloads — through the equaliser and mixer.'}</p>
  ) : mode === 'local' ? (
    <p className="np__note vh">{loading ? 'Loading the full song…' : importedSource ? 'Full local file — through the equaliser and mixer.' : 'Full song, downloaded — through the equaliser and mixer.'}</p>
  ) : src ? (
    <p className="np__note vh">
      {loading ? 'Loading the preview…' : badVideo && !recoveryPreviewUrl ? `Preview from ${previewFrom === 'apple' ? 'Apple Music' : 'Deezer'}: YouTube won’t play the full song here.` : `Preview from ${previewFrom === 'apple' ? 'Apple Music' : 'Deezer'}: no full version was found on any platform.`}
    </p>
  ) : embed ? (
    <p className="np__note vh">Playing in the {PROVIDER_LABEL[embed.provider]} player. jPlay can’t see its progress or volume, so it records nothing about this listen.</p>
  ) : rescue === null && !canLocal ? (
    <p className="np__note vh">No player here for this song. Open it in its app.</p>
  ) : canLocal ? (
    <p className="np__note np__note--bad">
      <Glyph name="warning" size={12} /> {playReady ? 'This song is unavailable. Press Play to start the first ready song.' : localSource ? `Could not load the full song${localError ? `: ${localError}` : '.'} Press play to retry.` : 'No downloadable full recording was found for this song.'}
    </p>
  ) : (
    <p className="np__note np__note--bad">
      <Glyph name="warning" size={12} /> This song could not be downloaded here. Open it in its app.
    </p>
  );

  // FOLDER-IMPORT-PLAY-001: an imported file has no service page to open; an "imported ↗" link was noise.
  // PLAYER-ONE-SOURCE-001: one platform at a time, cycling through every one the song is on.
  const openLinks = playing && !t?.url?.startsWith('imported:') && (
    <OpenLinkCycle links={playing.playback.open?.length ? playing.playback.open : t?.url ? [{ provider: trackSource(t), label: `Open in ${trackSourceLabel(t)}`, url: t.url }] : []} />
  );

  const syncPlayback = () => queueMicrotask(() => {
    const active = (deckA.current && !deckA.current.paused) ? deckA.current : (deckB.current && !deckB.current.paused) ? deckB.current : null;
    const playingNow = Boolean(active);
    playbackActive(playingNow, playing?.track.title, playing?.track.key);
    // MEDIA-NATIVE-001: keep the native session's play/pause + playhead in step with the deck.
    if (mediaNativeAvailable()) {
      const el = active ?? audio.current;
      pushMediaState({
        playing: playingNow,
        positionMs: Math.round(((el ? seconds(el) : clock.read()) || 0) * 1000),
        durationMs: el && lengthOf(el) > 0 ? Math.round(lengthOf(el) * 1000) : (dur > 0 ? Math.round(dur * 1000) : -1),
      });
    }
    // BROWSER-MEDIA-001: the OS controls' play state and position, on Windows and other browsers.
    if (browserMediaAvailable()) {
      const el = active ?? audio.current;
      applyBrowserMediaState({
        trackKey: key ?? undefined,
        hasTrack: Boolean(playing),
        playing: playingNow,
        positionMs: Math.round(((el ? seconds(el) : clock.read()) || 0) * 1000),
        durationMs: el && lengthOf(el) > 0 ? Math.round(lengthOf(el) * 1000) : (dur > 0 ? Math.round(dur * 1000) : -1),
      });
    }
  });
  useEffect(() => () => playbackActive(false), []);
  useEffect(() => {
    if (!native) return;
    return subscribeEngineState((st) => onEngineRef.current(st));
  }, [native]);
  // PLAY-IN-ORDER-001 (phone, 0.20.63): a Play/Pause intent belongs to the song it was pressed on. Left set, a Pause
  // pressed on one song made the next song's late file load paused, and it sat silent (declared before the revive below
  // so a change of song clears it first).
  useEffect(() => { recoveryPlay.current = null; }, [key]);
  // The engine is waiting for this song: hand it the download link as soon as the page learns it
  // (a lookup can find it after the song was chosen), and again once the file is held. The service
  // also watches for the file itself, because this page may be asleep when it lands.
  const heldNow = Boolean(src);
  useEffect(() => {
    if (!native || !playing || !localSource || recoveryResolved?.key === key) return;
    const st = engineState();
    if (st && st.id !== key) return;
    // A failed streaming lookup stops waiting, but its independent full-file download can still
    // finish. That file must revive this selection, preserving the listener's Play/Pause intent.
    if (!st?.waiting && !((heldNow || missingLink.current === selectedRequest.current) && st?.error) && replacement?.key !== key) return;
    missingLink.current = null;
    engineSend({ op: 'load', song: engineSong(playing.track, heldNow, mode === 'preview' && previewPick ? previewPick : localSource), positionMs: st?.positionMs ?? 0, play: recoveryPlay.current ?? st?.playWhenReady ?? true, rev: engineRev() });
    recoveryPlay.current = null;
    // PREVIEW-FALLBACK-001: `previewPick` is a dependency so the arrival of a preview clip re-sends
    // the load with that link — without it the engine keeps the dead YouTube source it was given
    // before the recovery pass answered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, key, localSource, heldNow, previewPick, recoveryResolved, linkRequested]);
  // PREVIEW-FALLBACK-001: when a track turns out to exist only as a public preview clip, hand the
  // engine that clip. Without this the phone keeps the age-gated YouTube source it was given before
  // the recovery pass answered, and the listener hears nothing at all.
  const previewSent = useRef<string | null>(null);
  useEffect(() => {
    if (!native || !playing) return;
    if (recovering.current === selectedRequest.current || (recoveryResolved?.key === key && recoveryResolved.url)) return;
    if (mode !== 'preview' || !previewPick) { previewSent.current = null; return; }
    const tag = key + '|' + previewPick;
    if (previewSent.current === tag) return;
    previewSent.current = tag;
    engineSend({ op: 'load', song: engineSong(playing.track, true, previewPick), positionMs: 0, play: stillWanted(), rev: engineRev() });
  }, [native, playing, mode, previewPick, localSource, replacement, recoveryResolved, key]);
  // The engine's sound follows this app's controls: the EQ, the mixer, how much of each song plays
  // before it blends, and the volume.
  useEffect(() => {
    if (!native) return;
    // EQ-RESTORE-001: never the blank defaults this page holds before the saved settings load; the engine has the saved sound already.
    const push = () => { if (savedSettingsApplied()) engineSend({ op: 'settings', eq: eqConfig(), mix: mixSlider(), playThrough: playThrough() }); };
    push();
    return subscribeEngine(push);
  }, [native]);
  useEffect(() => {
    if (native) engineSend({ op: 'settings', volume: isSilent(vol) ? 0 : vol.value });
  }, [native, vol]);
  // SPEAKER-QUIET-002: the engine applies the reduction at its one master gain, and saves the switch for a car start.
  useEffect(() => {
    if (native) engineSend({ op: 'settings', speakerQuiet: speakerQuiet, speakerSilent: speakerSilent });
  }, [native, speakerQuiet, speakerSilent]);
  // MEDIA-NATIVE-001: the lock screen, Bluetooth and Android Auto drive play/pause/seek through here.
  useEffect(() => {
    if (!mediaNativeAvailable()) return;
    const isPlayingNow = () => native ? !paused : mode === 'full' ? yt.current?.getPlayerState() === 1 : Boolean(audio.current && !audio.current.paused);
    setMediaHandlers({
      play: () => { if (!isPlayingNow()) toggle(); },
      pause: () => { if (isPlayingNow()) toggle(); },
      seek: (ms) => seek(Math.max(0, ms) / 1000),
      volume: (v) => volumeStore.set(v),
    });
  });
  // BROWSER-MEDIA-001: play/pause/seek from the OS controls, on Windows and other browsers.
  useEffect(() => {
    if (!browserMediaAvailable()) return;
    const isPlayingNow = () => native ? !paused : mode === 'full' ? yt.current?.getPlayerState() === 1 : Boolean(audio.current && !audio.current.paused);
    setBrowserMediaHandlers({
      beforeAction: () => { reconcile.current(); },
      play: () => { if (!isPlayingNow()) toggle(); },
      pause: () => { if (isPlayingNow()) toggle(); },
      seek: (ms) => seek(Math.max(0, ms) / 1000),
      // The live playhead, read at key-press time (the published positionMs can lag up to a second).
      getPositionMs: () => (native || mode === 'full' || !audio.current ? undefined : seconds(audio.current) * 1000),
    });
  });
  /**
   * RESUME-001. The OS can tear this page down without warning (Android recreates the Activity
   * under memory pressure, and closing the Windows window ends the page), so the listener's place
   * is written down as they listen rather than on the way out: an `unload` handler is not
   * guaranteed to run, and on Android it usually does not. Throttled to once every few seconds —
   * `timeupdate` fires about four times a second and this is only a place marker.
   *
   * Only a full local song is worth resuming: a 30-second preview has no place to return to.
   */
  const noteResume = (t: number, duration: number) => {
    if (mode !== 'local' || !playing) return;
    if (t - savedAt.current < 2 && savedAt.current <= t) return;
    savedAt.current = t;
    writeResume(playing.track, playing.playback, t, duration, Date.now(), true);
  };
  /**
   * What the engine reports, about the song this page has current. Position drives the progress
   * bar, the listen meter and the resume point exactly as the <audio> deck's timeupdate does on
   * Windows; an event is something the engine did itself (a song ended, a blend finished).
   */
  useEffect(() => {
    onEngineRef.current = (st) => {
      if (st.id === key && (st.waiting || st.error) && missingLink.current === selectedRequest.current) {
        setLinkRequested(selectedRequest.current);
      }
      const failure = st.sourceFailure;
      // PREVIEW-FALLBACK-003: the engine knows which link it was actually playing, and that link is
      // not always the one this page holds — after a refusal the page may still be pointing at the
      // gated source while the engine has moved on to a SoundCloud candidate. Requiring the two to be
      // equal meant that failure was never answered, so nothing replaced it and no preview followed.
      if (failure && failure.sequence > failureSequence.current && failure.id === key && st.id === key) {
        failureSequence.current = failure.sequence;
        recoverSelected(failure.reason === 'age_verification' ? 'Sign in to confirm your age' : st.error ?? 'Source failed', true, failure.url ?? null);
      } else if (st.error && localError && !st.playing && !st.buffering && st.id === key) {
        // PREVIEW-FALLBACK-005: not every dead source arrives as a sourceFailure — a stream a provider
        // refuses or a format it cannot fetch is a plain error. It only means the song is finished when
        // the download failed too (`localError`); while a file could still land, the engine's error is
        // answered by that file's arrival (STREAM-DL-001), never by a search.
        const tag = `${key}\n${st.error}`;
        if (engineErrorSeen.current !== tag) {
          engineErrorSeen.current = tag;
          recoverSelected(st.error, true, null);
        }
      }

      setDockerStreamKey(st.fromHub && st.id ? st.id : null);
      setEngineOpening(st.openingStream && st.id ? st.id : null);
      setEngineStreams(st.streaming && st.id ? st.id : null);
      const ev = st.event;
      if (ev && markEngineEvent(ev.seq)) {
        const forward = ev.cause === 'next' || ev.cause === 'end' || ev.cause === 'blend';
        if (ev.from.id === key) {
          const heard = ev.from.heardMs / 1000;
          if (ev.cause === 'repeat') {
            // Repeat-one looped inside the engine: the next end of this playback is a replay.
            recordEnd(heard);
            meter.current.seeked(0);
          } else if (ev.cause === 'end' && !ev.advanced) {
            // Played out, and the engine waits for this page to choose what follows.
            ended.current = true;
            setPaused(true);
            onEndRef.current(heard);
          } else if (ev.advanced) {
            // The engine already moved on to the song this page cued: record this one, then follow.
            if (ev.cause === 'end' || ev.cause === 'blend') recordEnd(heard);
            if (st.id) onPickUpNext(st.id, forward);
          }
        } else if (ev.advanced && st.id && st.id !== key) onPickUpNext(st.id, forward);
      }
      if (!st.id || st.id !== key) return;
      // PLAYER-TRUTH-001: until the chosen song sounds, show the song the listener is actually hearing.
      const before = soundingTrackRef.current;
      const pending = pendingPlay();
      const h = heldOverKey(st, key, before?.key ?? null);
      if (h && before) {
        // TRANSPORT-INTENT-001: the outgoing song's flag is the button's flag too, so a snapshot taken
        // before the press reached the engine must not flip it back while that press is in flight.
        const stale = pending !== null && st.soundingPlaying !== pending;
        setHeld((prev) => ({ track: before, cur: (st.soundingMs ?? 0) / 1000, dur: (st.soundingDurMs ?? 0) > 0 ? st.soundingDurMs! / 1000 : before.duration ?? 0, paused: stale ? prev?.paused ?? !st.soundingPlaying : !st.soundingPlaying }));
        return;
      }
      setHeld((x) => (x ? null : x));
      if (key && st.sounding === key && st.soundingPlaying && !st.buffering) {
        markSound(key, !!st.streaming);
        logSound();
      }
      if (st.sounding === key && playing) soundingTrackRef.current = playing.track;
      const c = st.positionMs / 1000;
      const d = st.durationMs > 0 ? st.durationMs / 1000 : 0;
      // A song that played out shows Play, as the <audio> deck does; pressing it starts it again.
      const recoveryExhausted = exhaustedRecovery.current === selectedRequest.current;
      // TRANSPORT-INTENT-001: a report the engine sampled before the press reached it must not redraw
      // the button as the state the listener just left. The first report that agrees settles it.
      if (pending === null || st.playWhenReady === pending) {
        if (pending !== null) settled(pending);
        setPaused(recoveryExhausted || !st.playWhenReady || st.ended);
      }
      setLoading(st.buffering);
      if (!recoveryExhausted) setErr(st.error);
      if (d > 0) setDur(d);
      // Reports already in the bridge can still describe the pre-seek position.
      const pendingSeek = seekPending.current;
      if (pendingSeek?.key === key && performance.now() < pendingSeek.until && Math.abs(c - pendingSeek.at) > 1) return;
      seekPending.current = null;
      setCur(c);
      measureListen(c, st.playing && !st.buffering);
      if (st.playing) noteResume(c, d);
      setEngineBlend(st.blending ?? null);
    };
  });
  return (
    <section className={classNames('np', docked ? 'np--docked' : 'np--panel', !playing && 'is-empty', !!playing && !!upcoming && 'has-upcoming')} aria-label="Now playing">
      {/*
        Two permanent decks. They are never keyed or conditionally rendered, because a
        MediaElementAudioSourceNode can be created once per element for the page's lifetime: a
        remounted element would lose its place in the mixing graph and go silent.

        crossOrigin must be set here, in the markup, before any src is assigned. Routing a
        cross-origin element that did not opt in through Web Audio produces permanent silence, not
        an error. Deezer's preview CDN answers with Access-Control-Allow-Origin: *.

        Only the current deck drives the UI. The other one is either idle or mid-blend, and its
        time updates must not move the progress bar or the listen meter.
      */}
      {(['a', 'b'] as const).map((id) => (
        <audio
          key={id}
          ref={id === 'a' ? deckA : deckB}
          playsInline
          preload="none"
          crossOrigin={directAudio() && appleTouch() ? undefined : 'anonymous'}
          data-deck={id}
          onPlay={e => { if (id === deck) {
            if (window.AirwaveNative?.docker && e.currentTarget.paused) return;
            playbackSession();
            if(!e.currentTarget.paused)continuous.current?.watch(e.currentTarget);
            setPaused(false);
          } syncPlayback(); }}
          onPlaying={(e) => {
            if (id !== deck) return;
            if (window.AirwaveNative?.docker && (e.currentTarget.paused || e.currentTarget.ended || e.currentTarget.error)) return;
            if (mixer.current?.waitingForSkip && (e.currentTarget.paused || e.currentTarget.readyState < 2)) return;
            soundingDeck.current = id;
            mixer.current?.finishSkip(id);
            reportDeck(e.currentTarget,'playing');
            rangePlayer.current?.playing();
            if (rangePlayer.current || window.AirwaveNative?.docker) setPaused(false);
            if (directAudio() || rangePlayer.current) setErr(null);
            publishProgress(e.currentTarget);
            logSound();
            if (key && mode === 'local') markSound(key, !!streamSrc);
            setSoundingFile(localSrc && !streamSrc ? key : null);
            setLoading(false);
            // STREAM-DL-001: once the stream sounds, it is this song's source to the end.
            if (streamSrc && (streamNow?.hls || e.currentTarget.src.endsWith(streamSrc)) && key && !streamNow?.started) setStreamOf({ key, url: streamSrc, started: true, failed: false, hls: streamNow?.hls });
          }}
          onPause={e => { if (id === deck) {
            if ((rangePlayer.current || continuous.current) && !e.currentTarget.paused) return;
            if (e.currentTarget.paused && !e.currentTarget.ended) { mixer.current?.finishSkip(id); mixer.current?.interrupt(); }
            reportDeck(e.currentTarget,'paused');
            if(!e.currentTarget.error && !e.currentTarget.ended)continuous.current?.pause();
            rangePlayer.current?.pause();
            setPaused(true);
            publishProgress(e.currentTarget);
            if(playing && mode==='local' && !holdRestored() && !e.currentTarget.ended)
              writeResume(playing.track,playing.playback,seconds(e.currentTarget),lengthOf(e.currentTarget),Date.now(),true);
          } syncPlayback(); }}
          onWaiting={e => {
            if (id === deck || mixer.current?.overlapping) mixer.current?.interrupt();
            if (id === deck) {
            if (window.AirwaveNative?.docker && (e.currentTarget.paused || e.currentTarget.ended || e.currentTarget.error)) return;
            reportDeck(e.currentTarget,'buffering');
            if(!e.currentTarget.paused)continuous.current?.watch(e.currentTarget);
            rangePlayer.current?.waiting(); setLoading(true);
          } }}
          onStalled={e => { if (id === deck) {
            if(!e.currentTarget.paused)continuous.current?.watch(e.currentTarget);
            rangePlayer.current?.waiting();
          } }}
          onLoadedMetadata={(e) => id === deck && setDur(lengthOf(e.currentTarget) || 0)}
          onTimeUpdate={(e) => {
            const a = e.currentTarget;
            if (id !== deck) return;
            if(reconcile.current())return;
            const last = deckReport.current;
            if (last?.state === 'buffering' && last.src === a.src && a.currentTime >= 1 && a.currentTime - last.at >= 0.25) resumed(a);
            const position=seconds(a),length=lengthOf(a);
            if (!reportedClock.current && directAudio() && !a.paused && !a.seeking && position>=0.25) {
              reportedClock.current=true;
              logEvent('playback','progress',Math.round(position*1000),continuous.current?2:1,Number(document.hidden));
            }
            measureListen(position, !a.paused && !a.seeking);
            setCur(position);
            // BROWSER-MEDIA-POS-001: the OS sessions need the playhead as it moves, not only on play/pause/ended
            // (the Previous key restarts a song only when the published position is past 3 s). About once a second.
            const now = Date.now();
            if (now - lastPosPush.current >= 1000) {
              lastPosPush.current = now;
              if(!a.paused)publishProgress(a);
              const positionMs = Math.round((position || 0) * 1000);
              const durationMs = length > 0 ? Math.round(length * 1000) : (dur > 0 ? Math.round(dur * 1000) : -1);
              if (browserMediaAvailable()) applyBrowserMediaState({ trackKey:key ?? undefined, hasTrack: Boolean(playing), playing: !a.paused, positionMs, durationMs });
              if (mediaNativeAvailable()) pushMediaState({ positionMs, durationMs, playing: !a.paused });
            }
            noteResume(position, length || 0);
            // The blend has to begin before this song ends, so it is driven from the playhead.
            if (!native && !directAudio()) void mixer.current?.tick(dj);
          }}
          onSeeked={(e) => { if(id===deck){
            if (deckReport.current?.state === 'buffering') deckReport.current.at = e.currentTarget.currentTime;
            continuous.current?.seeked(e.currentTarget);
            if(reconcile.current())return;
            meter.current.seeked(seconds(e.currentTarget));
            publishProgress(e.currentTarget,true);
            syncPlayback();
          } }}
          onEnded={(e) => {
            if (id !== deck) return;
            reportDeck(e.currentTarget,'ended');
            const queue = continuous.current;
            reconcile.current();
            // An HLS prefix can end at the exact start of the next measured
            // section. Reconciliation already selected it. Calling Next again
            // would skip it, so reopen that section's file on this deck.
            if (queue && queue === continuous.current && !queue.adopting && e.currentTarget.currentTime > 0 &&
                seconds(e.currentTarget) + 1 < (queue.durations[queue.index] ?? 0)) {
              resetQueue.current(true);
              return;
            }
            continuous.current?.pause();
            rangePlayer.current?.cancel();
            ended.current = true;
            setPaused(true);
            syncPlayback();
            mediaAction(() => { void onEndRef.current(); });
          }}
          onError={(e) => {
            if (id === deck) { soundingDeck.current = null; mixer.current?.finishSkip(id); }
            if (id === deck || mixer.current?.overlapping) mixer.current?.interrupt();
            if (id === deck && continuous.current) { resetQueue.current(true); return; }
            if (id === deck && rangePlayer.current) { rangePlayer.current.error(); return; }
            if (id === deck && localSource && src?.startsWith('blob:') && browserAudio.get(localSource) === src &&
                e.currentTarget.getAttribute('src') === src) {
              // Fail over once to this recording's range endpoint. Never
              // retry a broken blob or advance the queue on a decode error.
              if (e.currentTarget.currentTime > 0) resumeAtRef.current = seconds(e.currentTarget);
              browserAudio.invalidate(localSource);
              return;
            }
            // STREAM-DL-001: a stream that fails gives way to the download, quietly; only a file
            // that fails is an error the listener needs to hear about.
            if (id === deck && streamSrc && (streamNow?.hls || e.currentTarget.src.endsWith(streamSrc)) && key) {
              // Keep the playhead when a range fails late and this selection switches
              // to a completed file. A new song clears this seek in the render above.
              if (streamNow?.started && resumeKey.current === key && e.currentTarget.currentTime > 0) {
                resumeAtRef.current = seconds(e.currentTarget);
              }
              // Only a progressive failure tries HLS. A fatal HLS error waits for the download.
              setStreamOf(streamNow?.hls || !localSource ? { key, url: null, started: false, failed: true } : { key, url: hlsInfoUrl(localSource), started: false, failed: false, hls: true });
              return;
            }
            if (id === deck && src) {
              setLoading(false);
              setErr(mode === 'local' ? 'This local full song could not play. Try another source.' : 'This preview could not play. Deezer may no longer offer it.');
            }
          }}
        />
      ))}
      {!playing ? (
        <div className="np__idle">
          {!docked && <div className="np__idle-info">
            <span className="np__idleart" aria-hidden="true"><Glyph name="note" size={24} /></span>
            <div>
              <strong>Nothing playing</strong>
              <span>{onPlayReady ? 'Press Play to start your queue' : 'Choose a song to start listening'}</span>
            </div>
          </div>}
          <button className="tbtn tbtn--main np__idleplay" type="button" onClick={onPlayReady} disabled={!onPlayReady}
            aria-label="Play" title={onPlayReady ? 'Play the first ready song in your queue' : 'Nothing ready to play yet'}>
            <Glyph name="play" size={docked ? 18 : 20} />
          </button>
          {docked ? <span>Nothing playing. Press play on any song.</span> :
            <button className="np__idle-search" type="button" onClick={onMenu}>
              <Glyph name="search" size={16} /> Find a song
            </button>}
        </div>
      ) : (
        <>
          <div className="np__main" {...(docked ? swipe : {})}>
            {ytVideoId ? (
              <iframe
                key={ytVideoId}
                id="yt-frame"
                className="np__embed"
                src={youtubeEmbedUrl(ytVideoId)}
                title={`${t!.title} in the YouTube Music player`}
                allow="autoplay; encrypted-media"
                referrerPolicy="strict-origin-when-cross-origin"
              />
            ) : embed ? (
              <iframe
                key={embed.url}
                className="np__embed"
                src={embed.url}
                title={`${t!.title} in the ${PROVIDER_LABEL[embed.provider]} player`}
                allow="autoplay; encrypted-media"
                referrerPolicy="strict-origin-when-cross-origin"
                loading="lazy"
              />
            ) : (
              <Art src={t!.artwork} size={docked ? 48 : 196} />
            )}
            <div className="np__text">
              <span className="np__title">{t!.title}</span>
              {/* ARTIST-PAGE-001: the phone's docked strip opens the artist page too (owner report 2026-11-15). */}
              {onOpenArtist ? <ArtistNames track={t!} onOpen={onOpenArtist} className="np__artist" /> : <span className="np__artist">{artistOf(t!)}</span>}
              {!docked && openLinks}
              {(!docked || searchOffered || err || (native && previewPick)) && status}
              {searchOffered && playing && <RecordingSearch track={playing.track} />}
              {/*
                The docked strip is deliberately compact, so it carries no note lines — the same
                reason `status` is hidden here. A blend still has to be announced, though, or a
                screen-reader listener gets two songs at once with no explanation. Measured on the
                phone-width app: a blend runs there with no visible sign of it at all, so the
                visible indicator for the strip is still an open design question.
              */}
              {docked && blending && (
                <span className="vh" aria-live="polite">
                  {note}
                </span>
              )}
            </div>
          </div>
          {upcoming && (
            <div className="np__upcoming" role="group" aria-label={`Coming up next: ${upcoming.title} — ${upcoming.artist}`}
              aria-busy={loadingNext} title={`${loadingNext ? 'Loading next' : 'Up next'}: ${upcoming.title} — ${upcoming.artist}`}>
              <Art src={upcoming.artwork} size={docked ? 48 : 64} />
              <span className={docked ? 'vh' : 'np__next-info'}>
                <span className="np__next-label">{loadingNext ? 'Loading next' : 'Up next'}</span>
                <span className="np__next-song">{upcoming.title}<span> · {upcoming.artist}</span></span>
              </span>
            </div>
          )}
          {docked ? (
            <div className="np__dockctl">
              {progress}
              {/* The narrow dock separates transport from song actions. */}
              <div className="np__controls np__controls--centred">
                <div className="np__ctl-side np__ctl-side--start">
                  <PlayerActions key={`${t!.key}:judge`} {...actions} only={['star', 'dislike']} held={Boolean(heldShown)} />
                  {shuffleBtn}
                </div>
                <div className="transport np__ctl-mid" role="group" aria-label="Playback">
                  {prevBtn}{playBtn}{nextBtn}
                </div>
                <div className="np__ctl-side np__ctl-side--end">
                  {repeatBtn}
                  <PlayerActions key={`${t!.key}:keep`} {...actions} only={['download', 'similar']} held={Boolean(heldShown)} />
                  {artistHeart}
                </div>
              </div>
            </div>
          ) : (
            <>
              {progress}
              {transport}
              <div className="np__side">
                {artistHeart}
                <PlayerActions key={t!.key} {...actions} held={Boolean(heldShown)} />
              </div>
            </>
          )}
        </>
      )}
      {!docked && (
        <>
          <Wheel onStep={onWheel} onSelect={onSelect} onMenu={onMenu} onPrev={onPrev} onNext={next} onPlayPause={toggle} canPlay={hasSound} />
          {upNext.length > 0 && (
            <UpNextList upNext={upNext} shuffle={shuffle} onPickUpNext={onPickUpNext} />
          )}
        </>
      )}
    </section>
  );
}

const UpNextList = memo(function UpNextList({ upNext, shuffle, onPickUpNext }: Pick<Props, 'upNext' | 'shuffle' | 'onPickUpNext'>) {
  return (
    <div className="upnext">
      <h3>{shuffle ? 'Still to play (shuffled)' : 'Up next'}</h3>
      <ol>
        {upNext.map((u) => (
          <li key={u.key}>
            <button type="button" className="upnext__row" onClick={() => onPickUpNext(u.key)}>
              <Art src={u.artwork} size={30} />
              <span className="upnext__text">
                <span className="upnext__title">{u.title}</span>
                <span className="upnext__artist">{u.artist}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
});
