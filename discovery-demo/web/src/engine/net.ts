/**
 * Outbound HTTP guard, ported from server/airwave_discovery/net.py: host allowlist, https-only URL
 * validation, byte caps, per-host pacing, backoff and transfer metering.
 *
 * The page never calls a music service directly (CORS). The transport is an HttpPort:
 * the Android WebView routes through the native bridge (native-http.ts), the browser uses fetch.
 * The allowlist is enforced here, before any transport sees the request, and again in the native
 * bridge (MainActivity.kt HOSTS / SUFFIXES must mirror ALLOWED_HOSTS / ALLOWED_SUFFIXES below).
 */

export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  // Deezer public API, previews and artwork
  'api.deezer.com', 'www.deezer.com', 'deezer.com', 'deezer.page.link', 'link.deezer.com',
  // Spotify public oEmbed and share links
  'open.spotify.com', 'spotify.link', 'spotify.app.link',
  // SoundCloud pages, oEmbed and share links
  'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com', 'api-v2.soundcloud.com',
  // YouTube / YouTube Music pages and short links
  'www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be',
  // Search providers (MusicSearch): Apple, Spotify search API and token, Qobuz, Amazon, Tidal,
  // song.link and lyric/metadata lookups. Search and metadata only; no download resolver host is listed.
  'itunes.apple.com', 'music.apple.com',
  // PREVIEW-FALLBACK-001: Apple's public preview clips (the iTunes `previewUrl`). No account, and
  // the only Apple audio reachable without a subscription; used only when no full recording exists.
  'audio-ssl.itunes.apple.com',
  'api-partner.spotify.com', 'clienttoken.spotify.com', 'open.spotifycdn.com',
  'open.qobuz.com',
  'music.amazon.com', 'na.web.skill.music.a2z.com',
  'tidal.com', 'resources.tidal.com',
  'api.song.link',
  'lrclib.net', 'musicbrainz.org',
  // Song identification: Genius lyric search (words typed by the user) and Shazam's tag endpoint (an audio fingerprint, never sound).
  'genius.com', 'amp.shazam.com',
  // Audius (keyless, documented read API) and Bandcamp's own site endpoints: both answer with whole-track
  // lengths and both are downloadable in full by yt-dlp (SOURCE-MORE-001).
  'api.audius.co', 'audius.co', 'bandcamp.com', 'www.bandcamp.com',
  // HearThis's keyless search metadata. Only CC-marked creator-downloadable rows are candidates.
  'api-v2.hearthis.at',
  // Archive.org's public search/item metadata (licensed whole-audio items only).
  'archive.org',
  'i.ytimg.com',
]);
// Deezer preview/image CDN and SoundCloud media CDN. Keep in step with MainActivity.kt.
export const ALLOWED_SUFFIXES: readonly string[] = ['.dzcdn.net', '.sndcdn.com'];

export class FetchError extends Error {}
export class BlockedUrl extends FetchError {}
export class BudgetExceeded extends FetchError {}
export class Cancelled extends FetchError {}

export interface HttpRequest {
  foreground?: boolean;
  search?: boolean;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  /** ALLOWANCE-ARCH-001: bytes the network carried for this answer (before unpacking), when the shell knows. */
  wireBytes?: number;
  /** ALLOWANCE-ARCH-001: whether the connection is metered (mobile data), when the shell knows. */
  metered?: boolean | null;
}

/** The transport. Implementations must not follow redirects themselves: Http re-checks every hop. */
export interface HttpPort {
  request(req: HttpRequest, signal?: AbortSignal): Promise<HttpResponse>;
  /** ALLOWANCE-ARCH-001. Optional: is the connection metered right now? null when the shell cannot tell. No network use. */
  metered?(): Promise<boolean | null>;
  /**
   * NATIVE-CLOCK-001. Optional: wait at least `ms` on the shell's own clock. A hidden Android WebView
   * suspends its DOM timers, so pacing and backoff use this when present. It must reject a wait it
   * cannot honour in full rather than end it early.
   */
  delay?(ms: number, signal?: AbortSignal): Promise<void>;
}

export function hostAllowed(host: string): boolean {
  const h = (host || '').toLowerCase().replace(/\.+$/, '');
  return ALLOWED_HOSTS.has(h) || ALLOWED_SUFFIXES.some((s) => h.endsWith(s));
}

/** Mirrors net.py validate_url: https only, no credentials, standard port, allowlisted host. */
export function validateUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BlockedUrl('not a valid URL');
  }
  if (u.protocol !== 'https:') throw new BlockedUrl('only https links are accepted');
  if (u.username || u.password) throw new BlockedUrl('links with credentials are refused');
  if (u.port !== '' && u.port !== '443') throw new BlockedUrl('non-standard ports are refused');
  if (!hostAllowed(u.hostname)) throw new BlockedUrl(`${u.hostname} is not a supported music host`);
  return url;
}

export class CancelToken {
  reason = '';
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  cancel(reason = 'cancelled'): void {
    this.reason = reason;
    this.controller.abort();
  }
  get cancelled(): boolean {
    return this.signal.aborted;
  }
  check(): void {
    if (this.signal.aborted) throw new Cancelled(this.reason || 'cancelled');
  }
}

/** Counts bytes per category for one request and reports them to the daily store. */
export class Meter {
  /** Promote all remaining requests for this recording when Play joins a warm-up. */
  foreground = false;
  /** Interactive title searches may pass queued discovery, but never use a Play reservation. */
  search = false;
  counts: Record<string, number> = {};
  constructor(
    readonly cap: number,
    readonly daily: number,
    private readonly sink?: (category: string, n: number) => void,
  ) {}
  get total(): number {
    return Object.values(this.counts).reduce((a, b) => a + b, 0);
  }
  remaining(): number {
    return Math.max(0, Math.min(this.cap - this.total, this.daily - this.total));
  }
  add(category: string, n: number): void {
    this.counts[category] = (this.counts[category] ?? 0) + n;
    this.sink?.(category, n);
  }
  /**
   * A small allowance for work that must still run after a request has used up its own cap (a few
   * kilobytes of artist tags). It has its own cap but never exceeds what is left of the DAY, and what
   * it reads is still counted against the day through `sink`.
   */
  reserve(cap: number, sink?: (category: string, n: number) => void): Meter {
    return new Meter(cap, Math.max(0, this.daily - this.total), sink ?? this.sink);
  }
}

function sleep(ms: number, token?: CancelToken): Promise<void> {
  return new Promise((resolve, reject) => {
    token?.check();
    const abort = () => {
      clearTimeout(timer);
      reject(new Cancelled(token?.reason));
    };
    const timer = setTimeout(() => {
      token?.signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    token?.signal.addEventListener('abort', abort, { once: true });
  });
}

/** Waits on the port's native clock when it has one; a refused native wait falls back to the full DOM wait. */
async function pause(ms: number, port?: Pick<HttpPort, 'delay'>, token?: CancelToken): Promise<void> {
  if (port?.delay) {
    try {
      return await (token ? port.delay(ms, token.signal) : port.delay(ms));
    } catch {
      token?.check();
      // Refused (out of range, too many pending, bridge gone): never shorten, wait the whole time instead.
    }
  }
  await sleep(ms, token);
}

/** Minimum spacing between calls to one host (Deezer documents 50 requests / 5 s). */
type HostSlot = { meter?: Meter; token?: CancelToken; grant: () => void };
export class HostPacer {
  private queues = new Map<string, HostSlot[]>();
  private next = new Map<string, number>();
  constructor(
    private readonly spacing: Record<string, number>,
    private readonly fallback = 0.05,
  ) {}
  async wait(host: string, clock?: Pick<HttpPort, 'delay'>, token?: CancelToken, meter?: Meter): Promise<void> {
    const gap = (this.spacing[host] ?? this.fallback) * 1000;
    const queue = this.queues.get(host);
    if (!queue && (this.next.get(host) ?? 0) <= Date.now()) {
      this.next.set(host, Date.now() + gap);
      return;
    }
    const slots = queue ?? [];
    const ready = new Promise<void>(grant => slots.push({grant, meter, token}));
    if (!queue) {
      this.queues.set(host, slots);
      void this.drain(host, slots, gap, clock);
    }
    await ready;
    token?.check();
  }

  // Pick the next caller when the host slot opens. This also promotes an
  // already queued preload if the user selects it. Two taps at most before
  // serving the oldest background request, without exceeding the host rate.
  private async drain(host: string, slots: HostSlot[], gap: number, clock?: Pick<HttpPort, 'delay'>) {
    let consecutive = 0;
    while (slots.length) {
      const wait = (this.next.get(host) ?? 0) - Date.now();
      if (wait > 0) await pause(wait, clock);
      let priority = consecutive < 2 ? slots.findIndex(s => s.meter?.foreground) : -1;
      if (priority < 0 && consecutive < 2) priority = slots.findIndex(s => s.meter?.search);
      const [slot] = slots.splice(Math.max(0, priority), 1);
      if (!slot!.token?.cancelled) {
        this.next.set(host, Date.now() + gap);
        consecutive = priority < 0 ? 0 : consecutive + 1;
      }
      slot!.grant();
    }
    this.queues.delete(host);
  }
}

/**
 * DEEZER-UA-001. Deezer's public API ranks a search by the asking client's identity: the Android
 * WebView's own identity got a different (and shorter) list of a name's songs than Windows did. Every
 * api.deezer.com request therefore names this app, the same on every shell. An honest descriptive
 * name, never a browser's or a platform's; other hosts keep exactly the headers their callers set.
 */
export const DEEZER_API_UA = 'AirwaveDiscovery/0.18.13';

function withIdentity(url: string, headers: Record<string, string> | undefined): Record<string, string> | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return headers;
  }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase().replace(/\.+$/, '') !== 'api.deezer.com') return headers;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) if (k.toLowerCase() !== 'user-agent') out[k] = v;
  out['User-Agent'] = DEEZER_API_UA;
  return out;
}

export const PACER = new HostPacer({ 'api.deezer.com': 0.11, 'api-v2.hearthis.at': 1, 'soundcloud.com': 0.3, 'open.spotify.com': 0.2, 'genius.com': 1, 'amp.shazam.com': 1, 'musicbrainz.org': 1.1 });

export interface GetOptions {
  maxBytes: number;
  meter?: Meter;
  category?: string;
  token?: CancelToken;
  retries?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Defaults to GET. A POST body is sent on the first hop only; any redirect then continues as GET. */
  method?: 'GET' | 'POST';
  body?: string;
}

class Retryable extends Error {}

export class Http {
  // Check before and after pacing so already queued requests respect the same limit.
  private readonly providerPause = new Map<string,number>();
  private hearThisMisses = 0;
  rateLimited(host: string): boolean {
    return (this.providerPause.get(host) ?? 0) > Date.now();
  }
  /** ALLOWANCE-ARCH-001: told what each answer says about the connection (metered or not). */
  onMetered?: (metered: boolean) => void;
  /** MOBILE-SPEED-001: only metadata, never audio/full-song transfers, takes a shorter deadline on mobile data. */
  private connectionMetered: boolean | null = null;

  constructor(private readonly port: HttpPort, private readonly pacer: HostPacer = PACER) {}

  /** Asks the shell about the connection without using it; null when it cannot say. */
  async metered(): Promise<boolean | null> {
    try {
      const m = (await this.port.metered?.()) ?? null;
      this.connectionMetered = m;
      if (m !== null) this.onMetered?.(m);
      return m;
    } catch {
      return null;
    }
  }

  async get(url: string, opt: GetOptions): Promise<{ response: HttpResponse; finalUrl: string }> {
    // MOBILE-SPEED-001: a failed *metadata* provider is optional to finding and playing whole songs. On metered
    // data, avoid three full network timeouts (30s each) before moving to the next source. An explicit caller
    // timeout/retry policy wins; audio and downloads do not pass through this branch.
    const fastMetadata = this.connectionMetered === true && opt.category === 'metadata';
    const policy = fastMetadata && opt.timeoutMs === undefined ? { ...opt, timeoutMs: 18_000 } : opt;
    const retries = opt.retries ?? (fastMetadata && opt.timeoutMs === undefined ? 1 : 2);
    let attempt = 0;
    for (;;) {
      try {
        return await this.getOnce(url, policy);
      } catch (e) {
        opt.token?.check();
        if (!(e instanceof Retryable) && !isTransportError(e)) throw e;
        attempt += 1;
        if (attempt > retries) throw new FetchError(`${hostOf(url)}: ${(e as Error).message}`);
        opt.token?.check();
        await pause(Math.min(4000, 400 * 2 ** (attempt - 1)), this.port, opt.token);
      }
    }
  }

  /**
   * A wait on the shell's own clock where it has one (NATIVE-CLOCK-001), for a caller that backs off
   * before asking a service again.
   */
  wait(ms: number): Promise<void> {
    return pause(ms, this.port);
  }

  async getJson<T = unknown>(url: string, opt: GetOptions): Promise<T> {
    const { response, finalUrl } = await this.get(url, { ...opt, maxBytes: opt.maxBytes });
    if (response.status >= 400) throw new FetchError(`HTTP ${response.status} from ${hostOf(finalUrl)}`);
    try {
      return JSON.parse(new TextDecoder().decode(response.body)) as T;
    } catch {
      throw new FetchError('invalid JSON');
    }
  }

  /** Follow (validated) redirects of a share link without reading the body beyond 64 KB. */
  async resolveRedirects(url: string, opt: { meter?: Meter; token?: CancelToken } = {}): Promise<string> {
    const { finalUrl } = await this.get(url, { maxBytes: 262_144, meter: opt.meter, token: opt.token, category: 'metadata', retries: 1 });
    return finalUrl;
  }

  private async getOnce(url: string, opt: GetOptions): Promise<{ response: HttpResponse; finalUrl: string }> {
    const maxRedirects = opt.maxRedirects ?? 4;
    let current = url;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      opt.token?.check();
      validateUrl(current);
      const host = hostOf(current);
      const checkPause = () => {
        if (this.rateLimited(host)) throw new FetchError(host + ': HTTP 429');
      };
      checkPause();
      await this.pacer.wait(host, this.port, opt.token, opt.meter);
      checkPause();
      opt.token?.check();
      let cap = opt.maxBytes;
      if (opt.meter) {
        cap = Math.min(cap, opt.meter.remaining());
        if (cap <= 0) throw new BudgetExceeded('transfer allowance for this request is used up');
      }
      const post = hop === 0 && opt.method === 'POST';
      const headers = withIdentity(current, opt.headers);
      const priority = opt.meter?.foreground ? {foreground:true} : opt.meter?.search ? {search:true} : {};
      const response = await this.port.request(
        post
          ? { ...priority, url: current, method: 'POST', headers, body: opt.body ?? '', timeoutMs: opt.timeoutMs }
          : { ...priority, url: current, method: 'GET', headers, timeoutMs: opt.timeoutMs },
        opt.token?.signal,
      );
      opt.token?.check();
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const loc = response.headers['location'];
        if (!loc) throw new FetchError('redirect without location');
        current = new URL(loc, current).toString();
        continue;
      }
      if (response.status === 429) {
        const now = Date.now();
        const raw = response.headers['retry-after']?.trim() ?? '';
        const until = /^\d+$/.test(raw) ? now + Number(raw) * 1000 : Date.parse(raw);
        const fallback = host === 'api-v2.hearthis.at'
          ? [120_000,600_000,1800_000][Math.min(2,this.hearThisMisses++)]! : 60_000;
        const resume = Number.isFinite(until) && until > now ? until : now + fallback;
        this.providerPause.set(host, Math.max(this.providerPause.get(host) ?? 0, resume));
        throw new FetchError(host + ': HTTP 429');
      }
      if (host === 'api-v2.hearthis.at' && response.status === 200) this.hearThisMisses = 0;
      if (response.status >= 500) throw new Retryable(`HTTP ${response.status}`);
      const declared = response.headers['content-length'];
      if (declared && /^\d+$/.test(declared) && Number(declared) > cap) {
        throw new BudgetExceeded(`${host} declared ${declared} bytes, over the ${cap}-byte cap`);
      }
      if (typeof response.metered === 'boolean') { this.connectionMetered = response.metered; this.onMetered?.(response.metered); }
      // ALLOWANCE-ARCH-001: the allowance is charged what the network carried; the unpacked answer (7 to 17
      // times larger, measured) is bounded by the request's own size limit only. A shell that reports no
      // wire size is charged the answer itself, as before.
      const size = response.body.byteLength;
      const w = response.wireBytes;
      const wire = typeof w === 'number' && Number.isInteger(w) && w >= 0 ? w : size;
      // The transport has already buffered the body; the caps are enforced on what actually arrived.
      if (size > opt.maxBytes || wire > cap) {
        opt.meter?.add(opt.category ?? 'metadata', wire);
        throw new BudgetExceeded(`${host} sent more than the ${wire > cap ? cap : opt.maxBytes}-byte cap; aborted`);
      }
      opt.meter?.add(opt.category ?? 'metadata', wire);
      return { response, finalUrl: current };
    }
    throw new FetchError('too many redirects');
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function isTransportError(e: unknown): boolean {
  return e instanceof TypeError || (e instanceof Error && /network|timed out|fetch|timeout|ECONNRESET|EAI_AGAIN|ETIMEDOUT|connection reset|socket hang up|temporary failure in name resolution/i.test(e.message) && !(e instanceof FetchError));
}
