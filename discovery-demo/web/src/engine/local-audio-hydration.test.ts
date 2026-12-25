import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalLibrary, POLL_MS, type LocalApi } from './local-audio';
import { ReadyMemo } from './ready-memo';
import { QueuePreloader } from './queue-preload';
import type { Track } from '../api';

/**
 * READY-FIRST-001: every case here gets its own link memory. The app has one for the whole page, but a test
 * must not inherit the links an earlier case in the same file remembered through the shared one.
 */
const freshLibrary = (api: ConstructorParameters<typeof LocalLibrary>[0]) => new LocalLibrary(api, new ReadyMemo());


beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const absent = async () => ({ file: null, running: false });
const answer = (urls: string[]) => ({ items: Object.fromEntries(urls.map(url => [url, { cached: Number(url.split(':')[1]) < 287, kept: false }])) });

it('hydrates 747 restored URLs in eight serial <=100 lookups before the first poll, notifying per batch', async () => {
  const local = vi.fn(absent), start = vi.fn(), changed = vi.fn();
  let active = 0, peak = 0;
  const localBatch = vi.fn(async (urls: string[]) => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    return answer(urls);
  });
  const library = freshLibrary({ local, start, localBatch } as LocalApi);
  const off = library.subscribe(changed);
  const urls = Array.from({ length: 747 }, (_, i) => `song:${i}`);
  library.observe([...urls, ...urls]);
  await vi.advanceTimersByTimeAsync(100);
  expect(localBatch).toHaveBeenCalledTimes(8);
  expect(localBatch.mock.calls.every(([batch]) => batch.length <= 100)).toBe(true);
  expect(localBatch.mock.calls.flatMap(([batch]) => batch)).toEqual(urls);
  expect(peak).toBe(1);
  expect(urls.filter(url => library.status(url) === 'ready')).toHaveLength(287);
  expect(changed.mock.calls.length).toBeLessThanOrEqual(8);
  expect(local).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  off();

  // Same fixture through the legacy path: no answers until 3s, then only 12.
  // Above: all 287 existing files in 100ms fake time with 10ms batch replies.
  // This measures status hydration, NOT download speed.
  const legacyLocal = vi.fn(async (url: string) => ({ file: Number(url.slice(5)) < 287 ? { name: url, bytes: 1 } : null, running: false }));
  const legacy = freshLibrary({ local: legacyLocal, start });
  const offLegacy = legacy.subscribe(() => {});
  legacy.observe(urls);
  await vi.advanceTimersByTimeAsync(100);
  expect(legacyLocal).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(POLL_MS - 100);
  expect(legacyLocal).toHaveBeenCalledTimes(12);
  expect(urls.filter(url => legacy.status(url) === 'ready')).toHaveLength(12);
  offLegacy();
});

it('a suspended Docker guest recovers through batches and keeps confirmed audio until an actual miss', async () => {
  const local = vi.fn(absent).mockRejectedValueOnce(new Error('The downloader did not answer.'));
  const localBatch = vi.fn(async (urls:string[])=>answer(urls)).mockRejectedValueOnce(new Error('Music server unavailable'));
  const start = vi.fn();
  const library = new LocalLibrary({local,localBatch,start},new ReadyMemo(),true);
  const off = library.subscribe(()=>{});
  library.observe(Array.from({length:20},(_,i)=>'song:'+i));
  await vi.advanceTimersByTimeAsync(20);
  expect(library.status('song:0')).toBe('unknown');
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(localBatch).toHaveBeenCalledTimes(2);
  expect(local).not.toHaveBeenCalled();
  expect(library.status('song:0')).toBe('ready');
  await library.ensure('song:0','Selected',true);
  expect(library.status('song:0')).toBe('ready');
  expect(start).not.toHaveBeenCalled();
  await library.refresh('song:0');
  expect(library.status('song:0')).toBe('missing');
  off();
});

it('hydrates the current Docker queue before the first poll without replaying old browser downloads', async () => {
  const memo = new ReadyMemo();
  for (let i = 0; i < 2000; i++) memo.remember('old:' + i);
  const urls = Array.from({ length: 210 }, (_, i) => 'song:' + i);
  const localBatch = vi.fn(async (links: string[]) => answer(links));
  const local = vi.fn(absent);
  const library = new LocalLibrary({ local, localBatch, start: vi.fn() }, memo, true);
  const off = library.subscribe(() => {});
  library.observe([...urls, 'imported:android-only']);
  await vi.advanceTimersByTimeAsync(100);
  expect(localBatch.mock.calls.map(([links]) => links.length)).toEqual([100, 100, 10]);
  expect(localBatch.mock.calls.flatMap(([links]) => links)).toEqual(urls);
  expect(urls.every(url => library.verified(url))).toBe(true);
  expect(memo.has('song:0')).toBe(false);
  library.protect(['song:208', 'song:209']);
  await vi.advanceTimersByTimeAsync(POLL_MS * 6);
  const polls = localBatch.mock.calls.slice(3).map(([links]) => links);
  expect(polls).toHaveLength(6);
  for (const links of polls) {
    expect(links.length).toBeLessThanOrEqual(40);
    expect(links).toEqual(expect.arrayContaining(['song:208', 'song:209']));
  }
  expect(new Set(polls.flat())).toEqual(new Set(urls));
  expect(local).not.toHaveBeenCalled();
  off();
});

it('does not let a slower positive hydration overwrite a newer confirmed miss', async () => {
  let reply!: (value: ReturnType<typeof answer>) => void;
  const batch = vi.fn(async (links: string[]) => answer(links))
    .mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
    .mockResolvedValueOnce({items:{'song:0':{cached:false,kept:false}}});
  const library = new LocalLibrary({ local: absent, localBatch: batch, start: vi.fn() }, new ReadyMemo(), true);
  library.invalidate('song:0');
  const older = library.checkHeld(['song:0']);
  await library.checkHeld(['song:0']);
  reply(answer(['song:0']));
  await older;
  expect(library.status('song:0')).toBe('missing');
});

it('requires a confirmed media miss and a current player selection before invalidation', async () => {
  const local = vi.fn(absent)
    .mockRejectedValueOnce(new Error('Network unavailable'))
    .mockResolvedValueOnce({file:null,running:true});
  const library = new LocalLibrary({ local, localBatch: async links => answer(links), start: vi.fn() }, new ReadyMemo(), true);
  const changed = vi.fn();
  const off = library.subscribe(changed);
  library.acceptServerFiles(['song:0']);
  expect(await library.confirmMissing('song:0')).toBe(false);
  expect(await library.confirmMissing('song:0')).toBe(false);
  const stale = library.confirmMissing('song:0');
  library.acceptServerFiles(['song:0']);
  expect(await stale).toBe(false);
  expect(await library.confirmMissing('song:0')).toBe(true);
  expect(library.verified('song:0')).toBe(true);
  const older = library.checkHeld(['song:0']);
  library.invalidate('song:0');
  await older;
  expect(library.status('song:0')).toBe('missing');
  expect(library.src('song:0')).toBeNull();
  expect(changed).toHaveBeenCalledTimes(2);
  await library.checkHeld(['song:0']);
  expect(library.verified('song:0')).toBe(true);
  off();
});

it('invalidates an old single lookup without detaching its successor', async () => {
  const held = {file:{name:'fixture',bytes:16},running:false};
  let reply!: (value: typeof held) => void;
  const local = vi.fn(async () => held).mockResolvedValueOnce(held)
    .mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  const library = new LocalLibrary({ local, start: vi.fn() }, new ReadyMemo(), true);
  library.acceptServerFiles(['song:0']);
  const older = library.refresh('song:0');
  library.invalidate('song:0');
  const next = library.refresh('song:0');
  await older;
  expect(library.status('song:0')).toBe('missing');
  expect(library.refresh('song:0')).toBe(next);
  reply(held);
  await next;
  expect(library.verified('song:0')).toBe(true);
});

it('retains foreground Docker checks when the same rows mount before the reply', async () => {
  const local = vi.fn(async () => ({file:{name:'fixture',bytes:16},running:false}));
  const localBatch = vi.fn(async (urls: string[]) => answer(urls));
  const library = new LocalLibrary({ local, localBatch, start: vi.fn() }, new ReadyMemo(), true);
  const off = library.subscribe(() => {});
  const single = library.refresh('song:0');
  const batch = library.checkHeld(['song:1']);
  library.observe(['song:0','song:1']);
  await Promise.all([single, batch]);
  await vi.advanceTimersByTimeAsync(10);
  expect(library.verified('song:0')).toBe(true);
  expect(library.verified('song:1')).toBe(true);
  expect(localBatch).toHaveBeenCalledTimes(1);
  expect(local).toHaveBeenCalledTimes(1);
  off();
});

it('tries an unsupported batch once, then retains bounded rotating legacy polling', async () => {
  const localBatch = vi.fn(async () => { throw new Error('Unknown op: local-batch'); });
  const local = vi.fn(absent);
  const library = freshLibrary({ local, start: vi.fn(), localBatch } as LocalApi);
  const off = library.subscribe(() => {});
  library.observe(Array.from({ length: 40 }, (_, i) => `song:${i}`));
  await vi.advanceTimersByTimeAsync(100);
  expect(localBatch).toHaveBeenCalledTimes(1);
  expect(local).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(local).toHaveBeenCalledTimes(12);
  library.observe(['new']);
  await vi.advanceTimersByTimeAsync(POLL_MS * 5);
  expect(localBatch).toHaveBeenCalledTimes(1);
  expect(library.status('new')).toBe('missing');
  off();
});

it('does not replace newer per-URL status with a delayed batch and stops draining without subscribers', async () => {
  let release!: (value: ReturnType<typeof answer>) => void;
  const localBatch = vi.fn(() => new Promise<ReturnType<typeof answer>>(resolve => { release = resolve; }));
  const library = freshLibrary({ local: absent, start: vi.fn(), localBatch } as LocalApi);
  const off = library.subscribe(() => {});
  library.observe(Array.from({ length: 201 }, (_, i) => `song:${i}`));
  await vi.advanceTimersByTimeAsync(1);
  expect(localBatch).toHaveBeenCalledTimes(1);
  await library.refresh('song:0');
  off();
  release(answer(Array.from({ length: 100 }, (_, i) => `song:${i}`)));
  await vi.advanceTimersByTimeAsync(100);
  expect(library.status('song:0')).toBe('missing');
  expect(localBatch).toHaveBeenCalledTimes(1);
  expect(library.status('song:200')).toBe('unknown');
});

it('does not interpret omitted or malformed badge answers as ready', async () => {
  const localBatch = vi.fn(async () => ({ items: { kept: { kept: true, cached: false }, malformed: { cached: 'yes' } } }));
  const library = freshLibrary({ local: absent, start: vi.fn(), localBatch } as unknown as LocalApi);
  const off = library.subscribe(() => {});
  library.observe(['kept', 'omitted', 'malformed']);
  await vi.advanceTimersByTimeAsync(100);
  expect(library.status('kept')).toBe('ready');
  expect(library.status('omitted')).toBe('unknown');
  expect(library.status('malformed')).toBe('unknown');
  expect(localBatch).toHaveBeenCalledTimes(1);
  off();
});

it('publishes restored-list readiness through QueuePreloader and still detects eviction in bounded polls', async () => {
  let held = true;
  const local = vi.fn(async (url: string) => ({ file: held ? { name: url, bytes: 1 } : null, running: false }));
  const start = vi.fn();
  const localBatch = vi.fn(async (urls: string[]) => held ? answer(urls) : { items: Object.fromEntries(urls.map(u => [u, { cached: false, kept: false }])) });
  const library = freshLibrary({ local, start, localBatch });
  const loader = new QueuePreloader({ library, known: t => t.key, resolve: async t => t.key, configure: async () => {} });
  const tracks = Array.from({ length: 747 }, (_, i) => ({ key: `song:${i}` })) as Track[];
  expect(loader.snapshotFor(tracks)).toMatchObject({ total: 747, ready: 0 });
  await vi.advanceTimersByTimeAsync(100);
  expect(loader.snapshotFor(tracks)).toMatchObject({ total: 747, ready: 287 });
  held = false;
  await vi.advanceTimersByTimeAsync(POLL_MS);
  expect(local).not.toHaveBeenCalled();
  expect(localBatch.mock.calls.at(-1)?.[0]).toHaveLength(12);
  expect(loader.snapshotFor(tracks)).toMatchObject({ total: 747, ready: 275 });
  expect(localBatch).toHaveBeenCalledTimes(9);
  expect(start).not.toHaveBeenCalled();
  loader.dispose();
});

it('waits for a subscriber and resumes pending hydration after unsubscribe', async () => {
  const localBatch = vi.fn(async (urls: string[]) => answer(urls));
  const library = freshLibrary({ local: absent, start: vi.fn(), localBatch });
  library.observe(['song:0']);
  await vi.advanceTimersByTimeAsync(100);
  expect(localBatch).not.toHaveBeenCalled();
  const off = library.subscribe(() => {});
  off();
  await vi.advanceTimersByTimeAsync(100);
  expect(localBatch).not.toHaveBeenCalled();
  const offAgain = library.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(100);
  expect(library.status('song:0')).toBe('ready');
  offAgain();
});
