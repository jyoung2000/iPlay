import { watchMusic } from './engine/youtube-watch';
import { MusicLoader } from './MusicLoader';
import { useAppBack } from './navigation';
import type { SearchMemory } from './Search';
import { listeningHistory, type HistoryRow } from './engine/listening-history';
import { markPlay } from './engine/perf-marks';
import { volumeStore } from './volume-store';
import { speakerQuietStore } from './speaker-quiet-store';
import { speakerSilentStore } from './speaker-silent-store';
import { QueueTop } from './QueueTop';
import { QueueHistory } from './QueueHistory';
import { searchChoices } from './engine/quick-picks';
import { guestDiscoveryRequested, guestQueueItems, guestQueueReady, temporaryGuest } from './engine/guest-start';
import { AccountMenu, HubSettings, useDockerPreload, useHubSync, useLinkedLibrary } from './HubSettings';
import { editOrder, linkedPlaylistRows, linkedQueueBase, linkedRows, readOrder, subscribeOrder } from './engine/linked-order';
import { plannedTracks, playbackHistory, committedRows, sharedWindow, subscribeWindow } from './engine/shared-preload';
import { DockerAdmin, useAdmin } from './DockerAdmin';
import { useDockerSaved } from './useDockerSaved';
import { cachedStart, requestedRun, withRequestedNext } from './engine/queue-context';
import { DEFAULT_DIALS, RESET_DIALS, pendingDials, recoverDials, rememberDials } from './engine/dial-recovery';
import { forgetShuffleNext } from './util';
import { lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CardCacheContext } from './card-cache-context';
import { RadioPlayer } from './RadioPlayer';
import { radioSession } from './engine/radio-client';
import type { RadioStation } from './engine/radio';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { PlayInOrderGlyph, ShuffleGlyph } from './icons';
import { api, type Characteristics, type PlaylistMix, newEventId, type FeedbackKind, type JobStatus, type MoodManualState, type Playback, type PlaylistSummary, type RecItem, type RecResult, type SavedItem, type Settings, type TasteSummary, type Track } from './api';
import { Art } from './Art';
import { CUSTOM_KEY, readCustom } from './custom-preferences';
import type { CustomStatus } from './CustomDiscovery';
import type { MoodPatchBody } from './MoodPanel';
import { hasCustomChoices, type CustomCriteria } from './engine/custom-discovery';
import { Player, type ListenTelemetry, type Playing } from './Player';
import { appleTouch } from './engine/apple-touch';
import { mediaAction, playbackSession } from './engine/mobile-browser';
import { PullRefresh } from './PullRefresh';
import { Results, rowId, sameRecording, type FeedbackFlags } from './Results';
import { useDownloads } from './Downloads';
import { exportQueueAudio } from './engine/queue-export';
import { Search } from './Search';
import { albumTargetKey, artistTargetKey, type AlbumTarget } from './view-targets';
import type { ArtistTarget } from './api';
import { SoundCard } from './SoundCard';
import { SoundPreset } from './SoundPreset';
import { saveAlgorithmSettings } from './useAlgorithms';
import { clearAlgorithmDrafts } from './useAlgorithmDraft';
import { algorithmPlaylists } from './engine/listening-targets';
import { listMixNote } from './list-mix-note';
import { logEvent, logNativePlayback, monitorRuntime } from './engine/diagnostics';
import { QueuePreparation } from './QueuePreparation';
import { preloadDiscover } from '../../../docker-container/discovery-reserve.js';
import { NEXT_TRACKS } from './engine/queue-controls';
import { ListDownloadButton, ListFolderButton, ListLoadedNote } from './ListDownloadBar';
import { QuickPicksSkeleton } from './QuickPicksSkeleton';
import { QueueTransport, TransportContext } from './queue-transport';
import { ListPlayButton, usePreloadedCount } from './RowPlay';
import './discover-tidy.css';
import './responsive-shell.css';
import './player-rail.css';
import { useCardCache } from './useCardCache';
import { withJob } from './engine/play-state';
import { useKeptKeys } from './useKeptKeys';
import { useQueueGenres } from './useQueueGenres';
import { savedTracks, playbackRows, preparationTracks, withGridPreloads, contextRows, addTargetOf, addedRow, insertAfter, SEARCH_CONTEXT } from './engine/queue-context';
import { preloadAllowed, setWindowsPreload } from './engine/shell';
import { editRepeat } from './engine/linked-order';
import { orderedHistory, preloadOrder } from './engine/runway';
import { runCarSimilar } from './engine/car-similar';
import { runCarMoodDiscover } from './engine/car-mood-discover';
import { moodMovable } from './engine/mood-apply';
import { MOOD_ROW_LIMIT } from './engine/mood-request';
import { arrangeShuffle, forgetOrder, heardIn, keepOrder, keptOrder, newShuffleSeed, rememberStarted, rememberQueueStarts, restoreOrder, seededRand, startedOnRecord, unionHeard } from './engine/shuffle-order';
import { MAX_ARTIST_RUN, rowArtist, runArtist } from './engine/artist-variety';
import { isNative, phoneWait } from './engine/native-http';
import { ActiveDiscoveryTicker } from './engine/active-discovery';
import { SkeletonList } from './Skeleton';
import { favArtistsStore } from './fav-artists-store';
import { CAR_NEW_LIST, CAR_NEW_LIST_NAME, PHONE_LIST, artistNamesOf, decodeCarAlbumId, decodePlaylistMediaId, mediaNativeAvailable, pickCarContext, pushMediaLibrary, pushMediaState, pushMediaTracks, setMediaHandlers } from './engine/media-native';
import { applyBrowserMediaState, browserMediaAvailable, setBrowserMediaHandlers } from './engine/browser-media-session';
import { adoptEngineSong, engineAvailable, engineRev, engineSong, engineSend, engineState, listenFromEvent, markEngineEvent, queueEngineSong, subscribeEngineState } from './engine/native-engine';
import { engineInstance } from './engine/service-listening';
import { keepTrying } from './engine/playlist-delta';
import { serviceClient } from './engine/service-client';
import { similarDetail, SimilarNotice, type SimilarNote } from './SimilarNotice';
import { applyCarSettings, discoveryForEngine } from './engine/car-settings';
import { markSavedSettingsApplied, setEqConfig, setLocalMix, setMixSlider, setPlayThrough } from './audio-engine';
import { PLAY_THROUGH_DEFAULT } from './engine/crossfade';
import { dl, downloadsAvailable } from './engine/downloads';
import { searchPlayNeedsDownload } from './search-download';
import { hubStream } from './engine/hub-sources';
import { useHandoff } from './useHandoff';
import { handoffHeard, type Handoff } from './engine/handoff';
import { readQueueOnLaunch } from './engine/sync-retry';
import { adoptListeningId } from './engine/session';
import { clearResume, readResume, LOCAL_RESUME_MS } from './engine/resume';
import { clearStoppedAt, countPlay, IDLE_LIMIT_MS, isNewSession, listeningId, readStoppedAt, writeStoppedAt } from './engine/session';
import { beginFreshSession, readPlays, writePlays } from './engine/session-state';
import { PROVIDER_LABEL, QUEUE_SIZE_MAX, QUEUE_SIZE_MIN, addSeed, artistOf, canPlayHere, classNames, followReady, inOrderReady, dropExpired, expiredKeysOf, fmtBytes, LIST_LOOK_MS, keepFocus, historyStep, listStart, mergeRerank, nextRepeat, playbackOfTrack, readyFilter, settledWithin, similarSummary, stepQueue, cueWindow, type QueueStep, type RepeatMode } from './util';
import { queueAudio } from './engine/queue-audio';
import { lookupRecording } from './engine/recording-lookup';
import { setPreferExplicit } from './engine/explicit-pref';
import { CarCatalog, carSongSearch } from './engine/car-catalog';
import { BrandLogo } from './BrandLogo';
import { GearGlyph } from './GearGlyph';
import { moodTint, type MoodLead } from './brand-tint';

// START-FAST-003: navigation and playback stay mounted while a view loads.
const SettingsView = lazy(() => import('./Settings').then(m => ({ default: m.SettingsView })));
const ProfileView = lazy(() => import('./Profile').then(m => ({ default: m.ProfileView })));
const Radio = lazy(() => import('./Radio').then(m => ({ default: m.Radio })));
const SavedView = lazy(() => import('./SavedView').then(m => ({ default: m.SavedView })));
const AlbumView = lazy(() => import('./Albums').then(m => ({ default: m.AlbumView })));
const ArtistView = lazy(() => import('./Artists').then(m => ({ default: m.ArtistView })));
const CustomDiscovery = lazy(() => import('./CustomDiscovery').then(m => ({ default: m.CustomDiscovery })));
const MoodPanel = lazy(() => import('./MoodPanel').then(m => ({ default: m.MoodPanel })));
const QuickPicks = lazy(() => import('./QuickPicks').then(m => ({ default: m.QuickPicks })));
const viewLoading = <MusicLoader />;


type Tab = 'admin' | 'discover' | 'radio' | 'saved' | 'profile' | 'settings';

/** One slider from Familiar to Adventurous, in steps of 0.01. Its label reads the position in words. */
function adventureLabel(a: number): string {
  if (a < 0.2) return 'Close to your starting songs';
  if (a < 0.4) return 'Mostly familiar artists';
  if (a <= 0.6) return 'A mix of familiar and new';
  if (a <= 0.8) return 'Mostly new artists';
  return 'Far from your starting songs';
}

/** POP-SLIDER-001: what the Underground↔Mainstream position means, in a word. Neutral says nothing. */
function popularityLabel(p: number): string {
  if (p <= 0.15) return 'Deep underground';
  if (p <= 0.4) return 'Lesser-known picks';
  if (p < 0.6) return '';
  if (p < 0.85) return 'Well-known picks';
  return 'Big mainstream hits';
}

/** AGE-SLIDER-001: what the Older↔Newer position means. The middle has no opinion about release years. */
function newnessLabel(n: number): string {
  if (n <= 0.15) return 'Older records';
  if (n <= 0.4) return 'Leaning older';
  if (n < 0.6) return '';
  if (n < 0.85) return 'Leaning newer';
  return 'New releases first';
}

const POLL_MS = 700;

function useMedia(q: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}

const SHUFFLE_KEY = 'airwave.shuffle';
const REPEAT_KEY = 'airwave.repeat';
function readFlag(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeFlag(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode: the choice just is not remembered */
  }
}

/** ARTIST-PAGE-001: what can open over a tab. */
type DetailPage = { kind: 'album'; target: AlbumTarget } | { kind: 'artist'; target: ArtistTarget };
/** Pages kept for Back; going deeper than this forgets the oldest. */
const MAX_PAGES = 12;

const nativeClock = !!window.AirwaveNative?.sessionDue;

/**
 * PRESS-PROGRESS-001: an estimate in the words a person uses for it. Under a minute it is rounded to five seconds, so it
 * does not twitch, and never promises more precision than a pass time gives.
 */
function about(seconds: number): string {
  const s = Math.max(5, Math.round(seconds / 5) * 5);
  if (s < 60) return `${s} seconds`;
  const m = Math.round(s / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

const NO_EXPIRED = new Set<string>();
export function App() {
  const [tab, paintTab] = useState<Tab>(() => {
    try {
      if (window.AirwaveNative?.docker && /^#playlist=[\w-]{32}$/.test(location.hash)) return 'saved';
      if (window.AirwaveNative?.docker && sessionStorage.getItem('jplay.issue-ticket')) return 'settings';
    } catch { /* session storage may be disabled */ }
    return 'discover';
  });
  const admin=useAdmin();
  useEffect(()=>{if(tab==='admin'&&!admin)paintTab('settings')},[tab,admin]);
  const tabRef = useRef<Tab>('discover');
  tabRef.current = tab;
  // ALBUM-OPEN-001: an album open over the tab it was opened from; the tab's own view stays mounted
  // (hidden) so its search, results and scroll come back unchanged with Back.
  // ARTIST-PAGE-001: artist and album pages open from each other, so they stack; Back returns to the
  // page before, with its scroll and the button that opened the next one focused again.
  const [pages, setPages] = useState<{ page: DetailPage; tab: Tab; scroll: number; opener: HTMLElement | null }[]>([]);
  const top = pages.length ? pages[pages.length - 1]! : null;
  const albumOpen = top !== null && top.tab === tab;
  const openPage = (page: DetailPage) => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPages((p) => [...p.filter((x) => x.tab === tab), { page, tab, scroll: window.scrollY, opener }].slice(-MAX_PAGES));
    window.scrollTo?.({ top: 0 });
  };
  const openAlbum = (target: AlbumTarget) => openPage({ kind: 'album', target });
  const openArtist = (target: ArtistTarget) => openPage({ kind: 'artist', target });
  const closeAlbum = () => {
    const y = top?.scroll ?? 0;
    const opener = top?.opener ?? null;
    setPages((p) => p.slice(0, -1));
    requestAnimationFrame(() => {
      window.scrollTo?.({ top: y });
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });
  };
  const searchMemory = useRef<SearchMemory | null>(null);
  const history = useRef<{ tab: Tab; pages: typeof pages; scroll: number; saved: string }[]>([]);
  const [managePresets,setManagePresets]=useState(false);
  const setTab = (next: Tab) => {
    if(next!=='profile')setManagePresets(false);
    if (next !== tab || pages.length) {
      history.current.push({ tab, pages, scroll: window.scrollY, saved: visibleSavedList });
      if (history.current.length > 24) history.current.shift();
      setPages([]);
      paintTab(next);
      if (next === 'saved') setVisibleSavedList('all');
      window.scrollTo?.({ top: 0 });
    }
  };
  useEffect(() => {
    if (!window.AirwaveNative?.docker) return;
    const openLink = () => {
      if (!/^#playlist=[\w-]{32}$/.test(location.hash)) return;
      setPages([]);
      paintTab('saved');
      window.scrollTo?.({ top: 0 });
    };
    window.addEventListener('hashchange', openLink);
    return () => window.removeEventListener('hashchange', openLink);
  }, []);
  useAppBack(albumOpen ? closeAlbum : null, () => {
    const last = history.current.pop();
    if (!last) return false;
    paintTab(last.tab);
    setPages(last.pages);
    setVisibleSavedList(last.saved);
    requestAnimationFrame(() => window.scrollTo?.({ top: last.scroll }));
    return true;
  });
  const [seeds, setSeeds] = useState<Track[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [queueRestoring, setQueueRestoring] = useState(true);
  const [checkingLink, setCheckingLink] = useState(() => !!window.AirwaveNative?.hubAvailable?.());
  const linkedLibrary = useLinkedLibrary();
  const sharedOrder = useSyncExternalStore(subscribeOrder, () => readOrder(linkedLibrary));
  const sharedPlan = useSyncExternalStore(subscribeWindow, () => sharedWindow(linkedLibrary));
  const dealing = useRef(false);
  const [showHistory, setShowHistory] = useState(false);
  const [settingsEpoch, setSettingsEpoch] = useState(0);
  const [settings, paintSettings] = useState<Settings | null>(null);
  const autoClear = settings?.queue_auto_clear === true;
  const settingsReady = settings !== null;
  useLayoutEffect(() => {
    if (settingsReady) window.AirwaveNative?.setQueueAutoClear?.(autoClear);
  }, [settingsReady, autoClear]);
  const dockerPreload = useDockerPreload();
  const autoPreload = preloadAllowed(settings?.windows_preload);
  useLayoutEffect(() => {
    setWindowsPreload(settings?.windows_preload === true);
    return () => setWindowsPreload(false);
  }, [settings?.windows_preload]);
  const savedSettings = useRef<Settings | null>(null);
  const settingWrites = useRef<Promise<void>>(Promise.resolve());
  const pendingSettings = useRef(new Set<Partial<Settings>>());
  const setSettings = (st: Settings) => {
    savedSettings.current = st;
    // EXPLICIT-PREFER-001: the mirror the own-id shortcuts read (engine/explicit-pref.ts).
    setPreferExplicit(st?.prefer_explicit === true);
    paintSettings(Object.assign({}, st, ...pendingSettings.current));
  };
  const [notice, setNotice] = useState<string | null>(null);
  const [job, setJob] = useState<JobStatus | null>(null);
  const [similarBusy, setSimilarBusy] = useState(false);
  const [similarStatus, setSimilarStatus] = useState('');
  const setSimilarStatusState = setSimilarStatus;
  const similarRef = useRef(false);
  const pendingSimilar = useRef<Track | null>(null);
  /** MOOD-DEFAULT-CAR-001: a car "Discover for my mood" run is in flight. */
  const moodDiscoverRef = useRef(false);
  /** SIMILAR-NOTICE-001: the Find similar card over every page, and the first song it added (for Show). */
  const [similarNote, setSimilarNote] = useState<SimilarNote | null>(null);
  const similarFirstNew = useRef<string | null>(null);
  const similarNoteTimer = useRef<number | undefined>(undefined);
  const showSimilarNote = (n: SimilarNote | null) => {
    window.clearTimeout(similarNoteTimer.current);
    setSimilarNote(n);
    // A result stays long enough to read and act on; a search in progress stays until it ends.
    if (n && n.phase !== 'busy') similarNoteTimer.current = window.setTimeout(() => setSimilarNote((x) => (x === n ? null : x)), 9000);
  };
  /** What a finished sound match says on the card, and which of its songs is new. */
  const noteSimilarResult = (title: string, out: { added: number; reached?: number; below?: number; unmeasured?: number; minimum: number; reason?: string; queue?: RecResult } | null, before: Set<string>) => {
    if (out && out.added > 0) {
      similarFirstNew.current = out.queue?.items.find((x) => !before.has(x.track.key))?.track.key ?? null;
      showSimilarNote({ phase: 'done', title, added: out.added, detail: similarDetail(out) });
    } else {
      showSimilarNote({ phase: 'none', title, detail: out?.reason || `No new songs reached ${out?.minimum ?? 70}% sound match. The list is unchanged.` });
    }
  };
  const showSimilarSongs = () => {
    setTab('discover');
    if (similarFirstNew.current) setFocusKey(similarFirstNew.current);
    showSimilarNote(null);
  };
  // NEXT-FAV-CUSTOM-001: Customize discovery.
  const [customOpen, setCustomOpen] = useState(false);
  const [customStatus, setCustomStatus] = useState<CustomStatus>({ running: false, text: '' });
  const customJob = useRef<string | null>(null);
  const customActive = useRef(false);
  // Every start and poll belongs to the generation in which the user requested it.
  // Only Stop advances it. A delayed id still needs cancelling, even after another start.
  const stopGeneration = useRef(0);
  const extraJob = useRef<string | null>(null);
  const stopped = (generation: number, id?: string | null) => {
    if (generation === stopGeneration.current) return false;
    if (id) void api.cancelJob(id).catch(() => undefined);
    return true;
  };
  const clearingQueue = useRef(false);
  const finding = () => clearingQueue.current || !!jobRef.current || discoveryStarting.current || customActive.current || similarRef.current || moodDiscoverRef.current;
  const blockReplacement = () => {
    if (!finding()) return false;
    flash('Press Stop before replacing the queue.');
    return true;
  };
  const discoveryStarting = useRef(false);
  const [startingDiscovery, setStartingDiscovery] = useState(false);
  const [result, setResult] = useState<RecResult | null>(null);
  const [runErr, setRunErr] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [playing, setPlaying] = useState<Playing | null>(null);
  const [transport] = useState(() => new QueueTransport());
  const readyTap = useRef<((track: Track) => void) | null>(null);
  const [songPlaying, setSongPlaying] = useState(false);
  const [unavailableSelection, setUnavailableSelection] = useState<Playing | null>(null);
  const [remoteLive,setRemoteLive]=useState(false);
  const [nativeHandoff,setNativeHandoff]=useState<Handoff|null>(null);
  const nativeUpdate=useRef(0);
  const playingKey = playing?.track.key ?? null;
  const radioStation = useSyncExternalStore(radioSession.subscribe, () => radioSession.get().station);
  // CAR-RADIO-ADOPT-001: a station the car starts while this page is open in the background is adopted too.
  useEffect(() => {
    void radioSession.restore();
    const t = setInterval(() => void radioSession.restore(), 5000);
    return () => clearInterval(t);
  }, []);
  const tune = (s: RadioStation) => {
    startTokenRef.current++;
    engineSend({ op: 'pause' });
    setPlaying(null);
    void radioSession.start(s);
  };
  const [flags, setFlags] = useState<Record<string, FeedbackFlags>>({});
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [shuffle, setShuffle] = useState(() => readFlag(SHUFFLE_KEY) === 'on');
  const [repeat, setRepeat] = useState<RepeatMode>(() => {
    const v = readFlag(REPEAT_KEY);
    return v === 'once' || v === 'twice' || v === 'one' ? v : 'off';
  });
  /** Songs played this round (the shuffle never repeats one before every other has played) and the order they came in. */
  const heardRef = useRef<Set<string>>(new Set());
  const [nativeRoundRevision, setNativeRoundRevision] = useState(0);
  // SHUFFLE-ONCE-001 (owner, 2026-11-24: "shuffle should only play a song once before finding a new song"): songs
  // finished or skipped before, on record from earlier sessions and from the car. The queue's shuffle never comes back
  // to them; a saved list keeps its own rounds.
  const [heardOnRecord, setHeardOnRecord] = useState<ReadonlySet<string>>(() => startedOnRecord());
  const historyRef = useRef<string[]>([]);
  /**
   * FORWARD-HISTORY-001 (owner, 2026-12-06: "the forward button does not go back forward to the same song if the user
   * pressed the back button, ensure the forward button is consistent like the back button"): where in the trail the
   * song playing sits. Back walks the trail without consuming it, so the songs it walked past stay in place and the
   * next Forward press returns to exactly the song the listener was on.
   */
  const historyPosRef = useRef(-1);
  /** The trail Back and Forward walk. A newly picked song is a new branch: it first drops whatever the listener had
   *  walked back past, exactly as a browser's Back and Forward step through their own history. */
  const pushHistory = (key: string) => {
    const keep = [...historyRef.current.slice(0, historyPosRef.current + 1), key];
    historyRef.current = keep.length > 200 ? keep.slice(keep.length - 200) : keep;
    historyPosRef.current = historyRef.current.length - 1;
  };
  /** ARTIST-RUN-001: the artist credits of the songs played, oldest first (the newest few are all it needs). */
  const artistRunRef = useRef<string[]>([]);
  const [saved, setSaved] = useState<SavedItem[] | null>(null);
  /** The listener's saved lists. Loaded with Saved and refreshed by every list edit. */
  const [lists, setListsRaw] = useState<PlaylistSummary[]>([]);
  // PLAYLIST-KEEP-001: "no lists yet" and "the lists have not been read yet" are different things. Until the engine
  // has answered once, the car is not told the listener has no playlists.
  const [listsKnown, setListsKnown] = useState(false);
  const learningLists=useMemo(()=>algorithmPlaylists(lists,settings??{}),[lists,settings?.active_algorithm,settings?.listening_targets]);
  const listsVersion = useRef(0);
  const setLists = useCallback((next: PlaylistSummary[]) => { listsVersion.current++; setListsRaw(next); setListsKnown(true); }, []);
  /**
   * Which saved list the current song was started from, or null for the discovery queue. A list
   * is topped up only once everything in it has been played, so the engine needs to know which.
   */
  const playingListRef = useRef<string | null>(null);
  const [playingContext, setPlayingContext] = useState<string | null>(null);
  /** SEARCH-QUEUE-001: the result list a search play came from. Held here, so it outlives the search box. */
  const [searchList, setSearchList] = useState<Track[]>([]);
  const [visibleSavedList, setVisibleSavedList] = useState('all');
  // Readiness and the ten-minute give-up set change outside React as native downloads finish.
  // Keep the displayed list and committed Up Next in sync without polling or touching kept files.
  // CARD-STORE-001: queue routing cares only about readiness and expiry.
  const subscribeQueue = useCallback((notify: () => void) => queueAudio.subscribe(notify), []);
  const [offline, setOffline] = useState(false);
  // Keep the phone controls in short landscape windows. Tablets with the
  // sidebar use the same measured bottom rail as desktop.
  const docked = useMedia('(max-width: 739px), (max-width: 899px) and (max-height: 519px)');
  const jobRef = useRef<string | null>(null);
  const shownRef = useRef<Set<string>>(new Set());
  const playedRef = useRef<Set<string>>(new Set());
  /** AA-SHUFFLE-NO-REPEAT-001: the song a Next press found nothing after; the first song found then plays. */
  const owedNextRef = useRef<string | null>(null);
  // MOOD-QUEUE-001: keep the last mood recommendation for the next scoring request.
  const rerankSeq = useRef(0);
  const moodSeq = useRef(0);
  const loggedLargeMood = useRef(false);
  const moodOrderRef = useRef<string[]>([]);
  /** QUEUE-NEXT-001: the song the player will play next, for the mood's re-arrangement to keep in place. */
  // SHUFFLE-ORDER-001: the shuffled order of the songs to come, the round it belongs to, and the list's own order.
  const shuffleOrderRef = useRef<string[]>([]);
  // WP5 (S8): the mood fits the shown order was dealt with (null: dealt before any mood answer), and the mood answer
  // standing when the last active signal (star, dislike, Find similar) came; the next answer after it re-deals the tail.
  const shuffleDealtFitRef = useRef<ReadonlyMap<string, number> | null>(null);
  // WP5 (plan step 5): the seed the shown order was drawn from, kept with it, so the order can be dealt again from a
  // bug report; and whether the order kept on this device has already been looked for this session (step 4).
  const shuffleSeedRef = useRef<number | null>(null);
  const shuffleKeptRead = useRef(false);
  const activeSignalRef = useRef<{ fit: ReadonlyMap<string, number> | null } | null>(null);
  // An active signal counts once a newer mood answer than the one standing at the signal has arrived.
  const activeNow = (m: { fit: ReadonlyMap<string, number> } | null) => Boolean(m && activeSignalRef.current && activeSignalRef.current.fit !== m.fit);
  const [shuffleEpoch, setShuffleEpoch] = useState(0);
  const shuffleEpochDone = useRef(-1);
  // Shuffle affects transport only. The queue remains in the listener's order.
  const [playOrder, setPlayOrder] = useState<readonly string[]>([]);
  const [showShuffleOrder, setShowShuffleOrder] = useState(false);
  const discoverShuffleRef = useRef(false);
  // SHUFFLE-ONCE-001: what the queue's shuffle counts as heard: this session's songs and those on record. A saved list
  // or a search list counts only its own round. Cached on both sets so a render does not rebuild it.
  const heardCache = useRef<{ round: Set<string>; size: number; record: ReadonlySet<string>; all: ReadonlySet<string> } | null>(null);
  const heardNow = (): ReadonlySet<string> => {
    const round = heardRef.current;
    if (!discoverOnce || !heardOnRecord.size) return round;
    const c = heardCache.current;
    if (c && c.round === round && c.size === round.size && c.record === heardOnRecord) return c.all;
    const all = unionHeard(round, heardOnRecord);
    heardCache.current = { round, size: round.size, record: heardOnRecord, all };
    return all;
  };
  const moodPreferRef = useRef<Map<string, number> | null>(null);
  // ALBUM-NO-X-001 (owner, 2026-11-19): "When listening to an album get rid of the X button." Set while the
  // songs playing come from an album (its page or a saved album); the player then has no Dislike.
  const [albumPlaying, setAlbumPlaying] = useState(false);
  // MOOD-SHUFFLE-001: how well each song fits the mood; shuffle's next pick is weighted by it.
  const [moodFitState, setMoodFitState] = useState<{ fit: Map<string, number>; confidence: number } | null>(null);
  const [moodTrigger, setMoodTrigger] = useState(0);
  const nudgeMood = () => setMoodTrigger((n) => n + 1);
  // JPLAY-BRAND-001: the listening mood's leading genres, for the logo's colour.
  const [moodLead, setMoodLead] = useState<MoodLead | null>(null);
  // MOOD-SET-001: what the listener set the mood to (or not), for the Listening mood panel on Discover.
  const [moodSet, setMoodSet] = useState<MoodManualState | null>(null);
  useEffect(() => {
    let live = true;
    void api.moodManual?.()?.then((s) => { if (live && s) setMoodSet(prev => prev ?? s); }, () => undefined);
    return () => { live = false; };
  }, []);
  const patchMood = async (body: MoodPatchBody) => {
    ++moodSeq.current;
    const s = await api.setMoodManual(body);
    setMoodSet(s);
    // Update the tint immediately and request fresh scores for future picks.
    setMoodLead({ leading: s.leading ?? [], confidence: s.confidence ?? 0 });
    nudgeMood();
  };
  const launchDecision = useRef<boolean | null>(null);
  const refreshDue = useRef(false);
  const refreshingIdle = useRef(false);
  // START-QUEUE-100-001: StrictMode reruns the boot effect; both mounts await the same saved-queue read.
  const lastOnLaunch = useRef<ReturnType<typeof api.last> | null>(null);
  const [taste, setTaste] = useState<TasteSummary | null>(null);
  // PLAYLIST-QUEUE-001: the saved list now in the now playing queue, and whether the queue it replaced can come back.
  const [queueList, setQueueList] = useState<{ id: string; name: string } | null>(null);
  const [canRestore, setCanRestore] = useState(false);
  // PLAYLIST-MIX-001: that list's own listening mix.
  const [listMix, setListMix] = useState<PlaylistMix | null>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const [carCatalog] = useState(() => new CarCatalog(
    carSongSearch, track => queueAudio.isReady(track), api.searchLyrics, api.searchAlbums, (id, signal) => api.album({ id }, signal),
    // CAR-SEARCH-TYPES-001: the car's Identify icon uses the phone's own fingerprinting.
    (signature, ms) => api.identifyAudio(signature, ms), () => import('./engine/listen'),
  ));

  const initialSettings = useRef<Promise<Settings> | null>(null);
  // ---------------------------------------------------------------- load persisted state
  useEffect(() => {
    const fast=!!serviceClient();
    Promise.all([api.seeds(), initialSettings.current ??= recoverDials(api.settings, api.putSettings), fast?api.feedbackState(true):api.feedbackState()])
      .then(([s, st, fb]) => {
        // Checking the clock can discard play counts. Wait for the persisted setting first.
        const launchFresh = launchDecision.current ??= st?.queue_auto_clear === true &&
          (window.AirwaveNative?.sessionDue?.() ?? beginFreshSession(localStorage, Date.now()));
        refreshDue.current = !nativeClock && launchFresh;
        if (refreshDue.current) setPlays({});
        setSeeds(s.seeds);
        setQueueList(s.playlist ?? null);
        setCanRestore(Boolean(s.can_restore));
        setSettings(st);
        const f: Record<string, FeedbackFlags> = {};
        for (const [k, v] of Object.entries(fb.state)) f[k] = { like: v.like, dislike: v.dislike, hide: v.hide, save: v.save };
        setFlags(f);
        setHeardOnRecord(unionHeard(heardIn(fb.state), startedOnRecord()));
        if (fb.taste) setTaste(fb.taste);
        setLoaded(true);
        sessionReady.current = true;
        // A launch counts as a stop as of now until audio starts, so a process killed while idle
        // leaves this marker, not an older one, and a quick relaunch does not reset the session.
        if (!nativeClock) {
          if (st?.queue_auto_clear !== true) clearStoppedAt(localStorage);
          else writeStoppedAt(localStorage, Date.now());
        }
        // Where the listener was when the app last stopped (RESUME-001). Restored only in the
        // installed shells, where the song is a local file: the place is useless without the audio.
        // Restore a paused song only within the same session. A new one fills silently.
        const point = downloadsAvailable() ? readResume() : null;
        if (point) {
          const interrupted = window.AirwaveNative?.resumeAfterCrash?.(point.track.key) === true;
          setPlaying({ track: point.track, playback: point.playback, resumeAt: point.t, restored: !interrupted });
        }
        // Bring back the last finished queue; it was counted as shown when it was first drawn.
        (lastOnLaunch.current ??= readQueueOnLaunch(api.last)).then(
          (r) => {
            r.items.forEach((x) => shownRef.current.add(x.track.key));
            setResult((prev) => prev ?? r);
            setQueueRestoring(false);
          },
          () => setQueueRestoring(false),
        );
        if(fast && !fb.taste){
          // The queue request goes first. A missing queue must not suppress the taste chart.
          void lastOnLaunch.current.then(refreshTaste,refreshTaste).catch(()=>undefined);
        }
      })
      .catch(() => {
        setOffline(true);
        setLoaded(true);
        setQueueRestoring(false);
      });
  }, []);

  const flash = (m: string) => {
    setNotice(m);
    window.setTimeout(() => setNotice((x) => (x === m ? null : x)), 3200);
  };
  const dls = useDownloads(flash);
  useEffect(monitorRuntime, []);
  const failedDownloads = dls.jobs?.filter(j => j.state === 'failed').length ?? 0;
  useEffect(() => {
    if (dls.on) logEvent('downloads', 'active', dls.activeCount, failedDownloads);
  }, [dls.on, dls.activeCount, failedDownloads]);

  const saveSeeds = (next: Track[]) => {
    setSeeds(next);
    api.putSeeds(next).catch((e: Error) => flash(`Could not save your starting songs: ${e.message}`));
  };

  const onAdd = (t: Track) => {
    const r = addSeed(seeds, t);
    if (!r.added) return flash(r.reason ?? 'Not added.');
    setSeeds(r.seeds);
    // Save first, then discover: the engine reads starting songs from the store, and a freshly
    // added song should appear at the top of the list with new discoveries, not sit idle.
    api
      .putSeeds(r.seeds)
      .then(() => run(true))
      .catch((e: Error) => flash(`Could not save your starting songs: ${e.message}`));
  };

  const patchSettings = (p: Partial<Settings>) => {
    rememberDials(p);
    pendingSettings.current.add(p);
    paintSettings((s) => (s ? { ...s, ...p } : s));
    const write = settingWrites.current.then(async () => {
      // During a drag, skip intermediate values still waiting behind an older write.
      const keys = Object.keys(p);
      const key = keys[0];
      if (keys.length === 1 && key && ['adventurous', 'newness', 'popularity', 'cache_gb', 'dl_parallel', 'similar_percent', 'queue_size', 'mix', 'preload_count'].includes(key)
        && [...pendingSettings.current].some(other => other !== p && key in other)) {
        pendingSettings.current.delete(p);
        return;
      }
      const saved = await api.putSettings(p);
      rememberDials(p, true);
      pendingSettings.current.delete(p);
      setSettings(saved);
      if (!pendingSettings.current.size) window.dispatchEvent(new Event('jplay-settings-saved'));
    });
    settingWrites.current = write.catch((e: Error) => {
      pendingSettings.current.delete(p);
      if (savedSettings.current) setSettings(savedSettings.current);
      flash(`Could not save settings: ${e.message}`);
    });
    return write;
  };

  // The audio engine is a page-level singleton, not React state, because a browser allows one
  // AudioContext per page. Mirroring the stored settings into it here means the equaliser and the
  // mixer are live wherever the listener changed them, and survive a reload.
  useEffect(() => {
    if (!settings) return;
    setEqConfig(settings.eq);
    setMixSlider(settings.mix ?? 0);
    setLocalMix(settings.local_mix ?? true);
    setPlayThrough(settings.play_through ?? PLAY_THROUGH_DEFAULT);
    markSavedSettingsApplied(); // EQ-RESTORE-001: from here the engine may be told this page's sound settings
  }, [settings?.eq, settings?.mix, settings?.local_mix, settings?.play_through]);

  // ---------------------------------------------------------------- recommendations
  // A local download failure should change the badge, never the positions
  // of every subsequent song in a shared queue.
  const linkedQueue = !result?.sample && (!!linkedLibrary || !!window.AirwaveNative?.linked);
  const expired = linkedQueue ? NO_EXPIRED : expiredKeysOf(queueAudio);
  // A revision for an ordinary progress event must not recreate the prefetch list: update() emits
  // another progress event, which would otherwise form a render/update loop.
  const expiredSignature = useSyncExternalStore(subscribeQueue, () => linkedQueue ? 'linked' : [...expiredKeysOf(queueAudio)].sort().join('\0'));
  const visibleSeeds = useMemo(() => seeds.filter(t => !expired.has(t.key)), [seeds, expiredSignature]);
  const pickBlocked = useMemo(() => new Set([...expired, ...hidden,
    ...Object.keys(flags).filter(k => flags[k]?.hide || flags[k]?.dislike)]), [flags, hidden, expiredSignature]);
  const items = useMemo(() => dropExpired(guestQueueItems(result?.items ?? []).filter((x) => !hidden.has(x.track.key)), expired), [result, hidden, expiredSignature]);

  const applyResult = useCallback((r: RecResult, provisional = false) => {
    setResult((prev) => {
      const prevKeys = (prev?.items ?? []).map((x) => x.track.key);
      // A partial response can lag behind a queue update. Never drop existing songs for a preview.
      if (provisional && prev && !prev.sample) {
        const incoming = new Set(r.items.map(x => x.track.key));
        if (prevKeys.some(key => !incoming.has(key))) return prev;
      }
      setFocusKey((f) => keepFocus(prevKeys, f, r.items.map((x) => x.track.key)));
      return !linkedQueue && prev && !prev.sample && !r.sample ? { ...r, items: restoreOrder(r.items, prevKeys) } : r;
    });
  }, [linkedQueue]);

  // A temporary loss of contact with the service is not a Stop. Keep the button
  // available and resume observing the same job when the bridge recovers.
  const pollDiscovery = async (id: string, generation: number, seen?: { phase: string; size: number }): Promise<JobStatus | null> => {
    while (!stopped(generation)) {
      try { return await (seen ? api.job(id, undefined, seen) : api.job(id)); }
      catch (error) {
        const status = (error as { status?: number }).status;
        if (status && status < 500) throw error;
        if (!stopped(generation)) await phoneWait(1200);
      }
    }
    return null;
  };

  /** Watch one discovery batch, showing each phase's list as it arrives. */
  const follow = useCallback(
    async (id: string, generation: number, snapshot?: JobStatus) => {
      if (stopped(generation, id) || jobRef.current) return;
      jobRef.current = id;
      setJob({ job: id, phase: 'starting', progress: 'Starting…', done: false, error: null, result: null, elapsed_ms: 0, sources: {} });
      let lastPhase = '';
      let lastSize = -1;
      while (jobRef.current === id) {
        // A completed handoff can outlive the in-memory job on Android.
        const restored = snapshot !== undefined;
        const seen = lastSize < 0 ? undefined : { phase: lastPhase, size: lastSize };
        const s = snapshot ?? await pollDiscovery(id, generation, seen).catch(error => {
          if (jobRef.current !== id || stopped(generation)) return null;
          jobRef.current = null;
          setJob(null);
          const message = (error as { status?: number }).status === 404
            ? 'The previous search is no longer available. Press Find new music to try again.'
            : (error as Error).message;
          setRunErr(message);
          return null;
        });
        snapshot = undefined;
        if (!s || jobRef.current !== id || stopped(generation)) break;
        setJob(s);
        // A refill can deliver several batches in one phase. A resumed custom job wraps its queue.
        const result = s.result?.items ? s.result : (s.result as { queue?: RecResult } | null)?.queue;
        if (result?.items && (s.done || result.phase !== lastPhase || result.items.length !== lastSize)) {
          lastPhase = result.phase;
          lastSize = result.items.length;
          // The saved queue may already include newer additions than a finished handoff.
          applyResult(result, restored || !s.done);
        }
        if (s.done) {
          jobRef.current = null;
          if (isNative()) void api.finishDiscoveryHandoff(id).catch(() => undefined);
          if (s.error) setRunErr(s.error);
          break;
        }
        await new Promise((r) => setTimeout(r, !s.result && lastSize < 0 && s.elapsed_ms < 2500 ? 200 : POLL_MS));
      }
    },
    [applyResult],
  );

  /**
   * START-QUEUE-100-001 (owner, 2026-12-06): "there should be a queue of 100 ready to play songs in discover
   * queue so the user can open the app and immediately pick from 100 songs to instantly play". On entering Discover,
   * strictly after the restored queue is on screen (START-FAST-002), the engine tops the queue up towards the
   * target in background batches; the ordinary progress chip follows it, and anything the listener starts wins.
   */
  const checkingDiscovery = useRef(false);
  const openFill = (reserveOnly = false) => {
    // A sparse shared queue is complete for a guest. Find new music and
    // listening-based recommendations remain available on request.
    if (guestQueueReady(heardNow(), playingKey)) return;
    if (autoClear && (window.AirwaveNative?.sessionDue?.() || refreshDue.current || refreshingIdle.current ||
        (!nativeClock && isNewSession(readStoppedAt(localStorage), Date.now())))) return;
    if (checkingDiscovery.current || finding() || result?.sample || queueList) return;
    checkingDiscovery.current = true;
    const generation = stopGeneration.current;
    void (async () => {
      try {
        if (discoveryStarting.current || customActive.current || similarRef.current || jobRef.current) return;
        await settingWrites.current;
        if (isNative()) {
          let pending = await api.pendingDiscovery().catch(() => null);
          if (stopped(generation) || finding()) return;
          // A service restart can leave a saved request without a live job.
          // Resume it even when the queue needs no automatic top-up.
          if (pending?.job === null && pending.done === false) {
            logEvent('discovery', 'resuming');
            extraJob.current = pending.pending_id ?? null;
            discoveryStarting.current = true;
            setStartingDiscovery(true);
            try {
              while (!stopped(generation)) {
                pending = await api.resumePendingDiscoveries();
                if (stopped(generation, pending.job)) return;
                if (pending.job || pending.done !== false) break;
                // The service is finishing another search. Keep our saved request queued.
                await phoneWait(1200);
              }
              if (stopped(generation)) return;
            } catch (error) {
              if (!stopped(generation)) setRunErr((error as Error).message);
              return;
            } finally {
              if (!stopped(generation)) {
                extraJob.current = null;
                discoveryStarting.current = false;
                setStartingDiscovery(false);
              }
            }
          }
          if (pending?.job) {
            await follow(pending.job, generation, pending.done ? pending : undefined);
            return;
          }
        }
        if (discoveryStarting.current || customActive.current || similarRef.current || jobRef.current) return;
        if (stopped(generation)) return;
        const { job: id, active_job, reason } = await api.openFill(reserveOnly);
        if (id) {
          if (!stopped(generation) && isNative()) void api.handoffDiscovery(id).catch(() => undefined);
          await follow(id, generation);
        } else if (active_job && !stopped(generation) && !finding()) {
          await follow(active_job, generation);
        } else if (reason) console.info(`[open-fill] ${reason}`);
      } catch {
        /* Recheck on reconnect or the next visit to Discover. */
      } finally {
        checkingDiscovery.current = false;
      }
    })();
  };

  useEffect(() => {
    if (tab !== 'discover' || queueRestoring || checkingLink) return;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      openFill();
      nudgeMood();
    };
    refresh();
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [tab, queueRestoring, checkingLink, queueList?.id, Boolean(result?.sample)]);

  // A sync can consume the reserve without a local track change. Recheck
  // after a short batch or a busy worker, even on a long uninterrupted song.
  const checkReserve = useRef(() => {});
  checkReserve.current = () => {
    if (queueRestoring || checkingLink || queueList || playingContext !== null || radioStation ||
        !result?.items.length || settings?.discover_while_listening === false ||
        (!songPlaying && (tab !== 'discover' || document.hidden)) || (isNative() && document.hidden)) return;
    openFill(true);
  };
  useEffect(() => {
    const id = setInterval(() => checkReserve.current(), 60_000);
    return () => clearInterval(id);
  }, []);

  const run = async (force = false) => {
    // NEXT-FAV-COLD-001 (owner, 2026-11-23): with no starting song the engine starts from the listener's stars,
    // their listening and their taste map, so a press is never refused here; the engine answers when it truly
    // has nothing to go on.
    void force;
    if (finding()) return;
    const generation = stopGeneration.current;
    discoveryStarting.current = true;
    setStartingDiscovery(true);
    setCustomStatus({ running: false, text: '' });
    setRunErr(null);
    try {
      await settingWrites.current;
      if (stopped(generation)) return;
      const { job: id, active_job, reason } = await api.recommend();
      if (stopped(generation, id)) return;
      if (id) guestDiscoveryRequested();
      discoveryStarting.current = false;
      setStartingDiscovery(false);
      if (id) {
        if (!stopped(generation) && isNative()) void api.handoffDiscovery(id).catch(() => undefined);
        await follow(id, generation);
      }
      else if (active_job) await follow(active_job, generation);
      else if (!jobRef.current && reason) setRunErr(reason);
    } catch (e) {
      if (stopped(generation)) return;
      discoveryStarting.current = false;
      setStartingDiscovery(false);
      setRunErr((e as Error).message);
      setJob(null);
    }
  };

  /**
   * NEXT-FAV-CUSTOM-001: find songs for the listener's own criteria and add them to the end of Now playing. Songs
   * already listed or removed are never added again.
   */
  const runCustom = async (criteria: CustomCriteria) => {
    if (finding()) return;
    const generation = stopGeneration.current;
    customActive.current = true;
    setJob(null);
    setRunErr(null);
    setCustomStatus({ running: true, text: 'Starting\u2026' });
    try {
      const exclude = [...(result?.items ?? []).map((x) => x.track.key), ...hidden];
      await settingWrites.current;
      if (stopped(generation)) return;
      const { job: id } = await api.discoverCustom(criteria, exclude);
      if (stopped(generation, id)) return;
      if (id) guestDiscoveryRequested();
      customJob.current = id;
      for (;;) {
        const status = await pollDiscovery(id, generation);
        if (!status || stopped(generation) || customJob.current !== id) return;
        if (status.done) {
          if (status.error === 'cancelled') { setCustomStatus({ running: false, text: 'Stopped. Nothing was added.' }); break; }
          if (status.error) throw new Error(status.error);
          const out = status.result as unknown as { added: number; reason?: string; queue?: RecResult | null } | null;
          if (out?.queue && out.added > 0) setResult(out.queue);
          const added = out?.added ?? 0;
          setCustomStatus({ running: false, text: added > 0
            ? `Added ${added} ${added === 1 ? 'song' : 'songs'} to Now playing.${out?.reason ? ` ${out.reason}` : ''}`
            : out?.reason || 'No matching songs found. Try fewer genre restrictions or more artist sources.' });
          break;
        }
        const count = status.found ? `${status.found.added} of ${status.found.target} songs · ` : '';
        setCustomStatus({ running: true, text: `${count}${status.progress || 'Finding songs'}\u2026` });
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } catch (e) {
      if (stopped(generation)) return;
      setCustomStatus({ running: false, text: `Could not finish: ${(e as Error).message}` });
    } finally {
      if (!stopped(generation)) {
        customJob.current = null;
        customActive.current = false;
        nudgeMood();
      }
    }
  };

  /** SIMILAR-SOUND-001: the selected song itself, not a general taste seed. Its job is distinct
   * from discovery's progressive job: only the final, audio-verified additions update the queue. */
  /** Returns what it found (or why not), for a caller that is not showing the queue's status line. */
  const findSimilar = async (track: Track): Promise<string | null> => {
    if (finding()) {
      if (!similarRef.current && !pendingSimilar.current) {
        pendingSimilar.current = track;
        setSimilarBusy(true);
        const progress = 'Waiting for the current discovery to finish…';
        setSimilarStatusState(progress);
        showSimilarNote({ phase:'busy', title:track.title, progress });
      }
      return 'Another discovery is running.';
    }
    const generation = stopGeneration.current;
    activeSignalRef.current = { fit: moodFitState?.fit ?? null };
    let said = '';
    const setSimilarStatus = (m: string) => { said = m; setSimilarStatusState(m); };
    similarRef.current = true; setSimilarBusy(true); setSimilarStatus(`Looking for songs that sound like “${track.title}” on all services…`);
    showSimilarNote({ phase: 'busy', title: track.title, progress: 'Looking on every service…' });
    const before = new Set((result?.items ?? []).map((x) => x.track.key));
    try {
      const { job: id } = await api.similar(track);
      if (stopped(generation, id)) return null;
      extraJob.current = id;
      while (!stopped(generation)) {
        const status = await pollDiscovery(id, generation);
        if (!status || stopped(generation)) return null;
        if (status.done) {
          if (status.error) throw new Error(status.error);
          const out = status.result as unknown as { added: number; reached?: number; below?: number; unmeasured?: number; minimum: number; queue?: RecResult; reason?: string } | null;
          if (!out) throw new Error('The sound comparison did not return a result.');
          if (out.queue && out.added > 0) {
            setResult(out.queue);
            setSimilarStatus(similarSummary(out, track.title));
          } else setSimilarStatus(out.reason || `No new songs reached ${out.minimum}% sound match. The list is unchanged.`);
          noteSimilarResult(track.title, out.queue ? out : { ...out, added: 0 }, before);
          break;
        }
        setSimilarStatus(status.progress || 'Comparing the sound…');
        showSimilarNote({ phase: 'busy', title: track.title, progress: status.progress || 'Comparing the sound…' });
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } catch (e) {
      if (stopped(generation)) return null;
      setSimilarStatus(`Could not find similar songs: ${(e as Error).message}`);
      showSimilarNote({ phase: 'error', title: track.title, detail: (e as Error).message });
    }
    finally { if (!stopped(generation)) { extraJob.current = null; similarRef.current = false; setSimilarBusy(false); nudgeMood(); } }
    return said;
  };

  // Finishing a discovery publishes a final status and releases the job.
  // Run the explicit tap once, with the current queue, before any new top-up.
  useEffect(() => {
    const track = pendingSimilar.current;
    if (!track || finding()) return;
    pendingSimilar.current = null;
    void findSimilar(track);
  });

  const cancel = () => {
    pendingSimilar.current = null;
    owedNextRef.current = null;
    stopGeneration.current++;
    logEvent('discovery', 'stop');
    const wasCustom = customActive.current;
    const id = jobRef.current ?? customJob.current ?? extraJob.current;
    if (id) void api.cancelJob(id).catch(() => flash('Could not reach the discovery engine to stop it.'));
    jobRef.current = customJob.current = extraJob.current = null;
    discoveryStarting.current = customActive.current = similarRef.current = moodDiscoverRef.current = false;
    setStartingDiscovery(false);
    setSimilarBusy(false);
    showSimilarNote(null);
    setSimilarStatusState('');
    setCustomStatus({ running: false, text: wasCustom ? 'Stopped. Nothing was added.' : 'Stopped. Nothing more will be added.' });
    setJob(null);
  };

  /**
   * Empty the song list (starting songs + queue). Taste, history and settings stay.
   * QUEUE-CLEAR-REFILL-001 (owner, 2026-12-08): "when the user presses the clear queue button it should automatically
   * find and load 100 more songs for the user based on their current 3 slider settings, listening algorithm, and
   * listening mood". Only once the old queue is really gone, a new one is asked for and followed like any run.
   */
  const clearList = (idle = false, car = false) => {
    if (clearingQueue.current) return Promise.resolve(false);
    // Clear replaces what is on screen even while a discovery run is active:
    // cancel the old run first, clear the list, then start a fresh refill.
    if (finding()) {
      pendingSimilar.current = null;
      owedNextRef.current = null;
      stopGeneration.current++;
      logEvent('discovery', 'stop');
      const ids = new Set([jobRef.current, customJob.current, extraJob.current].filter(Boolean));
      for (const id of ids) void api.cancelJob(String(id)).catch(() => undefined);
      jobRef.current = customJob.current = extraJob.current = null;
      discoveryStarting.current = customActive.current = similarRef.current = moodDiscoverRef.current = false;
      setStartingDiscovery(false);
      setSimilarBusy(false);
      showSimilarNote(null);
      setSimilarStatusState('');
      setCustomStatus({ running: false, text: '' });
      setJob(null);
    }
    const generation = stopGeneration.current;
    const hold=!!linkedLibrary && !idle && !car;
    // Publish the clear first. Only the initiating Docker tab starts an
    // explicit refill. Other devices remain held until new rows arrive.
    const docker = !!window.AirwaveNative?.docker;
    clearingQueue.current = true;
    return (hold ? api.clearQueue(false,linkedLibrary) : api.clearQueue(idle)).then(
      (cleared) => {
        if(!idle){
          if(engineAvailable())engineSend({op:'clear-playback'});
          window.dispatchEvent(new Event('jplay-clear-playback'));
        }
        queueAddTailRef.current = null;
        pendingPick.current = null;
        consumedPicks.current.clear();
        setSeeds([]);
        setQueueList(null);
        setCanRestore(false);
        setResult(null);
        setJob(null);
        setRunErr(null);
        setFocusKey(null);
        setHidden(new Set());
        if (hold || (docker && !idle)) clearLinkedPlayer();
        flash('Now playing queue cleared. Finding 100 new songs from your sliders, your listening and your mood\u2026');
        void (async () => {
          try {
            await settingWrites.current;
            if (stopped(generation, cleared.refill?.job)) return;
            const { job: id, reason } = cleared.refill ?? await api.refill();
            if (stopped(generation, id)) return;
            if (id) {
              guestDiscoveryRequested();
              if (!stopped(generation) && isNative()) void api.handoffDiscovery(id).catch(() => undefined);
              await follow(id, generation);
            } else if (reason) setRunErr(reason);
          } catch (e) {
            if (!stopped(generation)) setRunErr(`Could not find new songs: ${(e as Error).message}`);
          } finally {
            clearingQueue.current = false;
          }
        })();
        return true;
      },
      (e: Error) => { clearingQueue.current = false; if (!idle) flash(`Could not clear the now playing queue: ${e.message}`); return false; },
    );
  };

  /**
   * PLAYLIST-QUEUE-001: a saved list takes the place of the now playing queue. Its songs become the
   * starting songs, the first one plays, and discovery runs from all of them.
   */
  const useListAsQueue = (id: string) => {
    if (blockReplacement()) return;
    api.queuePlaylist(id).then(
      (r) => {
        setSeeds(r.seeds);
        setQueueList(r.playlist ?? null);
        setCanRestore(Boolean(r.can_restore));
        setResult(null);
        setJob(null);
        setRunErr(null);
        setHidden(new Set());
        setFocusKey(null);
        setTab('discover');
        // SHUFFLE-START-001: shuffled, the list opens on a song already held in full.
        startList(r.seeds, (first) => play(playbackRows([first])[0]!, { newRound: true }));
        const name = r.playlist?.name ?? 'The list';
        flash(`“${name}” is your now playing queue: ${r.seeds.length} starting ${r.seeds.length === 1 ? 'song' : 'songs'}. Finding new music from ${r.seeds.length === 1 ? 'it' : 'them'}…${r.missing ? ` ${r.missing} could not be looked up.` : ''}`);
        void run(true);
      },
      (e: Error) => flash(e.message),
    );
  };

  /** Bring back the now playing queue a saved list replaced. */
  const restoreQueue = () => {
    if (blockReplacement()) return;
    api.restoreQueue().then(
      (r) => {
        setSeeds(r.seeds);
        setQueueList(null);
        setCanRestore(false);
        setListMix(null);
        setJob(null);
        setHidden(new Set());
        setResult(null);
        api.last().then((x) => setResult((prev) => prev ?? x), () => undefined);
        flash('Your earlier now playing queue is back.');
      },
      (e: Error) => flash(e.message),
    );
  };

  // The list's mix, again whenever its songs change or a run has learned more of their genres.
  useEffect(() => {
    if (!queueList) return;
    let live = true;
    api.playlistMix(queueList.id).then((m) => live && setListMix(m), () => live && setListMix(null));
    return () => {
      live = false;
    };
  }, [queueList, lists, job?.done]);

  // Only the mix of the list now in the queue, never a stale one from the list before it.
  const shownMix = queueList && listMix?.id === queueList.id ? listMix : null;

  const loadSample = () => {
    if (blockReplacement()) return;
    setJob(null);
    setRunErr(null);
    api
      .sample()
      .then(applyResult)
      .catch((e: Error) => setRunErr(`Sample data is not available: ${e.message}`));
  };

  // Count an impression only for rows that were actually drawn, once per result set.
  useEffect(() => {
    if (!result || result.sample) return;
    const fresh = items.map((x) => x.track.key).filter((k) => !shownRef.current.has(k));
    if (!fresh.length) return;
    fresh.forEach((k) => shownRef.current.add(k));
    api.impressions(fresh).catch(() => undefined);
  }, [items, result]);

  // ---------------------------------------------------------------- playback
  // SHUFFLE-ROUND-001: row taps and refreshes within one list must not erase its heard set.
  // A genuinely different playback context starts its own round and navigation history.
  const enterPlayingContext = (context: string | null) => {
    if (context !== playingContext) {
      heardRef.current = new Set();
      historyRef.current = [];
      historyPosRef.current = -1;
    }
    setPlayingContext(context);
  };
  /** SHUFFLE-START-001: bumped by every play, so a list start still looking gives way to it. */
  const startTokenRef = useRef(0);
  const cancelFiniteFor = (key: string) => {
    if (playing?.track.key !== key && (repeat === 'once' || repeat === 'twice')) {
      changeRepeat('off');
    }
  };
  // A row tap is an explicit play request even when native restore already selected the same paused song.
  // Passive restore/adoption does not call this helper and must remain paused.
  const resumeChosenNative = (key: string) => {
    const st = engineAvailable() ? engineState() : null;
    if (st?.id === key && (st.ended || !st.playWhenReady)) engineSend({ op: 'play' });
  };
  /**
   * DL-FAST-002: the song the listener just chose goes to the front of the queue cache.
   *
   * Without this, a press on a row 60 songs down the queue waits behind all of them — measured on vc138 a song
   * takes about 2.3 s on Windows and 10-15 s on a phone, so the row being watched is the last to turn blue.
   * The loader's manual keys already outrank the automatic list and survive it moving on (QUEUE-CTRL-001).
   */
  const prioritisePress = (t: Track) => {
    if (!downloadsAvailable() || queueAudio.isReady(t) || hubStream(t.key)) return;
    // A queue that cannot fill a cache (a test double, or a platform with no downloader) just has nothing to order.
    queueAudio.downloadAll?.([t], true);
  };
  const play = (it: RecItem, o?: { newRound?: boolean; advance?: boolean; back?: boolean; forward?: boolean; keepList?: boolean; at?: number; pick?: boolean }) => {
    if (it.track.provider === 'radio' && it.track.radio_station) { tune(it.track.radio_station); return; }
    if (radioSession.get().station) {
      if (!window.AirwaveNative?.docker) { void radioSession.stop().then(() => play(it, o)); return; }
      void radioSession.stop();
    }
    // A transport press should not wait for React to render every visible row.
    // Send a held file or a validated stream source before repainting the queue.
    const sent = startSelection(it.track);
    if (!sent || o?.pick) prioritisePress(it.track);
    resumeChosenNative(it.track.key);
    startTokenRef.current++;
    cancelFiniteFor(it.track.key);
    // Playing from the queue leaves any saved list behind, so the queue's own rule applies again.
    if (!o?.keepList) { playingListRef.current = null; enterPlayingContext(null); setAlbumPlaying(false); }
    playedRef.current.add(it.track.key);
    countSong(it.track.key);
    if (o?.newRound) { heardRef.current = new Set(); setShuffleEpoch((n) => n + 1); }
    heardRef.current.add(it.track.key);
    // SHUFFLE-ONCE-001: a song started in the now playing queue is heard for good, even if the app closes mid-way.
    if ((!o?.keepList || playingContext === null) && !result?.sample) {
      rememberStarted(it.track.key);
      if (!heardOnRecord.has(it.track.key)) startTransition(() => setHeardOnRecord((h) => new Set(h).add(it.track.key)));
    }
    // FORWARD-HISTORY-001: a Back or a Forward press is a walk along the trail, not a new song in it; `at` is where
    // the walked-to song sits. Anything else is a fresh pick, which drops whatever the listener had walked back past.
    if (o?.at !== undefined) historyPosRef.current = o.at;
    else if (!o?.back && !o?.forward) pushHistory(it.track.key);
    if (!o?.back && !o?.forward) artistRunRef.current = [...artistRunRef.current.slice(-(MAX_ARTIST_RUN - 1)), it.track.artists?.[0] ?? it.track.artist ?? ''];
    setPlaying({ track: it.track, playback: it.playback, ...(o?.advance ? { advance: true } : {}), ...(sent ? { nativeStarted: true } : {}) });
    setFocusKey(it.track.key);
  };
  const queueAddTailRef = useRef<{ current: string | null; last: string } | null>(null);
  const queueWriteRef = useRef<Promise<void>>(Promise.resolve());
  const pendingPick = useRef<{ key: string; until: number } | null>(null);
  const consumedPicks = useRef(new Set<string>());
  const requested = useMemo(() => requestedRun(items, playingContext === null ? playingKey : null, consumedPicks.current),
    [items, playingContext, playingKey]);
  useLayoutEffect(() => {
    if (playingKey && playingContext === null) consumedPicks.current.add(playingKey);
    if (pendingPick.current?.key !== playingKey || songPlaying) pendingPick.current = null;
    if (queueAddTailRef.current?.current !== playingKey) queueAddTailRef.current = null;
  }, [playingKey, playingContext, songPlaying]);
  const activeQueueKey = () => {
    if (radioSession.get().station) return null;
    // Successive taps can reach the bridge before the first play report or React commit.
    const pending = pendingPick.current;
    const state = engineAvailable() ? engineState() : null;
    if (pending && pending.until > Date.now() && state?.id !== pending.key) return pending.key;
    if (!playingKey || playingContext !== null) return null;
    const active = state?.id === playingKey ? state.playWhenReady && !state.ended && !state.error : songPlaying;
    return active && (items.some(x => x.track.key === playingKey) || visibleSeeds.some(t => t.key === playingKey)) ? playingKey : null;
  };
  /** Keep the UI and persisted queue in tap order, even before the previous write returns. */
  const addToDiscoverQueue = (t: Track, placement: 'play' | 'next' | 'first' = 'next') => {
    const existing = result?.items.find((x) => x.track.key === t.key) ?? addedRow(t);
    const current = activeQueueKey();
    if (placement === 'next' && (current === t.key || (current && requested.some(x => x.track.key === t.key)))) return Promise.resolve(true);
    const tail = queueAddTailRef.current;
    if (placement === 'next' && tail?.current === current && tail.last === t.key) return Promise.resolve(true);
    const after = placement !== 'next' ? null : tail?.current === current ? tail.last :
      current ? requested.at(-1)?.track.key ?? current : null;
    if (placement === 'next') consumedPicks.current.delete(t.key);
    const row = placement === 'play' ? existing : { ...existing, added: true,
      pickedFirst: !current || placement === 'first', queuedAfter: current && after ? after : undefined };
    queueAddTailRef.current = placement === 'next' ? { current, last: t.key } : null;
    setResult((prev) => {
      if (!prev && placement !== 'play') return { items: [row], count: 1, asked: 1, phase: 'final', sources: {}, audio: {}, timings: {}, transfer: {} };
      if (!prev) return prev;
      if (placement === 'play' && prev.items.some(x => x.track.key === t.key)) return prev;
      const next = insertAfter(prev.items, row, placement === 'play' ? prev.items.at(-1)?.track.key ?? null : after);
      return { ...prev, items: next, count: next.length };
    });
    // The engine stores one queue snapshot per write. Concurrent requests could persist out of tap order.
    const write = queueWriteRef.current.then(() => placement === 'play' ? api.queueAdd(row, null, 'append') : api.queueAdd(row, after));
    queueWriteRef.current = write.then(() => undefined, () => undefined);
    return write.then(
      (saved) => { setResult((prev) => prev ?? saved); return true; },
      (e: Error) => {
        if (queueAddTailRef.current?.last === t.key) queueAddTailRef.current = null;
        flash(`Could not add that: ${e.message}`);
        // A rejected write must not leave a false "in queue" badge.
        void api.last().then(applyResult, () => setResult((prev) => {
          if (!prev) return prev;
          const restored = result?.items ?? [];
          return { ...prev, items: restored, count: restored.length };
        }));
        return false;
      },
    );
  };
  // Only the explicit Restore control may replace a playlist-backed queue.
  const addPlayedSong = (t: Track) => {
    if (visibleSeeds.some(seed => seed.key === t.key)) return;
    void addToDiscoverQueue(t, 'play');
  };
  // A rapid A → B → A can arrive before the bridge reports B. Always send the
  // new selection in order, even when the last native snapshot still says A.
  const startSelection = (t: Track) => {
    // Start a held file in the gesture, before queue bookkeeping or storage writes.
    if (navigator.userActivation?.isActive !== false) {
      readyTap.current?.(t);
      playbackSession();
    }
    const link = String(t.provider) === 'imported' && t.url?.startsWith('imported:')
      ? t.url : queueAudio.readyUrl?.(t);
    markPlay(t.key, Boolean(link) || queueAudio.isReady(t));
    if (!engineAvailable() || playing?.track.key === t.key) return false;
    const song = engineSong(t, Boolean(link), link ?? hubStream(t.key) ?? queueAudio.sourceHint?.(t) ?? null);
    return Boolean(song.source && engineSend({ op: 'load', song, positionMs: 0, play: true, rev: engineRev() }));
  };
  const previewTrack = (t: Track) => {
    if (t.provider === 'radio' && t.radio_station) { tune(t.radio_station); return; }
    if (radioSession.get().station) {
      if (!window.AirwaveNative?.docker) { void radioSession.stop().then(() => previewTrack(t)); return; }
      void radioSession.stop();
    }
    const sent = startSelection(t);
    resumeChosenNative(t.key);
    countSong(t.key);
    startTokenRef.current++; cancelFiniteFor(t.key);
    setPlaying({ track: t, playback: playbackOfTrack(t), ...(sent ? { nativeStarted: true } : {}) });
  };
  const playDiscoverTrack = (t: Track) => {
    // Starting songs already belong to queuePlayRows. Re-adding one moves its row.
    playingListRef.current = null;
    setAlbumPlaying(false);
    enterPlayingContext(null);
    prioritisePress(t);
    heardRef.current.add(t.key);
    pushHistory(t.key);
    previewTrack(t);
  };
  /** A radio song or artist name was clicked: leave the live stream and play the real catalogue song. */
  const playFromRadio = (t: Track) => {
    const go = () => playFromSearch(t, [t]);
    if (radioSession.get().station && !window.AirwaveNative?.docker) { void radioSession.stop().then(go); return; }
    if (radioSession.get().station) void radioSession.stop();
    go();
  };
  /** ONE-QUEUE-001: ordinary song picks join Discover; album playback keeps its own order. */
  const playFromSearch = (t: Track, list: Track[], o?: { album?: boolean; carList?: boolean }) => {
    const keepList = o?.album || o?.carList;
    playingListRef.current = null;
    setAlbumPlaying(Boolean(o?.album));
    setSearchList(keepList ? (list.length ? list : [t]) : []);
    // SEARCH-DL-001: a searched song not on the phone is asked for, or the native queue waits forever.
    if (!window.AirwaveNative?.docker && !hubStream(t.key) && searchPlayNeedsDownload(t, { downloadsOn: downloadsAvailable(), isReady: (x) => queueAudio.isReady(x) })) void dls.downloadTrack(t);
    prioritisePress(t);
    if (!keepList) addPlayedSong(t);
    enterPlayingContext(keepList ? SEARCH_CONTEXT : null);
    heardRef.current.add(t.key);
    pushHistory(t.key);
    previewTrack(t);
  };
  /** A song played from the Saved view; `listId` is the list it came from, so that list's rule judges it. */
  const playFromSaved = (t: Track, listId?: string) => {
    if (!listId) {
      // All saved is a view, not a playlist: the chosen song joins the same Discover queue.
      playingListRef.current = null;
      setAlbumPlaying(false);
      setSearchList([]);
      prioritisePress(t);
      addPlayedSong(t);
      enterPlayingContext(null);
      heardRef.current.add(t.key);
      pushHistory(t.key);
      previewTrack(t);
      return;
    }
    playingListRef.current = listId;
    setAlbumPlaying(Boolean(listId && lists.find((l) => l.id === listId)?.album));
    prioritisePress(t);
    enterPlayingContext(listId ?? 'all');
    heardRef.current.add(t.key);
    pushHistory(t.key);
    previewTrack(t);
  };
  /**
   * SHUFFLE-START-001: start a whole list. Shuffled, it opens on a song already held in full. A list
   * the app has not examined reads as "nothing held" (or as holding only the song it happens to be
   * playing), so it first asks what is held: file checks only, nothing when every song has been
   * examined already, and bounded by LIST_LOOK_MS. Anything the listener plays meanwhile wins.
   */
  const startList = (list: readonly Track[], go: (t: Track) => void) => {
    const ready = readyFilter(queueAudio, downloadsAvailable() && autoPreload, hubStream);
    const token = ++startTokenRef.current;
    const begin = () => {
      if (token !== startTokenRef.current) return;
      const t = listStart(list, { shuffle, ready });
      if (t) go(t);
    };
    const look = (queueAudio as { look?: (tracks: readonly Track[]) => Promise<unknown> }).look;
    if (!shuffle || !ready || !list.length || typeof look !== 'function') return begin();
    void settledWithin(Promise.resolve().then(() => look.call(queueAudio, list)), LIST_LOOK_MS).then(begin);
  };
  const playAll = (list: Track[]) => startList(list, (t) => playFromSearch(t, list));
  const playAlbum = (list: Track[]) => startList(list, (t) => playFromSearch(t, list, { album: true }));
  // A full album keeps its own track order. Singles join the queue like any search pick.
  const keepsOwnOrder = (target: AlbumTarget | ArtistTarget, list: Track[] | null | undefined): boolean => {
    if ('single' in target && target.single) return false;
    return (list?.length ?? 0) > 1;
  };
  const playAllSaved = (list: Track[], listId: string) => startList(list, (t) => playFromSaved(t, listId));
  const playPick = (t: Track) => {
    if (radioSession.get().station) {
      if (!window.AirwaveNative?.docker) { void radioSession.stop().then(() => playPick(t)); return; }
      void radioSession.stop();
    }
    const row = items.find(x => x.track.key === t.key) ?? items.find(x => sameRecording(x.track, t)) ?? addedRow(t);
    const active = activeQueueKey();
    if (active) {
      if (row.track.key === active) return;
      prioritisePress(row.track);
      void addToDiscoverQueue(row.track).then(ok => { if (ok) flash(`Queued “${row.track.title}” to play next.`); });
      return;
    }
    // A grid selection may never have had a queue preloader entry. Request
    // its source even when an immediate native load has already been sent.
    void addToDiscoverQueue(row.track, 'first');
    pendingPick.current = { key: row.track.key, until: Date.now() + 2000 };
    setShowShuffleOrder(false);
    setSearchList([]);
    play(row, { pick: true });
    setShowHistory(false);
  };
  // PLAYLIST-QUEUE-001: with a saved list in the now playing queue, its songs play first, in the list's
  // order, then the songs discovered from them. Otherwise the queue is the discovered songs, as before.
  const queueRows = useMemo(() => linkedPlaylistRows(items, visibleSeeds, !!queueList), [items, visibleSeeds, queueList]);
  const queueBase = useMemo(() => linkedQueueBase(queueRows, visibleSeeds), [queueRows, visibleSeeds]);
  // Selecting a song does not change the linked order. Keep the row array
  // stable so each transport press can reuse seed matching and queue projections.
  const sharedRows = useMemo(() => linkedQueue ? linkedRows(queueBase, sharedOrder.keys) : null,
    [linkedQueue, queueBase, sharedOrder.keys]);
  const queueOrder = useMemo(() => sharedRows ??
    withRequestedNext(shuffle && playOrder.length ? restoreOrder(queueBase, playOrder) : queueBase, playingKey, requested),
    [sharedRows, queueBase, shuffle, playOrder, playingKey, requested]);
  // Readiness selects a starting point. It must never rewrite the order:
  // a slower device may have a completely different set of cached files.
  const mayStartHeld = !queueList && !result?.sample && !queueBase[0]?.pickedFirst;
  const dockerStart = !!window.AirwaveNative?.docker && mayStartHeld;
  const idleDesktop = !playingKey && !!window.AirwaveNative?.desktopHub && mayStartHeld;
  const discoverOnce = playingContext === null && !queueList && !result?.sample;
  // The linked catalog can repair missing slots by key. Never silently
  // replace an unheard selection with a later cache hit.
  const orderedDiscover = discoverOnce && (linkedQueue || (!shuffle && !!window.AirwaveNative?.docker));
  // An unsynced tap, an order edit or an incomplete queue temporarily owns
  // the cursor. Keep the shared count while the new selection is in flight.
  const linkedPlan = linkedQueue && playingContext === null && !sharedOrder.pending &&
    sharedPlan?.orderVersion === sharedOrder.version ? sharedPlan : null;
  const sharedTracks = useMemo(() => linkedPlan &&
    plannedTracks(linkedPlan, queueOrder.map(r => r.track), playing?.restored ? null : playingKey),
    [linkedPlan, queueOrder, playingKey, playing?.restored]);
  // A queue-level Play can outrun its acknowledgement. Keep the confirmed
  // suffix while that head starts. A different local pick still takes priority.
  const committedKeys = useMemo(() => {
    if (!orderedDiscover || !linkedPlan || !linkedPlan.keys.length) return [];
    if (sharedTracks) return linkedPlan.keys;
    if (playingKey !== linkedPlan.keys[0] ||
        !plannedTracks(linkedPlan,queueOrder.map(r => r.track))) return [];
    return linkedPlan.keys.slice(1);
  }, [orderedDiscover, linkedPlan, sharedTracks, playingKey, queueOrder]);
  const hasSelectedHead = !!playingKey && !committedKeys.includes(playingKey) &&
    (linkedPlan?.current === playingKey || linkedPlan?.keys[0] === playingKey);
  const queuePlayRows = useMemo(() => committedRows(queueOrder,
    hasSelectedHead && playingKey && committedKeys.length ? [playingKey,...committedKeys] : committedKeys),
    [queueOrder, committedKeys, hasSelectedHead, playingKey]);
  const sharedUpcoming = useMemo(() => {
    const offset = hasSelectedHead ? 1 : 0;
    return queuePlayRows.slice(offset, offset + committedKeys.length);
  }, [queuePlayRows, committedKeys, hasSelectedHead]);
  const actualHistory = heardNow();
  const playbackHeard = useMemo(() => playbackHistory(actualHistory, committedKeys,
    playing?.restored ? undefined : heardRef.current),
    [actualHistory, committedKeys, playing?.restored, playingKey, nativeRoundRevision]);
  const discoverShuffle = shuffle && playingContext === null && !result?.sample;
  const visibleOrder = linkedQueue || (discoverShuffle && showShuffleOrder) ? queueOrder : queueBase;
  // Shared order includes the history at the head. A queue-level Play must
  // skip it on both devices, while a tap on a specific row remains explicit.
  const startRows = () => {
    if (queueList || result?.sample) return queueOrder;
    const heard = discoverOnce ? heardNow() : heardOnRecord;
    if (sharedUpcoming.length && (!queueBase[0]?.pickedFirst || queueBase[0].track.key === committedKeys[0])) {
      const fresh = sharedUpcoming.filter(row => (playing?.restored || row.track.key !== playingKey) &&
        !playbackHeard.has(row.track.key) && !hidden.has(row.track.key));
      if (fresh.length) return fresh;
    }
    return queueOrder.filter(row => row.track.key !== playingKey && !heard.has(row.track.key));
  };
  const firstHeld = () => cachedStart(orderedDiscover ? startRows().slice(0, 1) : startRows(), t => queueAudio.isReady(t) || !!hubStream(t.key));
  // Selecting a row sets playingKey before a source is known. A failed
  // selection can remain on the deck indefinitely, including after a handoff.
  // Never make that row the queue's start merely because it is selected.
  const blocked = !!playing && playing === unavailableSelection && playingContext === null;
  const canStartQueue = !playingKey || blocked || (!!playing?.restored && !songPlaying);
  const idleStart = useSyncExternalStore(subscribeQueue, () => (dockerStart || idleDesktop) && canStartQueue ? firstHeld() : null);
  const visibleQueue = visibleOrder;
  const queueIdentity = useMemo(() => visibleQueue.map(row => row.track.key).join('\n'), [visibleQueue]);
  const [walk, setWalk] = useState<string[]>([]);
  useEffect(() => {
    if (shuffle || !discoverOnce || !playingKey) setWalk(previous => previous.length ? [] : previous);
  }, [shuffle, discoverOnce, playingKey, linkedLibrary]);
  const selectRow = (it: RecItem, keepList = false) => {
    if (!shuffle && (!keepList || discoverOnce)) {
      const at = queueOrder.findIndex(x => x.track.key === it.track.key);
      setWalk(at < 0 ? [] : queueOrder.slice(at).map(x => x.track.key));
    }
    play(it, {keepList});
  };
  const playRow = (it: RecItem) => selectRow(it);
  const stepHistory = useMemo(() => !shuffle && discoverOnce
    ? orderedHistory(playbackHeard, walk, playingKey) : playbackHeard,
    [playbackHeard, shuffle, discoverOnce, walk, playingKey, heardOnRecord, nativeRoundRevision]);
  const playQueue = () => {
    const select = (t: Track) => {
      const it = queueRows.find((x) => x.track.key === t.key);
      if (it) play(it);
      else playDiscoverTrack(t);
    };
    if (!queueList && !result?.sample && !startRows().length) {
      owedNextRef.current = playingKey ?? '';
      askQueueTopUp(playingKey ?? '', true);
      flash('Every song in this queue has played. Waiting for new songs.');
      return;
    }
    if (orderedDiscover) {
      const first = startRows()[0];
      if (first) select(first.track);
      return;
    }
    const preferReady = canStartQueue && (dockerStart || (idleDesktop && !!idleStart));
    if (!(linkedQueue && discoverShuffle) && !preferReady) {
      const rows = startRows();
      return startList(rows.map(x => x.track), select);
    }
    const token = ++startTokenRef.current;
    const begin = () => {
      if (token !== startTokenRef.current) return;
      const held = firstHeld();
      const row = visibleOrder.find(x => x.track.key === held) ?? startRows()[0];
      if (!row) return;
      select(row.track);
    };
    // A cold tab may not yet have checked the server's file index. Never
    // wait for a lookup when a confirmed row can already start.
    if (firstHeld() || !queueAudio.look) return begin();
    void settledWithin(queueAudio.look(startRows().map(x => x.track)), LIST_LOOK_MS).then(begin);
  };
  // The rows the skip buttons walk: the queue, the saved list played from, or the search results.
  const activeItems = useMemo(() => contextRows(playingContext, { queueRows: queuePlayRows, search: searchList, saved, lists }), [queuePlayRows, playingContext, searchList, saved, lists]);
  // JPLAY-BRAND-001: the logo takes the listening mood's colour (else the song playing's).
  const knownChars = activeItems.find((x) => x.track.key === playing?.track.key)?.characteristics ?? playing?.track.characteristics ?? null;
  const ownPlayingChars = knownChars?.family || knownChars?.genres?.length || knownChars?.subgenre ||
    knownChars?.families?.length || knownChars?.styles?.length ? knownChars : null;
  // A song played from search results carries no genres: ask the engine (as the rows' bubbles do).
  const [askedChars, setAskedChars] = useState<{ key: string; c: Characteristics } | null>(null);
  useEffect(() => {
    const t = playing?.track;
    if (!t || ownPlayingChars || askedChars?.key === t.key) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const ask = () => {
      api.genres([t]).then((r) => {
        if (!live) return;
        const c = r.items?.[t.key] ?? null;
        if (c) setAskedChars({ key: t.key, c });
        if (r.pending?.includes(t.key) && ++tries < 6) timer = setTimeout(ask, 3000);
      }, () => undefined);
    };
    ask();
    return () => { live = false; if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing?.track.key, Boolean(ownPlayingChars)]);
  const playingChars = ownPlayingChars ?? (askedChars?.key === playing?.track.key ? askedChars?.c : null) ?? null;
  const logoTint = moodTint(moodLead, playingChars);
  /**
   * MOOD-QUEUE-001 (owner, 2026-11-19): mood influences discovery and shuffle without moving rows. It never
   * applies to an album or saved list played in order (only with shuffle on), nor to search results.
   */
  const moodOn = settings?.mood_queue !== false && !result?.sample;
  const moodQueueScope = moodOn && playingContext === null && (!queueList || shuffle);
  const moodListScope = moodOn && playingContext !== null && playingContext !== SEARCH_CONTEXT && shuffle;
  // The listen meter excludes seeks, pauses and buffering. A few milestones
  // keep mood current without reranking on every playback tick.
  const moodHeard = useRef({ key: playingKey, seconds: 0 });
  useEffect(() => { moodHeard.current = { key: playingKey, seconds: 0 }; }, [playingKey]);
  // A late genre lookup should refresh the scores. Changing display order alone should not.
  const moodInputs = useMemo(() => activeItems.map(row => {
    const c = row.characteristics;
    return [row.track.key, c?.family, c?.subgenre, c?.genres?.join(','), c?.styles?.join(',')].join('|');
  }).sort().join('\n'), [activeItems]);
  const moodListen = (key: string, seconds: number) => {
    const current = moodHeard.current;
    if (key !== current.key || current.seconds >= 45) return;
    const before = current.seconds;
    current.seconds = seconds;
    if ((before < 8 && seconds >= 8) || (before < 22 && seconds >= 22) || (before < 45 && seconds >= 45)) nudgeMood();
  };
  useEffect(() => {
    const seq = ++moodSeq.current;
    if (!moodOn) { moodPreferRef.current = null; moodOrderRef.current = []; setMoodFitState(null); return; }
    const planQueue = moodQueueScope || moodListScope;
    const rows = moodQueueScope ? (result?.items ?? []) : planQueue ? activeItems : [];
    const movable = moodMovable(rows, { currentKey: playingKey, played: playedRef.current, hidden });
    if (!planQueue) { moodPreferRef.current = null; moodOrderRef.current = []; setMoodFitState(null); }
    if (!playingKey && !movable.length && !moodTrigger) return;
    // Membership still covers the full queue, including songs beyond this plan.
    const keys = new Set(movable.map((x) => x.track.key));
    const shownNow = moodOrderRef.current.filter((k) => keys.has(k));
    const timer = window.setTimeout(() => {
      const heard = Math.floor(moodHeard.current.seconds);
      const cur = playing && heard > 0 ? { track: playing.track, characteristics: playingChars, heard } : undefined;
      // Every song the shuffle may pick from is scored too (hand-added ones, a list's songs), never moved.
      const score = !planQueue ? [] : activeItems.filter((x) => !keys.has(x.track.key) && x.track.key !== playingKey && !hidden.has(x.track.key)).slice(0, 400);
      const shown = shownNow.length ? shownNow : movable.slice(0, MOOD_ROW_LIMIT).map(x => x.track.key);
      api.mood({ upcoming: movable, score, shown, current: cur })
        .then((plan) => {
          if (seq !== moodSeq.current || plan.off) return;
          if (!loggedLargeMood.current && movable.length > MOOD_ROW_LIMIT) {
            loggedLargeMood.current = true;
            logEvent('mood', 'ready', plan.order.length, movable.length);
          }
          setMoodLead({ leading: plan.leading ?? [], confidence: plan.confidence ?? 0 });
          setMoodSet(prev => {
            const state = plan.manual ?? prev;
            return state ? { ...state, following: true, leading: plan.leading ?? [], confidence: plan.confidence ?? 0 } : null;
          });
          if (!planQueue) return;
          moodPreferRef.current = new Map(plan.order.map((k, i) => [k, i] as const));
          if (plan.fit) setMoodFitState({ fit: new Map(Object.entries(plan.fit)), confidence: plan.confidence ?? 0 });
          if (!moodQueueScope || discoverShuffleRef.current) return;
          moodOrderRef.current = plan.order;
        }, () => undefined);
    }, 600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moodTrigger, playingKey, moodOn, moodQueueScope, moodListScope, settings?.adventurous, settings?.mood_lead, settings?.genre_run_limit, moodInputs, playingChars, hidden, shuffle]);
  // The moved rows slide from their old places (FLIP); with reduced motion they are only marked.
  const playingLiked = Boolean(playingKey && flags[playingKey]?.like);
  const playingDisliked = Boolean(playingKey && flags[playingKey]?.dislike);
  const inQueue = playingKey != null && activeItems.some((x) => x.track.key === playingKey);
  const ready = readyFilter(queueAudio, downloadsAvailable() && autoPreload, hubStream);
  // A Docker match becoming a local file must still refresh the car's file flag.
  const readySignature = useSyncExternalStore(subscribeQueue, () => ready ? activeItems.map(({track}) => {
    if (queueAudio.isReady(track)) return 'local:' + track.key;
    return String(track.provider) !== 'imported' && hubStream(track.key) ? 'hub:' + track.key : '';
  }).join('\0') : '');
  // SEARCH-QUEUE-001: sequential search Next may fetch its selected full song. Shuffle, however,
  // must obey local readiness even in a search list (SHUFFLE-ROUND-001).
  // PLAY-IN-ORDER-001 (owner, 2026-12-05): in order, the next and previous songs are the list's own, even while their
  // download runs; the player streams them from their platform meanwhile. Shuffle still steps between held files.
  // `ready` is a fresh closure every render but asks the preloader live, so only whether it exists matters here.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const orderReady = useMemo(() => inOrderReady(ready, activeItems, (t) => (queueAudio as { sourceHint?: (x: Track) => string | null }).sourceHint?.(t) ?? null), [ready !== undefined, activeItems]);
  // Ordered playback takes a live stream in its actual slot. A failed
  // source is never a reason to reopen the same URL on every advance.
  const availableInOrder = useMemo(() => orderReady && ((t: Track) => {
    if (ready?.(t)) return true;
    const state = queueAudio.cardOf?.(t.key, {kept:false,percent:null})?.state;
    // A failed file cache is independent of the shell's YouTube stream.
    const canRecover = /^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(t.url ?? '');
    return state !== 'blocked' && (state !== 'failed' || canRecover) && orderReady(t);
  }), [orderReady, readySignature]);
  const stepReady = orderedDiscover || (playingContext === SEARCH_CONTEXT && !shuffle) ? undefined : followReady(shuffle, ready, availableInOrder);
  const laterReady = stepReady && shuffle ? availableInOrder : undefined;
  // MOOD-QUEUE-001: with shuffle on, the next song is picked from the few that fit the mood best.
  const moodShuffle = moodOn && shuffle && moodFitState ? { fit: moodFitState.fit, confidence: moodFitState.confidence, adventurous: settings?.adventurous ?? 1.0 } : null;
  // SHUFFLE-ORDER-001: in the Discover queue playback walks a separate shuffle order.
  discoverShuffleRef.current = discoverShuffle;
  // ARTIST-RUN-001 (owner, 2026-11-24): the Discover queue's shuffle never plays one artist more than four times in a row
  // while another artist's song is there to play.
  const queueOpts = { discover: discoverOnce, shuffle, repeat, heard: stepHistory, ready: stepReady, readyLater: laterReady, inOrder: discoverShuffle, recentArtists: discoverShuffle ? artistRunRef.current : undefined, mood: discoverShuffle ? null : moodShuffle, prefer: !discoverShuffle && moodOn && shuffle && !moodShuffle ? moodPreferRef.current ?? undefined : undefined };
  /**
   * FORWARD-HISTORY-001: the song one step forward along the trail — the one the listener left behind by pressing
   * Back (Back walks the trail only while shuffled, so Forward does the same). While it exists it IS the queue's next
   * song, by press and by the song playing out alike, so the pinned Up Next and the engine's cue still name what
   * really plays (QUEUE-NEXT-001); once the trail runs out the round carries on as before.
   */
  const forwardTrail = (): { step: QueueStep; at: number } | null => {
    if (!shuffle || historyPosRef.current < 0 || historyRef.current[historyPosRef.current] !== playingKey) return null;
    const there = historyStep(historyRef.current, historyPosRef.current, playingKey, stepReady ? activeItems.filter((x) => stepReady(x.track)) : activeItems, hidden, 1);
    if (!there || (stepReady && !stepReady(there.item.track))) return null;
    // ARTIST-RUN-001: the step forward plays a song, so it counts towards the four-in-a-row limit exactly as a Next
    // press does: a fifth song by one artist gives way to another artist's song while the round still holds one.
    const run = discoverShuffle ? runArtist(artistRunRef.current) : '';
    const theirs = (x: RecItem) => !run || rowArtist(x.track) !== run;
    if (!theirs(there.item) && activeItems.some((x) => x.track.key !== playingKey && !hidden.has(x.track.key) && !heardNow().has(x.track.key) && canPlayHere(x.playback) && (!stepReady || stepReady(x.track)) && theirs(x))) return null;
    return { step: { item: there.item, wrapped: false }, at: there.at };
  };
  const forwardStep = forwardTrail()?.step ?? null;
  const requestedStep = requested[0] && inQueue ? { item: requested[0], wrapped: false } : null;
  const linkedSuccessor = () => {
    if (!playingKey || !sharedUpcoming.length) return null;
    const item = sharedUpcoming.find(x => x.track.key !== playingKey && !stepHistory.has(x.track.key) && !hidden.has(x.track.key));
    return item ? {item, wrapped:false} : null;
  };
  const nextStep = requestedStep ?? forwardStep ?? linkedSuccessor() ?? stepQueue(activeItems, inQueue ? playingKey : null, 1, hidden, queueOpts);
  // An explicit Next can open a new round when the automatic one stops (owner 2026-11-28). Computed only when the
  // automatic step is empty, so the shuffle's committed pick is not rewritten on ordinary renders.
  // `peek`: availability only, so rendering never commits a shuffle pick; goNext makes the real choice.
  const nextPressReady = nextStep ?? stepQueue(activeItems, inQueue ? playingKey : null, 1, hidden, { ...queueOpts, manual: true, peek: true });
  /**
   * AA-NEXT-DRY-001 (Android parity): the step a press can be answered with when NO song the app already holds is
   * left. The Android engine answers such a press by streaming an unheard song whose file is still downloading
   * (PlayQueue.advanceFetchable from EnginePlayer.queueSkip), and the car keeps one window ahead so the control stays
   * live (roundTimeline keepNext). Readiness is dropped, `canPlayHere` is not, so this only ever offers a song this
   * shell can actually stream. Automatic advance never uses it: it still waits for a held song (SHUFFLE-STAY-001).
   */
  const nextFetchable = (peek: boolean) => stepQueue(activeItems, inQueue ? playingKey : null, 1, hidden, { ...queueOpts, ready: undefined, manual: true, peek });
  const moves = (s: QueueStep | null) => (s && s.item.track.key !== playingKey ? s : null);
  const pressStep = (held: QueueStep | null, peek: boolean): QueueStep | null => {
    if (moves(held) && !held!.wrapped) return held;
    const fetched = moves(nextFetchable(peek));
    // Exhausting the HELD files is not exhausting the queue: unheard fetchable songs precede any replay.
    if (fetched && !fetched.wrapped) return fetched;
    // The service and phone share one round. Only Discover may ask for a top-up at its end.
    if (engineAvailable() && shuffle && !discoverShuffle) return null;
    return moves(held) ?? fetched ?? held;
  };
  const nextPress = pressStep(nextPressReady, true);
  /** The listener's place in the trail, or its end for a song the trail does not track (one resumed from a save). */
  const trailPos = () => {
    const at = historyPosRef.current;
    return at >= 0 && historyRef.current[at] === playingKey ? at : historyRef.current.length;
  };
  // FORWARD-HISTORY-001: Back walks the same trail Forward does, from where the listener is in it.
  const backStep = shuffle ? historyStep(historyRef.current, trailPos(), playingKey, stepReady ? activeItems.filter(x => stepReady(x.track)) : activeItems, hidden, -1) : null;
  const prevStep = shuffle ? (backStep ? { item: backStep.item, wrapped: false } : null) : inQueue ? stepQueue(activeItems, playingKey, -1, hidden, queueOpts) : null;
  // `manual` is true only for an explicit Next. Automatic advance at a song's end calls this with no argument, so it
  // stops at the end of an exhausted round.
  const goNext = (manual?: boolean) => {
    if (requestedStep) { play(requestedStep.item); return; }
    // FORWARD-HISTORY-001: the song the listener walked back from comes again — by press or by the song playing out —
    // so Up Next, the cue and the player never disagree about what is next. Asked again here, not only at render:
    // the file can be evicted between the two. A step no longer playable falls through to the round as before.
    const forward = forwardTrail();
    if (forward) { play(forward.step.item, { forward: true, at: forward.at, keepList: true }); return; }
    // Recheck the shell's current local-file answer at the moment of transition: eviction can
    // happen after Up Next was rendered. A stale pick must never become a spinner or preview.
    const live = linkedSuccessor() ?? stepQueue(activeItems, inQueue ? playingKey : null, 1, hidden, { ...queueOpts, manual: manual === true });
    const held = live && (!stepReady || stepReady(live.item.track) || (laterReady?.(live.item.track) ?? false)) ? live : null;
    const chosen = manual === true ? pressStep(held, false) : held;
    // AA-SHUFFLE-NO-REPEAT-001 (owner, 2026-12-04: "Ensure no songs repeat on android auto while shuffle is on"): a
    // Next press with every song of the shuffled Discover queue already played does not start the queue over. It finds
    // more songs (mood, taste map, listening) and plays the first one when it arrives, as the Android engine does.
    if ((!chosen || chosen.wrapped) && discoverOnce && playingKey) {
      owedNextRef.current = playingKey;
      askQueueTopUp(playingKey, true);
      return;
    }
    if (chosen) {
      if (walk.length && walk.indexOf(chosen.item.track.key) <= walk.indexOf(playingKey ?? '')) setWalk([]);
      play(chosen.item, { newRound: chosen.wrapped, keepList: true, advance: true });
    }
  };
  const goPrev = () => {
    if (!prevStep || (stepReady && !stepReady(prevStep.item.track))) return;
    // FORWARD-HISTORY-001: Back moves the listener's place in the trail and leaves the songs it passed in place, so
    // the next Forward press returns to exactly the song they were on instead of the shuffle drawing a new one.
    if (backStep) play(prevStep.item, { back: true, at: backStep.at, keepList: true });
    else selectRow(prevStep.item, true);
  };
  /**
   * AA-TOPUP-60-002 (owner, 2026-12-04): "even if a song was played for a second or 0 seconds if 60% of the current
   * songs in the queue have been in the player or if the queue only has 40% un played songs then the discovery engine
   * should find more songs". Asked on every change of song in the Discover queue; the engine answers job:null until
   * the queue needs more. [dry]: a Next press found nothing unplayed at all.
   */
  const askQueueTopUp = (current: string, dry = false) => {
    if (result?.sample || customActive.current || discoveryStarting.current || similarRef.current) return;
    // Don't submit a lifetime of unrelated keys or ask the engine to wait on hidden rows.
    const heard = heardNow();
    if (clearingQueue.current || (!dry && guestQueueReady(heard, current))) return;
    const played = (result?.items ?? []).map(x => x.track.key).filter(key =>
      playedRef.current.has(key) || heard.has(key) || (dry && pickBlocked.has(key)));
    const generation = stopGeneration.current;
    void api.queueRecommend({ played, current_key: current, ...(dry ? { dry: true } : {}) })
      .then(({ job: id, mood }) => (id ? follow(id, generation).then(() => { if (mood?.length) nudgeMood(); }) : undefined))
      .catch(() => undefined);
  };
  useEffect(() => {
    if (playingKey && playingContext === null && inQueue) askQueueTopUp(playingKey);
  }, [playingKey]);
  // At the last song there may be no further track change to trigger a retry.
  // A failed or busy discovery must not strand the player or reopen the played set.
  const dryShuffle = discoverOnce && !queueRestoring && !radioStation &&
    !!activeItems.length && !nextStep && (!nextPress || nextPress.wrapped);
  const topUp = useRef(askQueueTopUp);
  topUp.current = askQueueTopUp;
  useEffect(() => {
    if (!dryShuffle || settings?.discover_while_listening === false || (playing?.restored && owedNextRef.current === null)) return;
    const generation = stopGeneration.current;
    let delay = 5000;
    let timer: number;
    const retry = () => {
      if (generation !== stopGeneration.current) return;
      if ((playingKey || owedNextRef.current !== null) && !finding() && !checkingDiscovery.current) {
        topUp.current(playingKey ?? '', true);
      }
      delay = Math.min(delay * 3, 300000);
      timer = window.setTimeout(retry, delay);
    };
    timer = window.setTimeout(retry, delay);
    return () => window.clearTimeout(timer);
  }, [dryShuffle, playingKey, playing?.restored, settings?.discover_while_listening]);
  // Answer a waiting Play or Next exactly once, including an idle queue with no current row.
  useEffect(() => {
    const owed = owedNextRef.current;
    if (owed === null) return;
    if (!discoverOnce || radioStation || owed !== (playingKey ?? '')) { owedNextRef.current = null; return; }
    if (moves(nextPress) && !nextPress!.wrapped) { owedNextRef.current = null; goNext(true); }
  }, [activeItems, playingKey, readySignature, discoverOnce, radioStation, nativeRoundRevision, heardOnRecord]);
  const changeShuffle = (on: boolean, fromCar = false) => {
    if (linkedLibrary && !result?.sample) {
      dealing.current = on && playingContext===null && queueBase.length > 0;
      if (!dealing.current) editOrder(linkedLibrary,[],true,on);
    }
    setShowShuffleOrder(on);
    writeFlag(SHUFFLE_KEY, on ? 'on' : 'off');
    forgetShuffleNext();
    shuffleKeptRead.current = true;
    if (playingKey) heardRef.current.add(playingKey);
    if (on) {
      if (shuffle) {
        historyRef.current.length = historyPosRef.current + 1;
        if (!fromCar && engineAvailable()) engineSend({ op: 'reshuffle' });
        flash('Reshuffled upcoming songs');
      }
      setShuffleEpoch(n => n + 1);
    } else {
      forgetOrder();
      const at=queueBase.findIndex(row=>row.track.key===playingKey);
      if (discoverOnce && at>=0) setWalk(queueBase.slice(at).map(row=>row.track.key));
    }
    setShuffle(on);
  };
  const changeRepeat = (mode:RepeatMode) => {
    setRepeat(mode);
    writeFlag(REPEAT_KEY,mode);
    if (linkedLibrary && !result?.sample) editRepeat(linkedLibrary,mode);
  };
  const cycleRepeat = () => changeRepeat(nextRepeat(repeat));
  // The first entry is the song that WILL play next — the player cues, downloads and blends into
  // it (SHUFFLE-NEXT-001). Shuffled, that is the committed pick; the rest are the songs still to come.
  const nextKey = nextStep && !nextStep.wrapped ? nextStep.item.track.key : null;

  const needsDeal = sharedOrder.shuffle===true && !sharedOrder.keys.length && playingContext===null && queueBase.length>0;
  useLayoutEffect(() => {
    if (!linkedLibrary || result?.sample || dealing.current) return;
    const on=sharedOrder.shuffle ?? (sharedOrder.keys.length>0);
    if (sharedOrder.repeat) {
      setRepeat(sharedOrder.repeat);
      writeFlag(REPEAT_KEY,sharedOrder.repeat);
    }
    if (needsDeal) dealing.current=true;
    setShuffle(on);
    setShowShuffleOrder(on);
    writeFlag(SHUFFLE_KEY,on?'on':'off');
    shuffleOrderRef.current=sharedOrder.keys;
    shuffleKeptRead.current=true;
    setPlayOrder(sharedOrder.keys);
  },[linkedLibrary,sharedOrder,result?.sample,needsDeal]);

  // Commit a press before paint. It needs neither a new mood answer nor a download.
  useLayoutEffect(() => {
    if (result?.sample || !queueBase.length) return;
    if (linkedLibrary && !dealing.current) return;
    // Preserve the current deal while browsing another list.
    if (!shuffle) {
      if (shuffleSeedRef.current !== null) {
        shuffleOrderRef.current = []; shuffleEpochDone.current = -1; shuffleDealtFitRef.current = null;
        shuffleSeedRef.current = null; forgetOrder();
        setPlayOrder([]);
      }
      return;
    }
    if (!discoverShuffle) return;
    let reshuffle = shuffleEpochDone.current !== shuffleEpoch;
    // WP5 (plan step 4): a restart takes up the order kept on this device for this round again, while at least 60% of
    // its keys are still in the queue (keptOrder). Below that the queue has moved on under it, and this round deals.
    if (reshuffle && !shuffleKeptRead.current) {
      shuffleKeptRead.current = true;
      const kept = keptOrder(0, new Set(queueBase.map((x) => x.track.key)));
      if (kept) { shuffleOrderRef.current = kept.order; shuffleSeedRef.current = kept.seed; reshuffle = false; }
    }
    shuffleEpochDone.current = shuffleEpoch;
    // WP5 (plan step 5): the draw comes from a generator seeded by the number kept with the order.
    if (reshuffle || shuffleSeedRef.current === null) shuffleSeedRef.current = newShuffleSeed();
    const seed = shuffleSeedRef.current;
    const fit = moodOn && moodFitState ? { fit: moodFitState.fit, confidence: moodFitState.confidence, adventurous: settings?.adventurous ?? 1.0 } : null;
    const reserved = new Set(requested.map(x => x.track.key));
    const pool = reserved.size ? queueBase.filter(x => !reserved.has(x.track.key)) : queueBase;
    const r = arrangeShuffle(pool, { playingKey, heard: heardNow(), order: shuffleOrderRef.current, reshuffle, rand: seededRand(seed), mood: fit, hidden, recentArtists: artistRunRef.current,
      ready: (x) => canPlayHere(x.playback) && (!stepReady || stepReady(x.track)), dealtFit: shuffleDealtFitRef.current, activeSignal: activeNow(fit) });
    shuffleOrderRef.current = r.order;
    shuffleDealtFitRef.current = r.dealtFit;
    // WP5 (plan step 4): keep the order shown (with its round and its seed) for the next start.
    // Epoch is a component-local trigger and starts at zero on every launch.
    keepOrder({ order: r.order, epoch: 0, seed });
    if (activeNow(fit)) activeSignalRef.current = null;
    const keys = r.items.map(x => x.track.key);
    if (linkedLibrary && dealing.current) {
      dealing.current=false;
      editOrder(linkedLibrary,withRequestedNext(r.items,playingKey,requested).map(x=>x.track.key));
    }
    setPlayOrder(prev => prev.length === keys.length && prev.every((key, i) => key === keys[i]) ? prev : keys);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedLibrary,shuffle, discoverShuffle, queueBase, playingKey, shuffleEpoch, readySignature, hidden, heardOnRecord, moodFitState, requested]);
  /**
   * QUEUE-ADD-001: the search row's add button puts a song into what the listener is listening to: the
   * saved list being played from, the saved list in the queue (whose songs are starting songs, so the
   * added one is too), or the now playing queue, where it goes right after the song playing.
   */
  const addTarget = addTargetOf(playingContext, queueList, lists);
  const addLabel = addTarget.kind === 'queue' ? 'Now playing queue' : `\u201c${addTarget.name}\u201d`;
  const addedKeys = new Set(addTarget.kind === 'queue' ? queueRows.map((x) => x.track.key) : (lists.find((l) => l.id === addTarget.id)?.items ?? []).map((i) => i.key));
  // The + action inserts after the current song without starting playback.
  const queueNext = (t: Track) => {
    // SEARCH-DL-001: a searched song added to the queue is fetched too, or it can never play from there.
    if (!window.AirwaveNative?.docker && !hubStream(t.key) && searchPlayNeedsDownload(t, { downloadsOn: downloadsAvailable(), isReady: (x) => queueAudio.isReady(x) })) void dls.downloadTrack(t);
    void addToDiscoverQueue(t).then((added) => {
      if (!added) return;
      flash(`Added \u201c${t.title}\u201d to your now playing queue.`);
      // QUEUE-SEED-001: one hand-added song is enough to discover from it. Do not seed a failed add.
      if (!seeds.some((x) => x.key === t.key)) {
        const next = [...seeds, { ...t, emphasis: t.emphasis ?? 1 }];
        setSeeds(next);
        void (async () => {
          try {
            await api.putSeeds(next);
            if (!running) await run(true);
          } catch (e) {
            flash(`Could not start from that song: ${(e as Error).message}`);
          }
        })();
      }
    });
  };

  const addToListening = (t: Track) => {
    if (addTarget.kind === 'queue') {
      queueNext(t);
      return;
    }

    const target = addTarget;
    void (async () => {
      try {
        // Saving first lets the list name the song: a list holds keys, and the engine knows a song
        // from what was saved, queued or started from.
        await api.feedback('save', t, { event_id: newEventId('save', t.key) });
        const r = await api.playlistEdit('add', { ids: [target.id], key: t.key });
        setLists(r.lists);
        if (target.seed && !seeds.some((x) => x.key === t.key)) {
          // At the end, in the list's own order (PLAYLIST-QUEUE-001), then discover from it.
          const next = [...seeds, { ...t, emphasis: t.emphasis ?? 1 }];
          setSeeds(next);
          await api.putSeeds(next);
          void run(true);
        }
        flash(`Added \u201c${t.title}\u201d to ${addLabel}.`);
      } catch (e) {
        flash(`Could not add that: ${(e as Error).message}`);
      }
    })();
  };
  const projectedNext = useMemo(() => {
    const i = inQueue ? activeItems.findIndex((x) => x.track.key === playingKey) : -1;
    // A song belongs in the deck queue when this build can play it at all. Inside the apps that is
    // every song in the list, because the player downloads the full track (QUEUE-PLAY-001); asking
    // for a streaming preview here silently dropped preview-less songs out of the queue, so they
    // were never cued and never blended into.
    const heard = stepHistory;
    // FORWARD-HISTORY-001: `nextKey` is the song a Back press walked away from — already heard, so the round's own
    // filter would hide it. It still belongs first here: this is the row the player cues and blends into, and it is
    // what the Next button plays, so the queue never promises a song the button will not play (QUEUE-NEXT-001).
    const upcoming = !shuffle && discoverOnce && i >= 0 ? [...activeItems.slice(i + 1), ...activeItems.slice(0, i)] : activeItems;
    const rest = shuffle || discoverOnce ? upcoming.filter((x) => x.track.key !== playingKey && (!heard.has(x.track.key) || x.track.key === nextKey) && !hidden.has(x.track.key)) : activeItems.slice(i + 1).filter(x => !hidden.has(x.track.key));
    const ordered = nextKey ? [...rest.filter((x) => x.track.key === nextKey), ...rest.filter((x) => x.track.key !== nextKey)] : rest;
    // PLAY-IN-ORDER-001: the same test as Next, so the cued and blended song is the list's own next song.
    const follow = stepReady;
    /**
     * QUEUE-PLAY-ALL-001: the same two tiers the Next step uses (stepQueue), so the queue never promises a song the
     * button will not play (QUEUE-NEXT-001). Held songs are cued first; a song that can stream while it downloads is
     * cued only once no held song is left unplayed, instead of the queue showing nothing to come.
     */
    const tier = (x: RecItem) => (!follow || follow(x.track) ? 0 : laterReady?.(x.track) ? 1 : 2);
    const pinned = requested.length ? requested.filter(x => x.track.key !== playingKey) : nextKey ? ordered.filter((x) => x.track.key === nextKey) : [];
    const priority = new Set(pinned.map(x => x.track.key));
    const others = ordered.filter((x) => !priority.has(x.track.key));
    return cueWindow(pinned, others, tier, window.AirwaveNative?.docker && appleTouch() ? 23 : 4)
      .map((x) => ({ key: x.track.key, title: x.track.title, artist: artistOf(x.track), artwork: x.track.artwork, preview: x.playback.preview, track: x.track }));
  }, [activeItems, inQueue, playingKey, shuffle, discoverOnce, hidden, nextKey, requested, readySignature, heardOnRecord, stepReady, laterReady, nativeRoundRevision, stepHistory]);
  const upNext = useMemo(() => projectedNext.slice(0,4), [projectedNext]);
  // Preload from the current position. Cache hits never change the visible order.
  // While idle, check the actual first row even if the UI can already
  // offer a playable fallback or another device restored a paused song.
  const prepareHead = !!window.AirwaveNative?.docker && canStartQueue && !(orderedDiscover && playingKey);
  // Give startup hydration a chance to finish. Search only the idle head,
  // never every row or the changing playback order during a shuffle.
  const catalogHead = prepareHead && loaded && autoPreload && !result?.sample ? startRows()[0]?.track : undefined;
  useEffect(() => {
    if (!catalogHead) return;
    const timer = window.setTimeout(() => {
      if (!queueAudio.isReady(catalogHead)) void lookupRecording(catalogHead,true).catch(() => undefined);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [catalogHead]);
  const queueTracks = useMemo(() => {
    const currentKey = !prepareHead && playingContext === null && !(playing?.restored && sharedUpcoming.length && !linkedPlan?.current)
      ? playingKey : null;
    const rows = preloadOrder(queuePlayRows.map(row => row.track), t => t.key,
      { currentKey, heard: stepHistory, sequential: !discoverShuffle, skipHeard: discoverOnce });
    return discoverOnce ? preloadDiscover(rows, currentKey, t => stepHistory.has(t.key)) : rows;
  },
  [queuePlayRows, prepareHead, playingKey, playingContext, heardOnRecord, discoverShuffle, discoverOnce, nativeRoundRevision,
    stepHistory, playing?.restored, sharedUpcoming, linkedPlan?.current]);
  const [quickRows,setQuickRows]=useState<Track[]>([]);
  const [artistRows,setArtistRows]=useState<Track[]>([]);
  // Matching a grid to hundreds of catalog entries can be expensive. Changing
  // the current song only changes preload priority, not recording identity.
  const gridMatches=useMemo(()=>{
    if(!autoPreload || result?.sample || !loaded || (!quickRows.length && !artistRows.length))return null;
    const byKey=new Map(items.map(x=>[x.track.key,x.track]));
    const match=(t:Track)=>byKey.get(t.key) ?? items.find(x=>sameRecording(x.track,t))?.track ?? t;
    return {quick:quickRows.map(match),artists:artistRows.map(match)};
  },[autoPreload, result?.sample, loaded, items, quickRows, artistRows]);
  const warmTracks=useMemo(()=>gridMatches
    ? withGridPreloads(queueTracks,gridMatches.quick,gridMatches.artists,true) : queueTracks,
    [queueTracks,gridMatches]);
  const savedPlan=useDockerSaved(saved,lists,admin,loaded&&autoPreload&&!result?.sample);
  const contextTracks = useMemo(() => playingContext === null ? [] :
    preloadOrder(activeItems.filter(x => !hidden.has(x.track.key)).map(x => x.track),
      t => t.key, { currentKey: playingKey, heard: heardNow(), sequential: !shuffle }),
    [playingContext, activeItems, hidden, playingKey, heardOnRecord, shuffle, nativeRoundRevision]);
  // Keep the playing window ahead of grid and saved-library background work.
  const listedTracks = useMemo(() => preparationTracks(null, [],
    ...(playing ? [[playing.track], requested.map(x => x.track),
      (playingContext === null ? queueTracks : contextTracks).slice(0, NEXT_TRACKS + 1)] : []),
    contextTracks,
    ...(savedPlan.pending.length?[warmTracks.slice(0,Math.min(NEXT_TRACKS, dockerPreload?.songs ?? NEXT_TRACKS)),savedPlan.pending.filter(t=>!queueTracks.some(row=>row.key===t.key))]:[]),
    warmTracks,
    tab === 'saved' && (!window.AirwaveNative?.docker||savedPlan.enabled) ? savedTracks(saved, lists, visibleSavedList) : []),
    [playing?.track, playingContext, requested, contextTracks, warmTracks, queueTracks, tab, saved, lists, visibleSavedList,savedPlan,dockerPreload?.songs]);
  const sharedCount = sharedTracks?.length ?? (linkedPlan?.target || undefined);
  const cacheTracks = useMemo(() => sharedTracks ? preparationTracks(null, [], sharedTracks, listedTracks) : listedTracks,
    [sharedTracks, listedTracks]);
  const queueSongCount = useMemo(() => new Set(queueTracks.map((t) => t.key)).size, [queueTracks]);
  // TASTE-SPIN-001: the taste line's arrow turns while a song plays.
  const activeDiscoveryTicker = useRef<ActiveDiscoveryTicker | null>(null);
  useEffect(() => {
    // The Android service runs its timer only while the phone page is gone.
    if (!downloadsAvailable() && !mediaNativeAvailable()) return;
    const ticker = new ActiveDiscoveryTicker(async (currentKey, isCurrent) => {
      if (!isCurrent() || finding() || guestQueueReady(heardNow(), currentKey)) return;
      const generation = stopGeneration.current;
      const started = await api.activeRecommend(currentKey);
      if (started.job) await follow(started.job, generation);
    });
    activeDiscoveryTicker.current = ticker;
    return () => { ticker.dispose(); activeDiscoveryTicker.current = null; };
  }, []);
  useEffect(() => {
    if (playingKey && !engineAvailable() && !window.AirwaveNative?.docker) logEvent('playback', songPlaying ? 'playing' : 'paused');
    const discoverPlaying = songPlaying && playingContext === null && !queueList && !result?.sample;
    activeDiscoveryTicker.current?.update({ playing: discoverPlaying, pageLive: false, mediaId: playingKey ?? '' });
  }, [songPlaying, playingKey, playingContext, queueList, result?.sample]);
  // SESSION-RESET-001: play counts per listening session, and the stop marker that starts the next one.
  const [plays, setPlays] = useState<Record<string, number>>(() => readPlays(localStorage));
  const sessionReady = useRef(false);
  useEffect(() => { writePlays(localStorage, plays); }, [plays]);
  const countSong = (key: string) => { setPlays((p) => countPlay(p, key)); };
  const resetListening = () => {
    startTokenRef.current++;
    clearResume();
    setPlaying(null);
    setPlays({});
    // Idle clearing resets the displayed count only. Shuffle still skips earlier starts.
    shownRef.current.clear();
    logEvent('queue', 'cleared');
  };
  const clearLinkedPlayer=()=>{
    restoreRef.current=null;
    setNativeHandoff(null);
    if (playingContext!==null || radioStation) return;
    startTokenRef.current++;
    clearResume();
    setPlaying(null);
    setSongPlaying(false);
    setUnavailableSelection(null);
    setRemoteLive(false);
  };

  // Android owns this timer in PlaybackService so the car can run it with the page asleep.
  useEffect(() => {
    if (nativeClock || !sessionReady.current || queueRestoring || !loaded) return;
    if (!autoClear || songPlaying || radioStation || remoteLive) {
      refreshDue.current = false;
      clearStoppedAt(localStorage);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    const check = () => {
      clearTimeout(timer);
      if (disposed || refreshingIdle.current) return;
      const now = Date.now();
      const since = readStoppedAt(localStorage);
      if (!refreshDue.current && !isNewSession(since, now)) {
        if (since !== null) timer = setTimeout(check, Math.min(IDLE_LIMIT_MS, since + IDLE_LIMIT_MS - now));
        return;
      }
      refreshDue.current = true;
      if (finding() || checkingDiscovery.current || navigator.onLine === false) {
        timer = setTimeout(check, 15_000);
        return;
      }
      refreshingIdle.current = true;
      void clearList(true).then(ok => {
        refreshingIdle.current = false;
        if (!ok) { if (!disposed) timer = setTimeout(check, 15_000); return; }
        refreshDue.current = false;
        clearStoppedAt(localStorage);
        if(!readResume()&&!playing?.handoffAt){
          listeningId(true);
          resetListening();
        } else setPlays({});
      });
    };
    const touch = () => {
      if (!refreshDue.current && !isNewSession(readStoppedAt(localStorage), Date.now())) writeStoppedAt(localStorage, Date.now());
      check();
    };
    if (readStoppedAt(localStorage) === null) writeStoppedAt(localStorage, Date.now());
    check();
    let lastTouch = 0;
    const tapped = () => {
      const now = Date.now();
      if (now - lastTouch < 400) return;
      lastTouch = now;
      touch();
    };
    window.addEventListener('pointerdown', tapped, { passive: true });
    window.addEventListener('keydown', touch);
    window.addEventListener('wheel', touch);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('pointerdown', tapped);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('wheel', touch);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [loaded, queueRestoring, songPlaying, radioStation, autoClear, remoteLive]);
  // ROW-DL-KEPT-001: asked again each time one of the listener's own downloads finishes.
  const keptKeys = useKeptKeys(cacheTracks, dls.jobs.filter((j) => j.state === 'done').length);
  const queueCache = useCardCache(cacheTracks, keptKeys);
  // PLAY-LIVE-001: each row's state is the queue cache's word with the song's own Download job folded in, so a Play
  // button turns blue (and its ring fills) as the download runs and finishes, with nothing else asked of the listener.
  const cardCache = useMemo(() => (key: string) => withJob(queueCache(key), dls.jobOf(key)), [queueCache, dls.jobOf]);

  const profileInAlgorithm = isNative() || !!window.AirwaveNative?.docker;
  const preloaded = usePreloadedCount(profileInAlgorithm && tab !== 'profile' && tab !== 'saved' ? [] : sharedTracks ?? queueTracks, cardCache);
  const preloadLabel = sharedTracks?.length && sharedPlan
    ? `${preloaded}/${sharedPlan.target} preloaded here · ${sharedPlan.ready} on server`
    : preloaded + (preloaded === 1 ? ' song preloaded' : ' songs preloaded');

  // MEDIA-NATIVE-001: mirror the player onto the Android native MediaSession / Android Auto. Every
  // call is a no-op outside the Android app, so these run unconditionally but only act in the shell.
  // App owns the list, queue and navigation; Player (below) owns play/pause, the playhead and seek.
  const nativeReady = (t: Track) => !!ready && queueAudio.isReady(t);
  const nativeSong = (t: Track) => queueEngineSong(t, nativeReady(t) ? queueAudio.readyUrl(t) : null, queueAudio.sourceHint?.(t));
  /** SHUFFLE-ONCE-001: a song of the list playing, marked when the queue's shuffle counts it as heard. */
  const queueSong = (t: Track) => {
    const s = nativeSong(t);
    return discoverOnce && t.key !== playingKey && stepHistory.has(t.key) ? { ...s, heard: true } : s;
  };
  /** A song chosen by its id — a car row (playlist-scoped or not), or the song the engine is playing. */
  /** CAR-RADIO-CONTROLS-001: the song identified on the radio, for a star or playlist pick made in the car. */
  const onAirSong = (id: string): Track | undefined => { const r = radioSession.get(); return r.identified && r.track?.key === id && r.track.provider !== 'radio' ? r.track : undefined; };
  const trackById = (id: string): Track | undefined =>
    activeItems.find((x) => x.track.key === id)?.track
    ?? lists.flatMap((l) => savedTracks(saved, lists, l.id)).find((t) => t.key === id)
    ?? (saved ?? []).map((s) => s.track).find((x) => x.key === id)
    ?? carCatalog.find(id);
  const playHistory = async (row: HistoryRow, item?: RecItem) => {
    if (item) { play(item); return; }
    const token = ++startTokenRef.current;
    try {
      const key = row.id;
      let track = key ? trackById(key) ?? (await api.historyTrack(key)).track : null;
      if (token !== startTokenRef.current) return;
      if (!track && !key?.startsWith('imported:')) {
        const { results } = await api.search([row.artist, row.title].filter(Boolean).join(' '));
        if (token !== startTokenRef.current) return;
        const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
        const matches = results.filter(t => key ? t.key === key
          : row.artist && same(t.title, row.title) && same(artistOf(t), row.artist));
        if (matches.length === 1) track = matches[0]!;
      }
      if (track && (!key || track.key === key)) playFromSearch(track, [track]);
      else flash('This recording is no longer available.');
    } catch {
      if (token === startTokenRef.current) flash('Could not load this recording. Try again.');
    }
  };
  /**
   * SERVICE-API-001: a car row the service engine found (the phone page was closed or hidden) is not
   * known here. Ask the service for its exact list and play it as a search list, whole; a newer
   * choice made meanwhile wins, and an unknown or mismatched answer plays nothing.
   */
  const carContextSeq = useRef(0);
  const resolveCarPick = async (id: string) => trackById(id) ??
    pickCarContext(await api.carContext(id), id)?.track ?? null;
  const pickHandler = useRef(playPick);
  pickHandler.current = playPick;
  const pickChain = useRef(Promise.resolve());
  const playFromService = (id: string, seq: number) => {
    api.carContext(id).then((ctx) => {
      const hit = pickCarContext(ctx, id);
      if (hit && seq === carContextSeq.current) playFromSearch(hit.track, hit.tracks, { album: Boolean(decodeCarAlbumId(id)), carList: true });
    }, () => undefined);
  };
  const playById = (id: string) => {
        const seq = ++carContextSeq.current;
        // ALBUM-CAR-001: an album's song from a car search plays the album around it, in album order.
        if (decodeCarAlbumId(id)) {
          const hit = carCatalog.albumOf(id);
          if (hit) playFromSearch(hit.track, hit.tracks, { album: true });
          else playFromService(id, seq); // A stale/forged car id must not play an unrelated song.
          return;
        }
        const scoped = decodePlaylistMediaId(id);
        // CAR-LOCAL-001: a song from the car's "On this phone" list plays in that list (held songs only).
        if (scoped?.listId === PHONE_LIST) {
          const seen = new Set<string>();
          const held = [...activeItems.map((x) => x.track), ...lists.flatMap((l) => savedTracks(saved, lists, l.id))]
            .filter((t) => t && !seen.has(t.key) && seen.add(t.key) && nativeReady(t));
          const track = held.find((t) => t.key === scoped.key);
          if (track) playFromSearch(track, held, { carList: true }); else playFromService(id, seq);
          return;
        }
        if (scoped) {
          const list = lists.find((l) => l.id === scoped.listId);
          const track = list && savedTracks(saved, lists, list.id).find((t) => t.key === scoped.key);
          if (!track) { playFromService(id, seq); return; } // A stale/forged car id must not play an unrelated song.
          playingListRef.current = list.id;
          enterPlayingContext(list.id);
          const row = playbackRows([track])[0];
          if (row) play(row, { keepList: true });
          return;
        }
        const inActive = activeItems.find((x) => x.track.key === id);
        if (inActive) { selectRow(inActive, true); return; }
        const t = trackById(id);
        if (t) playFromSearch(t, [t]);
        else playFromService(id, seq);
  };
  useEffect(() => {
    if (!mediaNativeAvailable()) return;
    setMediaHandlers({
      next: () => goNext(true),
      prev: goPrev,
      playIndex: (i) => { const it = activeItems[i]; if (it) selectRow(it, true); },
      playId: playById,
      pickSong: (id, track) => {
        pickChain.current = pickChain.current.then(async () => {
          const t = track ?? await resolveCarPick(id);
          if (t) pickHandler.current(t);
          else flash('This song is no longer available.');
        }).catch(() => flash('Could not load this selection.'));
      },
      catalogSearch: (query, opts) => carCatalog.searchAll(query, opts),
      identifyAudio: (samples) => carCatalog.identifyClip(samples),
      search: (q) => {
        const ql = q.trim().toLowerCase();
        if (!ql) return;
        const pool = [...activeItems.map((x) => x.track), ...lists.flatMap((l) => savedTracks(saved, lists, l.id))];
        const hit = pool.find((t) => `${t.title} ${artistOf(t)}`.toLowerCase().includes(ql));
        if (!hit) return;
        playPick(hit);
      },
      shuffle: (on, again) => { if (again || on !== shuffle) changeShuffle(on, true); },
      // CAR-ACTIONS-001: the car's Star and Dislike buttons teach the same taste as the app's own.
      feedback: (id, kind, carTrack) => {
        const t = trackById(id) ?? (playing?.track.key === id ? playing.track : undefined) ?? onAirSong(id) ?? carTrack;
        if (!t) return;
        learnFeedback(t, kind, { fromCar: true }).catch((e) => flash(`Could not save that: ${(e as Error).message}`));
      },
      // CAR-X-001 (owner, 2026-11-24): "ensure the X button works on android auto". The car's X: the song it is playing
      // leaves the queue at once and the next one plays, wherever the song sits (the page may not know it is playing).
      leave: (id) => {
        const k = trackById(id)?.key ?? id;
        setHidden((h) => new Set(h).add(k));
        leaveSong(k);
      },
      // ARTIST-FAV-CAR-001: the car's Star the artist button stars every artist of the song (the active algorithm's list).
      starArtists: async (id, credit, carTrack) => {
        const t = trackById(id) ?? (playing?.track.key === id ? playing.track : undefined) ?? onAirSong(id) ?? carTrack;
        // CAR-ANSWERABLE-001: only the names that really saved go back to the car.
        const saved: string[] = [];
        for (const name of artistNamesOf(t, credit)) {
          if (await favArtistsStore.add({ name }).then(() => true).catch(() => false)) saved.push(name);
        }
        return saved;
      },
      // CAR-CONTROLS-001: a playlist picked in the car after a row's star, saved like the app's own add.
      playlistAdd: (id, listId, carTrack) => {
        const t = trackById(id) ?? (playing?.track.key === id ? playing.track : undefined) ?? onAirSong(id) ?? carTrack;
        // CAR-HEART-ALWAYS-001: with no playlist the car offers to start one; it is made once and found by name after.
        const starting = listId === CAR_NEW_LIST;
        const list = lists.find((l) => !l.album && (starting ? l.name === CAR_NEW_LIST_NAME : l.id === listId));
        if (!t || (!list && !starting)) return;
        const name = list?.name ?? CAR_NEW_LIST_NAME;
        void (async () => {
          try {
            await api.feedback('save', t, { event_id: newEventId('save', t.key) });
            const r = list
              ? await api.playlistEdit('add', { ids: [list.id], key: t.key, tracks: [t] })
              : await api.playlistEdit('create', { name, key: t.key, tracks: [t] });
            setLists(r.lists);
          } catch (e) {
            flash(`Could not add that to ${name}: ${(e as Error).message}`);
          }
        })();
      },
      // CAR-SIMILAR-001: the car's Find similar button runs the phone's own sound match for the car's song.
      findSimilar: async (id) => {
        const generation = stopGeneration.current;
        if (finding()) throw new Error('Already looking for similar songs. Try again when that finishes.');
        similarRef.current = true; setSimilarBusy(true);
        try {
          const out = await runCarSimilar(id, {
            findTrack: (k) => trackById(k) ?? (playing?.track.key === k ? playing.track : null),
            similar: async track => {
              const started = await api.similar(track);
              if (stopped(generation, started.job)) throw new Error('Stopped');
              extraJob.current = started.job;
              return started;
            }, job: api.job, song: nativeSong, wait: phoneWait,
            onQueue: (q) => { if (!stopped(generation)) setResult(q as RecResult); },
          });
          if (stopped(generation)) throw new Error('Stopped');
          setSimilarStatus(out.added
            ? `Added ${out.added} new song${out.added === 1 ? '' : 's'} with at least ${out.minimum}% sound match, from the car.`
            : out.reason || `No new songs reached ${out.minimum}% sound match. The list is unchanged.`);
          // SIMILAR-NOTICE-001: the phone shows the car's result too (the car shows its own message).
          const title = trackById(id)?.title ?? (playing?.track.key === id ? playing.track.title : 'this song');
          if (out.added) { similarFirstNew.current = null; showSimilarNote({ phase: 'done', title, added: out.added, detail: `at least ${out.minimum}% sound match, from the car` }); }
          else showSimilarNote({ phase: 'none', title, detail: out.reason || `No new songs reached ${out.minimum}% sound match. The list is unchanged.` });
          return out;
        } catch (e) {
          if (!stopped(generation)) setSimilarStatus(`Could not find similar songs: ${(e as Error).message}`);
          throw e;
        } finally { if (!stopped(generation)) { extraJob.current = null; similarRef.current = false; setSimilarBusy(false); nudgeMood(); } }
      },
      // MOOD-DEFAULT-CAR-001: the car's "Discover for my mood" runs the phone's own Discover run (mood-led by default).
      discoverMood: async () => {
        const generation = stopGeneration.current;
        if (finding()) throw new Error('Already discovering for your mood. Try again when that finishes.');
        moodDiscoverRef.current = true; setStartingDiscovery(true);
        try {
          return await runCarMoodDiscover({
            recommend: async () => {
              const started = await api.recommend();
              if (stopped(generation, started.job)) throw new Error('Stopped');
              extraJob.current = started.job;
              return started;
            }, job: api.job, last: () => api.last().catch(() => null),
            song: nativeSong, wait: phoneWait, onQueue: (q) => { if (!stopped(generation)) setResult(q as RecResult); },
          });
        } finally { if (!stopped(generation)) { extraJob.current = null; moodDiscoverRef.current = false; setStartingDiscovery(false); nudgeMood(); } }
      },
      repeat: (mode) => {
        const target: RepeatMode = mode === 1 ? 'one' : mode === 3 ? 'once' : mode === 4 ? 'twice' : 'off';
        changeRepeat(target);
      },
    });
  });
  useEffect(() => {
    if (!mediaNativeAvailable()) return;
    const idx = Math.max(0, activeItems.findIndex((x) => x.track.key === playingKey));
    pushMediaState({
      hasTrack: Boolean(playing),
      mediaId: playing?.track.key ?? null,
      title: playing?.track.title ?? 'jPlay',
      artist: playing ? artistOf(playing.track) : '',
      album: playing?.track.album ?? null,
      artwork: playing?.track.artwork ?? null,
      durationMs: playing?.track.duration ? Math.round(playing.track.duration * 1000) : -1,
      canNext: Boolean(nextPress || (discoverOnce && playingKey)),
      canPrev: Boolean(prevStep),
      shuffle,
      repeat: repeat === 'one' ? 1 : repeat === 'once' ? 3 : repeat === 'twice' ? 4 : 0,
      queue: activeItems.map((x) => queueSong(x.track)),
      queueIndex: idx,
      liked: playingLiked,
      disliked: playingDisliked,
      // SHUFFLE-ONCE-001: the phone's engine, playing on alone (the car, the screen off), keeps the rule too.
      once: discoverOnce,
    });
    // AA-NEXT-DRY-001: `nextPress` is what the controls can answer, so the car and lock screen must be republished
    // when IT changes. Watching `nextStep` (automatic advance only) left the car showing a dead Next at a round whose
    // held songs had all played, while the app's own button worked.
  }, [playing, activeItems, playingKey, Boolean(nextPress), Boolean(nextStep), Boolean(prevStep), shuffle, repeat, readySignature, playingLiked, playingDisliked, discoverOnce, heardOnRecord, nativeRoundRevision]);
  // BROWSER-MEDIA-001: Windows and other browsers get the track on the OS media controls (inert on Android).
  useEffect(() => {
    if (!browserMediaAvailable()) return;
    applyBrowserMediaState({
      trackKey: playing?.track.key,
      hasTrack: Boolean(playing),
      title: playing?.track.title ?? 'jPlay',
      artist: playing ? artistOf(playing.track) : '',
      album: playing?.track.album ?? null,
      artwork: playing?.track.artwork ?? null,
      durationMs: playing?.track.duration ? Math.round(playing.track.duration * 1000) : -1,
    });
  }, [playing]);
  useEffect(() => {
    if (!browserMediaAvailable()) return;
    setBrowserMediaHandlers({ next: () => goNext(true), prev: goPrev });
  });
  // The service's catalogue owns Android background preloads. Publish
  // display order here and leave the transport sequence in pushMediaState.
  const catalogueTracks = useMemo(() => playingContext === null ? queueTracks : activeItems.map(x => x.track),
    [playingContext, queueTracks, activeItems]);
  useEffect(() => {
    if (!mediaNativeAvailable()) return;
    pushMediaLibrary(
      catalogueTracks.map(t => queueSong(t)),
      // PLAYLIST-KEEP-001: before the lists have been read the car keeps the playlists it already has.
      serviceClient() || !listsKnown ? null : lists.map((l) => ({
        id: l.id, title: l.name, songs: savedTracks(saved, lists, l.id).map((t) => nativeSong(t)),
        // ALBUM-SAVE-001: saved albums are listed under Albums in the car.
        ...(l.album ? { album: true, artist: l.album.artist, artwork: l.album.artwork } : {}),
      })),
    );
    // NATIVE-COLD-STATE-001: their original Tracks too, so a cold car start acquires these exact songs.
  }, [catalogueTracks, lists, listsKnown, saved, readySignature, discoverOnce, discoverOnce ? heardOnRecord : null, discoverOnce ? playingKey : null]);
  useEffect(() => {
    if (!mediaNativeAvailable()) return;
    pushMediaTracks([...catalogueTracks, ...lists.flatMap((l) => savedTracks(saved, lists, l.id))]);
  }, [catalogueTracks, lists, saved]);

  // A skip or a full listen is recorded, then the songs still to come are ranked again with it.
  // Only the newest answer is applied, so two quick skips cannot show the older order.
  // The event id is derived from the playback instance, so a duplicated player callback or a UI
  // retry re-sends the SAME id and the store's dedupe actually catches it.
  const musicUpdated = useCallback(() => {
    window.dispatchEvent(new Event('jplay-history-changed'));
    void api.feedbackState().then(r => setTaste(r.taste ?? null), () => undefined);
    const version = ++listsVersion.current;
    void api.playlists().then(r => {
      if (version === listsVersion.current) setLists(r.lists);
    }, () => undefined);
  }, [setLists]);
  useEffect(() => watchMusic(musicUpdated), [musicUpdated]);
  const algorithmSaved = (next: Settings) => {
    setSettings(next);
    window.dispatchEvent(new Event('jplay-settings-saved'));
    musicUpdated();
  };
  const refreshTaste = () => api.feedbackState().then((r) => setTaste(r.taste ?? null), () => undefined);

  type ListenKind = 'complete' | 'skip' | 'partial' | 'replay';
  const recordListen = async (kind: ListenKind, t: Track, listened: number, meta: ListenTelemetry, at?:number) => {
    const sample = Boolean(result?.sample);
    if (!sample && window.AirwaveNative?.docker && (kind === 'complete' || kind === 'skip')) {
      const url = queueAudio.sourceHint(t);
      if (url) void dl.evict(url,true).catch(() => undefined);
    }
    // SHUFFLE-ONCE-001: heard now is heard for good, whichever list it was heard from.
    if ((kind === 'complete' || kind === 'skip' || kind === 'partial') && !heardOnRecord.has(t.key)) setHeardOnRecord((h) => new Set(h).add(t.key));
    const eventId = `${kind}:${t.key.slice(0, 40)}:${meta.instance}`.slice(0, 80);
    const extra = {
      event_id: eventId,
      ...(at && Number.isFinite(at) && at > 0 ? { at: Math.round(at / 1000) } : {}),
      listened: Math.round(listened * 10) / 10,
      duration: meta.duration ?? undefined,
      medium: meta.medium,
      coverage: Math.round(meta.coverage * 10) / 10,
      session: listeningId(),
      origin: 'queue',
    };
    try {
      await api.feedback(kind, t, extra);
    } catch (err) {
      // The Android bridge can still be starting on resume. Retry the same
      // event once, with its original id, time and account.
      if (!at || (err as {status?:number} | null)?.status !== 503) throw err;
      await new Promise(resolve => window.setTimeout(resolve, 500));
      if (libraryRef.current !== linkedLibrary) throw err;
      await api.feedback(kind, t, extra);
    }
    return {kind, eventId};
  };
  const afterListen = ({kind,eventId}: Awaited<ReturnType<typeof recordListen>>) => {
    if (libraryRef.current !== linkedLibrary) return;
    void refreshTaste();
    nudgeMood();
    if (clearingQueue.current || (!playingListRef.current && guestQueueReady(heardNow(), playingKey))) return;
    if (result?.sample || !result || finding() || kind === 'replay') return;
    const generation = stopGeneration.current;
    // A saved list is topped up only after all its songs have played.
    void api.recommend({event_id:eventId, exclude:[...playedRef.current], list_id:playingListRef.current ?? undefined})
      .then(({job:id,mood}) => id ? follow(id,generation).then(() => { if (mood?.length) nudgeMood(); }) : undefined)
      .catch(() => undefined);
  };
  const onListen = (kind: ListenKind, t: Track, listened: number, meta: ListenTelemetry) => {
    void recordListen(kind,t,listened,meta).then(afterListen).catch(() => undefined);
  };
  const replayWrites = useRef(Promise.resolve());
  /**
   * The Android engine played on while this page was closed or asleep. When the page comes back
   * the engine lists what it did (`pending`): each song it finished or skipped teaches taste by the
   * same rules a watched song does, and the page then follows the song the engine is on now.
   */
  const mergeNativeRound = (keys?: string[]) => {
    if (!Array.isArray(keys)) return;
    const round = heardRef.current;
    const before = round.size;
    for (const key of keys) {
      if (typeof key !== 'string' || !key) continue;
      round.add(key);
      playedRef.current.add(key);
    }
    // The current song can stay the same through a car handoff. Recompute Up Next even then.
    if (round.size !== before) {
      if (!playingListRef.current && !result?.sample) {
        rememberQueueStarts(keys);
        setHeardOnRecord(previous => unionHeard(new Set(keys), previous));
      }
      setNativeRoundRevision(n => n + 1);
    }
  };
  const restoreRef = useRef<{ id: string; mediaId: string; played?: string[] } | null>(null);
  /** COLD-RESTORE-001: show the song the engine restored, paused, in the list it was playing from. Never plays it. */
  const adoptRestored = () => {
    const r = restoreRef.current;
    if (!r) return;
    if (playing) { if (playing.track.key === r.id) restoreRef.current = null; return; }
    const scoped = decodePlaylistMediaId(r.mediaId);
    const list = scoped && scoped.listId !== PHONE_LIST ? lists.find((l) => l.id === scoped.listId) : undefined;
    const fromList = list ? savedTracks(saved, lists, list.id).find((t) => t.key === r.id) : undefined;
    const row = activeItems.find((x) => x.track.key === r.id)
      ?? (() => { const t = fromList ?? trackById(r.id); return t ? playbackRows([t])[0] : undefined; })();
    if (!row) return;
    restoreRef.current = null;
    if (list && fromList) { playingListRef.current = list.id; enterPlayingContext(list.id); }
    mergeNativeRound(r.played);
    setPlaying({ track: row.track, playback: row.playback });
    setFocusKey(row.track.key);
  };
  const engineSync = useRef<(st: Parameters<Parameters<typeof subscribeEngineState>[0]>[0]) => void>(() => undefined);
  useEffect(() => {
    engineSync.current = (st) => {
      logNativePlayback(st);
      if(linkedLibrary && (st.syncRefresh||st.queueResetRev||st.queueRev||st.queueOrderVersion)){
        window.dispatchEvent(new CustomEvent('jplay-queue-revision',{detail:{
          library:linkedLibrary,refresh:st.syncRefresh,revision:Math.max(st.queueResetRev??0,st.queueRev??0),orderVersion:st.queueOrderVersion
        }}));
      }
      // AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): the engine moves on by itself while this page sleeps (a car's
      // Next it did not answer in time). A 0-second skip is no listen, so the page never learned those songs played and
      // its shuffle chose them again once it woke. Every song the engine has had counts as played this round here too.
      // A suspended phone can return dozens of events in one snapshot. Keep
      // their identities and timestamps but leave the bridge free for playback.
      const writes: (() => ReturnType<typeof recordListen>)[] = [];
      for (const ev of st.pending ?? []) {
        if (!markEngineEvent(ev.seq)) continue;
        const listen = listenFromEvent(ev);
        const track = listen ? trackById(ev.from.id) : undefined;
        if (listen && track) {
          writes.push(() => recordListen(listen.kind, track, listen.listened, {
            // QUEUE-HEARD-001: the same listen id the service page used if it already recorded this event.
            instance: engineInstance(ev),
            medium: 'full',
            duration: listen.duration,
            coverage: listen.coverage,
          }, ev.at));
        }
      }
      if (writes.length) {
        const generation = stopGeneration.current;
        replayWrites.current = replayWrites.current.then(async () => {
          let last: Awaited<ReturnType<typeof recordListen>> | undefined;
          for (const write of writes) {
            if (libraryRef.current !== linkedLibrary) return;
            try { last = await write(); } catch { /* One bad row must not discard later listens. */ }
          }
          if (last && stopGeneration.current === generation) afterListen(last);
        }).catch(() => undefined);
      }
      if(st.id && st.handoff && !st.playWhenReady && !st.playing){
        if(st.handoff.updatedAt>nativeUpdate.current){
          nativeUpdate.current=st.handoff.updatedAt;
          setNativeHandoff({...st.handoff,key:st.id,positionMs:st.positionMs,durationMs:st.durationMs,playing:false,
            heard:[...new Set([...st.handoff.heard,...(st.played??[])])]});
        }
        return;
      }
      if (st.pending && st.id && st.id !== playingKey) {
        // COLD-RESTORE-001: a queue the service put back paused is SHOWN, never played: no load, no count.
        if (!st.playWhenReady && !playing) { restoreRef.current = { id: st.id, mediaId: st.mediaId ?? st.id, played: st.played }; adoptRestored(); }
        else { adoptEngineSong(st.id, st.rev); playById(st.mediaId ?? st.id); }
      }
      // Entering a saved playlist resets the old context. Merge only after that transition.
      mergeNativeRound(st.played);
    };
  });
  // COLD-RESTORE-001: the engine usually answers `hello` before this page's queue has loaded, so the restored song
  // waits here and is shown as soon as the queue or the lists can name it. A song the listener starts first wins.
  useEffect(() => {
    if (!restoreRef.current) return;
    if (playing && playing.track.key !== restoreRef.current.id) { restoreRef.current = null; return; }
    adoptRestored();
  }, [activeItems, lists, saved, playingKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!engineAvailable()) return;
    const off = subscribeEngineState((st) => engineSync.current(st));
    engineSend({ op: 'hello' });
    return off;
  }, []);
  // CAR-SETTINGS-001: the car's EQ / discovery / mood buttons save here as the phone's own settings; the phone's
  // discovery level and mood switch go to the engine so the car's buttons read them.
  useEffect(() => {
    if (!mediaNativeAvailable()) return;
    setMediaHandlers({
      panelChanged: (cleared, fresh) => {
        // The service saved this while the phone was hidden. Re-read the committed
        // values without sending another edit or overwriting a newer slider drag.
        if (cleared) {
          if (fresh) resetListening();
          setSeeds([]); setQueueList(null); setCanRestore(false);
          setResult(null); setFocusKey(null); setHidden(new Set());
          void api.last().then(r => setResult(prev => prev ?? r), () => undefined);
        } else {
          const writes = settingWrites.current;
          void writes.then(() => api.settings()).then(s => {
            if (writes === settingWrites.current) {
              if (s.active_algorithm !== settings?.active_algorithm) {
                clearAlgorithmDrafts();
                void favArtistsStore.reload();
              }
              setSettings(s);
            }
          }, () => undefined);
          const seq = ++moodSeq.current;
          void api.moodManual().then(m => {
            if (seq === moodSeq.current) { setMoodSet(m); nudgeMood(); }
          }, () => undefined);
        }
      },
      panelActions: { save: patchSettings, mood: patchMood, resolvePick: resolveCarPick, preparePick: prioritisePress,
        selectAlgorithm: async id => {
          const next = await saveAlgorithmSettings({active_algorithm:id});
          clearAlgorithmDrafts();
          algorithmSaved(next);
        },
        clear: async (idle) => {
        if (idle && (!autoClear || queueRestoring || finding() || songPlaying || radioStation)) throw new Error('Session busy');
        if (!await clearList(idle,true)) throw new Error('Queue busy');
        if (idle) resetListening();
      } },
      carSettings: (change) => {
        void applyCarSettings(change, { save: patchSettings, send: engineSend }).catch(() => undefined);
      },
    });
  });
  useEffect(() => {
    const cmd = engineAvailable() ? discoveryForEngine(settings) : null;
    if (cmd) engineSend(cmd);
  }, [settings?.adventurous, settings?.mood_queue]); // eslint-disable-line react-hooks/exhaustive-deps

  const wheelStep = (dir: 1 | -1) => {
    if (!items.length) return;
    const i = focusKey ? items.findIndex((x) => x.track.key === focusKey) : -1;
    const n = items[Math.min(items.length - 1, Math.max(0, i + dir))];
    if (n) {
      setFocusKey(n.track.key);
      document.getElementById(rowId(n.track.key))?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  };
  const wheelSelect = () => {
    const it = items.find((x) => x.track.key === focusKey) ?? items[0];
    if (it && canPlayHere(it.playback)) play(it);
  };

  // ---------------------------------------------------------------- feedback
  const feedbackPending = useRef(new Set<string>());

  /**
   * REMOVE-X-001 / CAR-X-001: song [k] is taken out while it plays. The next one plays: from the song's own place (it
   * must still be in the list to have one; it is never the answer), else the first one ready in the list; with none,
   * the song stops. Used by the app's X and by the car's X (which names the song the car is playing).
   */
  const leaveSong = (k: string) => {
    const gone = new Set(hidden).add(k);
    const fromHere = stepQueue(activeItems, activeItems.some((x) => x.track.key === k) ? k : null, 1, hidden, queueOpts);
    const after = (fromHere && fromHere.item.track.key !== k ? fromHere : null)
      ?? stepQueue(activeItems.filter((x) => x.track.key !== k), null, 1, gone, queueOpts);
    if (after && (!stepReady || stepReady(after.item.track))) { play(after.item, { newRound: after.wrapped, keepList: true }); return; }
    // CAR-X-001: nothing downloaded yet to move to: the next song in the list still plays (it fetches, then starts), so
    // the X never leaves the removed song playing. Only with no other song at all does it stop.
    const fetchable = stepQueue(activeItems, activeItems.some((x) => x.track.key === k) ? k : null, 1, gone, { ...queueOpts, ready: undefined })
      ?? stepQueue(activeItems.filter((x) => x.track.key !== k), null, 1, gone, { ...queueOpts, ready: undefined });
    if (fetchable && fetchable.item.track.key !== k) { play(fetchable.item, { newRound: fetchable.wrapped, keepList: true }); return; }
    startTokenRef.current++; engineSend({ op: 'pause' }); setPlaying(null);
  };

  /** Explicit judgements teach the same live ranker as listening, without another provider run. */
  const learnFeedback = async (track: Track, kind: FeedbackKind, o?: { fromCar?: boolean }) => {
    const k = track.key;
    if (feedbackPending.current.has(k)) return;
    feedbackPending.current.add(k);
    const removing = (kind === 'hide' || kind === 'dislike') && !hidden.has(k);
    if (removing) setHidden(h => new Set(h).add(k));
    try {
      try {
        if (!result?.sample) await api.feedback(kind, track, { event_id: newEventId(kind, k), session: listeningId(), origin: 'explicit' });
      } catch (error) {
        if (removing) setHidden(h => { const restored=new Set(h); restored.delete(k); return restored; });
        throw error;
      }
      setFlags((f) => {
        const cur = { ...(f[k] ?? {}) };
        if (kind === 'like') Object.assign(cur, { like: true, dislike: false });
        if (kind === 'unlike') cur.like = false;
        if (kind === 'dislike') Object.assign(cur, { dislike: true, like: false });
        if (kind === 'undislike') cur.dislike = false;
        if (kind === 'hide') cur.hide = true;
        return { ...f, [k]: cur };
      });
      // REMOVE-QUIET-001 (owner, 2026-11-19): "get rid of the message when removing a song" — the row going
      // away is the answer; no notice follows it.
      // REMOVE-X-001 (owner, 2026-11-24: "removing songs / the x button doesnt work"): a dislike takes the row out
      // at once and for this list, played or not. The engine keeps songs already played in its answer (the history is
      // protected), so leaving the removal to the re-rank kept every heard song in the queue, painted red.
      // The song playing is the one taken out: the next one plays now. The car moves on by itself (CAR-X-001: its
      // service asks with a `leave` command), so a dislike from the car never moves the song twice.
      if (kind === 'dislike' && !o?.fromCar && playing?.track.key === k) leaveSong(k);
      if (kind === 'hide' || kind === 'dislike') {
        // REMOVE-FOREVER-001: the app's own downloaded copy goes too (a copy kept in the Music folder stays).
        const cachedAt = downloadsAvailable() ? queueAudio.sourceHint(track) : null;
        if (cachedAt) void dl.evict(cachedAt).catch(() => undefined);
      }
      if (result?.sample) return;
      // MOOD-QUEUE-001: a star or a dislike re-plans the songs to come for the mood.
      // WP5 (S8): and is an active signal, so that next mood answer re-deals the shuffled tail.
      if (kind === 'like' || kind === 'dislike') activeSignalRef.current = { fit: moodFitState?.fit ?? null };
      nudgeMood();
      const seq = ++rerankSeq.current;
      await refreshTaste();
      if (!result) return;
      // Explicit feedback can update explanations, but never moves an existing row.
      try {
        const r = await api.rerank([...playedRef.current]);
        if (seq !== rerankSeq.current) return;
        setTaste(r.taste);
        setResult(prev => !prev || prev.sample ? prev : {
          ...prev, items: mergeRerank(prev.items, r.items, playedRef.current, { keepPositions: true }),
        });
      } catch { /* feedback was saved even if the ranking pool expired */ }
    } finally {
      feedbackPending.current.delete(k);
    }
  };
  const onFeedback = async (it: RecItem, kind: FeedbackKind) => {
    try { await learnFeedback(it.track, kind); }
    catch (e) { flash(`Could not save that: ${(e as Error).message}`); }
  };

  useEffect(() => {
    // PLAYLIST-KEEP-001 (owner, 2026-11-23: "the playlist dont load or save the music"): a read that fails (the
    // engine busy at start, a slow answer) is tried again. It used to be shown as an empty Saved and no lists.
    if (tab === 'saved') api.saved().then((r) => setSaved(r.items), () => setSaved((prev) => prev ?? []));
    // The lists are needed on Discover too, for the menu the like button opens.
    if (tab !== 'saved' && tab !== 'discover') return;
    const version = listsVersion.current;
    const read = () => keepTrying(() => api.playlists(), (r) => { if (version === listsVersion.current) setLists(r.lists); });
    // Let Android answer the initial settings and queue requests before calculating
    // genre and scoring details for every playlist. My Music always reads immediately.
    if (tab === 'discover' && serviceClient() && !listsKnown) {
      if (!loaded || queueRestoring) return;
      let stop: (()=>void)|undefined;
      const timer=window.setTimeout(()=>{stop=read()},0);
      return ()=>{window.clearTimeout(timer);stop?.()};
    }
    return read();
  }, [tab, flags, serviceClient() && !listsKnown && (queueRestoring || !loaded)]);

  // CAR-SAVE-HIDDEN-001 (owner, 2026-11-23): while this screen was away the car may have starred songs and added
  // them to playlists; the playback service's engine saves those. Back in front, read the stars again. The lists
  // and Saved follow them (the effect above), so the phone shows what the car did and never hands the car an
  // older set of playlists.
  const queueKeysRef = useRef<string[]>([]);
  useEffect(() => { queueKeysRef.current = (result?.items ?? []).map((x) => x.track.key); }, [result]);
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState !== 'visible') return;
      // A background replacement batch can finish without an activity polling its job.
      // Only adopt a newer superset. Never resurrect a cleared queue or overwrite a new search.
      // Linked libraries also restore shorter replacements and reorders through useHubSync.
      if (isNative() && !linkedLibrary) {
        const before = queueKeysRef.current;
        const current = jobRef.current;
        void api.last().then(r => {
          if (!r?.items?.length || r.items.length <= before.length || before !== queueKeysRef.current ||
              current !== jobRef.current || !before.length) return;
          const after = new Set(r.items.map(x => x.track.key));
          if (before.every(key => after.has(key))) applyResult(r);
        }).catch(() => undefined);
      }
      api.feedbackState().then((fb) => {
        const f: Record<string, FeedbackFlags> = {};
        for (const [k, v] of Object.entries(fb.state)) f[k] = { like: v.like, dislike: v.dislike, hide: v.hide, save: v.save };
        setFlags(f);
        setHeardOnRecord(unionHeard(heardIn(fb.state), startedOnRecord()));
        if (fb.taste) setTaste(fb.taste);
      }, () => undefined);
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [linkedLibrary]);

  /**
   * Like or unlike a song that is not in a recommendation row — from the search list, say
   * (SEARCH-LIKE-001). Same engine call as the song list's like, so the algorithm learns the same.
   */
  const likeTrack = (track: Track, like: boolean) => {
    void learnFeedback(track, like ? 'like' : 'unlike').catch((e: Error) => flash(`Could not save that: ${e.message}`));
  };

  /** Take a song off Saved: the like is removed on the engine and the row goes at once. */
  const removeSaved = (track: Track) => {
    setSaved((list) => (list ? list.filter((x) => x.track.key !== track.key) : list));
    setFlags((f) => ({ ...f, [track.key]: { ...(f[track.key] ?? {}), like: false } }));
    api.feedback('unlike', track).then(() => void refreshTaste(), (e: Error) => flash(`Could not remove that: ${e.message}`));
  };

  // ---------------------------------------------------------------- render
  const running = Boolean(job && !job.done);
  const radioTrack = useSyncExternalStore(radioSession.subscribe, () => radioSession.get().track);
  const liveRadio = useSyncExternalStore(radioSession.subscribe, () => {
    const { snapshot, error } = radioSession.get();
    return !!snapshot && !snapshot.paused && !error;
  });
  const currentTrack = radioStation ? radioTrack : playing?.track;
  const viewRefresh = useRef(0);
  const libraryRef = useRef(linkedLibrary);
  libraryRef.current = linkedLibrary;
  useHubSync(async (queueCleared) => {
    const refreshId = ++viewRefresh.current;
    const currentView = () => refreshId === viewRefresh.current && libraryRef.current === linkedLibrary;
    if(queueCleared){
      if(finding())cancel();
      queueAddTailRef.current=null;
      pendingPick.current=null;
      consumedPicks.current.clear();
      setFocusKey(null);
      setHidden(new Set());
      setRunErr(null);
      setResult(null);
      setSeeds([]);
      setQueueList(null);
      setCanRestore(false);
      if(playingContext===null&&!radioStation){
        if(engineAvailable())engineSend({op:'clear-playback'});
        window.dispatchEvent(new Event('jplay-clear-playback'));
      }
      clearLinkedPlayer();
    }
    // Start queue preparation immediately. Loading a large saved library and
    // recalculating taste must not delay the first playable synced song.
    const [seed, next] = await Promise.all([api.seeds(), api.last().catch(error => {
      if (error?.status === 404) return null;
      throw error;
    })]);
    if (!currentView()) return;
    if (!finding()) {
      // A remote re-add can make a previously removed row visible again.
      setHidden(h => h.size ? new Set([...h].filter(k => feedbackPending.current.has(k))) : h);
      setSeeds(seed.seeds);
      setQueueList(seed.playlist ?? null);
      setCanRestore(Boolean(seed.can_restore));
      setResult(next);
    }
    const [fb, list, savedNow, prefs, mood] = await Promise.all([
      api.feedbackState(), api.playlists(), api.saved(), api.settings(), api.moodManual(),
    ]);
    if (!currentView()) return;
    // Keep transport, search and slider input ahead of a large background
    // refresh. The queue above remains urgent so it can start immediately.
    startTransition(() => {
      setFlags(fb.state);
      setHeardOnRecord(unionHeard(heardIn(fb.state), startedOnRecord()));
      setTaste(fb.taste ?? null);
      setLists(list.lists);
      setSaved(savedNow.items);
      setSettings(prefs);
      setMoodSet(mood);
      setMoodLead({ leading: mood.leading ?? [], confidence: mood.confidence ?? 0 });
    });
    await favArtistsStore.reload();
    nudgeMood();
  }, sharedTracks ?? warmTracks, () => finding() || running, () => setCheckingLink(false), {
    title: currentTrack?.title || radioStation?.name || '',
    artist: currentTrack ? artistOf(currentTrack) : '',
    playing: radioStation ? liveRadio : songPlaying,
    taste: settings && favArtistsStore.isLoaded() ? {
      algorithm: (favArtistsStore.algorithmName() || 'jPlay default').slice(0,100),
      genres: (taste?.likes ?? []).slice(0,6).map(g => (g.label || g.name).slice(0,100)),
      artists: favArtistsStore.get().slice(0,6).map(a => a.name.slice(0,100)),
      adventurous: settings.adventurous ?? 1, popularity: settings.popularity ?? 0.5,
      newness: settings.newness ?? (settings.fresh ? 1 : 0.5),
    } : undefined,
  }, queueIdentity);
  const {incoming}=useHandoff(linkedLibrary,{
    shuffle,repeat,order:activeItems.slice(0,500).map(x=>x.track.key),
    heard:[...heardNow()].slice(-500),...(playingContext?{list:playingContext}:{})
  },!!radioStation || !!result?.sample,songPlaying&&!playing?.restored?playing?.track.key:undefined);
  const appliedHandoff=useRef('');
  useEffect(()=>{
    if(!linkedLibrary || !incoming?.playing){setRemoteLive(false);return}
    setRemoteLive(true);
    const timer=setTimeout(()=>setRemoteLive(false),30000);
    return ()=>clearTimeout(timer);
  },[incoming,linkedLibrary]);
  useEffect(()=>{
    if(checkingLink && !linkedLibrary)return;
    if(!linkedLibrary){setNativeHandoff(null);appliedHandoff.current='';return}
    const point=nativeHandoff??incoming;
    if(!point || !loaded || queueRestoring || radioStation)return;
    const id=linkedLibrary+'/'+point.session+'/'+point.updatedAt+'/'+point.key;
    if(appliedHandoff.current===id)return;
    if(songPlaying && !nativeHandoff)return;
    const row=queuePlayRows.find(x=>x.track.key===point.key);
    const list=point.list&&lists.some(l=>l.id===point.list)?point.list:null;
    const track=row?.track??trackById(point.key)??(point.track?.key===point.key?point.track:undefined);
    if(!track || hidden.has(track.key) || String(track.provider)==='imported')return;
    appliedHandoff.current=id;
    restoreRef.current=null;
    const heard=handoffHeard(point,listeningId(),playingContext,heardRef.current);
    adoptListeningId(point.session);
    enterPlayingContext(list);
    playingListRef.current=list;
    if (!point.list) {
      rememberQueueStarts(heard);
      setHeardOnRecord(previous => unionHeard(heard, previous));
    }
    heardRef.current=heard;
    heardCache.current=null;
    historyRef.current=[point.key];
    historyPosRef.current=0;
    forgetShuffleNext();
    setNativeRoundRevision(n=>n+1);
    // The shared queue also covers idle reshuffles. A delayed playback
    // heartbeat only has a partial order and must never replace it.
    if (list && !sharedOrder.version && !sharedOrder.pending) {
      setShuffle(point.shuffle===true);
      writeFlag(SHUFFLE_KEY,point.shuffle?'on':'off');
    }
    if (!sharedOrder.repeat) {
      setRepeat(point.repeat);
      writeFlag(REPEAT_KEY,point.repeat);
    }
    const playback=Array.isArray(row?.playback?.open)?row!.playback:playbackOfTrack(track);
    setPlaying({track,playback,restored:true,
      resumeAt:point.positionMs/1000,handoffAt:point.updatedAt});
    setSongPlaying(false);
    setFocusKey(track.key);
    if(nativeHandoff)setNativeHandoff(null);
  },[checkingLink,linkedLibrary,nativeHandoff,incoming,loaded,queueRestoring,radioStation,queuePlayRows,lists,saved,songPlaying,playingContext]);
  useEffect(()=>{
    if(linkedLibrary || !playing || songPlaying || radioStation)return;
    const expire=()=>{
      const local=readResume();
      if(!local || local.track.key!==playing.track.key)return;
      const left=local.saved_at*1000+LOCAL_RESUME_MS-Date.now();
      return setTimeout(()=>{
        if(!readResume()){clearResume();setPlaying(null);}
      },Math.max(0,left+20));
    };
    const timer=expire();
    return ()=>clearTimeout(timer);
  },[linkedLibrary,playing,songPlaying,radioStation]);
  const showStop = running || startingDiscovery || similarBusy || (customStatus.running && !customOpen);
  useEffect(() => { if (result) logEvent('queue', 'done', queueSongCount); }, [!!result, queueSongCount]);
  // GENRE-LOAD-001: the rows with no genre are looked up a few at a time, once no run is going.
  useQueueGenres(guestQueueReady(heardNow(), playingKey) ? null : result, running, setResult);
  // ALLOWANCE-SEEN-001: every source the last discovery asked was refused for the day's allowance.
  const allowanceSpent = Object.values(result?.sources ?? {}).some((s) => s.state === 'budget');
  /** ALLOWANCE-ARCH-001: fill the background allowance at once (as "Check again" does) and look again. */
  const continueNow = () => {
    void api.health(true).catch(() => undefined).then(() => run(true));
  };
  const sample = Boolean(result?.sample);
  const adventurous = settings?.adventurous ?? DEFAULT_DIALS.adventurous;
  // AGE-SLIDER-001 / POP-SLIDER-001: the two leans under the Familiar↔Adventurous dial. An engine that has not
  // answered yet (or an old saved body) reads as the neutral middle.
  const newness = settings?.newness ?? (settings?.fresh ? 1.0 : DEFAULT_DIALS.newness);
  const popularity = settings?.popularity ?? DEFAULT_DIALS.popularity;
  const queueSize = settings?.queue_size ?? 20;
  // DISCOVER-TIDY-002 (owner): with custom discovery chosen, Find needs no starting song; it runs those choices.
  // AGE-SLIDER-001: new custom discoveries inherit the global era lean; saved custom choices keep their own.
  const customDefaults = { count: queueSize, adventurous, era: (newness - 0.5) * 2 };
  const customSet = hasCustomChoices(readCustom(customDefaults));
  const findNext = () => {
    logEvent('discovery', 'request');
    if (!seeds.length && customSet) void runCustom(readCustom(customDefaults));
    else void run();
  };

  const transferNote = result && !sample ? Object.values(result.transfer ?? {}).reduce((a, b) => a + (b || 0), 0) : 0;
  const srcEntries = Object.entries(job?.sources ?? result?.sources ?? {});
  const failed = srcEntries.filter(([, s]) => s.state !== 'ok' && s.state !== 'skipped');

  // The desktop player bar is fixed to the bottom; its measured height keeps the last song clear of it.
  // STRIP-H-001 (QA, 2026-11-19): the bar is often rendered after this effect first runs (or replaced),
  // which left the 120px fallback under a 165px bar and hid the last row; it is found whenever it appears.
  useEffect(() => {
    if (docked) return;
    let ro: ResizeObserver | null = null;
    let seen: HTMLElement | null = null;
    const attach = () => {
      const rail = document.querySelector<HTMLElement>('.rail');
      if (!rail || rail === seen) return;
      ro?.disconnect();
      seen = rail;
      const set = () => document.documentElement.style.setProperty('--strip-h', `${rail.offsetHeight}px`);
      set();
      ro = new ResizeObserver(set);
      ro.observe(rail);
    };
    attach();
    const mo = new MutationObserver(attach);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => { mo.disconnect(); ro?.disconnect(); };
  }, [docked]);

  // The phone dock is measured the same way: its rows (title, progress, controls, song actions) wrap
  // differently by width and language, so a fixed --dock-h would either cover the last song or leave a gap.
  useEffect(() => {
    const root = document.documentElement;
    if (!docked || (!playing && !radioStation)) {
      root.style.removeProperty('--dock-h');
      return;
    }
    const dock = document.querySelector<HTMLElement>('.np--docked');
    if (!dock) return;
    const set = () => root.style.setProperty('--dock-h', `${dock.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(dock);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--dock-h');
    };
  }, [docked, Boolean(playing), Boolean(radioStation)]);

  // Export the visible queue order. Preloading may move the current song,
  // prioritize upcoming tracks or include grid suggestions outside this list.
  const nativeExport = useMemo(() => window.AirwaveNative?.exportAudioAvailable?.() === true, []);
  const exporting = useRef<AbortController | null>(null);
  const [zipProgress,setZipProgress] = useState<{done:number;total:number} | null>(null);
  const [zipMissing,setZipMissing] = useState<string[]>([]);
  useEffect(() => {
    setZipMissing([]);
    setZipProgress(null);
    return () => { exporting.current?.abort(); exporting.current = null; };
  },[linkedLibrary]);
  const exportTracks = useMemo(() => visibleQueue.map(row => row.track), [visibleQueue]);
  const exportAudio = async (track?:Track) => {
    if (!track && exporting.current) return;
    const work = new AbortController();
    if (!track) {
      exporting.current = work;
      setZipMissing([]);
    }
    flash(track ? 'Preparing MP3…' : 'Preparing queue ZIP…');
    try {
      const result = await exportQueueAudio(track ? [track] : exportTracks, !track, {
        signal: work.signal,
        progress: (done,total) => setZipProgress({done,total}),
        unavailable: setZipMissing,
      });
      if (!work.signal.aborted) flash(result);
    } catch (error) {
      if (!work.signal.aborted) flash((error as Error).message);
    } finally {
      if (exporting.current === work) {
        exporting.current = null;
        setZipProgress(null);
      }
    }
  };
  const queueZip = nativeExport || window.AirwaveNative?.docker ? () => exportAudio() : undefined;
  const historyLabel = showHistory ? 'Back to queue' : 'History · 7 days';
  const queueTools = <>
    <button className="iconbtn" type="button" aria-label={historyLabel} title={historyLabel}
      aria-pressed={showHistory} onClick={() => setShowHistory(v => !v)}>
      <Glyph name="history" size={16} />
    </button>
    {shuffle && <button className="iconbtn" type="button" aria-label="Reshuffle upcoming songs" title="Reshuffle upcoming songs" onClick={()=>changeShuffle(true)}>
      <ShuffleGlyph />
    </button>}
    {shuffle && (
      <button className="iconbtn" type="button" aria-label="Turn off shuffle" title="Play in queue order" onClick={() => changeShuffle(false)}>
        <PlayInOrderGlyph />
      </button>
    )}
  </>;
  const standaloneTools = <div className="queue__actions queue__actions--standalone">{queueTools}</div>;

  return (
    <div data-docker={window.AirwaveNative?.docker || undefined} className={classNames('app', docked && 'app--docked', (playing || radioStation) && docked && 'has-dock', !docked && 'has-strip')}>
      <PullRefresh />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <nav className="side" aria-label="jPlay">
        <button className="brand brand-home" type="button" aria-label="jPlay · Back to Discover" onClick={() => setTab('discover')}>
          <BrandLogo tint={logoTint} />
        </button>
        <ul className="side__nav">
          {(
            [
              ['discover', 'Discover', 'discover'],
              ['radio', 'Radio', 'note'],
              ['saved', 'My Music', tab === 'saved' ? 'heart-filled' : 'heart'],
              ['profile', 'My Algorithm', 'eq'],
              ['settings', 'Settings', 'gear'],
            ] as const
          ).map(([id, label, g]) => (
            <li key={id}>
              <button className={classNames('side__item', tab === id && 'is-on')} type="button" aria-label={label} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>
                {g === 'gear' ? <GearGlyph size={15} /> : <Glyph name={g} size={15} />}
                <span className="tab-label">{label}</span>
                {/* DOWNLOADS-IN-SETTINGS-001: the download list lives in Settings now; its running count shows here. */}
                {id === 'settings' && dls.activeCount > 0 && <span className="count">{dls.activeCount}</span>}
              </button>
            </li>
          ))}
          {admin&&<li><button type="button" className={classNames('side__item',tab==='admin'&&'is-on')} aria-current={tab==='admin'?'page':undefined} aria-label="Admin" onClick={()=>setTab('admin')}><GearGlyph size={15}/><span>Admin</span></button></li>}
        </ul>
        {!profileInAlgorithm && <>
          <AccountMenu openSettings={()=>setTab('profile')}/>
          <p className="side__count" aria-live="polite">{preloadLabel}</p>
        </>}
      </nav>

      <main id="main" className="main">
        {/* JPLAY-BRAND-001: a phone has no side bar, so the logo heads the page. */}
        <header className="phonebrand">
          <button className="brand-home" type="button" aria-label="jPlay · Back to Discover" onClick={() => setTab('discover')}>
            <BrandLogo tint={logoTint} />
          </button>
          {!profileInAlgorithm && <>
            <AccountMenu openSettings={()=>setTab('profile')}/>
            <span className="phonebrand__count" aria-live="polite">{preloadLabel}</span>
          </>}
        </header>
        <CardCacheContext.Provider value={cardCache}>
        {temporaryGuest && window.AirwaveNative?.hubMode==='guest' && (
          <p className="banner" role="status">
            Browser storage is unavailable. Guest playlists and changes will last only in this tab until you reload.
          </p>
        )}
        {offline && (
          <p className="banner banner--bad" role="alert">
            <Glyph name="offline" size={14} /> The jPlay service is not answering on this computer. Start it with <code>pnpm discovery</code> and reload.
          </p>
        )}
        {similarNote && <SimilarNotice note={similarNote} onShow={similarFirstNew.current ? showSimilarSongs : undefined} onClose={() => showSimilarNote(null)} />}
        {notice && (
          <p className="toast" role="status">
            {notice}
          </p>
        )}

        {albumOpen && top.page.kind === 'artist' && (
          <Suspense fallback={viewLoading}><ArtistView
            key={`${pages.length}:${artistTargetKey(top.page.target)}`}
            target={top.page.target}
            onBack={closeAlbum}
            onPreview={playFromSearch}
            onPlayAll={playAll}
            onOpenAlbum={(a, single) => openAlbum({ id: a.id, single })}
            onOpenArtist={openArtist}
            seedKeys={new Set(seeds.map((s) => s.key))}
            onAdd={onAdd}
            onDownload={dls.on ? (t) => void dls.downloadTrack(t) : undefined}
            onLike={likeTrack}
            onRemoveSeed={(t) => saveSeeds(seeds.filter((s) => s.key !== t.key))}
            lists={lists}
            onLists={setLists}
            onQueueAdd={addToListening}
            addLabel={addLabel}
            addedKeys={addedKeys}
            playingKey={playingKey}
          /></Suspense>
        )}
        {albumOpen && top.page.kind === 'album' && (
          <Suspense fallback={viewLoading}><AlbumView
            key={`${pages.length}:${albumTargetKey(top.page.target)}`}
            target={top.page.target}
            onOpenArtist={openArtist}
            onBack={closeAlbum}
            onPreview={(t, list) => playFromSearch(t, list, { album: keepsOwnOrder(top.page.target, list) })}
            onPlayAll={(list) => startList(list, (t) => playFromSearch(t, list, { album: keepsOwnOrder(top.page.target, list) }))}
            seedKeys={new Set(seeds.map((s) => s.key))}
            onAdd={onAdd}
            onDownload={dls.on ? (t) => void dls.downloadTrack(t) : undefined}
            onLike={likeTrack}
            onRemoveSeed={(t) => saveSeeds(seeds.filter((s) => s.key !== t.key))}
            lists={lists}
            onLists={setLists}
            onQueueAdd={addToListening}
            addLabel={addLabel}
            addedKeys={addedKeys}
            playingKey={playingKey}
          /></Suspense>
        )}

        {tab === 'discover' && (
          <div className="tabpane discover-pane" hidden={albumOpen}>
            <div className="discover-library">
            <div ref={searchRef}>
              <Search
                memory={searchMemory}
                seeds={seeds}
                onAdd={t=>{searchChoices.add(t);onAdd(t)}}
                onPreview={t=>{searchChoices.add(t);playPick(t)}}
                onOpenSettings={() => setTab('settings')}
                onQueueAdd={t=>{searchChoices.add(t);addToListening(t)}}
                addLabel={addLabel}
                addedKeys={addedKeys}
                onDownload={dls.on ? (t) => void dls.downloadTrack(t) : undefined}
                onLike={likeTrack}
                onRemoveSeed={(t) => saveSeeds(seeds.filter((s) => s.key !== t.key))}
                lists={lists}
                onLists={setLists}
                onOpenAlbumTarget={openAlbum}
                onOpenArtist={openArtist}
                playingKey={playingKey}
              />
            </div>

            <section className="go" aria-label="Find recommendations">
              <div className="go__controls">
                <label className="dial">
                  <span className="dial__end">Familiar</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={adventurous}
                    aria-label="Familiar to adventurous"
                    aria-valuetext={`${adventureLabel(adventurous)} (${Math.round(adventurous * 100)}%)`}
                    style={{ ['--pct' as string]: `${adventurous * 100}%` }}
                    disabled={!settings}
                    onChange={(e) => { void patchSettings({ adventurous: e.currentTarget.valueAsNumber }).catch(() => {}); }}
                  />
                  <span className="dial__end">Adventurous</span>
                </label>
                {/* POP-SLIDER-001 (owner, 2026-12-06): "a slider for underground to mainstream songs / artist in that
                    genre, so a user can pick to either hear songs / artist that have amount listens or low amount of
                    listens". Same dial as Familiar↔Adventurous; the middle leaves listen counts out of the ranking. */}
                <label className="dial">
                  <span className="dial__end">Underground</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={popularity}
                    aria-label="Underground to mainstream"
                    aria-valuetext={`${popularityLabel(popularity)} (${Math.round(popularity * 100)}%)`}
                    style={{ ['--pct' as string]: `${popularity * 100}%` }}
                    disabled={!settings}
                    onChange={(e) => { void patchSettings({ popularity: e.currentTarget.valueAsNumber }).catch(() => {}); }}
                  />
                  <span className="dial__end">Mainstream</span>
                </label>
                {/* AGE-SLIDER-001 (owner, 2026-12-06): "a slider for newer to older realeses and this slider can replace
                    the prefer new releases check box". Full Newer is the old checkbox's exact weight (supersedes
                    FRESH-INLINE-001; the checkbox is gone). The level line under the dials names all three leans. */}
                <label className="dial">
                  <span className="dial__end">Older</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={newness}
                    aria-label="Older to newer releases"
                    aria-valuetext={`${newnessLabel(newness)} (${Math.round(newness * 100)}%)`}
                    style={{ ['--pct' as string]: `${newness * 100}%` }}
                    disabled={!settings}
                    onChange={(e) => { void patchSettings({ newness: e.currentTarget.valueAsNumber }).catch(() => {}); }}
                  />
                  <span className="dial__end">Newer</span>
                </label>
                <div className="go__line">
                  <p className="go__hint go__level" aria-live="polite">{[adventureLabel(adventurous), popularityLabel(popularity), newnessLabel(newness)].filter(Boolean).join(' · ')}</p>
                  <button className="push push--small" type="button" disabled={!settings} aria-label="Reset discovery sliders"
                    onClick={() => void patchSettings(RESET_DIALS).catch(() => {})}>Reset</button>
                </div>
              </div>
              <Suspense fallback={viewLoading}><MoodPanel
                state={moodSet ? { ...moodSet, following: settings ? settings.mood_queue !== false : moodSet.following } : null}
                onPatch={patchMood}
                onTurnOn={() => { void patchSettings({ mood_queue: true }); }}
              /></Suspense>
              <div className="go__row">
                {/* DISCOVER-TIDY-001 (owner): one row, Find my next favorite 75% and Customize discovery 25% as an icon. */}
                <div className="go__pair" data-finding={showStop}>
                  <button className="push push--default push--big" type="button" disabled={running || startingDiscovery || customStatus.running || similarBusy || !loaded} aria-describedby="go-why" onClick={findNext}>
                    {showStop || customStatus.running ? 'Finding…' : 'Find new music'}
                  </button>
                  {showStop && <button className="push push--big" type="button" onClick={cancel}>Stop</button>}
                  <button className="push push--big go__custom" type="button" disabled={!loaded} aria-haspopup="dialog" aria-expanded={customOpen}
                    aria-label="Customize discovery" title="Customize discovery" onClick={() => setCustomOpen(true)}>
                    <Glyph name="eq" size={20} />
                  </button>
                </div>
                {/* PRESS-PROGRESS-001 (owner, 2026-12-10): a bar that means something — how many of the fifty songs are
                    in, and how long the rest should take, from what the finished passes actually cost. */}
                {running && job?.found && job.found.target > 0 && (
                  <div className="go__progress">
                    <div
                      className="meter go__meter"
                      role="progressbar"
                      aria-label="Finding new music"
                      aria-valuemin={0}
                      aria-valuemax={job.found.target}
                      aria-valuenow={Math.min(job.found.added, job.found.target)}
                      aria-valuetext={`${job.found.added} of ${job.found.target} songs`}
                    >
                      <span style={{ width: `${Math.min(100, Math.round((job.found.added / job.found.target) * 100))}%` }} />
                    </div>
                    <p className="go__progline">
                      {job.found.added} of {job.found.target} songs
                      {job.found.eta_s == null && job.found.added > 0 ? ' · checking more matches' : job.found.eta_s == null ? ' · estimating remaining time' : job.found.eta_s <= 0 ? ' · finishing up' : ` · about ${about(job.found.eta_s)} left`}
                      {job.found.passes > 1 ? ` · pass ${job.found.pass} of ${job.found.passes}` : ''}
                    </p>
                  </div>
                )}
                <span id="go-why" className="go__why" aria-live="polite">
                  {/* NEXT-FAV-COLD-001: when a run had no starting song, the line under the button says what it read. */}
                  {customStatus.text && (customStatus.running || !customOpen) ? customStatus.text : running ? (job?.found ? '' : job?.progress) : result?.started_from ?? ''}
                </span>
                {runErr && (
                  <p className="state state--bad" role="alert">
                    <Glyph name="warning" size={14} /> {runErr}
                  </p>
                )}
                {customOpen && <Suspense fallback={viewLoading}><CustomDiscovery
                  open={customOpen}
                  onClose={() => setCustomOpen(false)}
                  defaults={customDefaults}
                  status={customStatus}
                  onRun={(c) => void runCustom(c)}
                  blocked={running || startingDiscovery || similarBusy}
                  onStop={cancel}
                /></Suspense>}
                {settings?.sample_mode && (
                  <button className="linkbtn go__sample" type="button" onClick={loadSample}>
                    Show sample data
                  </button>
                )}
              </div>
            </section>

            <SoundCard taste={taste} listening={Boolean(playing)} preset={
              <SoundPreset settings={settings} onSaved={algorithmSaved} manage={()=>{setManagePresets(true);setTab('profile')}}/>
            } />
            {queueList && (
              <SoundCard
                key={queueList.id}
                taste={shownMix?.taste ?? null}
                listening={Boolean(playing) && activeItems === queuePlayRows}
                title={`Sound of “${queueList.name}”`}
                label="This list's mix"
                historyKey={`airwave.sound.list.${queueList.id}`}
                idleText={shownMix ? listMixNote(shownMix) : 'Reading the list…'}
                emptyText={shownMix ? `No genre known yet for the ${shownMix.songs} songs in this list. Discovery looks them up; this fills in as it does.` : 'Reading the list…'}
              />
            )}

            {!sample && (loaded ? <Suspense fallback={<QuickPicksSkeleton />}><QuickPicks pending={queueRestoring || checkingLink || running || similarBusy} onQuickRows={setQuickRows} onArtistRows={setArtistRows} lists={learningLists} manual={seeds} saved={saved} mood={moodSet}
              discoveries={items} taste={taste}
              follow={moodOn} blocked={pickBlocked} heard={heardOnRecord} playingKey={playingKey} enqueue={Boolean(activeQueueKey())} onPick={playPick} /></Suspense> : <QuickPicksSkeleton />)}
            </div>
            <TransportContext.Provider value={transport}>
            <section className="queue" aria-labelledby="queue-h" aria-busy={running || similarBusy}>
              {/* QUEUE-TOP-001: Back to the top, once the queue's heading has scrolled away. */}
              <QueueTop headingId="queue-h" />
              {showHistory ? <QueueHistory items={queueBase} play={playHistory} actions={standaloneTools} /> : <>
              {queueList && (
                <div className="banner banner--list" role="note">
                  <span className="list-context">
                    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M2 4h9M2 8h7M2 12h4M14 14V5l4-1"/><ellipse cx="11.5" cy="14.5" rx="2.5" ry="2" fill="currentColor" /></svg>
                    <span><strong>{queueList.name}</strong>{visibleSeeds.length > 0 &&
                      <small>{visibleSeeds.length} {visibleSeeds.length === 1 ? 'song shapes' : 'songs shape'} your recommendations</small>}</span>
                  </span>
                  {canRestore && (
                    <button className="push push--small" type="button" onClick={restoreQueue}>
                      Bring back my queue
                    </button>
                  )}
                </div>
              )}
              {sample && (
                <p className="banner banner--sample" role="note">
                  <Glyph name="info" size={14} /> {result!.sample!.label} Recorded {result!.sample!.recorded}. These rows are for looking at the interface; likes are not saved.
                </p>
              )}
              {similarStatus && <p className="state" role="status" aria-live="polite">{similarBusy && <span className="sdot sdot--busy" aria-hidden="true" />} {similarStatus}</p>}
              {/* ALLOWANCE-SEEN-001 + ALLOWANCE-ARCH-001 (owner, 2026-11-20): only background work waits for the
                  mobile data allowance, which refills by itself and does not apply on Wi-Fi. Say so where the new
                  music would have been, and offer to carry on at once. */}
              {allowanceSpent && !running && (
                <div className="budget-note" role="note" aria-label="Finding new songs is paused">
                  <p className="state">
                    <Glyph name="info" size={14} /> Some sources were skipped to save mobile data. Finding new songs
                    carries on by itself as the allowance refills, and is never limited on Wi-Fi.
                  </p>
                  <button className="push" type="button" onClick={continueNow} aria-label="Continue finding new songs now">
                    Continue now
                  </button>
                </div>
              )}
              {zipProgress && <div className="queue__loaded" role="status">
                {zipProgress.done < zipProgress.total ? <>
                  Downbeat · Preparing YouTube audio {zipProgress.done + 1} of {zipProgress.total}{' '}
                  <button type="button" className="push" onClick={() => {
                    exporting.current?.abort();
                    setZipProgress(null);
                    flash('Queue export stopped. Any active download can finish in jPlay.');
                  }}>Stop</button>
                </> : 'Preparing queue ZIP…'}
              </div>}
              {zipMissing.length > 0 && <details className="note">
                <summary>Downbeat could not download {zipMissing.length} {zipMissing.length === 1 ? 'song' : 'songs'}</summary>
                {zipMissing.map(line => <p key={line}>{line}</p>)}
                <button type="button" className="push" onClick={() => setZipMissing([])}>Dismiss</button>
              </details>}
              {!result && <>
                  <ListLoadedNote tracks={queueTracks} />
                  <div className="queue__head">
                    <h2 id="queue-h">
                      Now playing queue <span className="count">{queueRestoring && !visibleSeeds.length ? null : visibleSeeds.length}</span>
                    </h2>
                    <div className="queue__actions">
                      <ListPlayButton tracks={queueTracks} className="iconbtn queue__play" list={null} label="Play now playing queue" disabled={!queuePlayRows.length} onClick={playQueue}>
                        <Glyph name="play" size={14} />
                      </ListPlayButton>
                      <ListDownloadButton tracks={queueTracks} label="now playing queue" showEmpty onZip={queueZip} zipCount={exportTracks.length} />
                      <ListFolderButton tracks={queueTracks} name={queueList?.name ?? 'Now playing queue'} label="the now playing queue" showEmpty />
                      {queueTools}
                      <button className="iconbtn" type="button" aria-label="Clear now playing queue" disabled={!visibleSeeds.length} title="Clear now playing queue. Your listening history and settings are kept." onClick={() => void clearList()}>
                        <Glyph name="clear" size={14} />
                      </button>
                    </div>
                  </div>
              </>}
              {/* SKELETON-001 / QUEUE-HYDRATE-001: boot only, never hide usable rows for badge hydration. */}
              {queueRestoring && !result && !visibleSeeds.length ? (
                <section className="queue__loading" aria-busy="true" aria-labelledby="queue-h">
                  <SkeletonList rows={6} label="Loading now playing queue…" />
                </section>
              ) : result ? (
                <>
                  {!sample && <ListLoadedNote tracks={queueTracks} />}
                  <div className="queue__head">
                    <h2 id="queue-h">
                      Now playing queue <span className="count">{queueSongCount}</span>
                    </h2>
                    {/* QUEUE-QUIET-001: no standing status line; only a discovery in progress says what it does. */}
                    {running && (result.phase === 'gathering' || result.phase === 'metadata') && (
                      <span className="queue__meta"><span className="sdot sdot--busy" aria-hidden="true" /> {result.phase === 'gathering' ? 'First songs found; still asking the other services…' : 'Listening to previews to refine the order…'}</span>
                    )}
                    {sample ? standaloneTools : (
                      <div className="queue__actions">
                        <ListPlayButton tracks={queueTracks} className="iconbtn queue__play" list={null} label="Play now playing queue" disabled={!queuePlayRows.length} onClick={playQueue}>
                          <Glyph name="play" size={14} />
                        </ListPlayButton>
                        <ListDownloadButton tracks={queueTracks} label="now playing queue" showEmpty onZip={queueZip} zipCount={exportTracks.length} />
                        <ListFolderButton tracks={queueTracks} name={queueList?.name ?? 'Now playing queue'} label="the now playing queue" showEmpty />
                        {queueTools}
                        <button className="iconbtn" type="button" aria-label="Clear now playing queue" title="Clear now playing queue. Your listening history and settings are kept." onClick={() => void clearList()}>
                          <Glyph name="clear" size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                  {/* TASTE-LINE-OFF-001 (owner, 2026-12-06, circled "Learned from 1041 songs you played: ..."): not shown above the
                      queue. What jPlay learned stays on Algorithm and in Your sound. */}
                  {(result.count - (result.items ?? []).filter(x => expired.has(x.track.key)).length) < result.asked && !sample && (
                    <p className="note">
                      Found {result.count - (result.items ?? []).filter(x => expired.has(x.track.key)).length} songs worth suggesting{result.empty_reason ? ` — ${result.empty_reason}` : '.'} Airwave does not pad the list.
                      {/* NEXT-FAV-COLD-001: a run with no starting song says what it read instead. */}
                      {result.started_from ? ` ${result.started_from}` : ''}
                    </p>
                  )}
                  {/* SRC-WARN-001: a quiet provider is a status detail, not news for the listener.
                      It is reported in Settings, next to the other runtime checks. */}
                  {items.length || visibleSeeds.length ? (
                    <>
                    <Results plays={plays}
                      seeds={visibleSeeds}
                      onRemoveSeed={(k) => saveSeeds(seeds.filter((s) => s.key !== k))}
                      onEmphasis={(k, e) => saveSeeds(seeds.map((s) => (s.key === k ? { ...s, emphasis: e } : s)))}
                      items={visibleQueue === queueBase ? items : visibleQueue}
                      focusKey={focusKey}
                      playingKey={playingKey}
                      flags={flags}
                      onFocus={setFocusKey}
                      onPlay={playRow}
                      onPlayTrack={playDiscoverTrack}
                      onFeedback={onFeedback}
                      onSimilar={sample ? undefined : (t) => void findSimilar(t)}
                      similarBusy={similarBusy}
                      onDownload={dls.on ? (t) => void dls.downloadTrack(t) : undefined}
                      onMp3={nativeExport && !sample ? exportAudio : undefined}
                      cacheOf={cardCache}
                      lists={lists}
                      onLists={setLists}
                      onOpenAlbum={(t) => openAlbum({ track: t })}
                    onOpenArtist={openArtist}
                    />
                    </>
                  ) : (
                    <p className="empty">No songs to show. Move the slider or add another starting song.</p>
                  )}
                  {!sample && (
                    <p className="queue__foot">
                      {transferNote ? `This request downloaded ${fmtBytes(transferNote)}. ` : ''}
                      {result.candidates ? `${result.candidates} candidates considered.` : ''}
                    </p>
                  )}
                </>
              ) : running ? (
                <div className="empty">
                  <span className="sdot sdot--busy" aria-hidden="true" /> {job?.progress || 'Asking the music services…'}
                </div>
              ) : visibleSeeds.length ? (
                <>
                  <Results plays={plays}
                    seeds={visibleSeeds}
                    onRemoveSeed={(k) => saveSeeds(seeds.filter((s) => s.key !== k))}
                    onEmphasis={(k, e) => saveSeeds(seeds.map((s) => (s.key === k ? { ...s, emphasis: e } : s)))}
                    items={visibleQueue === queueBase ? [] : visibleQueue}
                    focusKey={focusKey}
                    playingKey={playingKey}
                    flags={flags}
                    onFocus={setFocusKey}
                    onPlay={playRow}
                    onPlayTrack={previewTrack}
                    onFeedback={onFeedback}
                    onSimilar={(t) => void findSimilar(t)}
                    similarBusy={similarBusy}
                    onDownload={dls.on ? (t) => void dls.downloadTrack(t) : undefined}
                    onMp3={nativeExport ? exportAudio : undefined}
                    cacheOf={cardCache}
                  />
                  <p className="queue__foot">Press “Find new music” to add songs to your now playing queue.</p>
                </>
              ) : (
                <div className="empty empty--hero">
                  <span className="empty__art" aria-hidden="true">
                    <Glyph name="note" size={28} />
                  </span>
                  <p>Press “Find new music” and this reads your starred artists, your listening and your sound. Or search for a song you love and press Add to start from it.</p>
                </div>
              )}
              </>}
            </section>
            </TransportContext.Provider>
          </div>
        )}

        {tab === 'radio' && <div className="tabpane" hidden={albumOpen}><Suspense fallback={viewLoading}><Radio onTune={tune} onOpenArtist={openArtist} onPlaySong={playFromRadio} /></Suspense></div>}

        {tab === 'saved' && (
          <div className="tabpane" hidden={albumOpen}>
          <TransportContext.Provider value={transport}>
          <Suspense fallback={viewLoading}><SavedView
            profile={<HubSettings overview musicSettings={()=>setTab('profile')} />}
            saved={saved}
            lists={lists}
            onLists={setLists}
            initialList={visibleSavedList}
            onVisibleList={setVisibleSavedList}
            onPreview={playFromSaved}
            onPlayShared={playAll}
            onPlayAll={playAllSaved}
            onRemoveSaved={removeSaved}
            onDownload={dls.on ? (t) => void dls.downloadTrack(t) : undefined}
            cacheOf={cardCache}
            onUseAsQueue={useListAsQueue}
            queueListId={queueList?.id ?? null}
            onOpenAlbum={(t) => openAlbum({ track: t })}
            onOpenAlbumId={(id) => openAlbum({ id })}
            onOpenArtist={openArtist}
            // ROW-UNIFY-001: Find similar on a saved song adds to the Discover queue; the outcome shows on the card.
            onSimilar={(t) => void findSimilar(t)}
            similarBusy={similarBusy}
          /></Suspense>
          </TransportContext.Provider>
          </div>
        )}

        {tab === 'profile' && <div className="tabpane algorithm-space" hidden={albumOpen}>
          <Suspense fallback={viewLoading}><ProfileView onOpenArtist={openArtist}
            settings={settings} onSettings={patchSettings} onSaved={algorithmSaved} onMusicChanged={musicUpdated} managePresets={managePresets}
            home={<button className="brand-home settings-home" type="button" aria-label="jPlay · Back to Discover" onClick={() => setTab('discover')}>
              <BrandLogo tint={logoTint} />
            </button>}
            account={<HubSettings overview preloadLabel={profileInAlgorithm ? preloadLabel : undefined} />}
          /></Suspense>
        </div>}

        {tab === 'admin' && admin && <div className="tabpane"><DockerAdmin queue={visibleQueue.map(row=>row.track)} quick={quickRows} artists={artistRows}/></div>}
        {tab === 'settings' && (
          <div className="tabpane" hidden={albumOpen}>
          <Suspense fallback={viewLoading}><SettingsView
            key={settingsEpoch}
            sources={Object.fromEntries(srcEntries)}
            home={<button className="brand-home settings-home" type="button" aria-label="jPlay · Back to Discover" onClick={() => setTab('discover')}>
              <BrandLogo tint={logoTint} />
            </button>}
            beforeExport={() => settingWrites.current}
            onMusicImported={musicUpdated}
            settings={settings}
            downloads={dls}
            onSettings={patchSettings}
            onFormulaSaved={algorithmSaved}
            onResetTaste={() =>
              api.resetTaste().then(
                () => {
                  setFlags({});
                  setHidden(new Set());
                  flash('The ranking forgot your plays, likes and skips. Starting songs and settings kept.');
                  if (result && !result.sample) void run();
                },
                (e: Error) => flash(e.message),
              )
            }
            onReset={() =>
              // RESET-APP-001: everything back to default means the downloaded songs too, so the
              // app is as it shipped. `clear_cache` empties the engine's own store; the shell's
              // audio cache is a separate place and has to be told as well. Songs kept in the
              // Music folder are the owner's and are never removed.
              settingWrites.current.then(() => api.reset(true)).then(async () => {
                setSeeds([]);
                setFlags({});
                setHidden(new Set());
                setResult(null);
                startTokenRef.current++;
                engineSend({ op: 'pause' });
                setPlaying(null);
                playingListRef.current = null;
                setPlayingContext(null);
                jobRef.current = null;
                setJob(null);
                setRunErr(null);
                volumeStore.reset();
                speakerQuietStore.reset();
                speakerSilentStore.reset();
                const { saveMicId } = await import('./engine/listen/capture');
                saveMicId('');
                try { localStorage.removeItem(CUSTOM_KEY); } catch { /* private mode */ }
                dls.setFormat('original');
                await favArtistsStore.reload();
                setSettingsEpoch(n => n + 1);
                void refreshTaste();
                let songs = 0;
                try {
                  if (downloadsAvailable()) songs = (await dl.cacheClear()).removed;
                } catch {
                  // A shell that cannot clear its cache must not strand the rest of the reset.
                }
                // YT-COOKIES-001: back to how it shipped includes no saved YouTube sign-in.
                await listeningHistory(true).catch(() => undefined);
                if (!window.AirwaveNative?.docker && downloadsAvailable()) await dl.ytCookiesClear().catch(() => undefined);
                rememberDials(pendingDials(), true);
                setSettings(await api.settings());
                flash(songs > 0
                  ? `Reset to defaults. Now playing queue, starting songs, feedback, settings and ${songs} downloaded songs cleared. Songs kept in your Music folder stay.`
                  : 'Reset to defaults. Your now playing queue, starting songs, feedback and settings are cleared.');
              }).catch((e: Error) => flash(`Reset failed: ${e.message}`))
            }
          /></Suspense>
          </div>
        )}
        </CardCacheContext.Provider>
      </main>

      <aside className="rail" aria-label="Player">
        {(!radioStation || !autoPreload) && <QueuePreparation tracks={cacheTracks} playingKey={playingKey} passive={!!playing?.restored && !songPlaying} windowsPreload={settings?.windows_preload} parallel={dockerPreload?.parallel ?? settings?.dl_parallel ?? 0}
          cacheGb={settings?.cache_gb ?? 1}
          preload={sharedCount !== undefined ? {target:'count',count:sharedCount,shared:true} :
            { target: dockerPreload ? dockerPreload.songs >= 10000 ? 'all' : 'count' : settings?.preload_target ?? 'count', count: dockerPreload?.songs ?? settings?.preload_count ?? 100 }} />}
        {radioStation ? <RadioPlayer docked={docked} onOpenArtist={openArtist} onPlaySong={playFromRadio} onDownloadSong={dls.on ? dls.downloadTrack : undefined} /> : <Player
          readyTap={readyTap} transport={transport} transportList={playingContext}
          onOpenArtist={openArtist}
          allowPreload={autoPreload}
          idleHead={canStartQueue && !playingKey && loaded && autoPreload && !result?.sample
            ? (idleStart ? queueOrder.find(row=>row.track.key===idleStart)?.track : !discoverShuffle ? queueTracks[0] : undefined) : undefined}
          onResumeRestored={() => setPlaying(p => p?.restored ? { ...p, restored: false } : p)}
          onMoodListen={moodListen}
          onPausedChange={(p) => setSongPlaying(!p)}
          onUnavailableChange={dockerStart ? setUnavailableSelection : undefined}
          onPlayReady={!(orderedDiscover && playingKey) && idleStart && idleStart !== playingKey ? playQueue : undefined}
          playing={playing}
          upNext={upNext}
          continuousNext={projectedNext}
          docked={docked}
          canPrev={Boolean(prevStep)}
          canNext={Boolean(nextPress || (discoverOnce && playingKey))}
          canAdvance={Boolean(nextStep)}
          keepOrder={orderedDiscover}
          onReadyAdvance={!orderedDiscover && playing?.advance && nextStep && !nextStep.wrapped && ready?.(nextStep.item.track)
            ? () => {
              // The file can arrive or be evicted between render and the deadline.
              if (!ready(playing.track) && ready(nextStep.item.track)) goNext();
            } : undefined}
          shuffle={shuffle}
          repeat={repeat}
          cacheGb={settings?.cache_gb ?? 1}
          actions={{
            songKey: playing?.track.key,
            // STAR-MENU-001: the player's star opens the same saved-list menu as a song row.
            songTitle: playing?.track.title,
            noDislike: albumPlaying,
            onLists: setLists,
            lists,
            flags: (playing && flags[playing.track.key]) || {},
            downloadState: dls.trackState(playing?.track.key),
            downloadPercent: playing ? dls.jobOf(playing.track.key)?.percent : null,
            downloadAvailable: dls.on,
            onFeedback: async (kind) => {
              if (!playing) return;
              await learnFeedback(playing.track, kind);
            },
            onDownload: async () => (playing ? dls.downloadTrack(playing.track) : false),
            // DOWNLOADS-IN-SETTINGS-001: the download list lives in the Settings Downloads section.
            onDownloads: () => setTab('settings'),
            // PLAYER-SIMILAR-001: the song playing, from any tab; SIMILAR-NOTICE-001 shows the outcome on the card.
            onSimilar: playing ? () => { void findSimilar(playing.track); } : undefined,
            similarBusy,
          }}
          onShuffle={() => changeShuffle(!shuffle)}
          onRepeat={cycleRepeat}
          onRepeatConsumed={changeRepeat}
          onPrev={goPrev}
          onNext={goNext}
          onListen={onListen}
          onWheel={wheelStep}
          onSelect={wheelSelect}
          onMenu={() => {
            setTab('discover');
            window.setTimeout(() => searchRef.current?.querySelector('input')?.focus(), 0);
          }}
          onPickUpNext={(k, advance) => {
            const it = activeItems.find((x) => x.track.key === k);
            if (it) play(it, { keepList: true, advance: advance && k !== requestedStep?.item.track.key });
          }}
        />}
      </aside>
    </div>
  );
}
