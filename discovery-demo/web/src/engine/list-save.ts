/**
 * LIST-SAVE-FOLDER-001. Owner: "add an option to quick download entire saved playlist / album and
 * download into seperated folder for just those tracks". One press asks for every song of a saved list
 * or album; as each finishes it is put in that list's own folder (the shell numbers it by its place in
 * the list), so the folder fills while the rest download and nothing depends on the evictable cache.
 * The run ends when every song is in, or every song still missing has been given up on; the count and
 * the folder are remembered so the button still knows after a restart.
 */
import type { Track } from '../api';
import type { QueueCacheStatus } from './queue-preload';

export type SaveKind = 'album' | 'list';
export interface SaveSong { url: string; title: string; artist: string; n: number; key?:string }
export interface SaveDeps {
  downloadAll(tracks: readonly Track[]): void;
  readyUrl(t: Track): string | null;
  snapshot(tracks: readonly Track[]): QueueCacheStatus;
  subscribe(fn: () => void): () => void;
  save(kind: SaveKind, name: string, songs: SaveSong[], total: number, library?:string): Promise<{ held: number; total: number; folder: string }>;
  open(kind: SaveKind, name: string): Promise<{ ok: boolean; folder: string }>;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | undefined;
}
export interface SaveState {
  phase: 'idle' | 'running' | 'done';
  held: number;
  total: number;
  folder: string | null;
  /** Songs the run gave up on (no full version found, or the downloader failed). */
  missing: number;
  error: string | null;
}

const STORE = 'airwave.folder-saves.v1';
const idOf = (kind: SaveKind, name: string) => `${kind}:${name}`;

interface Run {
  kind: SaveKind;
  name: string;
  tracks: readonly Track[];
  sent: Set<string>;
  /** Songs (by key) the shell has put in the folder. */
  keys: Set<string>;
  busy: boolean;
  again: boolean;
  retries: number;
  timer?: ReturnType<typeof setTimeout> | undefined;
  state: SaveState;
  stop: () => void;
}

export class FolderSaves {
  private readonly runs = new Map<string, Run>();
  private readonly listeners = new Set<() => void>();
  private remembered!: Record<string, { held: number; total: number; folder: string; keys?: string[] }>;

  private destination = '';
  private get storageKey() { return this.destination ? STORE + '.' + this.destination : STORE; }
  constructor(private readonly deps: SaveDeps) {
    this.load();
  }

  setDestination(id: string) {
    if (this.destination === id) return;
    for (const run of this.runs.values()) run.stop();
    this.runs.clear();
    this.destination = id;
    this.load();
    this.emit();
  }

  private load() {
    try { this.remembered = JSON.parse(this.deps.storage?.getItem(this.storageKey) ?? '{}') ?? {}; } catch { this.remembered = {}; }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** What the button shows for this list: a run in progress, or what is already in its folder. */
  state(kind: SaveKind, name: string, total: number): SaveState {
    const run = this.runs.get(idOf(kind, name));
    if (run) return run.state;
    const r = this.remembered[idOf(kind, name)];
    return { phase: r && r.held >= total && total > 0 ? 'done' : 'idle', held: r?.held ?? 0, total, folder: r?.folder ?? null, missing: 0, error: null };
  }

  start(kind: SaveKind, name: string, tracks: readonly Track[]): void {
    const id = idOf(kind, name);
    const existing = this.runs.get(id);
    if ((existing?.state.phase === 'running' && existing.timer === undefined) || !tracks.length) return;
    this.runs.get(id)?.stop();
    const before = this.remembered[id];
    const run: Run = {
      kind, name, tracks, sent: new Set(), keys: new Set(before?.keys ?? []), busy: false, again: false, retries: 0, stop: () => {},
      state: { phase: 'running', held: before?.held ?? 0, total: tracks.length, folder: before?.folder ?? null, missing: 0, error: null },
    };
    this.runs.set(id, run);
    const unsubscribe = this.deps.subscribe(() => void this.step(run));
    run.stop = () => { clearTimeout(run.timer); unsubscribe(); };
    // LIST-FOLDER-002 (owner, 2026-11-19): "download the missing songs, dont re download music". A song
    // already in the list's folder is not asked for again, even after the cache has let its copy go.
    const inFolder = new Set(before?.keys ?? []);
    const missing = tracks.filter((t) => !inFolder.has(t.key));
    if (missing.length) this.deps.downloadAll(missing);
    this.emit();
    void this.step(run);
  }

  async open(kind: SaveKind, name: string): Promise<{ ok: boolean; folder: string }> {
    return this.deps.open(kind, name);
  }

  private async step(run: Run): Promise<void> {
    if (run.state.phase !== 'running' || run.timer !== undefined || this.runs.get(idOf(run.kind,run.name)) !== run) return;
    if (run.busy) { run.again = true; return; }
    const songs = run.tracks.flatMap((t, i) => {
      const url = this.deps.readyUrl(t);
      return url ? [{ url, title: t.title, artist: t.artists?.[0] ?? t.artist ?? '', n: i + 1, key: t.key }] : [];
    });
    const fresh = songs.some((s) => !run.sent.has(s.url));
    if (fresh) {
      run.busy = true;
      try {
        const r = this.destination
          ? await this.deps.save(run.kind, run.name, songs, run.tracks.length, this.destination)
          : await this.deps.save(run.kind, run.name, songs.map(({ key: _k, ...s }) => s), run.tracks.length);
        if (this.runs.get(idOf(run.kind, run.name)) !== run) return;
        if (this.destination && r.held < songs.length) throw new Error('Some songs were unavailable. Retry the folder save.');
        for (const s of songs) { run.sent.add(s.url); run.keys.add(s.key); }
        run.state = { ...run.state, held: r.held, folder: r.folder, error: null };
        run.retries = 0;
        this.remember(run);
      } catch (e) {
        if (this.runs.get(idOf(run.kind,run.name)) !== run) return;
        const error = e instanceof Error ? e.message : 'The folder could not be written.';
        run.state = { ...run.state, error };
        // A completed transfer may never emit another queue event. Only retry
        // recoverable writes, pinned to the same run and signed-in destination.
        const delay = [2000, 10_000, 60_000][run.retries];
        if (delay !== undefined && /timed? ?out|network|fetch failed|failed to fetch|connection|temporar(?:y|ily)|server unavailable|some songs were unavailable|\b50[0234]\b/i.test(error)) {
          run.retries++;
          run.again = false;
          run.timer = setTimeout(() => { run.timer = undefined; void this.step(run); }, delay);
          this.emit();
          return;
        }
        if (this.destination || error.includes('Saved music limit reached') || delay === undefined) {
          run.stop();
          run.state = { ...run.state, phase: 'done', missing: run.tracks.length - run.state.held };
          this.emit();
          return;
        }
      } finally {
        run.busy = false;
      }
      this.emit();
      if (run.again) { run.again = false; return this.step(run); }
    }
    // Over when every song is in the folder, or every song not in it has been given up on.
    const snap = this.deps.snapshot(run.tracks);
    const settled = snap.ready + snap.failed >= snap.total && snap.retrying === 0 && snap.active === 0;
    const waiting = run.tracks.filter((t) => !run.keys.has(t.key));
    const rest = waiting.length < run.tracks.length ? this.deps.snapshot(waiting) : snap;
    const restSettled = rest.ready + rest.failed >= rest.total && rest.retrying === 0 && rest.active === 0;
    if (run.state.held >= run.tracks.length || !waiting.length || (settled && run.sent.size >= snap.ready) || (restSettled && waiting.every((t) => !this.deps.readyUrl(t) || run.sent.has(this.deps.readyUrl(t)!))) || snap.blocked) {
      run.stop();
      run.state = { ...run.state, phase: 'done', missing: Math.max(0, run.tracks.length - run.state.held) };
      this.emit();
    }
  }

  private remember(run: Run): void {
    if (!run.state.folder) return;
    this.remembered[idOf(run.kind, run.name)] = { held: run.state.held, total: run.tracks.length, folder: run.state.folder, keys: [...run.keys] };
    try { this.deps.storage?.setItem(this.storageKey, JSON.stringify(this.remembered)); } catch { /* storage full: the run still works */ }
  }

  private emit(): void { for (const f of this.listeners) f(); }
}

/** An album's folder is named "artist - album", so two albums with one title never share a folder. */
export const albumFolderName = (title: string, artist: string): string => (artist ? `${artist} - ${title}` : title);
