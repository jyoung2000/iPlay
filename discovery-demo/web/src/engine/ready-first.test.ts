// @vitest-environment happy-dom
/**
 * READY-FIRST-001 (owner, 2026-12-07): "preloaded songs should have blue playbuttons at first and play buttons
 * should be able to live ajax update from white to blue when download is fully done".
 *
 * The page keeps a memory of the links the shell last held and starts those rows blue, then still asks the shell
 * about every one of them: a file that has since gone loses its colour, a lookup that failed changes nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import { LocalLibrary, POLL_MS, type LocalApi } from './local-audio';
import { READY_MEMO_KEY, READY_MEMO_MAX, ReadyMemo } from './ready-memo';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** A modified localStorage that counts writes and hands back the stored record. */
function memoryStore(rows: unknown = []) {
  const cells = new Map<string, string>([[READY_MEMO_KEY, JSON.stringify(rows)]]);
  const writes: string[] = [];
  return {
    writes,
    getItem: (k: string) => cells.get(k) ?? null,
    setItem: (k: string, v: string) => { writes.push(k); cells.set(k, v); },
    stored: (): string[] => JSON.parse(cells.get(READY_MEMO_KEY) ?? '[]') as string[],
  };
}

/** A shell that answers the read-only batch lookup for whichever links we name, and nothing else. */
function shell(here: (url: string, n: number) => boolean) {
  let asked = 0;
  const batch: string[][] = [];
  const api: LocalApi = {
    local: vi.fn(async () => ({ file: null, running: false, error: null })),
    localBatch: vi.fn(async (urls: string[]) => {
      batch.push(urls);
      const items: Record<string, { cached: boolean; kept: boolean }> = {};
      for (const url of urls) { const present = here(url, asked++); items[url] = { cached: present, kept: false }; }
      return { items };
    }),
    start: vi.fn(async () => ({})),
  };
  return { api, batch };
}

describe('READY-FIRST-001: the links the shell held are blue before it answers', () => {
  it('shows a remembered link as ready without asking anything, so the first paint is blue', () => {
    const store = memoryStore(['https://music.youtube.com/watch?v=remembered']);
    const memo = new ReadyMemo(store);
    const { api } = shell(() => true);
    const library = new LocalLibrary(api, memo);
    expect(library.status('https://music.youtube.com/watch?v=remembered')).toBe('ready');
    expect(api.localBatch).not.toHaveBeenCalled();
    expect(api.local).not.toHaveBeenCalled();
  });

  it('still asks the shell about every remembered link, and takes the colour away when the file has gone', async () => {
    const url = 'https://music.youtube.com/watch?v=evicted-since';
    const store = memoryStore([url]);
    const memo = new ReadyMemo(store);
    const { api, batch } = shell(() => false);
    const library = new LocalLibrary(api, memo);
    const seen: string[] = [];
    library.subscribe(() => seen.push(library.status(url)));
    library.observe([url]);
    await tick();
    expect(batch.flat()).toContain(url);
    expect(library.status(url)).toBe('missing');
    expect(memo.has(url)).toBe(false);
    expect(store.stored()).not.toContain(url);
    expect(seen.at(-1)).toBe('missing');
  });

  it('remembers a link the shell confirms now, for the next launch', async () => {
    const url = 'https://music.youtube.com/watch?v=confirmed';
    const store = memoryStore();
    const memo = new ReadyMemo(store);
    const { api } = shell(() => true);
    const library = new LocalLibrary(api, memo);
    library.subscribe(() => undefined);
    library.observe([url]);
    await tick();
    expect(library.status(url)).toBe('ready');
    expect(memo.has(url)).toBe(true);
    expect(store.stored()).toContain(url);
  });

  it('does not remember a link the shell has never called present', async () => {
    const store = memoryStore();
    const memo = new ReadyMemo(store);
    const { api } = shell(() => false);
    const library = new LocalLibrary(api, memo);
    library.subscribe(() => undefined);
    library.observe(['https://music.youtube.com/watch?v=absent']);
    await tick();
    expect(memo.has('https://music.youtube.com/watch?v=absent')).toBe(false);
    expect(store.stored()).toEqual([]);
  });

  it('keeps the memory when a lookup fails: an unanswered shell is not evidence of absence', async () => {
    const url = 'https://music.youtube.com/watch?v=offline';
    const store = memoryStore([url]);
    const memo = new ReadyMemo(store);
    const api: LocalApi = { local: vi.fn(async () => { throw new Error('the downloader did not answer'); }), start: vi.fn(async () => ({})) };
    const library = new LocalLibrary(api, memo);
    await library.refresh(url);
    expect({ after: library.status(url), asked: (api.local as unknown as { mock: { calls: unknown[] } }).mock.calls.length, remembered: memo.has(url) })
      .toEqual({ after: 'missing', asked: 1, remembered: true });
  });

  it('processes a 1,020-link service confirmation with bounded reads and at most one write', () => {
    const store = memoryStore();
    const reads = vi.spyOn(store, 'getItem');
    const library = new LocalLibrary(shell(() => true).api, new ReadyMemo(store));
    const links = Array.from({ length: 1020 }, (_, i) => `https://music.youtube.com/watch?v=batch${i}`);
    library.markReadyMany(links);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(4);
    expect(store.writes).toHaveLength(1);
    expect(store.stored()).toEqual(links);
    reads.mockClear();
    library.markReadyMany(links);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(4);
    expect(store.writes).toHaveLength(1);
    const docker = new LocalLibrary(shell(() => true).api, new ReadyMemo(store), true);
    docker.markReadyMany(['https://music.youtube.com/watch?v=dockeronly']);
    expect(store.writes).toHaveLength(1);
  });

  it('notes a link another shell component reports present, and stores it for the next launch', async () => {
    const url = 'https://music.youtube.com/watch?v=service-says-ready';
    const store = memoryStore();
    const memo = new ReadyMemo(store);
    const library = new LocalLibrary({ local: vi.fn(), start: vi.fn() } as unknown as LocalApi, memo);
    library.markReady(url);
    expect(library.status(url)).toBe('ready');
    expect(memo.has(url)).toBe(true);
    expect(store.stored()).toContain(url);
  });

  it('turns a row blue the moment an explicit refresh finds the file (the live update)', async () => {
    const url = 'https://music.youtube.com/watch?v=just-finished';
    const store = memoryStore();
    const memo = new ReadyMemo(store);
    const api: LocalApi = {
      local: vi.fn(async () => ({ file: { name: 'song.opus', path: 'C:/Music/song.opus', url, bytes: 12 }, running: false, error: null })),
      start: vi.fn(async () => ({})),
    };
    const library = new LocalLibrary(api, memo);
    expect(library.status(url)).toBe('unknown');
    await library.refresh(url);
    expect(library.status(url)).toBe('ready');
    expect(memo.has(url)).toBe(true);
    expect(store.stored()).toContain(url);
  });

  it('revalidates a remembered link through the ordinary poll when the shell has no batch lookup', async () => {
    const url = 'https://music.youtube.com/watch?v=legacy-shell';
    const store = memoryStore([url]);
    const memo = new ReadyMemo(store);
    const api: LocalApi = { local: vi.fn(async () => ({ file: null, running: false, error: null })), start: vi.fn(async () => ({})) };
    const library = new LocalLibrary(api, memo);
    expect(library.status(url)).toBe('ready');
    vi.useFakeTimers();
    try {
      library.subscribe(() => undefined);
      // The ordinary revalidation cadence is what a shell without the read-only batch lookup relies on.
      await vi.advanceTimersByTimeAsync(POLL_MS + 500);
    } finally { vi.useRealTimers(); }
    expect(api.local).toHaveBeenCalledWith(url);
    expect(library.status(url)).toBe('missing');
    expect(memo.has(url)).toBe(false);
  });
});

describe('the memory itself', () => {
  it('writes once per round of answers, not once per link', async () => {
    const store = memoryStore();
    const memo = new ReadyMemo(store);
    const { api } = shell(() => true);
    const library = new LocalLibrary(api, memo);
    library.subscribe(() => undefined);
    library.observe(Array.from({ length: 150 }, (_, i) => `https://music.youtube.com/watch?v=song${i}`));
    await tick(60);
    expect(memo.size()).toBe(150);
    expect(store.writes.length).toBeLessThan(6);
  });

  it('drops the oldest links at the cap, and ignores a damaged or oversized record', () => {
    const store = memoryStore();
    const memo = new ReadyMemo(store);
    for (let i = 0; i < READY_MEMO_MAX + 5; i++) memo.remember(`https://music.youtube.com/watch?v=${i}`);
    memo.save();
    expect(memo.size()).toBe(READY_MEMO_MAX);
    expect(memo.has('https://music.youtube.com/watch?v=0')).toBe(false);
    expect(memo.has(`https://music.youtube.com/watch?v=${READY_MEMO_MAX + 4}`)).toBe(true);
    memo.remember('x'.repeat(1000));
    expect(memo.size()).toBe(READY_MEMO_MAX);
    const damaged = new ReadyMemo({ getItem: () => '{not json', setItem: () => undefined });
    expect(damaged.size()).toBe(0);
    const hostile = new ReadyMemo({ getItem: () => '["", 5, null, "https://music.youtube.com/watch?v=ok"]', setItem: () => undefined });
    expect(hostile.keys()).toEqual(['https://music.youtube.com/watch?v=ok']);
  });
});
