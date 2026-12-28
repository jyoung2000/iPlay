/**
 * READY-FIRST-001 (owner, 2026-12-07): "preloaded songs should have blue playbuttons at first".
 *
 * Whether the shell holds a link is only ever the shell's answer, and that answer takes a moment — a
 * batch round trip in the Windows app, the service's first index of the queue on the phone. Until it
 * arrives every row is an outline, so at every launch the queue looked as if nothing was on the device
 * even though those files were already there. This is the page's own memory of the links the shell last
 * held, keyed exactly as the shells index them (by link). Rows start blue from it and the shell's next
 * answer for that link either keeps them blue or takes the colour away.
 *
 * A hint, never a claim: an unanswered or failed lookup changes nothing, and the memory is written only
 * for links a shell has itself called present.
 */
export const READY_MEMO_KEY = 'jplay.ready-links.v1';
/** A long queue is 750 songs; a handful of years of listening is still far below this. */
export const READY_MEMO_MAX = 5000;
/** Longest link worth remembering; anything longer is not a link these shells index. */
export const READY_URL_MAX = 600;

type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;

/** localStorage, or nothing at all in private mode / a shell without it. */
export const pageStorage = (): StoragePort | undefined => {
  try { return typeof window === 'undefined' ? undefined : window.localStorage; } catch { return undefined; }
};

export class ReadyMemo {
  private links: Set<string> | null = null;
  /** The stored record the set was built from, so a record written after the first read is still seen. */
  private raw: string | null = null;
  private dirty = false;

  constructor(private readonly storage: StoragePort | undefined = pageStorage()) {}

  private read(): Set<string> {
    // No storage at all (a page without localStorage): the set in memory is the whole record.
    if (!this.storage) return (this.links ??= new Set());
    let raw = '[]';
    try { raw = this.storage?.getItem(READY_MEMO_KEY) ?? '[]'; } catch { raw = '[]'; }
    if (this.links && raw === this.raw) return this.links;
    const found = new Set<string>();
    try {
      const rows: unknown = JSON.parse(raw);
      if (Array.isArray(rows)) {
        for (const row of rows.slice(-READY_MEMO_MAX)) {
          if (typeof row === 'string' && row && row.length <= READY_URL_MAX) found.add(row);
        }
      }
    } catch { /* a damaged record is no record */ }
    this.raw = raw;
    return (this.links = found);
  }

  has(url: string): boolean { return this.read().has(url); }
  keys(): readonly string[] { return [...this.read()]; }
  size(): number { return this.read().size; }

  /** Oldest first, so a set at the cap drops the links least recently confirmed present. */
  remember(url: string): void { this.rememberMany([url]); }

  /** INPUT-FIRST-001: take one fresh storage view per synchronous batch.
   * Another page can still update the record between batches. */
  rememberMany(urls: readonly string[]): void {
    if (!urls.length) return;
    const links = this.read();
    for (const url of urls) {
      if (!url || url.length > READY_URL_MAX || links.has(url)) continue;
      links.add(url);
      while (links.size > READY_MEMO_MAX) links.delete(links.keys().next().value!);
      this.dirty = true;
    }
  }

  forget(url: string): void { if (this.read().delete(url)) this.dirty = true; }

  /** One write per round of answers, not one per link: a steady-state revalidation writes nothing. */
  save(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const text = JSON.stringify([...this.read()]);
    try { this.storage?.setItem(READY_MEMO_KEY, text); this.raw = text; }
    catch { /* no room: it still holds for this session */ }
  }

  /** Tests only. */
  clear(): void { this.read().clear(); this.dirty = true; this.save(); }
}

/** The one memory the app shares; tests build their own. */
export const readyMemo = new ReadyMemo();
