import { api, type Track } from '../api';
import { dl } from './downloads';
import { browserAudio, localLibrary, sourceUrlFor } from './local-audio';
import { rescueSource } from './rescue';
import { phoneQueueAudio } from './phone-queue-audio';
import { QueuePreloader } from './queue-preload';
import { RemoteQueue, type QueueAudioPort } from './queue-remote';
import { DiscoveryExpiryMap, readySources } from './ready-source';
import { onSwitchToLocal, serviceClient } from './service-client';
import { sourceIdentity, youtubeAgeRefusal } from './source-failure';
import { ownVideoId } from './explicit-pref';
import { rememberedSource } from './yt-signed-in';
import { streamingCard } from './queue-controls';
import { hubSource, hubStream, onHubSources } from './hub-sources';
import { recordingUrls } from '../../../../docker-container/recording-id.js';
export { youtubeAgeRefusal } from './source-failure';

const docker = () => typeof window !== 'undefined' && !!window.AirwaveNative?.docker;
const ranges = () => docker() || (typeof window !== 'undefined' && !!window.AirwaveNative?.localRanges);
const aliases = new WeakMap<Track, readonly string[]>();
function recordingAliases(track: Track): readonly string[] {
  if (!ranges()) return [];
  let urls = aliases.get(track);
  if (!urls) {
    urls = recordingUrls(track);
    aliases.set(track,urls);
  }
  return urls;
}

/** A library hit is playable locally. Never return an unverified URL as a hint. */
export function cachedRecordingUrl(track: Track): string | null {
  const urls = recordingAliases(track);
  // A second watch-host alias arriving via sync cannot replace a prepared start.
  if (docker()) {
    const prepared = urls.find(url => localLibrary.verified(url) && browserAudio.get(url));
    if (prepared) return prepared;
  }
  return urls.find(url => localLibrary.verified(url)) ?? null;
}

const pendingChecks = new Map<string,Promise<string | null>>();
export async function probeCachedRecording(track: Track): Promise<string | null> {
  const urls = recordingAliases(track);
  if (!urls.length) return null;
  const ready = cachedRecordingUrl(track);
  if (ready) return ready;
  const mode = window.AirwaveNative?.hubMode;
  const key = mode + ':' + urls[0];
  const pending = pendingChecks.get(key);
  if (pending) return pending;
  const check = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([localLibrary.checkHeld(urls),new Promise<void>(resolve => {
        timer = setTimeout(resolve,1200);
      })]);
      return window.AirwaveNative?.hubMode === mode ? cachedRecordingUrl(track) : null;
    } finally {
      clearTimeout(timer);
      pendingChecks.delete(key);
    }
  })();
  pendingChecks.set(key,check);
  return check;
}

export interface QueueSource {
  url: string | null;
  /** PREVIEW-FALLBACK-001: set only when no full source exists — the public preview clip to play. */
  preview?: { url: string; provider: string };
}

/**
 * Like [resolveQueueSource], but also reports the public preview clip when nothing anywhere holds the
 * full recording, so the caller can play that instead of sitting silent.
 */
export async function resolveQueueSourceDetailed(track: Track, retry = false, exclude: readonly string[] = [], avoidYouTube = false, foreground = false): Promise<QueueSource> {
  // A song the app already knows a YouTube id for needs no search at all — unless that very link
  // is the one that keeps failing, in which case it has to go looking like any other (SOURCE-SWAP-001).
  // EXPLICIT-PREFER-001: a clean own id is not used directly while the listener prefers explicit versions.
  const direct = (ownVideoId(track) ? sourceUrlFor(ownVideoId(track)) : null);
  const cached = String(track.provider) === 'imported' ? null : hubSource(track.key);
  const failed = new Set(exclude.map(sourceIdentity));
  const rejected = (url:string) => failed.size > 0 && failed.has(sourceIdentity(url));
  if (cached && !retry && !avoidYouTube && !rejected(cached) &&
      (!direct || rejected(direct) || localLibrary.status(direct)!=='ready')) return { url: cached };
  if (direct && !avoidYouTube && !rejected(direct)) return { url: direct };
  const match = avoidYouTube
    ? await api.fullSong(track, retry, exclude, { avoid_youtube: true })
    : foreground ? await api.fullSong(track, retry, exclude, { foreground: true })
    : await api.fullSong(track, retry, exclude);
  // SOURCE-CHAIN-001: a SoundCloud match arrives as a link, a YouTube Music one as a video id.
  const url = match.url ?? sourceUrlFor(match.id) ?? rescueSource({ links: track.url ? [{ url: track.url }] : [], shell: true });
  // The final track-link fallback must honour exclusions too, not resurrect the rejected link.
  const full = url && !rejected(url) ? url : null;
  return full ? { url: full } : { url: null, preview: match.preview };
}

export async function resolveQueueSource(track: Track, retry = false, exclude: readonly string[] = [], avoidYouTube = false): Promise<string | null> {
  return (await resolveQueueSourceDetailed(track, retry, exclude, avoidYouTube)).url;
}

function localQueue(): QueuePreloader {
  // Keep source hints across launches, then check current file ownership.
  const sources = readySources;
  const linkedSession = docker() && !!window.AirwaveNative?.linked;
  const unavailable = DiscoveryExpiryMap.forQueue(docker());
  return new QueuePreloader({
    library: localLibrary,
    linkedSession,
    forget: (track,url) => { if (linkedSession) sources.forget(track.key,url); },
    repairOnRejection: docker(),
    ...(ranges() ? {heldCopy:cachedRecordingUrl, aliases:recordingAliases, probeCopy:probeCachedRecording} : {}),
    // YT-SIGNIN-FAST-001: signed in, a public copy learned while YouTube refused the song is not preferred over YouTube.
    known: track => {
      if (String(track.provider) === 'imported' && track.url?.startsWith('imported:')) return track.url;
      const saved = sources.get(track.key);
      if (linkedSession && saved && !localLibrary.verified(saved)) return null;
      return rememberedSource(saved, sourceUrlFor(ownVideoId(track)), u => localLibrary.status(u) === 'ready');
    },
    linked: track => String(track.provider) === 'imported' ? null : hubSource(track.key),
    streamable: key => !!hubStream(key),
    serverPriority: (key,now) => phoneQueueAudio.priority(key,now),
    onLinkedChange: onHubSources,
    expiredKeys: () => unavailable.keys(),
    rememberExpired: (key, expired) => unavailable.remember(key, expired),
    remember: (track, url) => sources.remember(track.key, url),
    rememberMany: pairs => sources.rememberMany(pairs),
    configure: (gb, protectedUrls, wanted, parallel, manualOnly) => dl.cacheConfig(gb, protectedUrls, wanted, parallel, manualOnly),
    capacity: async () => {
      const h = await dl.health();
      const bytes = h.cache_bytes, limit = h.cache_limit_bytes;
      if (bytes === undefined || limit === undefined || !Number.isFinite(bytes) || !Number.isFinite(limit) || bytes < 0 || limit <= 0) {
        throw new Error('Queue cache capacity is unavailable');
      }
      const reclaimable = h.cache_reclaimable_bytes ?? 0;
      return { bytes: Number.isFinite(reclaimable) && reclaimable > 0 ? Math.max(0,bytes-reclaimable) : bytes, limit };
    },
    resolve: resolveQueueSource,
    avoidYouTube: (_track, url, error) => youtubeAgeRefusal(url, error),
  });
}

/**
 * SERVICE-API-001: the UI page's view of the service's loader, until the page switches to its own
 * engine (the service never opened the original database): then the loader runs here, and listeners
 * carry over. Nothing is downloaded by the view itself.
 */
export class SwitchingQueue implements QueueAudioPort {
  private target: QueueAudioPort;
  private off: () => void;
  private offHub: () => void;
  private readonly listeners = new Set<() => void>();

  constructor(first: QueueAudioPort) {
    this.target = first;
    this.off = first.subscribe(() => this.fire());
    this.offHub = onHubSources(() => { for (const fn of this.listeners) fn(); });
  }

  get current(): QueueAudioPort { return this.target; }

  switchTo(next: QueueAudioPort): void {
    if (next === this.target) return;
    this.off();
    this.target.dispose();
    this.target = next;
    this.off = next.subscribe(() => this.fire());
    this.fire();
  }

  /** The last list the page showed through this view: what the memory below covers. */
  private shown: readonly Track[] = [];
  private readonly confirmed = new Map<string,string>();

  /** A service's verified file may be different from its original source hint. */
  private memorize(): void {
    if (!this.shown.length) return;
    const pairs: { key: string; url: string }[] = [];
    const ready: string[] = [];
    readySources.withSnapshot(() => {
      for (const t of this.shown) {
        const file = this.target.readyUrl(t);
        const last = this.confirmed.get(t.key);
        if (last && !file) {
          this.confirmed.delete(t.key);
          localLibrary.invalidate(last);
        }
        if (file) this.confirmed.set(t.key,file);
        const url = file ?? this.target.sourceHint(t) ?? readySources.get(t.key);
        if (!url || (url === hubSource(t.key) && !file)) continue;
        pairs.push({ key: t.key, url });
        if (file) ready.push(file);
      }
      while (this.confirmed.size > 5000) this.confirmed.delete(this.confirmed.keys().next().value!);
      readySources.rememberMany(pairs);
    });
    localLibrary.markReadyMany(ready);
  }

  private fire(): void { this.memorize(); for (const f of this.listeners) f(); }

  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  sourceHint(t: Track) { return this.target.readyUrl(t) ?? (String(t.provider) === 'imported' ? null : hubSource(t.key)) ?? this.target.sourceHint(t); }
  readyUrl(t: Track) { return this.target.readyUrl(t); }
  isReady(t: Track) { return this.target.isReady(t); }
  look(tracks: readonly Track[]) { this.shown = tracks; return this.target.look(tracks); }
  expiredKeys() { return this.target.expiredKeys(); }
  snapshot() { return this.target.snapshot(); }
  snapshotFor(tracks: readonly Track[]) { this.shown = tracks; return this.target.snapshotFor(tracks); }
  downloadAll(...a: Parameters<QueueAudioPort['downloadAll']>) { return this.target.downloadAll(...a); }
  update(...a: Parameters<QueueAudioPort['update']>) { this.shown = a[0]; return this.target.update(...a); }
  protect(...a: Parameters<QueueAudioPort['protect']>) { return this.target.protect(...a); }
  limits(...a: Parameters<QueueAudioPort['limits']>) { return this.target.limits(...a); }
  cardOf(...a: Parameters<QueueAudioPort['cardOf']>) { return streamingCard(this.target.cardOf(...a),!!hubStream(a[0])); }
  retryFailed(opts?: { signIn?: boolean }) { return this.target.retryFailed(opts); }
  dispose() { this.off(); this.offHub(); this.target.dispose(); this.listeners.clear(); }
}

const client = serviceClient();

function remoteView(c: NonNullable<typeof client>): QueueAudioPort {
  const view = new SwitchingQueue(new RemoteQueue(c));
  onSwitchToLocal(() => view.switchTo(localQueue()));
  return view;
}

/**
 * Singleton: navigating between screens must not reset completed work or download twice.
 * SERVICE-API-001: in the Android UI page with the service engine, this is a view of the service's
 * one loader; everywhere else (Windows, browser, old APKs, the service page itself) the loader runs here.
 */
export const queueAudio: QueueAudioPort = client ? remoteView(client) : localQueue();

/** The loader itself when it runs in this page (the service page owns it); null for the UI's view. */
export const localQueueAudio = (): QueuePreloader | null => (queueAudio instanceof QueuePreloader ? queueAudio : null);
