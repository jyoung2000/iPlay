/**
 * Persistence (port of server/airwave_discovery/store.py). Tables live in memory and every write goes
 * through to a Backend (IndexedDB in the WebView, a Map in tests), so reads are synchronous-fast and a
 * restart loses nothing. User data (kv, seeds, feedback, impressions) is protected; cache and vectors are
 * recomputable and LRU-evicted against `cacheBudget`.
 */
export type Table = 'kv' | 'seeds' | 'feedback' | 'impressions' | 'cache' | 'vectors' | 'transfer';
/**
 * IMPRESSION-HYGIENE-001: two showings of one row closer together than this are one showing. Ten minutes covers a
 * re-render, a screen reopened, and a refresh that returns the same rows, without hiding a row genuinely offered
 * again later in the day.
 */
export const IMPRESSION_DEDUPE_SECONDS = 600;
/** How long impressions are kept at all: four exposure windows (28 days), well past the 7 days ranking reads. */
export const IMPRESSION_KEEP_SECONDS = 28 * 86400;
const TABLES: Table[] = ['kv', 'seeds', 'feedback', 'impressions', 'cache', 'vectors', 'transfer'];

export interface Backend {
  load(): Promise<Partial<Record<Table, [string, unknown][]>>>;
  /** START-FAST-002: read only these tables, so a start can take the small ones first and the big ones later. */
  loadTables?(tables: Table[]): Promise<Partial<Record<Table, [string, unknown][]>>>;
  put(table: Table, key: string, value: unknown): Promise<void>;
  /** One durable transaction for related keys; older test/custom backends may write them serially. */
  putMany?(table: Table, entries: [string, unknown][]): Promise<void>;
  del(table: Table, key: string): Promise<void>;
  /** One transaction for many keys; a backend without it deletes them one at a time. */
  delMany?(table: Table, keys: string[]): Promise<void>;
  clear(table: Table): Promise<void>;
}

export class MemoryBackend implements Backend {
  data: Record<Table, Map<string, unknown>> = Object.fromEntries(TABLES.map((t) => [t, new Map()])) as never;
  async load() {
    return this.loadTables(TABLES);
  }
  async loadTables(tables: Table[]) {
    return Object.fromEntries(tables.map((t) => [t, [...this.data[t]]])) as Partial<Record<Table, [string, unknown][]>>;
  }
  async put(t: Table, k: string, v: unknown) {
    this.data[t].set(k, structuredClone(v));
  }
  async putMany(t: Table, entries: [string, unknown][]) {
    const copies = entries.map(([k, v]) => [k, structuredClone(v)] as const);
    for (const [k, v] of copies) this.data[t].set(k, v);
  }
  async del(t: Table, k: string) {
    this.data[t].delete(k);
  }
  async delMany(t: Table, keys: string[]) {
    for (const k of keys) this.data[t].delete(k);
  }
  async clear(t: Table) {
    this.data[t].clear();
  }
}

export class DiskFull extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiskFull';
  }
}

export interface FeedbackRow {
  event_id: string;
  key: string;
  kind: string;
  artist: string;
  track: Record<string, unknown> | null;
  listened: number | null;
  ts: number;
  /** v2 (schema version 2) — optional; rows written by v1 lack them. */
  schema?: number;
  duration?: number | null;
  coverage?: number | null;
  medium?: string | null;
  session?: string | null;
  origin?: string | null;
  confidence?: number | null;
}

/** Optional v2 telemetry accepted alongside a feedback event. */
export interface FeedbackMeta {
  duration?: number | null;
  coverage?: number | null;
  medium?: string | null;
  session?: string | null;
  origin?: string | null;
  confidence?: number | null;
}
interface SeedRow {
  pos: number;
  key: string;
  track: Record<string, unknown>;
  emphasis: number;
  added: number;
}
// Only generated views depend on the app's serialized page format. Library
// records, listening events, settings, and downloaded audio are separate.
const viewKinds = new Set(['search', 'related', 'recent', 'album', 'artist']);
export const cachedView = (kind: string) => viewKinds.has(kind);
const viewFormat = 1;
interface CacheRow {
  format?: number;
  kind: string;
  v: unknown;
  size: number;
  created: number;
  expires: number;
  accessed: number;
}
interface VectorRow {
  dim: number;
  v: number[];
  source: string;
  created: number;
  accessed: number;
}

function validCache(value: unknown): value is CacheRow {
  const r = value as Partial<CacheRow> | null;
  if (!r || typeof r.kind !== 'string' || !r.kind || r.v === undefined ||
      !Number.isSafeInteger(r.size) || r.size! < 0 || !Number.isFinite(r.created) ||
      !Number.isFinite(r.expires) || !Number.isFinite(r.accessed)) return false;
  if (!cachedView(r.kind)) return true;
  if (r.format !== viewFormat) return false;
  const data = r.v as { error?: unknown; status?: unknown } | null;
  return !data?.error && !(typeof data?.status === 'number' && data.status >= 400);
}
function validVector(value: unknown): value is VectorRow {
  const r = value as Partial<VectorRow> | null;
  return !!r && Array.isArray(r.v) && r.v.length > 0 && r.v.length === r.dim &&
    r.v.every(Number.isFinite) && Number.isFinite(r.created) && Number.isFinite(r.accessed) &&
    typeof r.source === 'string';
}

const vkey = (rec: string, model: string, pre: string) => `${rec}\u0000${model}\u0000${pre}`;
/** ALLOWANCE-ARCH-001: the listener's own calendar day. (The UTC date turned over at 6 pm in Chicago.) */
const day = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export interface StoreOptions {
  /** A linked browser can only use in-date answers from its current session. */
  freshOnly?: boolean;
  /** Bytes of recomputable data (cache + vectors) kept; the server's STORAGE.database default is 1 GB. */
  cacheBudget?: number;
  /** Refuses writes when the device reports less free space than this (bytes). */
  freeFloor?: number;
  freeBytes?: () => Promise<number | null>;
  now?: () => number;
  /** START-FAST-002: open() returns after the small tables; cache and vectors follow behind [Store.whenLoaded]. */
  deferCache?: boolean;
}

export class Store {
  private kv = new Map<string, unknown>();
  private seedRows: SeedRow[] = [];
  private fb: (FeedbackRow & { id: number })[] = [];
  private fbIds = new Set<string>();
  private nextFb = 1;
  private imp: { id: number; key: string; ts: number }[] = [];
  private nextImp = 1;
  private cache = new Map<string, CacheRow>();
  private vectors = new Map<string, VectorRow>();
  private transfer = new Map<string, number>();
  cacheHits = 0;
  cacheMisses = 0;
  /** START-FAST-002: false while the deferred cache/vector read is still on its way in. */
  loadedAll = true;
  /** Resolves when every table is in memory; already resolved for a full open. */
  whenLoaded: Promise<void> = Promise.resolve();
  /** A table cleared while its deferred read ran stays cleared: the read's rows must not come back. */
  private clearedWhileLoading = new Set<Table>();
  private readonly cacheBudget: number;
  private readonly freeFloor: number;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly be: Backend,
    private readonly opts: StoreOptions,
  ) {
    this.cacheBudget = opts.cacheBudget ?? 1_000_000_000;
    this.freeFloor = opts.freeFloor ?? 0;
    this.now = opts.now ?? (() => Date.now() / 1000);
  }

  static async open(backend: Backend, opts: StoreOptions = {}): Promise<Store> {
    const s = new Store(backend, opts);
    // START-FAST-002 (owner, 2026-12-06: "the app takes way to long to load music on first open"): the cache and
    // vector tables are most of the database (tens of MB after weeks of listening) and none of the first screen.
    // When the backend can read tables separately, the small ones are read now and the store answers from them at
    // once; the two big ones follow behind [whenLoaded], which api.handle waits on for every other route.
    if (opts.deferCache && backend.loadTables) {
      s.fill(await backend.loadTables(['kv', 'seeds', 'feedback', 'impressions', 'transfer']));
      s.loadedAll = false;
      // A failed read of disposable data must never reject every subsequent
      // library request. Leave the disk intact for a later successful open.
      s.whenLoaded = backend.loadTables(['cache', 'vectors'])
        .then(heavy => s.restoreDerived(heavy), () => undefined)
        .finally(() => { s.loadedAll = true; });
      return s;
    }
    s.fill(await backend.load());
    return s;
  }

  private restoreDerived(d: Partial<Record<Table, [string, unknown][]>>): void {
    const restore = <T>(table: 'cache' | 'vectors', target: Map<string,T>, valid: (value: unknown) => value is T) => {
      if (this.clearedWhileLoading.has(table)) return;
      const rejected: string[] = [];
      for (const [key,value] of d[table] ?? []) {
        if (target.has(key)) continue; // a new write won the deferred read
        if (valid(value)) target.set(key,value);
        else rejected.push(key);
      }
      if (rejected.length) this.write(async () => {
        // Cleanup is best effort. Never block the next playlist or settings write.
        try {
          if (this.be.delMany) await this.be.delMany(table,rejected);
          else for (const key of rejected) await this.be.del(table,key);
        } catch { /* invalid entries remain excluded from this session */ }
      });
    };
    restore('cache', this.cache, validCache);
    restore('vectors', this.vectors, validVector);
  }

  private fill(d: Partial<Record<Table, [string, unknown][]>>): void {
    const s = this;
    for (const [k, v] of d.kv ?? []) s.kv.set(k, v);
    s.seedRows = (d.seeds ?? []).map(([, v]) => v as SeedRow).sort((a, b) => a.pos - b.pos);
    for (const [, v] of d.feedback ?? []) {
      const r = v as FeedbackRow & { id: number };
      s.fb.push(r);
      s.fbIds.add(r.event_id);
      s.nextFb = Math.max(s.nextFb, r.id + 1);
    }
    s.fb.sort((a, b) => a.id - b.id);
    for (const [, v] of d.impressions ?? []) {
      const r = v as { id: number; key: string; ts: number };
      s.imp.push(r);
      s.nextImp = Math.max(s.nextImp, r.id + 1);
    }
    s.restoreDerived(d);
    for (const [k, v] of d.transfer ?? []) s.transfer.set(k, v as number);
  }

  /** Writes reach the backend in order; a failed write surfaces on the next flush(). */
  private write(fn: () => Promise<void>): void {
    this.changes++;
    this.queue = this.queue.then(fn);
  }
  private changes = 0;
  /** PLAYLIST-DELTA-001: goes up with every change to what is kept, so an answer worked out from it can be reused until then. */
  get version(): number {
    return this.changes;
  }
  flush(): Promise<void> {
    const q = this.queue;
    // A sync cursor or a tap arriving during a flush must still persist after
    // the queue it describes. Report this batch's error only to its caller.
    this.queue = q.catch(() => undefined);
    return q.then(() => undefined);
  }

  private async guard(incoming = 0): Promise<void> {
    if (!this.freeFloor || !this.opts.freeBytes) return;
    const free = await this.opts.freeBytes();
    if (free !== null && free - incoming < this.freeFloor) {
      throw new DiskFull(`only ${Math.floor(free / 1_000_000)} MB free; refusing to write`);
    }
  }

  // ---- settings ----
  get<T = unknown>(k: string, dflt?: T): T | undefined {
    return this.kv.has(k) ? (structuredClone(this.kv.get(k)) as T) : dflt;
  }
  /**
   * The stored value itself, for reading only (START-FAST-001). `get` hands out a fresh copy, which
   * for a large map read once per row was most of the time a list took to send. A caller of `peek`
   * must not change what it is given, nor hand any part of it on to something that might.
   */
  peek<T = unknown>(k: string): Readonly<T> | undefined {
    return this.kv.get(k) as Readonly<T> | undefined;
  }
  async put(k: string, v: unknown): Promise<void> {
    await this.guard();
    this.putNow(k, v);
  }
  private putNow(k: string, v: unknown): void {
    const c = structuredClone(v);
    this.kv.set(k, c);
    this.write(() => this.be.put('kv', k, c));
  }
  /**
   * QUEUE-GENRES-STALE-001: read-modify-write against the value as it is at the moment of writing, never an earlier
   * copy. `fn` runs after the disk check, in the same turn as the write, so nothing can change the value between the
   * read and the write. Return undefined to leave it as it is. A caller that read a value, awaited other work, then
   * put its old copy back would undo whatever happened meanwhile (a Clear brought the whole cleared queue back).
   */
  async update<T>(k: string, fn: (current: T | undefined) => T | undefined): Promise<boolean> {
    await this.guard();
    const next = fn(this.kv.has(k) ? (structuredClone(this.kv.get(k)) as T) : undefined);
    if (next === undefined) return false;
    const c = structuredClone(next);
    this.kv.set(k, c);
    this.write(() => this.be.put('kv', k, c));
    return true;
  }
  /** Publish related saved-list keys in memory only after their backend transaction commits. */
  async putBatch(entries: [string, unknown][]): Promise<void> {
    await this.guard();
    const copies = entries.map(([k, v]) => [k, structuredClone(v)] as [string, unknown]);
    const commit = this.queue.then(async () => {
      if (this.be.putMany) await this.be.putMany('kv', copies);
      else for (const [k, v] of copies) await this.be.put('kv', k, v);
      for (const [k, v] of copies) this.kv.set(k, v);
      this.changes++;
    });
    // The caller observes failure; a failed save must not poison later unrelated writes.
    this.queue = commit.then(() => undefined, () => undefined);
    await commit;
  }
  drop(k: string): void {
    this.kv.delete(k);
    this.write(() => this.be.del('kv', k));
  }

  // ---- seeds ----
  seeds(): Record<string, unknown>[] {
    return this.seedRows.map((r) => ({ ...structuredClone(r.track), emphasis: r.emphasis }));
  }
  async setSeeds(seeds: Record<string, unknown>[]): Promise<void> {
    await this.guard();
    this.replaceSeeds(seeds);
  }
  private replaceSeeds(seeds: Record<string, unknown>[]): void {
    const t = this.now();
    const rows = seeds.map((s, i) => {
      const { emphasis, ...body } = s;
      return { pos: i, key: String(s.key), track: structuredClone(body), emphasis: emphasis === undefined ? 1 : Number(emphasis), added: t };
    });
    this.seedRows = rows;
    this.write(async () => {
      await this.be.clear('seeds');
      if (rows.length && this.be.putMany) await this.be.putMany('seeds', rows.map(r => [r.key, r]));
      else for (const r of rows) await this.be.put('seeds', r.key, r);
    });
  }

  /** Check after any async quota check, then replace the whole linked view in
   * one turn. A user tap must never land between writing seeds and results. */
  async applyLinkedQueue(
    snapshot: { seeds: Record<string, unknown>[]; result: unknown; playlist: unknown } | null,
    library: string, accept: () => boolean,
  ) {
    await this.guard();
    if (!accept()) return false;
    this.replaceSeeds(snapshot?.seeds ?? []);
    if (snapshot?.result) this.putNow('last_result', snapshot.result);
    else this.drop('last_result');
    if (snapshot?.playlist) this.putNow('queue_playlist', snapshot.playlist);
    else this.drop('queue_playlist');
    if (snapshot) this.drop('hub_queue_empty');
    else this.putNow('hub_queue_empty', library);
    // Capture precisely what was accepted before returning control to the
    // next local edit, including the seed defaults applied by replaceSeeds.
    return {seeds:this.seeds(),result:this.peek('last_result')??null,playlist:this.peek('queue_playlist')??null};
  }

  // ---- feedback ----
  /** False when the event id was already recorded (deduplicated). */
  async addFeedback(eventId: string, key: string, kind: string, artist: string, track: Record<string, unknown> | null, listened: number | null, ts?: number, meta?: FeedbackMeta): Promise<boolean> {
    await this.guard();
    if (this.fbIds.has(eventId)) return false;
    const row = { id: this.nextFb++, event_id: eventId, key, kind, artist, track: track ? structuredClone(track) : null, listened, ts: ts || this.now(), ...(meta ? { schema: 2, ...meta } : {}) };
    this.fb.push(row);
    this.fbIds.add(eventId);
    this.write(() => this.be.put('feedback', String(row.id), row));
    return true;
  }
  feedback(): FeedbackRow[] {
    return structuredClone(this.fb.map(({ id: _id, ...r }) => r));
  }
  /** Synchronous read-only scans, like peek(). Never retain or mutate the rows. */
  feedbackView(): readonly Readonly<FeedbackRow>[] { return this.fb; }
  /** Startup only needs flags, not thousands of full track and genre objects. */
  feedbackFlags() {
    const state:Record<string,Record<string,boolean>>=Object.create(null);
    for(const row of this.fb)(state[row.key]??=Object.create(null))[row.kind]=true;
    return {state,events:this.fb.length};
  }
  /** A normal sync only needs new rows, not a second copy of the whole listening history. */
  feedbackDelta(known: ReadonlySet<string>): { present: Set<string>; events: FeedbackRow[] } {
    const present = new Set(this.fbIds);
    const events = this.fb.filter(r => !known.has(r.event_id)).map(({id: _id, ...r}) => structuredClone(r));
    return {present,events};
  }
  /** Import immutable events in bounded transactions, with one storage check
   * per batch. The backend preserves normal write ordering and deduplication. */
  async addSyncedEvents(events: readonly FeedbackRow[]): Promise<void> {
    for (let start = 0; start < events.length; start += 256) {
      await this.guard();
      const entries: [string, unknown][] = [];
      for (const e of events.slice(start,start + 256)) {
        if (this.fbIds.has(e.event_id)) continue;
        const {event_id,key,kind,artist,track,listened,ts,duration,coverage,medium,session,origin,confidence} = e;
        const row = {id:this.nextFb++,event_id,key,kind,artist,track:track ? structuredClone(track) : null,
          listened,ts:ts || this.now(),schema:2,duration,coverage,medium,session,origin,confidence};
        this.fb.push(row);
        this.fbIds.add(event_id);
        entries.push([String(row.id),row]);
      }
      if (entries.length) this.write(async () => {
        if (this.be.putMany) await this.be.putMany('feedback', entries);
        else for (const [key,value] of entries) await this.be.put('feedback',key,value);
      });
    }
  }
  hasFeedback(eventId: string): boolean {
    return this.fbIds.has(eventId);
  }
  hasImportedFeedback(key: string): boolean {
    return this.fb.some(row => row.key === key && String(row.origin ?? '').startsWith('import:'));
  }
  /** Replicate explicit removals (unlike, unsave, etc.) by immutable event ID. */
  dropSyncedEvents(ids: Set<string>): Set<string> {
    const orphaned = new Set<string>();
    this.fb = this.fb.filter(row => {
      if (!ids.has(row.event_id)) return true;
      if (String(row.origin ?? '').startsWith('import:')) orphaned.add(row.key);
      this.fbIds.delete(row.event_id);
      this.write(() => this.be.del('feedback', String(row.id)));
      return false;
    });
    if (orphaned.size) for (const row of this.fb) orphaned.delete(row.key);
    return orphaned;
  }
  /**
   * RADIO-TASTE-001: remove the one event a fuller report of the same listen replaces. Only that
   * event, and only when it is what the caller says it is; anything else is left alone.
   */
  replaceFeedback(eventId: string, match: { key: string; kind: string; medium: string; coverageBelow?: number }): { ts: number } | null {
    const row = this.fb.find((r) => r.event_id === eventId);
    if (!row || row.key !== match.key || row.kind !== match.kind || row.medium !== match.medium) return null;
    if (match.coverageBelow !== undefined && !((row.coverage ?? 0) < match.coverageBelow)) return null;
    this.fb = this.fb.filter((r) => r !== row);
    this.fbIds.delete(eventId);
    this.write(() => this.be.del('feedback', String(row.id)));
    return { ts: row.ts };
  }
  removeFeedback(key: string, kinds: string[]): number {
    const gone = this.fb.filter((r) => r.key === key && kinds.includes(r.kind));
    if (!gone.length) return 0;
    this.fb = this.fb.filter((r) => !gone.includes(r));
    for (const r of gone) {
      this.fbIds.delete(r.event_id);
      this.write(() => this.be.del('feedback', String(r.id)));
    }
    return gone.length;
  }

  // ---- impressions ----
  /**
   * IMPRESSION-HYGIENE-001: an impression is a SHOWING, not a render. The same row offered again within the
   * de-dupe window is the same showing (a re-render, a screen reopened a moment later), and anything past the kept
   * window is dropped as new rows arrive — it used to be pruned only once at start-up, so a long session's table
   * grew without bound.
   */
  async addImpressions(keys: string[], ts?: number): Promise<void> {
    await this.guard();
    const t = ts || this.now();
    const recent = new Map<string, number>();
    for (const r of this.imp) {
      const had = recent.get(r.key);
      if (had === undefined || r.ts > had) recent.set(r.key, r.ts);
    }
    for (const key of [...new Set(keys)]) {
      const last = recent.get(key);
      if (last !== undefined && t - last < IMPRESSION_DEDUPE_SECONDS && t >= last) continue;
      const row = { id: this.nextImp++, key, ts: t };
      this.imp.push(row);
      this.write(() => this.be.put('impressions', String(row.id), row));
    }
    this.expireImpressions(t - IMPRESSION_KEEP_SECONDS);
  }
  /** PROFILE-DATA-001: every kept impression, for the algorithm file. */
  impressionRows(): { key: string; ts: number }[] {
    return this.imp.map((r) => ({ key: r.key, ts: r.ts }));
  }
  /** PROFILE-DATA-001: impressions from a file; one already here (same song, same second) is skipped. Answers how many were added. */
  async addImpressionRows(rows: readonly { key: string; ts: number }[]): Promise<number> {
    if (!rows.length) return 0;
    await this.guard();
    const have = new Set(this.imp.map((r) => `${r.key}\u0000${r.ts}`));
    const keepFrom = this.now() - IMPRESSION_KEEP_SECONDS;
    let added = 0;
    for (const { key, ts } of rows) {
      const id = `${key}\u0000${ts}`;
      // One older than the keep window would only be expired again; it is not counted as brought in.
      if (ts < keepFrom || have.has(id)) continue;
      have.add(id);
      const row = { id: this.nextImp++, key, ts };
      this.imp.push(row);
      this.write(() => this.be.put('impressions', String(row.id), row));
      added += 1;
    }
    this.expireImpressions(this.now() - IMPRESSION_KEEP_SECONDS);
    return added;
  }
  impressions(since: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.imp) if (r.ts >= since) out[r.key] = (out[r.key] ?? 0) + 1;
    return out;
  }
  expireImpressions(before: number): number {
    const gone = this.imp.filter((r) => r.ts < before);
    this.imp = this.imp.filter((r) => r.ts >= before);
    for (const r of gone) this.write(() => this.be.del('impressions', String(r.id)));
    return gone.length;
  }

  // ---- cache ----
  cacheGet(k: string, allowStale = false): { value: unknown; created: number; stale: boolean } | null {
    const row = this.cache.get(k);
    if (!row) {
      this.cacheMisses++;
      return null;
    }
    const now = this.now();
    if (!Number.isFinite(row.expires) || (this.opts.freshOnly &&
      (!Number.isFinite(row.created) || row.created > now + 1 || row.expires <= now))) {
      // A malformed row is a miss, never a crash.
      this.cache.delete(k);
      this.write(() => this.be.del('cache', k));
      this.cacheMisses++;
      return null;
    }
    // Older builds kept empty provider pages for up to a day. Do not serve
    // these as stale fallback after a provider has had time to recover.
    const missed = ['search','related','recent'].includes(row.kind) && Array.isArray(row.v) && !row.v.length;
    if ((row.expires <= now && !allowStale) || (missed && now - row.created >= 60)) {
      this.cacheMisses++;
      return null;
    }
    row.accessed = now;
    this.cacheHits++;
    return { value: structuredClone(row.v), created: row.created, stale: row.expires <= now };
  }
  async cachePut(k: string, kind: string, value: unknown, ttl: number): Promise<void> {
    if (value === undefined || !Number.isFinite(ttl)) return;
    const size = JSON.stringify(value).length;
    await this.guard(size);
    const now = this.now();
    const row: CacheRow = { kind, format: viewFormat, v: structuredClone(value), size, created: now, expires: now + ttl, accessed: now };
    if (!validCache(row)) return;
    this.cache.set(k, row);
    this.write(() => this.be.put('cache', k, row));
    this.evict();
  }
  /**
   * START-FAST-001: what every start has to read back. `expired` rows are out of date (still kept as a
   * last resort for a failed request); `old` ones have been so for longer than `oldAfter` seconds.
   */
  cacheCensus(oldAfter = 30 * 24 * 3600): { rows: number; bytes: number; expired: number; old: number; kinds: string } {
    const now = this.now();
    const kinds = new Map<string, [rows: number, bytes: number]>();
    let bytes = 0, expired = 0, old = 0;
    for (const r of this.cache.values()) {
      bytes += r.size;
      const k = kinds.get(r.kind) ?? [0, 0];
      kinds.set(r.kind, [k[0] + 1, k[1] + r.size]);
      if (r.expires < now) expired++;
      if (r.expires < now - oldAfter) old++;
    }
    const top = [...kinds].sort((a, b) => b[1][0] - a[1][0]).slice(0, 5).map(([k, [n, b]]) => `${k} ${n} ${(b / 1e6).toFixed(1)}MB`).join(', ');
    return { rows: this.cache.size, bytes, expired, old, kinds: top };
  }
  /**
   * START-FAST-001: forget rows of these kinds that ran out more than `grace` seconds ago. Only for a
   * kind whose out-of-date rows are a last resort (a search answer, good for 15 minutes, re-used only
   * when the same search fails): other kinds are read on purpose after they run out. Every start reads
   * the whole table back, so what is never used again should not stay in it.
   */
  pruneCache(kinds: readonly string[], grace: number): number {
    const cut = this.now() - grace;
    const gone: string[] = [];
    for (const [k, r] of this.cache) if (kinds.includes(r.kind) && typeof r.expires === 'number' && r.expires < cut) gone.push(k);
    for (const k of gone) this.cache.delete(k);
    for (let i = 0; i < gone.length; i += 2000) {
      const part = gone.slice(i, i + 2000);
      this.write(async () => {
        if (this.be.delMany) await this.be.delMany('cache', part);
        else for (const k of part) await this.be.del('cache', k);
      });
    }
    return gone.length;
  }
  cacheBytes(): number {
    let n = 0;
    for (const r of this.cache.values()) n += r.size;
    for (const r of this.vectors.values()) n += r.v.length * 4;
    return n;
  }
  /** LRU-evict cache rows, then vectors, until recomputable data fits the budget. */
  evict(budget = this.cacheBudget): number {
    let total = this.cacheBytes();
    if (total <= budget) return 0;
    let removed = 0;
    const byAccess = <T extends { accessed: number }>(m: Map<string, T>) => [...m.entries()].sort((a, b) => a[1].accessed - b[1].accessed);
    for (const [k, r] of byAccess(this.cache)) {
      if (total <= budget) return removed;
      this.cache.delete(k);
      this.write(() => this.be.del('cache', k));
      total -= r.size;
      removed++;
    }
    for (const [k, r] of byAccess(this.vectors)) {
      if (total <= budget) return removed;
      this.vectors.delete(k);
      this.write(() => this.be.del('vectors', k));
      total -= r.v.length * 4;
      removed++;
    }
    return removed;
  }
  clearCache(): void {
    if (!this.loadedAll) this.clearedWhileLoading.add('cache');
    this.cache.clear();
    this.write(() => this.be.clear('cache'));
  }

  // ---- vectors ----
  vectorGet(rec: string, model: string, pre: string): Float32Array | null {
    const k = vkey(rec, model, pre);
    const row = this.vectors.get(k);
    if (!row) return null;
    row.accessed = this.now();
    return Float32Array.from(row.v.slice(0, row.dim));
  }
  async vectorPut(rec: string, model: string, pre: string, v: ArrayLike<number>, source: string): Promise<void> {
    await this.guard(v.length * 4);
    const t = this.now();
    const row: VectorRow = { dim: v.length, v: Array.from(v), source, created: t, accessed: t };
    const k = vkey(rec, model, pre);
    if (!validVector(row)) return;
    this.vectors.set(k, row);
    this.write(() => this.be.put('vectors', k, row));
    this.evict();
  }
  /** What this vector was made from ('deezer-preview-30s', 'local-full-song-…'), or null if there is none. */
  vectorSource(rec: string, model: string, pre: string): string | null {
    return this.vectors.get(vkey(rec, model, pre))?.source ?? null;
  }
  vectorCount(): number {
    return this.vectors.size;
  }

  // ---- transfer accounting ----
  /** `lane` (ALLOWANCE-ARCH-001) says what the bytes were for: asked for, playback or background work. */
  addTransfer(category: string, n: number, d: string = day(), lane?: string): void {
    if (n <= 0) return;
    const k = lane ? `${d}\u0000${category}\u0000${lane}` : `${d}\u0000${category}`;
    const total = (this.transfer.get(k) ?? 0) + n;
    this.transfer.set(k, total);
    this.write(() => this.be.put('transfer', k, total));
  }
  transferToday(d: string = day()): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, n] of this.transfer) {
      const [dd, cat] = k.split('\u0000');
      if (dd === d) out[cat!] = (out[cat!] ?? 0) + n;
    }
    return out;
  }
  /** Today's bytes by lane; bytes recorded without one (older versions) are 'other'. */
  transferLanes(d: string = day()): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, n] of this.transfer) {
      const [dd, , lane = 'other'] = k.split('\u0000');
      if (dd === d) out[lane] = (out[lane] ?? 0) + n;
    }
    return out;
  }
  /**
   * ALLOWANCE-REFRESH-001: forget what today spent, so the day's allowance is usable again at once
   * instead of at midnight. Other days are kept. Returns the bytes forgotten.
   */
  clearTransfer(d: string = day()): number {
    let cleared = 0;
    for (const [k, n] of [...this.transfer]) {
      if (k.split('\u0000')[0] !== d) continue;
      cleared += n;
      this.transfer.delete(k);
      this.write(() => this.be.del('transfer', k));
    }
    return cleared;
  }

  // ---- export / reset ----
  export(): Record<string, unknown> {
    return {
      format: 'airwave-discovery-export/1',
      exported: new Date(this.now() * 1000).toISOString().replace(/\.\d+Z$/, 'Z'),
      seeds: this.seeds(),
      settings: this.get('settings', {}),
      user_data: Object.fromEntries([...this.kv].filter(([key]) => !['last_pool', 'last_result', 'settings', 'hub_cursor_v1', 'hub_queue_clear', 'hub_queue_empty'].includes(key)).map(([key, value]) => [key, structuredClone(value)])),
      feedback: this.feedback(),
    };
  }
  reset(keepCache = true): void {
    this.seedRows = [];
    this.fb = [];
    this.fbIds.clear();
    this.imp = [];
    this.kv.clear();
    const clear: Table[] = ['seeds', 'feedback', 'impressions', 'kv'];
    if (!keepCache) {
      if (!this.loadedAll) { this.clearedWhileLoading.add('cache'); this.clearedWhileLoading.add('vectors'); }
      this.cache.clear();
      this.vectors.clear();
      clear.push('cache', 'vectors');
    }
    for (const t of clear) this.write(() => this.be.clear(t));
  }
  /** Forget what the ranking learned (plays, likes, dislikes, skips, impressions). Starting songs and settings stay. */
  resetTaste(): void {
    this.fb = [];
    this.fbIds.clear();
    this.imp = [];
    this.write(() => this.be.clear('feedback'));
    this.write(() => this.be.clear('impressions'));
  }
}
