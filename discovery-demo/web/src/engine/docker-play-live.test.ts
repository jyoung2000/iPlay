import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalLibrary, POLL_MS } from './local-audio';
import { ReadyMemo } from './ready-memo';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('a later guest snapshot outranks an old missing answer for the next song', async () => {
  let finish!: () => void;
  const start = vi.fn();
  const library = new LocalLibrary({
    local: () => new Promise(resolve => { finish = () => resolve({ file: null, running: false }); }),
    start,
  }, new ReadyMemo(), true);
  const next = library.ensure('next','Next',true);
  library.acceptGuestFiles(['next']);
  finish();
  await next;
  expect(library.verified('next')).toBe(true);
  expect(start).not.toHaveBeenCalled();
});

it('a slow start response cannot turn a newly verified next song back into a pending job', async () => {
  let finish!: () => void;
  const library = new LocalLibrary({
    local: async () => ({ file: null, running: false }),
    start: () => new Promise(resolve => { finish = () => resolve({ job: { id:'old' } }); }),
  }, new ReadyMemo(), true);
  const next = library.ensure('next','Next',true);
  await vi.advanceTimersByTimeAsync(1);
  library.acceptGuestFiles(['next']);
  finish();
  await next;
  expect(library.verified('next')).toBe(true);
});

it('a guest file returned directly by Docker is ready without waiting for a nonexistent job', async () => {
  const local = vi.fn(async () => ({ file: null, running: false }));
  const library = new LocalLibrary({local,
    start: async () => ({ ok:true, cached:true, job:null, file:{name:'audio.m4a',bytes:90} }),
  },new ReadyMemo(),true);
  await library.ensure('next','Next',true);
  expect(library.verified('next')).toBe(true);
  expect(local).toHaveBeenCalledTimes(1);
});

it('DOCKER-PLAY-LIVE-001: revalidates a missing link so a server-finished song turns Play blue live', async () => {
  let cached = false;
  const localBatch = vi.fn(async () => ({ items: { 'u1': { cached, kept: false } } }));
  const library = new LocalLibrary({ local: async () => ({ file: null, running: false }), localBatch, start: async () => undefined }, new ReadyMemo(), true);
  let notified = 0;
  const off = library.subscribe(() => { notified++; });
  library.observe(['u1']);
  await vi.advanceTimersByTimeAsync(10);
  expect(library.status('u1')).toBe('missing');
  // The Docker/server worker finishes the file without this page starting a job.
  cached = true;
  const before = notified;
  await vi.advanceTimersByTimeAsync(POLL_MS + 10);
  expect(library.status('u1')).toBe('ready');
  expect(notified).toBeGreaterThan(before);
  off();
});
