import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalLibrary, POLL_MS } from './local-audio';
import { ReadyMemo } from './ready-memo';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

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
