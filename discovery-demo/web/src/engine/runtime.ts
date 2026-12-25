/**
 * Starts the in-app engine inside the Android WebView: IndexedDB store, the bundled ONNX audio model,
 * the guarded HTTP bridge. Everything the UI used to ask the Python server for is answered by LocalApi.
 */
import { Encoder, type Analyser, type OrtLike } from './encoder';
import { WorkerEncoder } from './worker-encoder';
import { openIdbBackend } from './idb';
import { LocalApi, linkedDeviceSettings } from './local-api';
import { defaultHttpPort, isNative } from './native-http';
import { spotifySearchAvailable, spotifySearchRaw } from './downloads';
import { searchSpotify } from './spotify-search';
import { SpotifySearch } from './spotify-anon';
import type { Http } from './net';
import { MemoryBackend, Store } from './store';
import { localLibrary } from './local-audio';
import { rejectedLink } from './queue-preload';
import { bootMark } from './boot-marks';

let started: Promise<LocalApi> | null = null;

async function bytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** The audio model ships next to the app (Android assets: web/models). Null when it is not there. */
async function makeEncoder(): Promise<Analyser | null> {
  try {
    const checks = await Promise.all(['model_epoch_36.onnx', 'model_epoch_36.onnx.data'].map(
      name => fetch('/models/' + name, { method: 'HEAD' })));
    if (!checks.every(r => r.ok)) return null;
  } catch {
    return null;
  }
  bootMark('model-check');
  const [{ default: wasm }, { default: mjs }] = await Promise.all([
    import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url'),
    import('onnxruntime-web/ort-wasm-simd-threaded.mjs?url'),
  ]);
  bootMark('model-urls');
  // The model and the maths run in a worker so the page stays responsive during a search. If a worker
  // cannot start, the same code runs on the page's own thread instead.
  if (typeof Worker !== 'undefined') {
    try {
      const w = new Worker(new URL('./audio-worker.ts', import.meta.url), { type: 'module' });
      return new WorkerEncoder(w, { wasm, mjs });
    } catch {
      /* fall through to the in-thread encoder */
    }
  }
  const ort = (await import('onnxruntime-web/wasm')) as unknown as OrtLike & { env: { wasm: Record<string, unknown> } };
  ort.env.wasm['wasmPaths'] = { wasm, mjs };
  ort.env.wasm['numThreads'] = 1; // no cross-origin isolation in the WebView, so no SharedArrayBuffer
  ort.env.wasm['proxy'] = false;
  return new Encoder(ort, async () => {
    const [model, data] = await Promise.all([bytes('/models/model_epoch_36.onnx'), bytes('/models/model_epoch_36.onnx.data')]);
    return { model, data };
  });
}

export async function openLocalStore(): Promise<Store> {
  try {
    const idb = window.AirwaveNative?.linked ? new MemoryBackend() : await openIdbBackend();
    bootMark('idb');
    return await Store.open(idb, {
      freshOnly: !!window.AirwaveNative?.linked,
      deferCache: true,
      cacheBudget: 150_000_000,
      // Linked browsers use a memory-only store. Querying browser disk quota
      // on each imported event adds latency and can reject valid remote data.
      freeBytes: window.AirwaveNative?.linked ? undefined : async () => {
        try {
          const e = await navigator.storage?.estimate?.();
          return e?.quota != null && e.usage != null ? e.quota - e.usage : null;
        } catch (error) {
          if (window.AirwaveNative?.docker && window.AirwaveNative.hubMode==='guest') return null;
          throw error;
        }
      },
      freeFloor: 50_000_000,
    });
  } catch (error) {
    if (!window.AirwaveNative?.docker || window.AirwaveNative.hubMode!=='guest') throw error;
    return (await import('./guest-start')).temporaryGuestStore(error);
  }
}

export function startLocal(): Promise<LocalApi> {
  started ??= (async () => {
    const store = await openLocalStore();
    if (window.AirwaveNative?.linked) {
      try {
        const raw = localStorage.getItem('jplay.device-settings');
        const saved = linkedDeviceSettings(JSON.parse(raw || '{}'));
        await store.put('settings', saved);
        // Remove old account-specific EQ, mix and queue controls even if the
        // user never visits Settings after upgrading this browser.
        if (raw && raw !== JSON.stringify(saved)) localStorage.setItem('jplay.device-settings', JSON.stringify(saved));
      } catch { /* A damaged preference must not prevent loading the shared library. */ }
    }
    // START-FAST-002: the big tables are still on their way in; the census and prune wait for them.
    void store.whenLoaded.then(() => {
      const c = store.cacheCensus(24 * 3600);
      bootMark(`store[cache ${Math.round(c.bytes / 1e6)} MB; ${c.expired} out of date, ${c.old} for over a day; ${c.kinds}]`);
    });
    // START-FAST-001: every start reads the whole cache back. A search answer is good for 15 minutes and
    // is kept afterwards only to answer the same search should it fail; a day on, it is let go. Done
    // well after the first screen, so it never competes with it.
    setTimeout(() => void store.whenLoaded.then(() => {
      const n = store.pruneCache(['search'], 24 * 3600);
      if (n) console.info(`[boot] cache: let go of ${n} search answers more than a day out of date`);
    }), 30_000);
    try { void navigator.storage?.persist?.().catch(()=>{}); } catch { /* Storage permission is optional. */ }
    // START-FAST-003: first paint, search and saved music don't need the model.
    const api = new LocalApi({
      store, port: defaultHttpPort(), encoder: null, loadEncoder: makeEncoder, spotifySearch: spotifySearchFor,
      rejectedSource: window.AirwaveNative?.linked && window.AirwaveNative.docker
        ? url => rejectedLink(localLibrary.error(url)) && !localLibrary.verified(url)
        : undefined,
    });
    api.onAutomaticQueuePause = paused => {
      void import('./queue-audio').then(({ localQueueAudio }) => localQueueAudio()?.stopDiscovery(paused));
    };
    void api.installModel().then(() => bootMark('encoder'), () => bootMark('model-unavailable'));
    return api;
  })();
  return started;
}

/**
 * Spotify search: the anonymous web-player search on every platform. Windows adds spotDL (in the
 * shell) as the fallback when that search fails; Android has no spotDL and reports the failure.
 */
export function spotifySearchFor(http: Http, store?: Store) {
  const anon = new SpotifySearch(http, store);
  return async (q: string, limit: number) => {
    try {
      return await anon.searchTracks(q, limit);
    } catch (e) {
      if (!spotifySearchAvailable()) throw e;
      // Android has a native downloader too, but no spotDL: its shell rejects the request, and
      // the anonymous search's own error is the one worth showing.
      try {
        return await searchSpotify(async (query, n) => (await spotifySearchRaw(query, n)).songs, q, limit);
      } catch {
        throw e;
      }
    }
  };
}

/**
 * CAR-CATALOG-SERVICE-001: a page that builds its own engine (car.html) hands it here before any
 * `api` call, so `api` reaches that engine and never opens the default one beside it.
 */
export function provideLocal(local: Promise<LocalApi>): void {
  if (started) throw new Error('The local engine has already started.');
  started = local;
}

/** True when the page runs inside the Android shell, or with ?local=1 for testing in a browser. */
export const useLocalEngine = (): boolean => isNative() || (typeof location !== 'undefined' && new URLSearchParams(location.search).has('local'));
