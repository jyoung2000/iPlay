import { urlAllowedFor } from './downloads';

/**
 * A hint, NOT a claim that the file still exists. The player/preloader must check the native local
 * library each time; an evicted file will never be offered as a ready song. Avoid asking the source
 * chain for 50+ Deezer songs again at every app launch just to rediscover links already downloaded.
 */
const KEY = 'airwave.ready-source.v1';
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * SOURCE-HEARTHIS-002: hosts where the right to download belongs to the uploader and can be
 * withdrawn at any time. This map has no TTL, so a remembered link on one of these hosts is NOT
 * standing permission: it is dropped so the song goes back through the source chain, which re-reads
 * the licence and the creator's download switch before yt-dlp is ever run again.
 */
const REVOCABLE_HOSTS = ['hearthis.at'];

function revocable(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return REVOCABLE_HOSTS.some(h => host === h || host.endsWith(`.${h}`));
  } catch { return true; }
}

export class ReadySourceMap {
  private urls: Map<string, string> | null = null;
  /** The stored record the map was built from, so a record written after the first read is still seen. */
  private raw: string | null = null;
  private batch: Map<string, string> | null = null;
  /** Share one storage read only for this synchronous pass, including nested lookups. */
  withSnapshot<T>(run: () => T): T {
    if (this.batch) return run();
    this.batch = this.read();
    try { return run(); } finally { this.batch = null; }
  }
  constructor(private storage?: StoragePort) {}
  /**
   * READY-FIRST-001: read on first use rather than at construction. The app and the rows share one instance,
   * and a page's stored links must be there when the first row asks, not only when the module was imported.
   */
  private read(): Map<string, string> {
    if (this.batch) return this.batch;
    // No storage at all (a page without localStorage): the set in memory is the whole record.
    if (!this.storage) return (this.urls ??= new Map());
    let raw = '[]';
    try { raw = this.storage.getItem(KEY) ?? '[]'; }
    catch {
      // A private tab can lose access after startup. Keep the links learned
      // on this page and never overwrite an existing map we couldn't read.
      this.storage = undefined;
      return (this.urls ??= new Map());
    }
    if (this.urls && raw === this.raw) return this.urls;
    const urls = new Map<string, string>();
    try {
      const rows: unknown = JSON.parse(raw);
      if (Array.isArray(rows)) for (const entry of rows.slice(-500)) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') continue;
        if (entry[0].length <= 200 && urlAllowedFor('yt-dlp', entry[1]) && !revocable(entry[1])) urls.set(entry[0], entry[1]);
      }
    } catch { /* localStorage unavailable/private or older schema: restart empty */ }
    this.raw = raw;
    return (this.urls = urls);
  }
  // A full queue pass should read shared WebView storage once per snapshot.
  snapshot(): ReadonlyMap<string,string> { return this.read(); }
  get(trackKey: string, snapshot = this.snapshot()): string | null { return snapshot.get(trackKey) ?? null; }
  /** Whether a link is known for this song, without guessing one. */
  has(trackKey: string): boolean { return this.read().has(trackKey); }
  forget(trackKey: string, url: string): void {
    const urls = this.read();
    if (urls.get(trackKey) !== url) return;
    urls.delete(trackKey);
    this.persist();
  }
  remember(trackKey: string, url: string): void {
    if (this.put(trackKey, url)) this.persist();
  }
  /**
   * READY-FIRST-001: one write for a whole list. The first pass over a restored queue learns hundreds of
   * links at once, and a write per song would rewrite this record hundreds of times in a row.
   */
  rememberMany(pairs: Iterable<{ key: string; url: string }>): void {
    this.withSnapshot(() => {
      let changed = false;
      for (const { key, url } of pairs) if (this.put(key, url)) changed = true;
      if (changed) this.persist();
    });
  }
  private put(trackKey: string, url: string): boolean {
    const urls = this.read();
    if (!trackKey || trackKey.length > 200 || !urlAllowedFor('yt-dlp', url) || revocable(url) || urls.get(trackKey) === url) return false;
    urls.delete(trackKey);
    urls.set(trackKey, url);
    while (urls.size > 10_000) urls.delete(urls.keys().next().value!);
    return true;
  }
  private persist(): void {
    // Keep the small on-disk history, while retaining the active queue in memory.
    const text = JSON.stringify([...this.read()].slice(-500));
    try { this.storage?.setItem(KEY, text); this.raw = text; } catch { this.storage = undefined; }
  }
}

const storageOf = (): Storage | undefined => {
  try { return typeof window === 'undefined' ? undefined : window.localStorage; } catch { return undefined; }
};

/**
 * READY-FIRST-001 (owner, 2026-12-07): one shared link memory. The queue loader writes what it matched and the
 * rows read it, so a relaunch can colour a preloaded song's Play button before any lookup has come back.
 */
export const readySources = new ReadySourceMap(storageOf());

/** Discovery-only suppressions survive a relaunch; expire after a day so fresh sources can be tried. */
export class DiscoveryExpiryMap {
  private readonly entries = new Map<string, number>();
  private static readonly KEY = 'airwave.discovery-expired.v1';
  private static readonly TTL = 24 * 60 * 60_000;
  static forQueue(guest: boolean): DiscoveryExpiryMap {
    const storage = storageOf();
    if (!guest) return new DiscoveryExpiryMap(storage);
    // A Docker guest can receive different file grants on every load.
    // Keep the retry limit within this page and retire old suppressions
    // without touching the library, listening history or source hints.
    try { storage?.removeItem(DiscoveryExpiryMap.KEY); } catch { /* read-only private storage */ }
    return new DiscoveryExpiryMap();
  }
  constructor(private readonly storage?: StoragePort) {
    try {
      const rows: unknown = JSON.parse(storage?.getItem(DiscoveryExpiryMap.KEY) ?? '[]');
      const now = Date.now();
      if (Array.isArray(rows)) for (const row of rows.slice(-500)) {
        if (!Array.isArray(row) || typeof row[0] !== 'string' || row[0].length > 200 ||
            typeof row[1] !== 'number' || row[1] > now || now - row[1] >= DiscoveryExpiryMap.TTL) continue;
        this.entries.set(row[0], row[1]);
      }
    } catch { /* storage unavailable or invalid: no suppressions */ }
  }
  keys(): string[] { return [...this.entries.keys()]; }
  remember(key: string, expired: boolean): void {
    if (!key || key.length > 200) return;
    if (expired) this.entries.set(key, Date.now()); else this.entries.delete(key);
    while (this.entries.size > 500) this.entries.delete(this.entries.keys().next().value!);
    try { this.storage?.setItem(DiscoveryExpiryMap.KEY, JSON.stringify([...this.entries])); }
    catch { /* private mode must not break playback */ }
  }
}
