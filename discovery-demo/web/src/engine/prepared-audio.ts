/** In-memory, session-only Docker playback. A server hit is permission to try
 * the range endpoint. Only a complete, playable response earns a local start. */
type Start = { src: string; bytes: number };
type Load = (url: string, signal: AbortSignal) => Promise<Start>;
const MiB = 1024 * 1024;
const MAX_FILE = 24 * MiB;
const MAX_BYTES = 192 * MiB;

export async function loadAudioFile(path: string, signal: AbortSignal): Promise<Start> {
  const response = await fetch(path, { signal, credentials:'same-origin', mode:'same-origin', cache:'no-store',
    redirect:'error', priority:'low' });
  const length = Number(response.headers.get('content-length'));
  if (response.status !== 200 || !Number.isSafeInteger(length) || length <= 0 || length > MAX_FILE) {
    void response.body?.cancel().catch(() => {});
    throw Error('Missing or oversized audio file');
  }
  const blob = await response.blob();
  if (blob.size !== length || signal.aborted) throw Error('Incomplete audio file');
  const src = URL.createObjectURL(blob);
  try {
    // Probe the same media stack that will own the deck. Reject HTML login
    // responses, unsupported formats and files with no decodable first frame.
    await new Promise<void>((resolve, reject) => {
      const probe = new Audio();
      const finish = (ok: boolean) => {
        probe.onloadeddata = probe.onerror = null;
        signal.removeEventListener('abort', abort);
        probe.removeAttribute('src');
        probe.load();
        if (ok) resolve(); else reject(Error('Unplayable audio'));
      };
      const abort = () => finish(false);
      signal.addEventListener('abort', abort, { once: true });
      probe.onloadeddata = () => finish(probe.readyState >= 2);
      probe.onerror = abort;
      probe.preload = 'auto';
      probe.src = src;
    });
    return { src, bytes: blob.size };
  } catch (error) {
    URL.revokeObjectURL(src);
    throw error;
  }
}

export class PreparedAudio {
  private held = new Map<string, Start>();
  private pending = new Map<string, AbortController>();
  private failures = new Map<string, { count: number; after: number }>();
  private wanted = new Set<string>();
  private readonly history = new Set<string>();
  private selected?: string | null;
  private listeners = new Set<() => void>();
  private retry?: ReturnType<typeof setTimeout>;
  private scope = '';
  private limit = MAX_BYTES;
  private bytes = 0;

  constructor(private readonly load: Load, private readonly current: () => string) {}

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  get(url: string): string | null {
    return this.scope && this.scope === this.current() ? this.held.get(url)?.src ?? null : null;
  }

  // Parallel fills retain their places across polling and queue reordering.
  // Move ownership to the new plan before aborting any obsolete request.
  plan(urls: readonly string[], gb: number, playing?: string | null) {
    const scope = this.current();
    const reset = scope !== this.scope;
    const oldLimit = this.limit;
    const priorHead = this.wanted.values().next().value;
    this.scope = scope;
    this.limit = Math.min(MAX_BYTES, Math.max(0, gb * 1024 * MiB));
    this.wanted = new Set(scope && this.limit ? urls : []);
    if (reset || !this.wanted.size) this.history.clear();
    else if (this.selected && this.selected !== playing && this.held.has(this.selected)) {
      this.history.delete(this.selected);
      this.history.add(this.selected);
      while (this.history.size > 16) this.history.delete(this.history.values().next().value!);
    }
    this.selected = playing;
    for (const url of this.wanted) this.history.delete(url);
    // Never start a second full-file request behind a foreground stream.
    if (playing && (reset || !this.held.has(playing))) this.wanted.delete(playing);
    for (const [url, ctrl] of this.pending) if (reset || !this.wanted.has(url)) {
      this.pending.delete(url);
      ctrl.abort();
    }
    for (const [url, failure] of this.failures) {
      if (reset || !this.wanted.has(url) || (!failure.count &&
          (oldLimit < this.limit || priorHead !== this.wanted.values().next().value))) this.failures.delete(url);
    }
    const before = this.bytes;
    for (const url of this.held.keys()) if (reset || (!this.wanted.has(url) && !this.history.has(url))) {
      this.release(url);
    }
    this.makeRoom(0);
    for (const url of [...this.wanted].reverse()) {
      if (this.bytes <= this.limit) break;
      this.release(url);
    }
    if (this.bytes < before) {
      for (const [url, f] of this.failures) if (!f.count) this.failures.delete(url);
      this.notify();
    }
    this.pump();
  }

  private release(url: string) {
    const entry = this.held.get(url);
    if (!entry) return;
    this.bytes -= entry.bytes;
    this.history.delete(url);
    this.held.delete(url);
    URL.revokeObjectURL(entry.src);
  }

  private makeRoom(bytes: number, incoming?: string) {
    if (bytes > this.limit) return;
    for (const url of this.history) {
      if (this.bytes + bytes <= this.limit) break;
      this.release(url);
    }
    // Completion order must not decide which songs survive a tight budget.
    // Only displace less urgent files, and only if the result would fit.
    if (!incoming || this.bytes + bytes <= this.limit) return;
    const evict: string[] = [];
    let remaining = this.bytes + bytes;
    for (const url of [...this.wanted].reverse()) {
      if (url === incoming) break;
      const file = this.held.get(url);
      if (!file || url === this.selected) continue;
      remaining -= file.bytes;
      evict.push(url);
      if (remaining <= this.limit) {
        for (const key of evict) {
          this.release(key);
          this.failures.set(key, {count:0, after:Infinity});
        }
        return;
      }
    }
  }

  invalidate(url: string) {
    this.pending.get(url)?.abort();
    this.pending.delete(url);
    this.wanted.delete(url);
    this.failures.delete(url);
    if (this.held.has(url)) {
      this.release(url);
      for (const [key, failure] of this.failures) if (!failure.count) this.failures.delete(key);
      this.notify();
    }
    this.pump();
  }

  online() {
    for (const [key, failure] of this.failures) if (failure.count) this.failures.delete(key);
    this.pump();
  }

  private notify() { for (const fn of this.listeners) fn(); }

  private pump() {
    clearTimeout(this.retry);
    if (!this.scope || this.current() !== this.scope) return;
    let next = Infinity;
    let later = this.held.size - this.history.size;
    for (const url of this.wanted) {
      if (this.pending.size >= 2) break;
      if (this.held.has(url)) { later--; continue; }
      if (this.pending.has(url)) continue;
      if (this.bytes >= this.limit && !this.history.size && !later) break;
      const failure = this.failures.get(url);
      // A full window must not cause a speculative fetch of every later file.
      if (failure?.count === 0) break;
      if (failure && failure.after > Date.now()) {
        next = Math.min(next, failure.after);
        continue;
      }
      const controller = new AbortController();
      this.pending.set(url, controller);
      void this.fill(url, controller);
    }
    if (Number.isFinite(next)) this.retry = setTimeout(() => this.pump(), Math.max(0, next - Date.now()));
  }

  private async fill(url: string, controller: AbortController) {
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const file = await this.load(url, controller.signal);
      if (this.pending.get(url) === controller && !controller.signal.aborted && this.current() === this.scope) {
        this.makeRoom(file.bytes, url);
      }
      if (this.pending.get(url) !== controller || controller.signal.aborted ||
          this.current() !== this.scope || this.bytes + file.bytes > this.limit) {
        URL.revokeObjectURL(file.src);
        if (this.pending.get(url) === controller) this.failures.set(url, { count: 0, after: Infinity });
        return;
      }
      this.failures.delete(url);
      this.bytes += file.bytes;
      this.held.set(url, file);
      this.notify();
    } catch {
      if (this.pending.get(url) === controller) {
        const count = (this.failures.get(url)?.count ?? 0) + 1;
        this.failures.set(url, { count, after: Date.now() + ([5000, 30000][count-1] ?? Infinity) });
      }
    } finally {
      clearTimeout(timeout);
      if (this.pending.get(url) === controller) {
        this.pending.delete(url);
        this.pump();
      }
    }
  }
}
