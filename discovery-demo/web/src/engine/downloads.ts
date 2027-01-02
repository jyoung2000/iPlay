/**
 * The page's side of the downloaders (yt-dlp and spotDL).
 *
 * The page never runs a tool and never names a flag. It hands the native shell a URL, a tool and a
 * format; the shell checks the URL against the lists below, builds every argument itself, and keeps
 * the files. The lists here are mirrored by windows/downloads.cjs and android/.../Downloads.kt;
 * download-hosts.test.ts fails when the three disagree.
 */

export type DlTool = 'yt-dlp' | 'spotdl';
export type DlFormat = 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav' | 'original';

// "original" first: it is the default and the only choice that cannot lose quality. The rest follow
// in descending fidelity-per-byte. Downloads.tsx renders this order and Downloads.kt accepts all six.
export const DL_FORMATS: readonly DlFormat[] = ['original', 'opus', 'm4a', 'mp3', 'flac', 'wav'];

/** Hosts yt-dlp may be pointed at. */
export const YTDLP_HOSTS: readonly string[] = [
  'youtu.be',
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'soundcloud.com',
  'www.soundcloud.com',
  'm.soundcloud.com',
  'on.soundcloud.com',
  'audius.co',
];
/** Artist-owned Bandcamp subdomains only; the main site is not a track URL. */
export const YTDLP_SUFFIXES: readonly string[] = ['.bandcamp.com'];

/** spotDL takes a Spotify track link and nothing else. */
export const SPOTDL_HOSTS: readonly string[] = ['open.spotify.com'];

/** Only a direct, single audio file under an Archive item; never arbitrary Archive paths. */
function archiveAudioUrl(u: URL): boolean {
  if (u.hostname !== 'archive.org' || u.search || u.hash || (u.port && u.port !== '443')) return false;
  try {
    const path = decodeURIComponent(u.pathname);
    return !path.includes('..') && /^\/download\/[A-Za-z0-9][A-Za-z0-9._-]{1,100}\/[A-Za-z0-9][A-Za-z0-9._ ()&+-]{0,180}\.(?:mp3|m4a|flac)$/i.test(path);
  } catch { return false; }
}

/**
 * A single public HearThis track page, compared against the RAW link the page handed over.
 * `new URL()` normalises away dot segments and empty `?`/`#` delimiters, so matching only the
 * parsed path let `/a/b/../c/` and `/a/b/?` through on web/Windows while Android (java.net.URI,
 * which keeps both) rejected them. Requiring raw === canonical keeps all three shells identical.
 */
function hearThisTrackUrl(u: URL, raw: string): boolean {
  return u.hostname === 'hearthis.at' && !u.search && !u.hash && (!u.port || u.port === '443') &&
    raw === `https://hearthis.at${u.pathname}` &&
    /^\/[A-Za-z0-9][A-Za-z0-9._-]{0,100}\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}\/$/.test(u.pathname);
}

export interface DlToolHealth {
  id: 'yt-dlp' | 'spotdl' | 'ffmpeg';
  present: boolean;
  version: string | null;
  /** What this app actually runs: the real tool, or a stated stand-in. */
  method: string;
  detail: string | null;
}

export interface DlFile {
  name: string;
  bytes: number;
}

export interface DlJob {
  id: string;
  url: string;
  tool: DlTool;
  source?: 'downbeat';
  format: DlFormat;
  label: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  stage: string;
  percent: number | null;
  message: string | null;
  error: string | null;
  files: DlFile[];
  /** Human-readable place the files ended up, once done. */
  saved_to: string | null;
}

export interface DlHealth {
  ready: boolean;
  /** False on Android: the spotdl program cannot run there, so the page does spotDL's method with yt-dlp. */
  runs_spotdl: boolean;
  tools: DlToolHealth[];
  saves_to: string;
  /** Bytes in the shell's private queue-audio cache. Absent on shells older than this contract. */
  cache_bytes?: number;
  cache_reclaimable_bytes?: number;
  /** The size limit that cache is held under, in bytes. */
  cache_limit_bytes?: number;
  /** STREAM-DL-001: the shell serves /stream-audio. Absent on shells that cannot stream. */
  stream?: boolean;
}

declare global {
  interface Window {
    __awDlEvent?: (json: string) => void;
    __awDl?: (id: number, json: string) => void;
  }
}

type Native = {
  docker?: boolean;
  downloads?: (id: number, json: string) => void;
  playback?: (playing: boolean, key?: string) => void;
  playbackState?: (json: string) => void;
};
const native = (): Native | undefined => (typeof window === 'undefined' ? undefined : (window as unknown as { AirwaveNative?: Native }).AirwaveNative);

/** True inside the Windows and Android apps. A plain browser has no downloader to talk to. */
export const downloadsAvailable = (): boolean => typeof native()?.downloads === 'function';
/** Hints native shells to keep the playback process awake; this is not a native media player. */
export const playbackActive = (playing: boolean, title = 'jPlay', key?: string): void => {
  const n = native();
  if (n?.playbackState) n.playbackState(JSON.stringify({ playing, title }));
  else if (key) n?.playback?.(playing, key);
  else n?.playback?.(playing);
};

const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
let seq = 1;

function install(): void {
  window.__awDl = (id, json) => {
    const w = waiting.get(id);
    if (!w) return;
    waiting.delete(id);
    clearTimeout(w.timer);
    try {
      const out = JSON.parse(json) as { error?: string; retryAt?: number; code?: string };
      if (out.error) w.no(Object.assign(new Error(out.error),
        Number.isSafeInteger(out.retryAt) ? { retryAt: out.retryAt } : {},
        out.code === 'youtube-accounts-conflict' ? { accountConflict: true } : {}));
      else w.ok(out);
    } catch (e) {
      w.no(e as Error);
    }
  };
}

export function hubRequest<T>(action: string, payload: unknown = {}): Promise<T> {
  return call<T>({ op: 'hub', action, payload }, action === 'copy-saved' || action === 'queue-audio' ? 300_000 : 45_000);
}

function call<T>(payload: Record<string, unknown>, waitMs = 30_000): Promise<T> {
  const n = native();
  if (n?.docker) {
    // Synced rows may have a device-only file or a catalog page. One such
    // address must not invalidate the entire cache plan or trigger 400 polls.
    const valid = (url:unknown):url is string => typeof url==='string' && urlAllowedFor('yt-dlp',url) && !new URL(url).port;
    if (payload.op==='cache-config') {
      for (const field of ['wanted','protected']) {
        const list=payload[field];
        if (Array.isArray(list)) payload[field]=list.filter(valid).slice(0,field==='wanted'?10000:3);
      }
    }
    const readable = (url:unknown) => valid(url) ||
      (typeof url==='string' && urlAllowedFor('spotdl',url) && !new URL(url).port);
    if (payload.op==='local' && !readable(payload.url))
      return Promise.resolve({file:null,running:false,cached:false,kept:false} as T);
    if (payload.op==='local-batch' && Array.isArray(payload.urls)) {
      const urls = payload.urls as string[];
      const missing = urls.filter(url=>!readable(url));
      if (missing.length) {
        const items = Object.fromEntries(missing.map(url=>[url,{cached:false,kept:false}]));
        const send = urls.filter(readable);
        if (!send.length) return Promise.resolve({items} as T);
        return call<{items:Record<string,unknown>}>({op:'local-batch',urls:send},waitMs)
          .then(reply=>({items:{...items,...reply.items}} as T));
      }
    }
    if (payload.op==='start' && (payload.tool!=='yt-dlp' || !valid(payload.url)))
      return Promise.reject(new Error('Source unavailable.'));
  }
  if (!n?.downloads) return Promise.reject(new Error('Downloads are only available in the Windows and Android apps.'));
  if (!window.__awDl) install();
  return new Promise<T>((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error('The downloader did not answer.'));
    }, waitMs);
    waiting.set(id, { ok: resolve as (v: unknown) => void, no: reject, timer });
    n.downloads!(id, JSON.stringify(payload));
  });
}

/** Whether the shell can run spotDL for Spotify search (Windows only). */
export const spotifySearchAvailable = (): boolean => downloadsAvailable() && !window.AirwaveNative?.docker;

/** Spotify search through spotDL in the Windows shell. Resolves to spotDL's saved-song records. */
export const spotifySearchRaw = (query: string, limit: number) =>
  call<{ songs: unknown[] }>({ op: 'spotify-search', query, limit }, 60_000);

/** YT-COOKIES-001: what the shell says about the saved YouTube sign-in. Times are epoch milliseconds. */
export interface YtCookieStatus { saved: boolean; count: number; saved_at: number | null; expires_at: number | null; problem: string | null }
/** YT-COOKIES-TEST-001: what "Test sign-in" found. `verdict`: works, none, rotated, age_unverified, bot, gone, network, setup, other. */
export interface YtCookieTest { ok: boolean; verdict: string; message: string; tested_at: number }
export interface YtAccounts { active: string | null; accounts: Record<string, YtCookieStatus> }

export const dl = {
  musicListens: (library:string, action:'enable'|'disable'|'read'|'ack'|'status', ack?:string, source?:string) =>
    call<{enabled:boolean;granted:boolean;sources?:string[];rows:{source?:string;id:string;artist:string;title:string;ts:number}[]}>(
      {op:'yt-listens',library,action,ack,source}),
  exportAudio: (zip: boolean, songs: {url:string; title:string; artist:string; n:number}[], total: number, source?: 'downbeat') =>
    call<{saved:number; total:number; cancelled?:boolean; name?:string}>({op:'export-audio',zip,songs,total,source}, 3600000),
  downbeat: (url: string, label: string) => call<{job: DlJob | null}>({
    op: 'start', tool: 'yt-dlp', source: 'downbeat', url, label, format: 'original',
    cache: true, offline: true, background: false,
  }),
  listeningHistory: (clear: boolean) => call<{ plays: import('./listening-history').HistoryRow[] }>({ op: 'listening-history', clear }),
  /** `tools: true` waits for the tool check (the Downloads screen); otherwise the shell answers at once. */
  health: (opts: { tools?: boolean } = {}) => call<DlHealth>(opts.tools ? { op: 'health', tools: true } : { op: 'health' }),
  start: (url: string, tool: DlTool, format: DlFormat, label: string, cache = false, background = false, offline = false) => call<{ job: DlJob }>({ op: 'start', url, tool, format, label, cache, background, ...(offline ? {offline} : {}) }),
  keep: (url: string) => call<{ ok?: boolean; job?: DlJob | null; alreadyKept?: boolean; file?: DlFile | null; saved_to?: string | null }>({ op: 'keep', url }),
  /** YT-COOKIES-001: whether a YouTube sign-in is saved (never the cookies), save pasted cookies, or remove them. */
  ytCookies: (accountId?: string) => call<YtCookieStatus>({ op: 'yt-cookies', ...(accountId ? { accountId } : {}) }),
  ytCookiesSave: (text: string, accountId?: string) => call<YtCookieStatus>({ op: 'yt-cookies-save', text, ...(accountId ? { accountId } : {}) }, 60_000),
  ytCookiesClear: (accountId?: string) => call<YtCookieStatus>({ op: 'yt-cookies-clear', ...(accountId ? { accountId } : {}) }),
  /** YT-SIGNIN-001: YouTube's own sign-in in the app's private window; waits until the listener finishes or closes it. */
  ytSignIn: (accountId?: string) => call<YtCookieStatus | { cancelled: true }>({ op: 'yt-sign-in', ...(accountId ? { accountId } : {}) }, 30 * 60_000),
  /** YT-COOKIES-TEST-001: one yt-dlp run on an age-restricted video with the saved sign-in (up to ~3 minutes). */
  ytCookiesTest: (accountId?: string) => call<YtCookieTest>({ op: 'yt-cookies-test', ...(accountId ? { accountId } : {}) }, 240_000),
  /** YT-ACCOUNTS-001: the shell's sealed local sign-ins, keyed by shared account id (plus legacy). */
  ytAccounts: () => call<YtAccounts>({ op: 'yt-accounts' }),
  ytAccountsActive: (accountId?: string | null) => call<{ active: string | null }>({ op: 'yt-accounts-active', ...(accountId ? { accountId } : {}) }),
  /** RESET-APP-001: empty the evictable audio cache. Kept copies in the Music folder are untouched. */
  cacheClear: () => call<{ removed: number; bytes: number }>({ op: 'cache-clear' }, 120_000),
  /** REMOVE-FOREVER-001: drop one song's cached copy (a copy kept in the Music folder stays). */
  evict: (url: string, ifNeeded = false) => call<{ removed: boolean }>({ op: 'evict', url, ...(ifNeeded ? { ifNeeded } : {}) }),
  cacheConfig: (limitGb: number, protectedUrls: string[], wanted?: string[], parallel?: number, manualOnly?: boolean) =>
    call<{ bytes: number; limitBytes: number }>({ op: 'cache-config', limitGb, protected: protectedUrls,
      ...(wanted ? { wanted } : {}), ...(parallel ? { parallel } : {}), ...(manualOnly ? { manualOnly } : {}) }),
  exportJson: (name: string, text: string) => call<{ saved: boolean }>({ op: 'export-json', name, text }, 120_000),
  chooseFolder: () => call<{ saves_to: string }>({ op: 'choose-folder' }, 120_000),
  jobs: (active = false) => call<{ jobs: DlJob[] }>({ op: 'jobs', ...(active ? { active: true } : {}) }),
  cancel: (id: string) => call<{ ok: boolean }>({ op: 'cancel', id }),
  forget: (id: string) => call<{ ok: boolean }>({ op: 'forget', id }),
  reveal: (id: string) => call<{ ok: boolean }>({ op: 'reveal', id }),
  /**
   * LIST-FOLDER-001: lay a list's downloaded songs out in one folder named after it, numbered in play
   * order, and open that folder in the system's file manager. `held` is how many songs it holds.
   */
  openList: (name: string, songs: { url: string; title: string; artist: string }[]) =>
    call<{ ok: boolean; held: number; total: number; folder?: string }>({ op: 'open-list', name, songs }, 120_000),
  /**
   * LIST-SAVE-FOLDER-001: put a saved list's or album's held songs in its own folder (Albums\<name> or
   * Lists\<name> in the music folder), numbered by `n`. Adds only what is new; removes nothing.
   */
  saveList: (kind: 'album' | 'list', name: string, songs: { url: string; title: string; artist: string; n: number; key?:string }[], total: number, library?:string) =>
    call<{ ok: boolean; held: number; total: number; folder: string }>({ op: 'save-list', kind, name, songs, total, library, savedGb: Number(localStorage.getItem('jplay.saved-limit-gb')) || 0 }, 300_000),
  /** Opens that folder in the system's file manager; `ok` is false while nothing was saved there. */
  openSaved: (kind: 'album' | 'list', name: string) => call<{ ok: boolean; folder: string }>({ op: 'open-saved', kind, name }),
  /** Whether the shell holds a finished download for a link (indexed by link, kept across restarts), or is fetching it. */
  /** `kept` is a permanent Music-folder copy; `cached` is the evictable queue cache. `file` is either. */
  local: (url: string, source?: 'downbeat') => call<{ file: DlFile | null; kept?: boolean; cached?: boolean; running: boolean; error?: string | null }>({ op: 'local', url, source }),
  /** Android's read-only, bounded badge lookup (older shells use local() per URL). */
  localBatch: (urls: string[]) => call<{ items: Record<string, { kept: boolean; cached: boolean }> }>({ op: 'local-batch', urls }),
};

/** The same check the native shells make, so the button can say no before asking. */
export function urlAllowedFor(tool: DlTool, raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || raw.length > 500 || /[\s\x00-\x1f]/.test(raw)) return false;
  const host = u.hostname.toLowerCase();
  if (tool === 'spotdl') return SPOTDL_HOSTS.includes(host) && /^\/(intl-[a-z]{2}(-[a-z]{2})?\/)?track\/[A-Za-z0-9]{10,30}\/?$/.test(u.pathname);
  return archiveAudioUrl(u) || hearThisTrackUrl(u, String(raw)) || YTDLP_HOSTS.includes(host) || (YTDLP_SUFFIXES.some(s => host.endsWith(s)) && host !== 'www.bandcamp.com' && /^\/track\/[^/]+\/?$/.test(u.pathname));
}

export interface Target {
  tool: DlTool;
  url: string;
}

export interface TrackLike {
  provider: string;
  platform_id?: string;
  url?: string;
}

/**
 * Which tool and link can fetch a song, without a network call. Songs found on Deezer or Apple Music
 * have no link yt-dlp understands; those need a YouTube Music match first (`null` here).
 */
export function targetFor(t: TrackLike): Target | null {
  if (t.provider === 'spotify' && t.url && urlAllowedFor('spotdl', t.url)) return { tool: 'spotdl', url: t.url };
  if (t.provider === 'ytmusic' && t.platform_id && /^[A-Za-z0-9_-]{11}$/.test(t.platform_id)) return { tool: 'yt-dlp', url: `https://music.youtube.com/watch?v=${t.platform_id}` };
  if (t.provider === 'youtube' && t.platform_id && /^[A-Za-z0-9_-]{11}$/.test(t.platform_id)) return { tool: 'yt-dlp', url: `https://www.youtube.com/watch?v=${t.platform_id}` };
  if (t.url && ['ytmusic', 'soundcloud', 'bandcamp', 'audius', 'hearthis', 'archive'].includes(t.provider) && urlAllowedFor('yt-dlp', t.url)) return { tool: 'yt-dlp', url: t.url };
  return null;
}

export const matchTarget = (videoId: string): Target | null => (/^[A-Za-z0-9_-]{11}$/.test(videoId) ? { tool: 'yt-dlp', url: `https://music.youtube.com/watch?v=${videoId}` } : null);
