import './engine/account-storage';
import { BackgroundFill } from './engine/background-fill';
import { serviceWindow, subscribeWindow } from './engine/shared-preload';
import { REFILL_AT } from '../../../docker-container/discovery-reserve.js';
import { START_QUEUE_TARGET } from './engine/local-api';
/**
 * CAR-CATALOG-SERVICE-001: the entry of car.html, the page the Android service's own catalogue
 * engine runs (never shown, no React, no audio). It answers the car's catalogue searches and Identify
 * with the same LocalApi and CarCatalog the phone page uses, over the same guarded native HTTP.
 *
 * SERVICE-API-001: when the service's native bridge reports `serviceApiVersion() === 1`, this page is
 * the ONE engine: the original database through startLocal, the one queue cache, and the UI page's
 * requests answered here. Without that (older native builds) it stays the metadata-only first slice,
 * with a separate bounded database so it can never be a second writer on the phone page's Store.
 */
import { api, newEventId, type Track } from './api';
import { radioSession } from './engine/radio-client';
import { CarCatalog, carSongSearch } from './engine/car-catalog';
import { openIdbBackend } from './engine/idb';
import { LocalApi } from './engine/local-api';
import { runCarSimilar } from './engine/car-similar';
import { runCarMoodDiscover } from './engine/car-mood-discover';
import { runCarMood } from './engine/car-mood';
import { carFeedback, carPlaylistAdd, type CarSaveDeps } from './engine/car-saves';
import { artistNamesOf, pushServicePlaylists, pushCarUnsaved, pushQueueTopUp, pushSourceUpdates, setMediaHandlers } from './engine/media-native';
import { listeningId } from './engine/session';
import { ServiceListening } from './engine/service-listening';
import { carQueueSnapshot, ServiceSync } from './engine/service-sync';
import { hubStream } from './engine/hub-sources';
import { ServiceLibrary } from './engine/service-library';
import { applyCarSettings } from './engine/car-settings';
import { engineSend, queueEngineSong } from './engine/native-engine';
import { defaultHttpPort, phoneWait } from './engine/native-http';
import { provideLocal, spotifySearchFor, startLocal } from './engine/runtime';
import { CarSources, ChainedContexts, LibraryContexts, parseLibrary, ServiceActor, type LibrarySnapshot } from './engine/service-actor';
import { Store } from './engine/store';
import { bootMark, bootReport } from './engine/boot-marks';

/** Not the phone page's `airwave-discovery`: this engine must never be a second writer there. */
export const CAR_CATALOG_DB = 'airwave-car-catalog';

interface ServiceBridge {
  media?: (json:string) => void;
  serviceApiVersion?: () => number;
  /** Before opening the original database: true = it is this page's (EngineOwner, ServiceApi.kt). */
  claimEngine?: () => boolean;
  apiReady?: () => void;
  engineFailed?: (opened: boolean) => void;
  apiReply?: (id: string, json: string) => void;
  library?: () => string;
  /** FIND-OFFSCREEN-001: keep the CPU awake while a handed-off discovery run finishes here, screen off. */
  discoveryWake?: (on: boolean) => void;
  musicWork?: (finding: boolean, preparing: boolean) => void;
  catalogReady?: () => void;
}

type FullBridge = ServiceBridge & Required<Pick<ServiceBridge, 'apiReply' | 'claimEngine' | 'apiReady' | 'engineFailed'>>;

type ServiceWindow = { AirwaveNative?: ServiceBridge; __awServiceApi?: (json: string) => void; __awServiceCancel?: (id: string) => void; __awServiceState?: (json: string) => void };

/**
 * SERVICE-CANCEL-001: the id in a `{"cancel":"<id>"}` envelope, or null for an ordinary request.
 * Native sends this when the phone page abandoned a request (an abort, a backspace, a new query).
 */
function cancelledId(json: string): string | null {
  if (!json.startsWith('{"cancel"')) return null;
  try {
    const v = (JSON.parse(json) as { cancel?: unknown }).cancel;
    return typeof v === 'string' && v.length > 0 && v.length <= 128 ? v : null;
  } catch { return null; }
}

/** True only when the final native plumbing (claim, requests in, replies out, failure) exists. */
export function fullServiceBridge(n: ServiceBridge | undefined): n is FullBridge {
  try {
    return typeof n?.serviceApiVersion === 'function' && n.serviceApiVersion() === 1 && typeof n.apiReply === 'function' &&
      typeof n.claimEngine === 'function' && typeof n.apiReady === 'function' && typeof n.engineFailed === 'function';
  } catch {
    return false;
  }
}

/** The service may open the original database only after native granted it (never beside the UI page). */
export function claimEngine(n: FullBridge): boolean {
  try { return n.claimEngine() === true; } catch { return false; }
}

/** The saved library and original Tracks for the bootstrap; empty when there are none. */
export function savedLibrary(n: ServiceBridge): LibrarySnapshot {
  try { return parseLibrary(typeof n.library === 'function' ? n.library() : null); } catch { return parseLibrary(null); }
}

function catalogFor(ready: (track: Track) => boolean): CarCatalog {
  return new CarCatalog(
    carSongSearch, ready, api.searchLyrics, api.searchAlbums, (id, signal) => api.album({ id }, signal),
    (signature, ms) => api.identifyAudio(signature, ms), () => import('./engine/listen'),
  );
}

async function startMetadataOnly(): Promise<void> {
  const store = await Store.open(await openIdbBackend(CAR_CATALOG_DB), {
    cacheBudget: 20_000_000,
    freeBytes: async () => {
      const e = await navigator.storage?.estimate?.();
      return e?.quota != null && e.usage != null ? e.quota - e.usage : null;
    },
    freeFloor: 50_000_000,
  });
  // `api` calls in this page reach this engine, not a second default one.
  provideLocal(Promise.resolve(new LocalApi({ store, port: defaultHttpPort(), encoder: null, spotifySearch: spotifySearchFor })));
  const catalog = catalogFor(() => false);
  setMediaHandlers({
    catalogSearch: (query, opts) => catalog.searchAll(query, opts),
    identifyAudio: (samples) => catalog.identifyClip(samples),
  });
}

async function startService(n: FullBridge): Promise<void> {
  // Counted as opened from the moment opening starts: a failure after that never lets the UI open it too.
  let opened = false;
  try {
    opened = true;
    // The original engine, exactly as the phone page used to open it; `api` in this page reaches it too.
    bootMark('script');
    const local = await startLocal();
    bootMark('engine');
    const { localQueueAudio } = await import('./engine/queue-audio');
    const queue = localQueueAudio();
    bootMark('queue');
    if (!queue) throw new Error('The service page must own the queue cache.');
    // The service can be recreated without a UI. Apply the listener's own limits before
    // handing it any tracks, including a smaller count or cache chosen on the phone.
    const limits = await api.settings().catch(() => null);
    if (limits) {
      window.AirwaveNative?.setQueueAutoClear?.(limits.queue_auto_clear === true);
      // Set both before yielding so the preloader sends one native cache configuration.
      await Promise.allSettled([
        queue.limits({ parallel: limits.dl_parallel || 2, preload: {
          target: limits.preload_target ?? 'count', count: limits.preload_count ?? START_QUEUE_TARGET,
        } }),
        queue.protect(limits.cache_gb ?? 2),
      ]);
    }
    let discoverContext = true;
    const canRefill = () => discoverContext && !local.store.peek('queue_playlist') &&
      local.settings().discover_while_listening !== false;
    const fill = new BackgroundFill(queue, START_QUEUE_TARGET, async () => canRefill() && api.openFill(),
      (finding, preparing) => n.musicWork?.(finding, preparing),
      // QUEUE-RUNWAY-001: heard songs are not candidates and go to the back of the hidden download window.
      () => local.heardQueueKeys(), () => canRefill() && local.unheardQueueCount() <= REFILL_AT);
    local.unavailableForPreload = key => queue.unavailable(key);
    subscribeWindow(() => {
      const plan = serviceWindow();
      const settings = local.settings();
      void queue.limits({preload:plan
        ? {target:'count',count:plan.target,shared:true}
        : {target:settings.preload_target === 'all' ? 'all' : 'count',count:Number(settings.preload_count) || START_QUEUE_TARGET}
      }).catch(() => undefined);
      fill.poke();
    });
    let carRefill: Set<string> | null = null;
    local.onDiscoveryChange = (running, cancelled) => {
      if (!running) carRefill = null;
      if (running || cancelled) queue.stopDiscovery(!!cancelled);
      fill.discovery(running, cancelled);
    };
    const catalog = catalogFor((t) => queue.isReady(t));
    // Car-found songs first, then the saved queue and playlists by their original Tracks.
    const library = savedLibrary(n);
    const savedContexts = new LibraryContexts(library);
    const savedLists = new ServiceLibrary({
      initial: library, contexts: savedContexts, source: t => queue.readyUrl(t), publish: pushServicePlaylists,
      read: async () => local.servicePlaylists(),
    });
    local.onPlaylistsChanged(() => { void savedLists.refresh().catch(e => console.warn('Saved playlists:', e)); });
    bootMark('library');
    await savedLists.refresh();
    bootMark('lists');
    // Held-file changes also reach the car when no phone component is mounted. Coalesce download ticks.
    let libraryTick: ReturnType<typeof setTimeout> | null = null;
    queue.subscribe(() => {
      if (libraryTick !== null) return;
      libraryTick = setTimeout(() => { libraryTick = null; void savedLists.refresh('sources').catch(e => console.warn('Saved playlists:', e)); }, 250);
    });
    const contexts = new ChainedContexts([local.carHistory, catalog, savedContexts]);
    const cars = new CarSources({ contexts, queue, emit: pushSourceUpdates });
    if (limits) cars.setGb(limits.cache_gb ?? 2);
    const actor = new ServiceActor({ local, queue, cars, reply: (id, json) => n.apiReply(id, json) });
    const w = window as unknown as ServiceWindow;
    w.__awServiceApi = (json) => {
      const cancel = cancelledId(json);
      if (cancel !== null) { actor.cancel(cancel); return; }
      void actor.onRequest(json);
    };
    w.__awServiceCancel = (id) => { actor.cancel(id); };
    const carSong = (t: Track) => queueEngineSong(t, queue.readyUrl(t), queue.sourceHint(t));
    // AA-TOPUP-FETCH-001: songs found with the phone closed join the queue's car context, so the queue cache downloads
    // them; before, nothing fetched them and the car's Next at the end of the queue had nothing playable to move to.
    const queueGrew = (tracks: Track[]) => { if (savedContexts.appendQueue(tracks)) cars.refresh(); };
    // The saved Discover queue already holds every earlier top-up (the page may not have sent them): fetch those too.
    let committed = false;
    local.onQueueCommit = tracks => {
      committed = true;
      fill.commit(tracks);
      savedLists.replaceQueue(tracks);
      cars.refresh();
      if (carRefill) {
        const fresh = tracks.filter(t => !carRefill!.has(t.key));
        for (const t of fresh) carRefill.add(t.key);
        for (let i = 0; i < fresh.length; i += 60) pushQueueTopUp(fresh.slice(i, i + 60).map(carSong));
      }
    };
    const linked = new ServiceSync(() => api.hubSync(),async (cleared,keys,linkedLibrary) => {
      window.AirwaveNative?.setQueueAutoClear?.(local.settings().queue_auto_clear === true);
      const tracks = local.linkedQueueTracks(keys);
      local.onQueueCommit?.(tracks);
      n.media?.(JSON.stringify(carQueueSnapshot(linkedLibrary,tracks,carSong,local.heardQueueKeys(),cleared,!local.store.peek('queue_playlist'))));
      void savedLists.refresh().catch(e => console.warn('Saved playlists:', e));
    });
    const canLink = window.AirwaveNative?.hubAvailable?.()===true;
    if(canLink){
      const syncQueue=()=>{void linked.tick(true)};
      window.addEventListener('jplay-queue-edited',syncQueue);
      window.addEventListener('online',syncQueue);
    }
    const bootstrap = canLink ? linked.bootstrap().catch(()=>undefined) : Promise.resolve();
    void bootstrap.then(() => api.last()).then((r) => {
      if (!committed && r?.items?.length) local.onQueueCommit?.(r.items.map(x => x.track));
    }).catch(() => undefined);
    // QUEUE-HEARD-001: with the phone app closed, songs the engine finishes are recorded and the Discover queue is
    // topped up here, as the phone page does when it is open.
    const listening = new ServiceListening({
      findTrack: async (key) => (await api.last().catch(() => null))?.items.find((it) => it.track.key === key)?.track ?? null,
      feedback: (kind, t, extra) => api.feedback(kind, t, { ...extra, session: listeningId() }),
      recommend: (o) => api.recommend(o),
      queueRecommend: (o) => api.queueRecommend(o),
      job: (id) => api.job(id),
      pendingJob: async () => {
        return api.pendingDiscovery();
      },
      resumePending: () => api.resumePendingDiscoveries(),
      acknowledgePending: id => api.finishDiscoveryHandoff(id),
      activeRecommend: (currentKey) => api.activeRecommend(currentKey),
      discoveryWake: (on: boolean) => (window as unknown as ServiceWindow).AirwaveNative?.discoveryWake?.(on),
      last: () => api.last().catch(() => null),
      song: carSong,
      append: pushQueueTopUp,
      onAppended: queueGrew,
      wait: phoneWait,
    });
    w.__awServiceState = (json) => {
      try {
        const state = JSON.parse(json);
        if (Array.isArray(state.preloadKeys)) queue.playbackWindow(state.preloadKeys);
        if(linked.observe(state)&&canLink)void linked.tick(true);
        const id = String(state.mediaId ?? '');
        discoverContext = !id.includes('/') && !id.startsWith('radio:');
        fill.visibility(state.pageLive === false);
      } catch { return; }
      cars.onState(json);
      listening.onState(json);
      // QUEUE-RUNWAY-001: a song the engine finished or skipped changes the unheard count; judge the runway again.
      fill.poke();
    };
    let similarBusy = false;
    let moodDiscoverBusy = false;
    const carTrackFor = async (key: string) => (await api.last().catch(() => null))?.items.find((it) => it.track.key === key)?.track
      ?? catalog.find(key) ?? savedLists.snapshot().tracks.find((t) => t.key === key) ?? null;
    // CAR-SAVE-HIDDEN-001: the car's star and playlist choice are saved by this engine whenever the phone page is
    // not in front. A page behind the lock screen is frozen and saved them late, or never.
    const saves: CarSaveDeps = {
      findTrack: carTrackFor,
      feedback: (kind, t, extra) => api.feedback(kind, t, extra),
      playlists: () => api.playlists(),
      playlistEdit: (action, body) => api.playlistEdit(action, body),
      eventId: newEventId,
      unsaved: pushCarUnsaved,
    };
    setMediaHandlers({
      catalogSearch: (query, opts) => catalog.searchAll(query, opts),
      identifyAudio: (samples) => catalog.identifyClip(samples),
      feedback: (id, kind, carTrack) => { void carFeedback(id, kind, carTrack, saves).catch(() => undefined); },
      playlistAdd: (id, listId, carTrack) => { void carPlaylistAdd(id, listId, carTrack, saves).catch(() => undefined); },
      // CAR-SIMILAR-001: with the phone closed, the car's Find similar runs here, on the same engine.
      findSimilar: async (id) => {
        if (similarBusy) throw new Error('Already looking for similar songs. Try again when that finishes.');
        similarBusy = true;
        try {
          return await runCarSimilar(id, {
            findTrack: carTrackFor,
            similar: api.similar, job: api.job, wait: phoneWait,
            song: carSong,
          });
        } finally { similarBusy = false; }
      },
      // ARTIST-FAV-CAR-001: with the phone closed, the car's Star the artist button is saved by this engine.
      starArtists: async (id, credit, carTrack) => {
        const t = (await carTrackFor(id)) ?? carTrack ?? null;
        // CAR-ANSWERABLE-001: the car hears which artists this engine really saved.
        const saved: string[] = [];
        for (const name of artistNamesOf(t, credit)) {
          if (await api.editFavArtists({ op: 'add', artist: { name } }).then(() => true).catch(() => false)) saved.push(name);
        }
        return saved;
      },
      // CAR-SETTINGS-001: with the phone closed, the car's EQ / discovery / mood choice is saved by this engine.
      panelActions: { onChange: () => { if (canLink) void linked.tick(true); },
        resolvePick: carTrackFor, preparePick: t => { queueGrew([t]); if (!hubStream(t.key)) queue.downloadAll([t],true); }, clear: async (idle) => {
        const result = await api.clearQueue(idle);
        if (result.refill?.job) carRefill = new Set();
      } },
      carSettings: (change) => { void applyCarSettings(change, { save: api.putSettings, send: engineSend }).catch(() => { /* resent on the next hello */ }); },
      // MOOD-DEFAULT-CAR-001: with the phone closed, the car's "Discover for my mood" runs here, on the same engine.
      discoverMood: async () => {
        if (moodDiscoverBusy) throw new Error('Already discovering for your mood. Try again when that finishes.');
        moodDiscoverBusy = true;
        try {
          return await runCarMoodDiscover({ recommend: () => api.recommend(), job: api.job, last: () => api.last().catch(() => null), song: carSong, wait: phoneWait,
            onQueue: (q) => queueGrew(((q as { items?: { track: Track }[] }).items ?? []).map((x) => x.track)) });
        } finally { moodDiscoverBusy = false; }
      },
      // CAR-MOOD-001: with the phone closed, the car's queue follows the listening mood from this engine.
      // The queue's songs are looked up once per question (up to 500 of them), not one api.last() each.
      moodOrder: async (req) => {
        const last = await api.last().catch(() => null);
        const known = new Map((last?.items ?? []).map((it) => [it.track.key, it.track] as const));
        const findTrack = (key: string) => known.get(key) ?? catalog.find(key) ?? savedLists.snapshot().tracks.find((t) => t.key === key) ?? null;
        return runCarMood(req, { findTrack, mood: api.mood });
      },
    });
    n.apiReady();
    bootReport('engine');
    if (canLink) {
      void bootstrap.then(() => linked.tick());
      setInterval(() => void linked.tick(),15_000);
    }
    // RADIO-001: the service page remains alive with the phone closed, naming broadcasts and
    // crediting only unique, recognised music actually consumed by the same native engine.
    void radioSession.restore();
    setInterval(() => void radioSession.restore(), 5000);
  } catch (e) {
    try { n.engineFailed(opened); } catch { /* the bridge is gone with the page */ }
    throw e;
  }
}

async function start(): Promise<void> {
  const n = (window as unknown as ServiceWindow).AirwaveNative;
  if (fullServiceBridge(n) && claimEngine(n)) await startService(n);
  else await startMetadataOnly();
  n?.catalogReady?.();
}

void start().catch((e) => console.error('car catalogue engine failed to start', e));
