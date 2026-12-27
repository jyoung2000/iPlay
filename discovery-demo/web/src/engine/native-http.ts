/**
 * The HttpPort used inside the Android WebView: every request goes through the native bridge
 * (AirwaveNative.request) because the page cannot call the music services directly (CORS). Elsewhere
 * (desktop browser, tests) it falls back to fetch, which works for the services that allow CORS.
 */
import type { HttpPort } from './net';

declare global {
  interface Window {
    AirwaveNative?: {
      docker?: boolean;
      localRanges?: boolean;
      preloadPlan?: {parallel:number;songs:number};
      desktopHub?: boolean;
      resumeAfterCrash?: (key: string) => boolean;
      libraryScope?(): string;
      localMusicScope?: string;
      exportAudioAvailable?(): boolean;
      linked?: boolean;
      account?: boolean;
      hubMode?: string;
      readonly changingSession?: boolean;
      hubAvailable?(): boolean;
      request(id: number, json: string): void;
      cancelRequest?(id: number): void;
      musicPaused?(): boolean;
      sessionDue?(): boolean;
      setQueueAutoClear?(enabled: boolean): void;
      sendToCodex?(environment: string, events: string[]): Promise<{ ok: boolean; missing?: boolean; cancelled?: boolean }>;
      version(): string;
      /** NATIVE-CLOCK-001 (newer bridges only): call window.__awDelay(id) once, no sooner than ms. */
      delay?(id: number, ms: number): boolean;
      cancelDelay?(id: number): void;
    };
    __awHttp?: (id: number, json: string) => void;
    __awDelay?: (id: number) => void;
  }
}

/** What the shell answers. `wire` and `metered` (ALLOWANCE-ARCH-001) come from newer shells only. */
interface NativeAnswer { status: number; headers: Record<string, string>; body: string; error?: string; wire?: number; metered?: boolean | null; updatePaused?: boolean }
const pending = new Map<number, (r: NativeAnswer) => void>();
let next = 1;

/** Mirrors NativeClock.MAX_DELAY_MS / MAX_PENDING on the phone. */
export const MAX_NATIVE_DELAY_MS = 120_000;
const MAX_PENDING_DELAYS = 256;
const waits = new Map<number, () => void>();
let nextWait = 1;

const b64 = (s: string): Uint8Array => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export const isNative = (): boolean => typeof window !== 'undefined' && !!window.AirwaveNative;

const hasClock = (): boolean => typeof window.AirwaveNative?.delay === 'function' && typeof window.AirwaveNative?.cancelDelay === 'function';

/**
 * Schedules `fire` on the phone's clock (a hidden page's DOM timers are suspended). Returns a cancel
 * function, or throws RangeError when the wait cannot be honoured in full: never shortened.
 */
function nativeTimer(ms: number, fire: () => void): () => void {
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_NATIVE_DELAY_MS) throw new RangeError(`native delay out of range: ${ms}`);
  if (waits.size >= MAX_PENDING_DELAYS) throw new RangeError('too many native delays pending');
  const id = nextWait++;
  waits.set(id, fire);
  let accepted = false;
  try {
    accepted = window.AirwaveNative!.delay!(id, Math.ceil(ms)) === true;
  } finally {
    if (!accepted) waits.delete(id);
  }
  if (!accepted) throw new RangeError('native delay refused');
  return () => {
    if (waits.delete(id)) window.AirwaveNative?.cancelDelay?.(id);
  };
}

/**
 * A cancellable alarm for the catalogue engine. Chromium can freeze document timers when
 * the activity is hidden. Long retry delays are split to stay within the native clock limit.
 */
export function phoneTimer(fire: () => void, ms: number): () => void {
  if (typeof window !== 'undefined' && hasClock() && window.__awDelay) {
    try {
      if (ms <= MAX_NATIVE_DELAY_MS) return nativeTimer(ms, fire);
      let cancel = nativeTimer(MAX_NATIVE_DELAY_MS, () => {
        cancel = phoneTimer(fire, ms - MAX_NATIVE_DELAY_MS);
      });
      return () => cancel();
    } catch { /* No native slot available. Keep the ordinary timer as a fallback. */ }
  }
  const timer = setTimeout(fire, ms);
  return () => clearTimeout(timer);
}

export function phoneWait(ms: number): Promise<void> {
  return new Promise(resolve => { phoneTimer(resolve, ms); });
}

export function nativeHttpPort(): HttpPort {
  window.__awHttp = (id, json) => {
    const cb = pending.get(id);
    if (!cb) return;
    pending.delete(id);
    cb(JSON.parse(json));
  };
  const clock = hasClock();
  if (clock) {
    window.__awDelay = (id) => {
      const fire = waits.get(id);
      if (!fire) return;
      waits.delete(id);
      fire();
    };
  }
  /** The request deadline: native when the bridge has a clock and the span fits, else a DOM timer. */
  const deadline = (ms: number, fire: () => void): (() => void) => {
    if (clock) {
      try {
        return nativeTimer(ms, fire);
      } catch {
        // fall through to the DOM timer
      }
    }
    const t = setTimeout(fire, ms);
    return () => clearTimeout(t);
  };
  const port: HttpPort = {
    async request(req, signal) {
      // Wait outside the provider deadline. Stop must still abort a paused request.
      while (window.AirwaveNative?.musicPaused?.()) {
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
          const abort = () => { cancel(); reject(new DOMException('Aborted', 'AbortError')); };
          const cancel = deadline(750, () => { signal?.removeEventListener('abort', abort); resolve(); });
          signal?.addEventListener('abort', abort, { once: true });
        });
      }
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        const id = next++;
        const cancel = (error: Error) => {
          if (!pending.delete(id)) return;
          signal?.removeEventListener('abort', onAbort);
          disarm();
          reject(error);
          window.AirwaveNative?.cancelRequest?.(id);
        };
        const onAbort = () => cancel(new DOMException('Aborted', 'AbortError'));
        const disarm = deadline((req.timeoutMs ?? 30_000) + 5_000, () => cancel(new Error('The request timed out.')));
        signal?.addEventListener('abort', onAbort, { once: true });
        pending.set(id, (r) => {
          signal?.removeEventListener('abort', onAbort);
          disarm();
          if (r.updatePaused) return resolve(port.request(req, signal));
          if (r.error) return reject(new Error(r.error));
          resolve({
            status: r.status,
            headers: r.headers,
            body: b64(r.body),
            ...(typeof r.wire === 'number' ? { wireBytes: r.wire } : {}),
            ...(typeof r.metered === 'boolean' ? { metered: r.metered } : {}),
          });
        });
        window.AirwaveNative!.request(id, JSON.stringify(req));
      });
    },
  };
  // ALLOWANCE-ARCH-001: asks the shell whether the connection is metered. It answers from the system, with no
  // network use; an older shell answers with an error, which reads as "cannot tell".
  port.metered = () =>
    new Promise<boolean | null>((resolve) => {
      const id = next++;
      const disarm = deadline(3_000, () => {
        pending.delete(id);
        resolve(null);
      });
      pending.set(id, (r) => {
        disarm();
        resolve(!r.error && typeof r.metered === 'boolean' ? r.metered : null);
      });
      try {
        window.AirwaveNative!.request(id, JSON.stringify({ probe: 'network' }));
      } catch {
        disarm();
        pending.delete(id);
        resolve(null);
      }
    });
  if (clock) {
    port.delay = (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        const onAbort = () => {
          cancel();
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const cancel = nativeTimer(ms, () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
        signal?.addEventListener('abort', onAbort, { once: true });
      });
  }
  return port;
}

export function fetchHttpPort(): HttpPort {
  return {
    async request(req, signal) {
      const init: RequestInit = { method: req.method, headers: req.headers ?? {} };
      if (req.body !== undefined) init.body = req.body;
      if (signal) init.signal = signal;
      const res = await fetch(req.url, init);
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
      return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) };
    },
  };
}

export const defaultHttpPort = (): HttpPort => (isNative() ? nativeHttpPort() : fetchHttpPort());
